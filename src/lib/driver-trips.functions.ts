import {resolveDriverRouteAddresses} from "./driver-route-addresses";
import {canManageDriverTrips} from "./driver-trip-permissions";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireDriver } from "./driver.functions";
import { loadDeliveryGroups } from "./delivery-queue.functions";
import { readBatchRowsByIds } from "./batch-waybills.server";
import { computeDeliveryRoute } from "./delivery-route.functions";
import { optimizeDriverStops, pendingRouteStops } from './driver-route-planner';
function routeCustomerCodes(trips: any[]): string[] {
  return [...new Set<string>(trips.flatMap(t => (t.route?.plans || []).flatMap((p: any) =>
    (p.stops || []).flatMap((s: any) => (s.customers || []).map((c: any) => c.customer_code)))).filter(Boolean))];
}
const tripInput = z.object({ tripId: z.string().uuid() });
export const saveDriverTripNote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    tripInput.extend({
      batchId: z.string().uuid(),
      customerCode: z.string().regex(/^\d{5}$/),
      note: z.string().trim().max(2000),
    }),
  )
  .handler(async ({ data, context }) => {
    const admin = await db(context);
    await owned(admin, context.userId, data.tripId);
    const rows = await units(admin, data.tripId);
    if (
      !rows.some(
        (x) =>
          x.unit.source_batch_id === data.batchId && x.unit.customer_code === data.customerCode,
      )
    )
      throw new Error("客户批次不属于当前趟次");
    const r = await admin
      .from("batch_customer_notes")
      .upsert(
        {
          batch_id: data.batchId,
          customer_code: data.customerCode,
          note: data.note,
          updated_by: context.userId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "batch_id,customer_code" },
      );
    if (r.error) throw new Error("备注保存失败");
    const { recordAdminLog } = await import("@/lib/admin-log");
    await recordAdminLog(admin, {
      entity_type: "batch",
      entity_id: data.batchId,
      action: "修改派送结算备注",
      operator_id: context.userId,
      note: `客户 ${data.customerCode}`,
      after: { note: data.note },
    });
    return { ok: true };
  });
async function db(context: any) {
  const access = await context.supabase.rpc("is_staff", {_user_id:context.userId});
  if (access.error || !access.data) await requireDriver(context);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}
async function owned(admin: any, actor: string, id: string) {
  const r = await admin
    .from("driver_trips")
    .select("*")
    .eq("id", id)

    .single();
  if (r.error || !r.data) throw new Error("清单不存在或不属于当前司机");
  if (r.data.driver_id !== actor) {
    if (!await canManageDriverTrips(admin,actor)) throw new Error("无权访问其他司机的趟次");
  }
  return r.data;
}
async function units(admin: any, tripId: string) {
  const meta = await admin.from("driver_trips").select("loading_trip_id,delivery_unit_ids").eq("id",tripId).single();
  if(meta.error) throw new Error(meta.error.message);
  const all: any[] = [];
  for (let offset = 0; ; offset += 500) {
    let query = admin
      .from("driver_trip_items")
      .select("*,unit:delivery_queue(*,batch:batches!source_batch_id(batch_no,display_name))")
      .eq("trip_id", meta.data.loading_trip_id || tripId)
      .order("sequence")
      .range(offset, offset + 499);
    if(meta.data.loading_trip_id) query = query.in("queue_id",meta.data.delivery_unit_ids || []);
    const r = await query;
    if (r.error) throw new Error("上车清单读取失败：" + r.error.message);
    all.push(...r.data);
    if (r.data.length < 500) break;
  }
  return all;
}
export const listDriverTrips = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await db(context);
    const trips: any[] = [];
    for (let offset = 0; ; offset += 200) {
      const r = await admin
        .from("driver_trips")
        .select("*")
        .eq("driver_id", context.userId)
        .order("created_at")
        .order("id")
        .range(offset, offset + 199);
      if (r.error) throw new Error("趟次读取失败，请确认已执行司机趟次迁移");
      trips.push(...r.data);
      if (r.data.length < 200) break;
    }
    const currentGroups = (await loadDeliveryGroups("", undefined, routeCustomerCodes(trips))).groups;
    // Read each loading manifest once, even when it has several delivery runs.
    const summaryRows = await readBatchRowsByIds(admin, "driver_trip_items",
      "id,trip_id,queue_id,unit:delivery_queue(status)", "trip_id",
      trips.map(t => t.loading_trip_id || t.id));
    const byTrip = new Map<string, any[]>();
    for (const row of summaryRows) {
      const rows = byTrip.get(row.trip_id) || [];
      rows.push(row); byTrip.set(row.trip_id, rows);
    }
    return trips.map((t) => {
        const allowed = t.loading_trip_id ? new Set(t.delivery_unit_ids || []) : null;
        const rows = (byTrip.get(t.loading_trip_id || t.id) || []).filter(r => !allowed || allowed.has(r.queue_id));
        return {
          ...t,
          route: resolveDriverRouteAddresses(t.route, currentGroups),
          total: rows.length,
          completed: rows.filter((x) => x.unit?.status === "dispatched").length,
          dispatched_ids: rows.filter((x) => x.unit?.status === "dispatched").map((x) => x.queue_id),
        };
      });
  });
