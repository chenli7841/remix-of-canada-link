import { billingKey, validBillingScope } from './billing-scope';

/** One customer drawer/payment target per bill, even if it contains several routes. */
export function groupBillingDisplay(rows: any[]) {
  const groups = new Map<string, any[]>();
  for (const r of rows) {
    const key = billingKey(r.customer_code, validBillingScope(r.billing_scope));
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()].map(([key, rs]) => {
    const r = { ...rs[0], group_key: key, route_code: [...new Set(rs.map(x => x.route_code).filter(Boolean))].join(' / ') };
    for (const field of ['waybill_count','carton_count','pallet_count','weight_kg','volume_m3','chargeable_weight_kg','subtotal_cad','subtotal_cny','paid_waybill_count','delivery_suggested_cad',
      ...['freight','customs','insurance','clearance','surcharge','delivery','inspection','discount'].flatMap(f => [`fee_${f}_cad`,`fee_${f}_cny`])]) {
      r[field] = rs.some(x => x[field] == null) && field === 'chargeable_weight_kg' ? null : rs.reduce((s,x)=>s+Number(x[field]??0),0);
    }
    for (const field of ['waybills','cartons','pallets','weight_orders','warnings','unmatched_hs_names','insurance_details','surcharge_details']) r[field]=rs.flatMap(x=>x[field]??[]);
    const items = new Map<string,any>();
    for(const item of rs.flatMap(x=>x.items??[])) {
      const k=JSON.stringify([item.name,item.hs_code,item.unit_price_cad,item.tax_rate]);
      const previous=items.get(k);
      if(previous) for(const f of ['quantity','declared_value_cad','duty_cad']) previous[f]=Number(previous[f]??0)+Number(item[f]??0);
      else items.set(k,{...item});
    }
    r.items=[...items.values()];
    r.price_confirmed=rs.every(x=>x.price_confirmed);
    r.is_paid=rs.every(x=>x.is_paid);
    r.freight_rate_cad=r.chargeable_weight_kg>0?r.fee_freight_cad/r.chargeable_weight_kg:null;
    return r;
  });
}
