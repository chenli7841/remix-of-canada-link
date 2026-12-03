const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));

import {stopLabel} from './delivery-sheet';

export function driverTripPrintHtml(trip: any, maps: (string | null)[], tr: (text: string) => string, date: string, showAll = false) {
  const plans = trip.route?.plans || [];
  if (!plans.length || plans.some((_: unknown, i: number) => !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(maps[i] || ''))) {
    throw new Error(tr('地图未加载完整，请重试'));
  }
  const pages = plans.map((plan: any, i: number) => {
    const rows = plan.stops.flatMap((stop: any, stopIndex: number) => {
      const number = stopLabel(stopIndex);
      return stop.customers.map((customer: any) => {
        const items = (trip.items || []).filter((item: any) => customer.ids.includes(item.queue_id) && (showAll || item.unit?.status !== 'dispatched')).sort((a: any, b: any) => a.sequence - b.sequence);
        if (!items.length && !showAll) return '';
        const chunks = [];
        for(let offset=0;offset<Math.max(items.length,1);offset+=4) chunks.push(items.slice(offset,offset+4));
        return chunks.map((chunk:any[])=>`<tr><td>${number}</td><td>${escape(customer.customer_code)}<br>${escape(customer.name)}</td><td>${escape(stop.address)}<br>${escape(customer.phone)}</td><td>${chunk.map((item: any) => `<div><b>${escape(item.sequence)}</b> · ${escape(item.unit?.code)} · ${escape(tr(item.unit?.status === 'dispatched' ? '已派送' : item.unit?.status === 'cancelled' ? '已取消' : '待派送'))}</div>`).join('')}</td></tr>`).join('');
      });
    }).join('');
    const heading=`<h1>${escape(tr('司机派送'))} · ${i + 1}/${plans.length}</h1><p>${escape(trip.driver_name)} · ${escape(date)}</p><p>${escape(tr('出发：'))}${escape(plan.origin)}</p>`;
    return `<section class="list-page">${heading}<table><colgroup><col style="width:5%"><col style="width:13%"><col style="width:37%"><col style="width:45%"></colgroup><thead><tr><th>${escape(tr('站点'))}</th><th>${escape(tr('客户号'))}</th><th>${escape(tr('地址 / 电话'))}</th><th>${escape(tr('上车编号 / 包裹 / 状态'))}</th></tr></thead><tbody>${rows}</tbody></table></section><section class="map-page">${heading}<h2>${escape(tr('Google 派送路线地图'))}</h2><img alt="${escape(tr('Google 派送路线地图'))}" src="${maps[i]}"></section>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(tr('打印地图和列表'))}</title><style>
  *{box-sizing:border-box}body{font:9pt Arial,"Microsoft YaHei",sans-serif;line-height:1.3;color:#111;background:white;width:7.5in;max-width:100%;margin:20px auto}h1{font-size:15pt;margin:0 0 8pt}h2{font-size:12pt}p{margin:5pt 0}section{break-after:page}section:last-child{break-after:auto}.map-page{break-before:page;break-inside:avoid}img{display:block;width:100%;max-height:8in;object-fit:contain}table{width:100%;border-collapse:collapse;margin-top:10pt;table-layout:fixed}th,td{border:1px solid #777;padding:4pt;text-align:left;vertical-align:top;overflow-wrap:anywhere}td div{margin-bottom:3pt}thead{display:table-header-group}tr{break-inside:avoid;page-break-inside:avoid}button{padding:12px;margin-bottom:16px}@page{size:Letter portrait;margin:0.5in}@media print{body{width:auto;max-width:none;margin:0}button{display:none}}
  </style></head><body><button id="print">${escape(tr('打印 / 保存 PDF'))}</button>${pages}<script>document.getElementById('print').onclick=async()=>{await Promise.all(Array.from(document.images).map(img=>img.decode()));window.print();};</script></body></html>`;
}