// The foreign key on driver_trip_items also blocks deletion if a concurrent scan adds a unit.
export const deleteEmptyDriverTrip = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(tripInput)
  .handler(async ({ data, context }) => {
    const admin = await db(context);
    const trip = await owned(admin, context.userId, data.tripId);
    if(trip.loading_trip_id) throw new Error("派送趟不能按空上车趟删除");
    const items = await admin.from("driver_trip_items").select("id").eq("trip_id", data.tripId).limit(1);
    if (items.error) throw new Error("派送单位读取失败，请稍后重试");
    if (items.data?.length) throw new Error("这趟已有派送单位，不能删除，请刷新列表");
    const result = await admin.from("driver_trips").delete().eq("id", data.tripId)
      .eq("driver_id", trip.driver_id).select("id");
    if (result.error?.code === "23503") throw new Error("这趟刚加入了派送单位，不能删除，请刷新列表");
    if (result.error || !result.data?.length) throw new Error("删除失败，请刷新列表后重试");
    const { recordAdminLog } = await import("@/lib/admin-log");
    await recordAdminLog(admin, {entity_type: "driver_trip", entity_id: data.tripId,
      action: "删除空派送趟", operator_id: context.userId, note: "无派送单位",
      before: {driver_name: trip.driver_name, created_at: trip.created_at}});
    return {ok: true};
  });
export const createDriverTrip = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ id: z.string().uuid(), driverId: z.string().uuid().optional() }))
  .handler(async ({ data, context }) => {
    const admin = await db(context);
    const driverId = data.driverId || context.userId;
    if (driverId !== context.userId) {
      if (!await canManageDriverTrips(admin,context.userId)) throw new Error("无权替其他司机新建趟次");
    }
    const role = await admin.rpc("has_role", {_user_id:driverId,_role:"driver"});
    if (role.error || !role.data) throw new Error("请选择有效司机");
    const p = await admin.from("profiles").select("full_name").eq("id", driverId).single();
    if (p.error) throw new Error("司机资料读取失败");
    const r = await admin
      .from("driver_trips")
      .upsert(
        { id: data.id, driver_id: driverId, created_by: context.userId, driver_name: p.data.full_name || "司机" },
        { onConflict: "id", ignoreDuplicates: true },
      );
    if (r.error) throw new Error("新建趟次失败");
    return owned(admin, context.userId, data.id);
  });
