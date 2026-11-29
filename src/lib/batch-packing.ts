/** A batch-local graph. Never pass this projection into billing or persist its edges. */
export function projectBatchPacking(batchId: string, pallets: any[], cartons: any[], waybills: any[], records: any[]) {
  const ps = new Map(pallets.map(p => [p.id, p]));
  const cs = new Map(cartons.map(c => [c.id, c]));
  const cartonBatch = (c: any) => c.pallet_id ? ps.get(c.pallet_id)?.batch_id : c.batch_id;
  const active = records.filter(r => r.batch_id === batchId &&
    (r.container_type === 'pallet' ? ps.get(r.container_id)?.batch_id : cs.has(r.container_id) && cartonBatch(cs.get(r.container_id))) === batchId);
  const splitP = new Set(active.filter(r => r.container_type === 'pallet').map(r => r.container_id));
  const splitC = new Set(active.filter(r => r.container_type === 'carton').map(r => r.container_id));
  const projectedCartons = cartons.filter(c => cartonBatch(c) === batchId && !splitC.has(c.id)).map(c => ({
    ...c, pallet_id: splitP.has(c.pallet_id) ? null : c.pallet_id,
    _batch_split_origin: splitP.has(c.pallet_id) ? c.pallet_id : null,
  }));
  const projectedWaybills = waybills.filter(w => {
    const c = cs.get(w.carton_id);
    return (c ? cartonBatch(c) : w.pallet_id ? ps.get(w.pallet_id)?.batch_id : w.assigned_batch_id) === batchId;
  }).map(w => {
    const c = cs.get(w.carton_id);
    const originalPallet = c?.pallet_id || w.pallet_id;
    const carton_id = splitC.has(w.carton_id) ? null : w.carton_id;
    const pallet_id = splitP.has(originalPallet) ? null : originalPallet;
    return { ...w, carton_id, pallet_id,
      _batch_split_origin: splitC.has(w.carton_id) ? w.carton_id : splitP.has(originalPallet) ? originalPallet : null };
  });
  return {
    pallets: pallets.filter(p => p.batch_id === batchId && !splitP.has(p.id)),
    cartons: projectedCartons,
    waybills: projectedWaybills,
    records: active,
  };
}
