import { readAllFeeRows } from './fee-query';
import { readBatchRowsByIds, loadBatchWaybills } from './batch-waybills.server';
import { projectBatchPacking } from './batch-packing';

/** Only administrative packing views may use this; billing reads original membership. */
export async function loadBatchPacking(admin: any, batchId: string) {
  const [p, c, w] = await Promise.all([
    readAllFeeRows(() => admin.from('pallets').select('*').eq('batch_id', batchId)),
    readAllFeeRows(() => admin.from('cartons').select('*').eq('batch_id', batchId)),
    loadBatchWaybills(admin, batchId),
  ]);
  const nested = await readBatchRowsByIds(admin, 'cartons', '*', 'pallet_id', p.data.map(x => x.id));
  const cartons = [...new Map([...c.data, ...nested].map(x => [x.id, x])).values()];
  // Include parent pallets for cartons whose explicit batch is stale.
  const missing = [...new Set(cartons.map(x => x.pallet_id).filter(Boolean))].filter(id => !p.data.some(x => x.id === id));
  const other = await readBatchRowsByIds(admin, 'pallets', '*', 'id', missing);
  const records: any[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await admin.from('batch_container_split_records').select('*').eq('batch_id', batchId)
      .order('container_type').order('container_id').range(offset, offset + 499);
    if (r.error) throw new Error(r.error.message);
    records.push(...r.data);
    if (r.data.length < 500) break;
  }
  return projectBatchPacking(batchId, [...p.data, ...other], cartons, w, records);
}