export const getDriverTrip = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator(tripInput)
  .handler(async ({ data, context }) => {
    const admin = await db(context);
    const trip = await owned(admin, context.userId, data.tripId);
    const {attachLoadingAddresses} = await import("./loading-addresses.server");
    return { ...trip, route: resolveDriverRouteAddresses(trip.route, (await loadDeliveryGroups("", undefined, routeCustomerCodes([trip]))).groups), items: await attachLoadingAddresses(await units(admin, trip.id)) };
  });
export const scanDriverTrip = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(tripInput.extend({ code: z.string().trim().min(1).max(200) }))
  .handler(async ({ data, context }) => {
    const admin = await db(context);
    const trip = await owned(admin, context.userId, data.tripId);

    if(trip.loading_trip_id) throw new Error("请在原上车趟扫码");
    const r = await admin.rpc("driver_load_unit", {
      _actor: trip.driver_id,
      _trip: data.tripId,
      _code: data.code,
    });
    if (r.error) throw new Error(r.error.message);
    if (trip.driver_id !== context.userId) {
      const { recordAdminLog } = await import("./admin-log");
      await recordAdminLog(admin, {entity_type:"driver_trip",entity_id:trip.id,action:"后台代司机扫码上车",operator_id:context.userId,after:{driver_id:trip.driver_id,code:data.code,result:r.data}});
    }
    return r.data as { sequence: number; duplicate: boolean; transferred?: boolean };
  });
export const dispatchDriverUnits = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(tripInput.extend({ ids: z.array(z.string().uuid()).min(1).max(1000) }))
  .handler(async ({ data, context }) => {
    const admin = await db(context);
    const trip = await owned(admin,context.userId,data.tripId);
    if(trip.loading_trip_id && data.ids.some(id=>!trip.delivery_unit_ids?.includes(id))) throw new Error("包裹不属于当前派送趟");
    const r = await admin.rpc("driver_dispatch_units", {
      _actor: context.userId,
      _trip: trip.loading_trip_id || data.tripId,
      _ids: data.ids,
    });
    if (r.error) throw new Error(r.error.message);
    return { ok: true };
  });
export const generateDriverRoute = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(tripInput.extend({ originId: z.string().uuid().optional(), currentLocation: z.object({latitude:z.number().finite().min(-90).max(90),longitude:z.number().finite().min(-180).max(180)}).optional(), runId:z.string().uuid(), ids:z.array(z.string().uuid()).min(1).max(1000) }).refine(d=>Boolean(d.originId)!==Boolean(d.currentLocation), '请选择一个起始点'))
  .handler(async ({ data, context }) => {
    const admin = await db(context);
    const trip = await owned(admin, context.userId, data.tripId);
    if(trip.loading_trip_id) throw new Error("请选择上车趟");
    const selectedIds = [...new Set(data.ids)];
    const rows = (await units(admin,trip.id)).filter(x=>selectedIds.includes(x.queue_id)&&x.unit?.status==="pending");
    if(rows.length!==selectedIds.length) throw new Error("勾选包裹已派送或不属于此上车趟，请刷新");
    let originAddress: string;
    if (data.currentLocation) {
      originAddress = `${data.currentLocation.latitude},${data.currentLocation.longitude}`;
    } else {
    const origin = await admin
      .from("app_settings")
      .select("value")
      .eq("key", "driver-origin:" + data.originId)
      .single();
    if (origin.error || !origin.data?.value?.active) throw new Error("请选择已启用的司机起始点");
    originAddress = origin.data.value.address;
    }
    const groups: any[] = [];
    for (const code of new Set<string>(rows.map((x) => x.unit.customer_code))) {
      for (const status of ["pending", "dispatched"]) {
        const result = await loadDeliveryGroups(status, code);
        for (const g of result.groups)
          if (rows.some((x) => g.ids.includes(x.queue_id)) && !groups.some((x) => x.key === g.key))
            groups.push(g);
      }
    }
    const stops: any[] = [];
    for (const row of rows) {
      const g = groups.find(
        (g) =>
          g.ids.includes(row.queue_id) ||
          (g.batch_id === row.unit.source_batch_id && g.customer_code === row.unit.customer_code),
      );
      if (!g?.address?.trim()) throw new Error(`客户 ${row.unit.customer_code} 缺少地址，请先补全`);
      let stop = stops.find((s) => s.address.toLowerCase() === g.address.trim().toLowerCase());
      if (!stop) {
        stop = { address: g.address.trim(), customers: [] };
        stops.push(stop);
      }
      let customer = stop.customers.find((c: any) => c.customer_code === g.customer_code);
      if (!customer) {
        customer = {
          customer_code: g.customer_code,
          name: g.full_name,
          phone: g.phone,
          address: g.address,
          wallet: g.wallet_balance_cad,
          groups: [],
          ids: [],
        };
        stop.customers.push(customer);
      }
      customer.ids.push(row.queue_id);
      if (!customer.groups.some((x: any) => x.key === g.key)) customer.groups.push(g);
    }
    const plans: any[] = [];
    const maps: (string | null)[] = [];
    let departure = originAddress;
    for (let i = 0; i < stops.length; i += 21) {
      const chunk = stops.slice(i, i + 21);
      const result = await computeDeliveryRoute(
        {
          origin: departure,
          addresses: chunk.map((s) => s.address),
          roundTrip: false,
          optimize: true,
          keepFirst: i > 0,
        },
        context,
      );
      if (!result.map) throw new Error(result.warning || "地图未生成，请重试");
      const ordered = result.order.map((index) => chunk[index]);
      plans.push({ origin: departure, stops: ordered });
      maps.push(result.map);
      departure = ordered.at(-1).address;
    }
    // Persist our delivery manifest and chosen stop order, not Google map image data.
    const route = { origin: originAddress, plans };
    const saved = await admin.rpc("create_driver_delivery_run",{_actor:context.userId,_id:data.runId,_loading:trip.id,_ids:selectedIds,_route:route,_revision:trip.revision});
    if(saved.error) throw new Error(saved.error.message);
    return { route, maps, id:data.runId };
  });
