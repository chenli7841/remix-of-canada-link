import {canManageDriverTrips} from "./driver-trip-permissions";
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { loadDeliveryGroups } from './delivery-queue.functions';
import { deliveryStops } from './delivery-sheet';
import { computeDeliveryRoute } from './delivery-route.functions';
import { optimizeDriverStops } from './driver-route-planner';

async function staff(context: any) {
  const allowed = await canManageDriverTrips(context.supabase,context.userId);
  if (!allowed) throw new Error('没有分配司机派送趟的权限');
  const {supabaseAdmin} = await import('@/integrations/supabase/client.server');
  return supabaseAdmin as any;
}
export const listAssignableDrivers = createServerFn({method:'GET'}).middleware([requireSupabaseAuth])
  .handler(async ({context}) => {
    const admin = await staff(context);
    const roles = await admin.from('user_roles').select('user_id').eq('role','driver');
    if (roles.error) throw new Error('司机列表读取失败');
    const ids = [...new Set((roles.data || []).map((r:any)=>r.user_id))];
    if (!ids.length) return [] as {id:string; full_name:string}[];
    const result = await admin.from('profiles').select('id,full_name').in('id',ids).order('full_name');
    if (result.error) throw new Error('司机资料读取失败');
    return result.data as {id:string; full_name:string}[];
  });
export const assignDeliveryTrip = createServerFn({method:'POST'}).middleware([requireSupabaseAuth])
  .inputValidator(z.object({id:z.string().uuid(),driverId:z.string().uuid(),originId:z.string().uuid(),keys:z.array(z.string().min(1).max(4000)).min(1).max(1000),confirmation:z.object({driverId:z.string().uuid(),originId:z.string().uuid(),units:z.array(z.object({id:z.string().uuid(),tripId:z.string().uuid().nullable()})).max(10000)}).optional()}))
  .handler(async ({data,context})=>{
    const admin = await staff(context);
    const previous = await admin.from('driver_trips').select('id,created_by,driver_id,origin_id').eq('id',data.id).maybeSingle();
    if (previous.error) throw new Error('请先执行后台分配司机趟次迁移');
    if (previous.data) {
      if (previous.data.created_by !== context.userId || previous.data.driver_id !== data.driverId || previous.data.origin_id !== data.originId) throw new Error('该生成请求已使用，请重新打开窗口');
      return {id:data.id,requiresConfirmation:false as const};
    }
    const origin = await admin.from('app_settings').select('value').eq('key','driver-origin:'+data.originId).single();
    if (origin.error || !origin.data?.value?.active || !origin.data.value.address?.trim()) throw new Error('请选择已启用且有地址的起始点');
    const latest = await loadDeliveryGroups('pending');
    const keys = new Set(data.keys);
    const groups = latest.groups.filter(g=>keys.has(g.key));
    if (groups.length !== keys.size) throw new Error('所选批次状态已变化，请刷新后重新勾选');
    const ids = [...new Set(groups.flatMap(g=>g.ids))];
    if (!ids.length || ids.length > 10000) throw new Error('请选择 1 至 10000 个派送单位');
    const stops = deliveryStops(groups).map(stop=>({address:stop.address,customers:[...new Set(stop.rows.map(g=>g.customer_code))].map(code=>{
      const rows = groups.filter(g=>stop.rows.some(s=>s.key===g.key)&&g.customer_code===code);
      const first = rows[0];
      return {customer_code:code,name:first.full_name,phone:first.phone,address:stop.address,wallet:first.wallet_balance_cad,groups:rows,ids:rows.flatMap(g=>g.ids)};
    })}));
    // Check reassignment before spending Google quota; recheck the same snapshot on save.
    const preflight=await admin.rpc('admin_assign_delivery_trip_confirmed',{
      _actor:context.userId,_id:data.id,_driver:data.driverId,_origin:data.originId,_ids:ids,_route:null,_confirmation:data.confirmation??null,
    });
    if(preflight.error) throw new Error(preflight.error.message);
    if(preflight.data.requiresConfirmation) return preflight.data as {requiresConfirmation:boolean;confirmation:{driverId:string;originId:string;units:{id:string;tripId:string|null}[]};conflicts:{code:string;tripId:string;driverName:string;createdAt:string}[]};
    if(!preflight.data.requiresPlanning) return {id:data.id,requiresConfirmation:false as const};
    const planned=await optimizeDriverStops(stops,origin.data.value.address,input=>computeDeliveryRoute(input,context));
    const result = await admin.rpc('admin_assign_delivery_trip_confirmed',{
      _actor:context.userId,_id:data.id,_driver:data.driverId,_origin:data.originId,_ids:ids,
      _route:planned.route,_confirmation:preflight.data.confirmation,
    });
    if(result.error) throw new Error(result.error.message);
    return result.data as {id?:string;requiresConfirmation:boolean;confirmation?:{driverId:string;originId:string;units:{id:string;tripId:string|null}[]};conflicts?:{code:string;tripId:string;driverName:string;createdAt:string}[]};
  });

// Staff overview uses the same trip membership and live delivery status as the driver page.
export const listAdminLoadedTrips = createServerFn({method:'GET'}).middleware([requireSupabaseAuth])
  .handler(async ({context}) => {
    const admin = await staff(context);
    const { readBatchRows } = await import('./batch-waybills.server');
    const [trips, items] = await Promise.all([
      readBatchRows(admin, 'driver_trips', 'id,driver_name,created_at,source', q=>q.is('loading_trip_id',null)),
      readBatchRows(admin, 'driver_trip_items', 'id,trip_id,sequence,unit:delivery_queue(id,code,kind,ref_id,customer_code,status,source_batch_id,batch:batches!source_batch_id(batch_no,display_name))', q=>q),
    ]);
    const {attachLoadingAddresses} = await import("./loading-addresses.server");
    const enrichedItems = await attachLoadingAddresses(items);
    return trips.map(trip=>{
      const units = enrichedItems.filter(item=>item.trip_id===trip.id && item.unit).sort((a,b)=>(a.sequence??0)-(b.sequence??0));
      return {...trip,items:units,total:units.length,
        completed:units.filter(x=>x.unit.status==='dispatched').length,
        pending:units.filter(x=>x.unit.status==='pending').length,
        cancelled:units.filter(x=>x.unit.status==='cancelled').length};
    }).sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id));
  });
