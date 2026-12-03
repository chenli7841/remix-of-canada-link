// Keep parcel membership while Google changes only the order of stops.
export async function optimizeDriverStops(stops: any[], origin: string, compute: (input:any)=>Promise<any>) {
  if (!stops.length) throw new Error('没有待派送站点');
  if (!origin?.trim() || stops.some(s=>!s.address?.trim())) throw new Error('起始点或客户地址不完整，请先补全');
  const plans:any[]=[];
  const maps:(string|null)[]=[];
  let departure=origin;
  for(let i=0;i<stops.length;i+=21){
    const chunk=stops.slice(i,i+21);
    const result=await compute({origin:departure,addresses:chunk.map(s=>s.address),roundTrip:false,optimize:true,keepFirst:i>0});
    if(!Array.isArray(result.order)||result.order.length!==chunk.length||new Set(result.order).size!==chunk.length||result.order.some((j:any)=>!Number.isInteger(j)||j<0||j>=chunk.length)) throw new Error('Google 返回的站点顺序不完整，请重试');
    if(!result.map) throw new Error(result.warning||'地图未生成，请重试');
    const ordered=result.order.map((j:number)=>chunk[j]);
    plans.push({origin:departure,stops:ordered});maps.push(result.map);
    departure=ordered.at(-1).address;
  }
  return {route:{origin,plans},maps};
}

export function pendingRouteStops(route:any, pendingIds:Set<string>) {
  const result:any[]=[];
  for(const plan of route?.plans||[]) for(const stop of plan.stops||[]) {
    for(const customer of stop.customers||[]) {
      const ids=(customer.ids||[]).filter((id:string)=>pendingIds.has(id));
      if(!ids.length) continue;
      let target=result.find(s=>s.address.trim().toLowerCase()===stop.address.trim().toLowerCase());
      if(!target){target={address:stop.address,customers:[]};result.push(target);}
      target.customers.push({...customer,ids,groups:(customer.groups||[]).map((g:any)=>({...g,ids:(g.ids||[]).filter((id:string)=>ids.includes(id))})).filter((g:any)=>g.ids.length)});
    }
  }
  const found=result.flatMap(s=>s.customers.flatMap((c:any)=>c.ids));
  if(found.length!==pendingIds.size||new Set(found).size!==pendingIds.size) throw new Error('线路包裹与当前趟次不一致，请刷新后重新生成');
  return result;
}