export const loadDriverRouteMaps = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator(tripInput)
  .handler(async ({ data, context }) => {
    const admin = await db(context);
    const t = await owned(admin, context.userId, data.tripId);
    if (!t.route || t.route_revision !== t.revision)
      throw new Error("上车清单已变化，请重新生成线路");
    const currentRoute = resolveDriverRouteAddresses(t.route, (await loadDeliveryGroups("", undefined, routeCustomerCodes([t]))).groups);
    const maps = [];
    for (const plan of currentRoute.plans) {
      const r = await computeDeliveryRoute(
        {
          origin: plan.origin,
          addresses: plan.stops.map((s: any) => s.address),
          roundTrip: false,
          optimize: false,
        },
        context,
      );
      if (!r.map) throw new Error(r.warning);
      maps.push(r.map);
    }
    return maps;
  });

export const replanDriverTrip = createServerFn({method:'POST'}).middleware([requireSupabaseAuth])
  .inputValidator(tripInput)
  .handler(async ({data,context})=>{
    const admin=await db(context);
    const trip=await owned(admin,context.userId,data.tripId);
    if(!trip.route?.plans?.length) throw new Error('请先生成派送线路');
    const rows=await units(admin,trip.id);
    const ids=rows.filter(r=>r.unit?.status==='pending').map(r=>r.queue_id);
    const current=resolveDriverRouteAddresses(trip.route,(await loadDeliveryGroups('', undefined, routeCustomerCodes([trip]))).groups);
    const stops=pendingRouteStops(current,new Set<string>(ids));
    const planned=await optimizeDriverStops(stops,current.origin||current.plans[0]?.origin,input=>computeDeliveryRoute(input,context));
    const saved=await admin.rpc('save_replanned_driver_route',{_actor:context.userId,_trip:trip.id,_revision:trip.revision,_ids:ids,_route:planned.route});
    if(saved.error) throw new Error(saved.error.message);
    return planned;
  });
