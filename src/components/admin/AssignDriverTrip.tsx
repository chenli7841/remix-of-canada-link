import {useRef,useState} from 'react';
import {useServerFn} from '@tanstack/react-start';
import {useQuery} from '@tanstack/react-query';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {listAssignableDrivers,assignDeliveryTrip} from '@/lib/admin-driver-trips.functions';
import {listDriverOrigins} from '@/lib/delivery-route.functions';
export function AssignDriverTrip({keys,onClose,onDone}:{keys:string[];onClose:()=>void;onDone:()=>void}) {
 const list=useServerFn(listAssignableDrivers),originsFn=useServerFn(listDriverOrigins),assign=useServerFn(assignDeliveryTrip);
 const drivers=useQuery({queryKey:['assignable-drivers'],queryFn:()=>list()});
 const origins=useQuery({queryKey:['driver-origins'],queryFn:()=>originsFn()});
 const [driverId,setDriver]=useState(''),[originId,setOrigin]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const request=useRef(crypto.randomUUID()),lock=useRef(false);
 const [review,setReview]=useState<{confirmation:{driverId:string;originId:string;units:{id:string;tripId:string|null}[]};conflicts:{code:string;tripId:string;driverName:string;createdAt:string}[]}|null>(null);
 const submit=async(confirm=false)=>{if(lock.current)return;lock.current=true;setBusy(true);setError('');try{const result=await assign({data:{id:request.current,driverId,originId,keys,confirmation:confirm?review?.confirmation:undefined}});if(result.requiresConfirmation&&result.confirmation){setReview({confirmation:result.confirmation,conflicts:result.conflicts||[]});return;}onDone();}catch(e:any){setError(e.message||'生成失败，请重试');}finally{lock.current=false;setBusy(false);}};
 const input='mt-2 min-h-11 w-full rounded-lg border border-border bg-background p-2';
 return <Dialog open onOpenChange={open=>{if(!open&&!busy)onClose();}}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogTitle>生成司机派送趟</DialogTitle><DialogDescription>已勾选 {keys.length} 个客户批次。保存到所选司机的“司机派送”，不分配上车序号，不会扣款或确认派送。</DialogDescription>
 <label>司机<select className={input} disabled={busy} value={driverId} onChange={e=>{setDriver(e.target.value);setReview(null);request.current=crypto.randomUUID();}}><option value="">请选择司机</option>{drivers.data?.map(d=><option key={d.id} value={d.id}>{d.full_name||d.id}</option>)}</select></label>
 <label>起始点<select className={input} disabled={busy} value={originId} onChange={e=>{setOrigin(e.target.value);setReview(null);request.current=crypto.randomUUID();}}><option value="">请选择起始点</option>{origins.data?.filter(o=>o.active).map(o=><option key={o.id} value={o.id}>{o.name} · {o.address}</option>)}</select></label>
 {drivers.isSuccess&&!drivers.data.length&&<p>暂无司机，请先在员工管理分配司机角色。</p>}
 {origins.isSuccess&&!origins.data.some(o=>o.active)&&<p>暂无启用的起始点，请先在仓库管理设置。</p>}
 <p className="text-xs text-muted-foreground">按客户地址调用 Google 规划线路；同地址合并站点，超过 21 个地点分段规划。规划成功后才保存派送趟。</p>
 {(error||drivers.error||origins.error)&&<p role="alert" className="text-red-400">{error||drivers.error?.message||origins.error?.message}</p>}
 {review&&<section role="alert" className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-slate-900"><h3 className="font-semibold">确认重新分配包裹</h3><p>以下 {review.conflicts.length} 件包裹已分配。确认后将从原趟移除，加入所选司机的新趟，并清除原上车序号。不会扣款或确认派送。</p><p className="mt-2 font-semibold">新司机：{drivers.data?.find(d=>d.id===driverId)?.full_name}</p><ul className="my-2 max-h-48 overflow-auto text-sm">{review.conflicts.map(c=><li key={c.code+c.tripId}>{c.code} · 原司机：{c.driverName} · 原趟：{c.tripId} · {new Date(c.createdAt).toLocaleString('zh-CN')}</li>)}</ul><p className="text-xs">若分配情况变化，将重新要求确认。</p><div className="mt-3 flex justify-end gap-3"><button disabled={busy} onClick={()=>setReview(null)}>返回，不转移</button><button disabled={busy} className="rounded bg-amber-700 px-3 py-2 text-white" onClick={()=>void submit(true)}>{busy?'正在转移…':'确认转入新趟'}</button></div></section>}
 <div className="flex justify-end gap-3"><button disabled={busy} onClick={onClose}>取消</button><button disabled={busy||!driverId||!originId||!!review} className="min-h-11 rounded-lg bg-brand px-4 text-white disabled:opacity-50" onClick={()=>void submit()}>{busy?'正在生成…':'确认生成'}</button></div>
 </DialogContent></Dialog>;
}
