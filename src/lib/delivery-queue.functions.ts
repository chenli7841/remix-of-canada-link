import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { groupDeliveryUnits, deliverySettlementSummary } from "@/lib/delivery-summary";
import { getFxCadPerCny } from "@/lib/orders.functions";
import { z } from 'zod';
import { normalizeCanadaAddress } from '@/lib/canada-address';

export const saveDeliveryAddress = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({
    ids: z.array(z.string().uuid()).min(1).max(10000), expectedAddress: z.record(z.string(), z.any()),
    line1: z.string().trim().min(1, '请填写详细地址').max(300), line2: z.string().trim().max(300),
    city: z.string().trim().min(1, '请选择城市').max(100), province: z.string().trim().min(1, '请选择省份').max(100),
    country: z.string().trim().min(2).max(100), postal_code: z.string().trim().min(1, '请填写邮编').max(30),
  }))
  .handler(async ({data,context})=>{
    await assertStaff(context.supabase,context.userId);
    const {supabaseAdmin: admin}=await import('@/integrations/supabase/client.server');
    const normalized=normalizeCanadaAddress(data);
    if(['CA','CANADA','加拿大'].includes(data.country.toUpperCase())&&!normalized.matched)throw new Error('请从列表选择省份和城市');
    const address={line1:data.line1,line2:data.line2,city:normalized.city,province:normalized.province,country:normalized.country,postal_code:data.postal_code};
    const {error}=await (admin as any).rpc('update_delivery_unit_address', {
      _actor:context.userId,_ids:data.ids,_expected:data.expectedAddress,_address:address,
    });
    if(error)throw new Error('地址保存失败：'+error.message);
    return {ok:true};
  });

async function assertStaff(supabase: any, userId: string) {
  const { data } = await supabase.rpc("is_staff", { _user_id: userId });
  if (!data) throw new Error("Forbidden");
}

async function logAction(admin: any, userId: string, action: string, entityId: string, after: any, note?: string) {
  try {
    await admin.from("admin_action_logs").insert({
      entity_type: "delivery_queue",
      entity_id: entityId,
      action,
      after,
      operator_id: userId,
      note: note ?? null,
    });
  } catch {
    /* ignore log failure */
  }
}

async function readDeliveryRows(admin: any, table: string, fields: string, column?: string, ids?: string[], status?: string) {
  const rows: any[] = [];
  const chunks = ids ? Array.from({length: Math.ceil(ids.length / 100)}, (_, i) => ids.slice(i*100, i*100+100)) : [null];
  for (const chunk of chunks) for (let offset = 0; ; offset += 500) {
    let q = admin.from(table).select(fields).order('id').range(offset, offset+499);
    if (chunk && column) q = q.in(column, chunk);
    if (status) q = q.eq('status', status);
    const result = await q;
    if (result.error) throw new Error('派送资料读取失败：' + result.error.message);
    rows.push(...(result.data ?? []));
    if ((result.data ?? []).length < 500) break;
  }
  return rows;
}

// ===== List delivery queue =====
export const listDeliveryQueue = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { status?: string } | undefined) => d ?? {})
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let q = supabaseAdmin
      .from("delivery_queue")
      .select("*, batches:source_batch_id(batch_no), receivings:source_receiving_id(receiving_no)")
      .order("created_at", { ascending: false })
      .limit(500);
    if (data.status) q = q.eq("status", data.status);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return { items: rows ?? [] };
  });

// ===== Prepare delivery from a receiving =====
export const prepareDelivery = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { receivingId: string }) => d)
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: recv, error: receivingError } = await supabaseAdmin
      .from("receivings")
      .select("id, batch_id, batch_ids, included_units, status")
      .eq("id", data.receivingId)
      .maybeSingle();
    if (receivingError) throw new Error('收货单读取失败：' + receivingError.message);
    if (!recv) throw new Error("收货单不存在");
    if (!recv.batch_id) throw new Error("请先匹配批次");
    if (recv.status !== 'confirmed') throw new Error('请先确认到件，再准备派送');

    const totals = {waybills:0,cartons:0,pallets:0,inserted:0,skipped:0};
    let notifiedCustomers = 0;
    const matchedIds:string[] = (recv as any).batch_ids ?? [recv.batch_id];
    const included:any[] = (recv as any).included_units ?? [];
    const {loadReceivingContents: loadSpecialContents}=await import('./receiving-bulk.server');
    const special=await loadSpecialContents(supabaseAdmin,[],included.filter(x=>x.handling_status==='pending_special'));
    const blockedWays=new Set(special.waybills.map(w=>w.id));
    const blockedCartons=new Set([...special.cartons.map(c=>c.id),...special.waybills.map(w=>w.carton_id)].filter(Boolean));
    const blockedPallets=new Set([...special.pallets.map(p=>p.id),...special.cartons.map(c=>c.pallet_id),...special.waybills.map(w=>w.pallet_id)].filter(Boolean));
    for (const batchId of [...new Set([...matchedIds,...included.map(x=>x.batch_id ?? null)])]) {

    const { loadReceivingContents } = await import('./receiving-bulk.server');
    const contents = await loadReceivingContents(supabaseAdmin, batchId && matchedIds.includes(batchId) ? [batchId] : [], included.filter(x=>x.batch_id===batchId));
    const [pallets, cartons, waybills] = await Promise.all([
      readDeliveryRows(supabaseAdmin, 'pallets', 'id,pallet_no,customer_user_id,customer_code', 'id', contents.pallets.map(p=>p.id)),
      readDeliveryRows(supabaseAdmin, 'cartons', 'id,carton_no,pallet_id,customer_user_id,customer_code', 'id', contents.cartons.map(c=>c.id)),
      readDeliveryRows(supabaseAdmin, 'waybills', 'id,waybill_no,user_id,carton_id,pallet_id', 'id', contents.waybills.map(w=>w.id)),
    ]);

    // 客户号 = customer_code 非空
    const palletsCust = (pallets ?? []).filter((p) => p.customer_code?.trim());
    const cartonsCust = (cartons ?? []).filter((c) => c.customer_code?.trim() && !palletsCust.some(p => p.id === c.pallet_id));

    // 排除：在 (有客户号箱号) 内 或 (有客户号托盘) 内 的运单
    const custCartonIds = new Set(cartonsCust.map((c) => c.id));
    const custPalletIds = new Set(palletsCust.map((p) => p.id));
    // 箱号本身在客户号托盘内的，箱内运单亦排除
    const cartonsInCustPallet = new Set(
      (cartons ?? []).filter((c) => c.pallet_id && custPalletIds.has(c.pallet_id)).map((c) => c.id),
    );

    const waybillsToAdd = (waybills ?? []).filter((w) => {
      if (w.carton_id && (custCartonIds.has(w.carton_id) || cartonsInCustPallet.has(w.carton_id))) return false;
      if (w.pallet_id && custPalletIds.has(w.pallet_id)) return false;
      return true;
    });

    // user_id -> customer_code lookup
    const userIds = Array.from(new Set(waybillsToAdd.map((w) => w.user_id).filter(Boolean)));
    let userMap = new Map<string, { customer_code?: string | null }>();
    if (userIds.length) {
      const profs = await readDeliveryRows(supabaseAdmin, 'profiles', 'id,customer_code', 'id', userIds);
      userMap = new Map((profs ?? []).map((p: any) => [p.id, { customer_code: p.customer_code }]));
    }

    type Row = {
      kind: "waybill" | "carton" | "pallet";
      ref_id: string;
      code: string;
      customer_user_id: string | null;
      customer_code: string | null;
      source_receiving_id: string;
      source_batch_id: string | null;
      added_by: string;
      status: "pending";
    };
    const rows: Row[] = [
      ...palletsCust.map((p) => ({
        kind: "pallet" as const,
        ref_id: p.id,
        code: p.pallet_no ?? "",
        customer_user_id: p.customer_user_id ?? null,
        customer_code: p.customer_code ?? null,
        source_receiving_id: recv.id,
        source_batch_id: batchId,
        added_by: context.userId,
        status: "pending" as const,
      })),
      ...cartonsCust.map((c) => ({
        kind: "carton" as const,
        ref_id: c.id,
        code: c.carton_no ?? "",
        customer_user_id: c.customer_user_id ?? null,
        customer_code: c.customer_code ?? null,
        source_receiving_id: recv.id,
        source_batch_id: batchId,
        added_by: context.userId,
        status: "pending" as const,
      })),
      ...waybillsToAdd.map((w) => ({
        kind: "waybill" as const,
        ref_id: w.id,
        code: w.waybill_no ?? "",
        customer_user_id: w.user_id ?? null,
        customer_code: (w.user_id && userMap.get(w.user_id)?.customer_code) || null,
        source_receiving_id: recv.id,
        source_batch_id: batchId,
        added_by: context.userId,
        status: "pending" as const,
      })),
    ].filter(row=>row.kind==='waybill'?!blockedWays.has(row.ref_id):row.kind==='carton'?!blockedCartons.has(row.ref_id):!blockedPallets.has(row.ref_id));

    // Keep batches independent; retrying preparation must not overwrite another queue entry.
    let inserted = 0,
      skipped = 0;
    if (rows.length) {
      const refIds = rows.map((r) => r.ref_id);
      const existing = await readDeliveryRows(supabaseAdmin, 'delivery_queue', 'id,kind,ref_id,status', 'ref_id', refIds);
      const exSet = new Set(existing.filter(e => e.status === 'pending' || e.status === 'dispatched').map((e: any) => `${e.kind}:${e.ref_id}`));
      const toInsert = rows.filter((r) => !exSet.has(`${r.kind}:${r.ref_id}`));
      skipped = rows.length - toInsert.length;
      if (toInsert.length) {
        const { error, count } = await supabaseAdmin.from("delivery_queue").upsert(toInsert, {
          onConflict: 'kind,ref_id,status', ignoreDuplicates: true, count: 'exact',
        });
        if (error) throw new Error(error.message);
        inserted = count ?? 0;
        skipped = rows.length - inserted;
      }
    }

    await logAction(supabaseAdmin, context.userId, "delivery_queue.prepare", recv.id, {
      receiving_id: recv.id,
      batch_id: batchId,
      counts: {
        waybills: waybillsToAdd.length,
        cartons: cartonsCust.length,
        pallets: palletsCust.length,
        inserted,
        skipped,
      },
    });

    const unitsByCustomer = new Map<string, number>();
    const userByCustomer = new Map<string, string>();
    for (const row of rows) {
      const customerCode = row.customer_code?.trim();
      if (!customerCode) continue;
      unitsByCustomer.set(customerCode, (unitsByCustomer.get(customerCode) ?? 0) + 1);
      if (row.customer_user_id) userByCustomer.set(customerCode, row.customer_user_id);
    }
    const missingUserCodes = [...unitsByCustomer.keys()].filter(
      (customerCode) => !userByCustomer.has(customerCode),
    );
    if (missingUserCodes.length) {
      const { data: customerProfiles, error: profileError } = await supabaseAdmin
        .from("profiles")
        .select("id,customer_code")
        .in("customer_code", missingUserCodes);
      if (profileError) throw new Error(`读取派送客户账号失败：${profileError.message}`);
      for (const profile of customerProfiles ?? []) {
        if (profile.customer_code) userByCustomer.set(profile.customer_code, profile.id);
      }
    }
    const deliveryUserIds = [...new Set(userByCustomer.values())];
    const { data: addresses, error: addressError } = deliveryUserIds.length
      ? await supabaseAdmin
          .from("addresses")
          .select("user_id,recipient,phone,line1,line2,city,province,postal_code,country")
          .in("user_id", deliveryUserIds)
          .eq("is_default", true)
      : { data: [], error: null };
    if (addressError) throw new Error(`读取客户默认派送地址失败：${addressError.message}`);
    const addressByUser = new Map(
      (addresses ?? []).map((address: any) => [
        address.user_id,
        [
          address.recipient,
          address.phone,
          address.line1,
          address.line2,
          address.city,
          address.province,
          address.postal_code,
          address.country,
        ]
          .filter(Boolean)
          .join("，"),
      ]),
    );
    const { recordWecomDailyDeliveryReady } = await import("./wecom-daily-notify.server");
    for (const [customerCode, unitCount] of unitsByCustomer) {
      if (!batchId) continue;
      const customerUserId = userByCustomer.get(customerCode);
      await recordWecomDailyDeliveryReady(supabaseAdmin, {
        receivingId: recv.id,
        batchId,
        customerCode,
        unitCount,
        address: (customerUserId && addressByUser.get(customerUserId)) || "未设置",
      });
    }

    totals.waybills += waybillsToAdd.length;
    totals.cartons += cartonsCust.length;
    totals.pallets += palletsCust.length;
    totals.inserted += inserted;
    totals.skipped += skipped;
    notifiedCustomers += unitsByCustomer.size;
    }
    return {ok:true,counts:totals,notifiedCustomers};
  });

// ===== Update item status =====
export const updateDeliveryQueueItem = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string; status: "pending" | "dispatched" | "cancelled"; notes?: string | null }) => d)
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: before, error: beforeError } = await supabaseAdmin
      .from("delivery_queue")
      .select("source_batch_id,customer_code")
      .eq("id", data.id)
      .maybeSingle();
    if (beforeError) throw new Error(beforeError.message);
    const patch: any = { status: data.status };
    if (data.notes !== undefined) patch.notes = data.notes;
    if (data.status === "dispatched") patch.dispatched_by = context.userId;
    const { error } = await supabaseAdmin.from("delivery_queue").update(patch).eq("id", data.id);
    if (error) throw new Error(error.message);
    if (data.status === "dispatched" && before?.source_batch_id && before?.customer_code) {
      const { recordWecomDailyDispatched } = await import("./wecom-daily-notify.server");
      await recordWecomDailyDispatched(
        supabaseAdmin,
        before.source_batch_id,
        before.customer_code,
      );
    }
    if (data.status !== "dispatched") await logAction(supabaseAdmin, context.userId, `delivery_queue.${data.status}`, data.id, patch);
    return { ok: true };
  });

// ===== Remove item =====
export const removeDeliveryQueueItem = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("delivery_queue").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    await logAction(supabaseAdmin, context.userId, "delivery_queue.remove", data.id, {});
    return { ok: true };
  });

// ============================================================
// Helpers to hydrate per-item weight/dims/fee
// ============================================================
async function hydrateItems(admin: any, items: any[], fx: number, includeFreight = false) {
  const waybillIds = items.filter((i) => i.kind === "waybill").map((i) => i.ref_id);
  const cartonIds = items.filter((i) => i.kind === "carton").map((i) => i.ref_id);
  const palletIds = items.filter((i) => i.kind === "pallet").map((i) => i.ref_id);

  const wRows = await readDeliveryRows(admin, 'waybills', 'id,waybill_no,weight_kg,length_cm,width_cm,height_cm,freight_cad,order_id,user_id,carton_id,pallet_id', 'id', [...new Set(waybillIds)]);
  const allCartonIds = [...new Set([...cartonIds, ...wRows.map(w=>w.carton_id).filter(Boolean)])];
  const [cRows, pRows] = await Promise.all([
    readDeliveryRows(admin, 'cartons', 'id,carton_no,weight_kg,length_cm,width_cm,height_cm,self_freight_cny,pallet_id', 'id', allCartonIds),
    readDeliveryRows(admin, 'pallets', 'id,pallet_no,weight_kg,length_cm,width_cm,height_cm,self_freight_cny', 'id', [...new Set(palletIds)]),
  ]);
  const wMap = new Map(wRows.map(r=>[r.id,r])), cMap = new Map(cRows.map(r=>[r.id,r])), pMap = new Map(pRows.map(r=>[r.id,r]));

  const freightByUnit = new Map<string, number>();
  if (includeFreight && items.length) {
    const nestedCartons = await readDeliveryRows(admin, 'cartons', 'id,pallet_id', 'pallet_id', [...new Set(palletIds)]);
    const cartonLeaves = await readDeliveryRows(admin, 'waybills', '*', 'carton_id', [...new Set([...cartonIds,...nestedCartons.map(c=>c.id)])]);
    const palletLeaves = await readDeliveryRows(admin, 'waybills', '*', 'pallet_id', [...new Set(palletIds)]);
    const leaves = [...new Map([...wRows,...cartonLeaves,...palletLeaves].map(w=>[w.id,w])).values()];
    try {
      const { effectiveFreightForWaybills } = await import('./effective-freight.server');
      const { allocations, cartons } = await effectiveFreightForWaybills(admin, leaves);
      for (const item of items) {
        const matches = leaves.filter(w=>item.kind==='waybill'?w.id===item.ref_id:item.kind==='carton'?w.carton_id===item.ref_id:(w.pallet_id??cartons.find(c=>c.id===w.carton_id)?.pallet_id)===item.ref_id);
        if(matches.length) freightByUnit.set(item.id, matches.reduce((n,w)=>n+allocations.get(w.id)!.freight_cad,0));
      }
    } catch (error) {
      // Operational dispatch stays available; never substitute old CNY or zero for missing pricing.
      console.error('Delivery freight snapshot unavailable', error);
    }
  }
  return items.map((it: any) => {
    const src =
      it.kind === "waybill" ? wMap.get(it.ref_id) : it.kind === "carton" ? cMap.get(it.ref_id) : pMap.get(it.ref_id);
    const s: any = src ?? {};
    return {
      ...it,
      carton_id: s.carton_id ?? null,
      pallet_id: s.pallet_id ?? cMap.get(s.carton_id)?.pallet_id ?? null,
      weight_kg: s.weight_kg != null ? Number(s.weight_kg) : 0,
      length_cm: s.length_cm != null ? Number(s.length_cm) : null,
      width_cm: s.width_cm != null ? Number(s.width_cm) : null,
      height_cm: s.height_cm != null ? Number(s.height_cm) : null,
      freight_cad: freightByUnit.get(it.id) ?? null,
      fee_cny: freightByUnit.has(it.id) ? freightByUnit.get(it.id)! / fx : null,
      order_id: s.order_id ?? null,
    };
  });
}

// ============================================================
// List — grouped by customer
// ============================================================
export const listDeliveryByCustomer = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { status?: string } | undefined) => d ?? {})
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    return loadDeliveryGroups(data.status || 'pending');
  });

// Server-only caller must authorize before invoking this shared read model.
export async function loadDeliveryGroups(status: string, customerCode?: string, customerCodes?: string[]) {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const fx = await getFxCadPerCny(supabaseAdmin);

    const codes = customerCode ? [customerCode] : customerCodes;
    const rows = await readDeliveryRows(supabaseAdmin, 'delivery_queue', '*', codes ? 'customer_code' : undefined, codes, status);
    const unresolvedCodes = [...new Set(rows.filter(r=>!r.customer_user_id && r.customer_code).map(r=>r.customer_code))];
    const profilesByCode = await readDeliveryRows(supabaseAdmin, 'profiles', 'id,customer_code', 'customer_code', unresolvedCodes);
    const userByCode = new Map(profilesByCode.map(p=>[p.customer_code,p.id]));
    const items = await hydrateItems(supabaseAdmin, rows.map(r=>({...r,customer_user_id:r.customer_user_id || userByCode.get(r.customer_code) || null})), fx);
    const groups = groupDeliveryUnits(items);
    const batchIds = [...new Set(items.map(it=>it.source_batch_id).filter(Boolean))];
    const [batches, settlements] = await Promise.all([
      readDeliveryRows(supabaseAdmin, 'batches', 'id,batch_no,display_name,fees_dirty_at', 'id', batchIds),
      readDeliveryRows(supabaseAdmin, 'batch_settlements', '*', 'batch_id', batchIds),
    ]);
    const extraFeeMap = new Map<string, number>();
    const settlementNoteMap = new Map<string, string>();
    for (const batchId of batchIds) for (let offset = 0; ; offset += 500) {
      const result = await (supabaseAdmin as any).from('batch_customer_notes').select('customer_code,extra_fee_cny,note')
        .eq('batch_id', batchId).order('customer_code').range(offset, offset + 499);
      if (result.error) throw new Error('额外费用读取失败，请确认已执行额外费用迁移');
      for (const row of result.data ?? []) if (row.extra_fee_cny != null) extraFeeMap.set(batchId + ':' + row.customer_code, Number(row.extra_fee_cny));
      for (const row of result.data ?? []) settlementNoteMap.set(batchId + ':' + row.customer_code, row.note || '');
      if ((result.data ?? []).length < 500) break;
    }
    const batchMap = new Map(batches.map(b=>[b.id,b]));
    const settlementMap = new Map<string, any[]>();
    for (const st of settlements) {
      const key = st.batch_id + ':' + st.customer_code;
      settlementMap.set(key, [...(settlementMap.get(key) ?? []), st]);
    }

    // Enrich with profile / default address / wallet
    const userIds = Array.from(groups.values())
      .map((g) => g.customer_user_id)
      .filter(Boolean);
    let profileMap = new Map<string, any>();
    let addrMap = new Map<string, any>();
    let walletMap = new Map<string, any>();
    if (userIds.length) {
      const [profs, addrs, wals] = await Promise.all([
        readDeliveryRows(supabaseAdmin, 'profiles', 'id,full_name,phone,reg_phone,reg_address,reg_city,reg_province,reg_country,reg_postal_code,customer_code', 'id', userIds),
        readDeliveryRows(supabaseAdmin, 'addresses', 'id,user_id,recipient,phone,line1,line2,city,province,country,postal_code,is_default', 'user_id', userIds),
        // wallets are keyed by user_id rather than id, so read them without the pagination helper.
        supabaseAdmin.from('wallets').select('user_id,balance_cad').in('user_id', userIds).then(r=>{if(r.error)throw new Error('客户余额读取失败');return r.data ?? [];}),
      ]);
      profileMap = new Map((profs ?? []).map((p: any) => [p.id, p]));
      for (const a of addrs ?? []) {
        const prev = addrMap.get(a.user_id);
        if (!prev || a.is_default) addrMap.set(a.user_id, a);
      }
      walletMap = new Map((wals ?? []).map((w: any) => [w.user_id, w]));
    }

    const feeRefs = Array.from(groups.values()).filter(g=>g.batch_id && g.customer_code).map(g=>'delivery-extra:' + g.batch_id + ':' + g.customer_code);
    const feeTransactions = await readDeliveryRows(supabaseAdmin, 'wallet_transactions', 'id,ref_no,status', 'ref_no', feeRefs);
    const paidFees = new Set(feeTransactions.filter(t=>t.status === 'completed').map(t=>t.ref_no));
    const list = Array.from(groups.values())
      .map((g) => {
        const p = g.customer_user_id ? profileMap.get(g.customer_user_id) : null;
        const raw = g.address_snapshot || {};
        const a = {...raw, line1: raw.line1 || raw.address || '', recipient: raw.recipient || raw.name,
          province: raw.province || raw.state, postal_code: raw.postal_code || raw.postal};
        const w = g.customer_user_id ? walletMap.get(g.customer_user_id) : null;
        const address = a.formatted_address || (a
          ? [a.line1, a.line2, a.city, a.province, a.country, a.postal_code].filter(Boolean).join(" ")
          : p
            ? [p.reg_address, p.reg_city, p.reg_province, p.reg_country, p.reg_postal_code].filter(Boolean).join(" ")
            : "");
        const phone = a?.phone || null;
        // Delivery extras are explicit adjustments; freight is already in the batch bill.
        const feeCny = extraFeeMap.get(g.batch_id + ':' + (g.customer_code || p?.customer_code)) ?? 0;
        return {
          ...g,
          batch_name: batchMap.get(g.batch_id)?.display_name || batchMap.get(g.batch_id)?.batch_no || '未关联批次',
          batch_no: batchMap.get(g.batch_id)?.batch_no ?? '',
          ...deliverySettlementSummary(settlementMap.get(g.batch_id + ':' + (g.customer_code || p?.customer_code)), batchMap.get(g.batch_id)),
          extra_fee_paid: paidFees.has('delivery-extra:' + g.batch_id + ':' + (g.customer_code || p?.customer_code)),
          explicit_extra_fee_cny: extraFeeMap.get(g.batch_id + ':' + (g.customer_code || p?.customer_code)) ?? 0,
          fee_cny: feeCny,
          settlement_note: settlementNoteMap.get(g.batch_id + ':' + (g.customer_code || p?.customer_code)) || '',
          fee_cad: +(feeCny * fx).toFixed(2),
          customer_code: g.customer_code || p?.customer_code || null,
          full_name: a?.recipient || p?.full_name || null,
          phone,
          address,
          editable_address: {
            ids:g.ids, expectedAddress:g.address_versions,
            line1:a ? a.line1 || '' : p?.reg_address || '', line2:a?.line2 || '',
            city:(a ? a.city : p?.reg_city) || '', province:(a ? a.province : p?.reg_province) || '',
            country:(a ? a.country : p?.reg_country) || 'CA', postal_code:(a ? a.postal_code : p?.reg_postal_code) || '',
          },
          city: (a ? a.city : p?.reg_city) || null,
          province: (a ? a.province : p?.reg_province) || null,
          country: (a ? a.country : p?.reg_country) || null,
          wallet_balance_cad: w ? Number(w.balance_cad) : null,
        };
      })
      .sort((x, y) => (y.earliest_at || "").localeCompare(x.earliest_at || ""));

    return { groups: list, fx };
}

// ============================================================
// Customer detail — items + profile + wallet
// ============================================================
export const getCustomerDelivery = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { customerUserId?: string | null; customerCode?: string | null; batchId?: string }) => d)
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const fx = await getFxCadPerCny(supabaseAdmin);

    let q = supabaseAdmin
      .from("delivery_queue")
      .select("*, batches:source_batch_id(batch_no), receivings:source_receiving_id(receiving_no)")
      .order("created_at", { ascending: false })
      .limit(1000);
    if (data.customerUserId) q = q.eq("customer_user_id", data.customerUserId);
    else if (data.customerCode) q = q.eq("customer_code", data.customerCode);
    else throw new Error("缺少客户标识");
    if (data.batchId) q = data.batchId === 'unassigned' ? q.is('source_batch_id', null) : q.eq('source_batch_id', data.batchId);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);

    const items = await hydrateItems(supabaseAdmin, rows ?? [], fx, true);

    let profile: any = null;
    let address: any = null;
    let wallet: any = null;
    if (data.customerUserId) {
      const [{ data: p }, { data: addrs }, { data: w }] = await Promise.all([
        supabaseAdmin
          .from("profiles")
          .select(
            "id, full_name, email, phone, customer_code, reg_phone, reg_address, reg_city, reg_province, reg_country, reg_postal_code",
          )
          .eq("id", data.customerUserId)
          .maybeSingle(),
        supabaseAdmin
          .from("addresses")
          .select("*")
          .eq("user_id", data.customerUserId)
          .order("is_default", { ascending: false }),
        supabaseAdmin.from("wallets").select("*").eq("user_id", data.customerUserId).maybeSingle(),
      ]);
      profile = p ?? null;
      address = items[0]?.address_snapshot ?? null;
      wallet = w ?? null;
    }

    // fetch recent operation logs for these items
    const ids = items.map((i) => i.id);
    const idsList = [...ids, data.customerUserId].filter(Boolean);
    let logs: any[] = [];
    if (idsList.length) {
      const { data: lg } = await supabaseAdmin
        .from("admin_action_logs")
        .select("id, action, entity_type, entity_id, note, after, created_at, operator_id, operator_name")
        .in("entity_id", idsList)
        .order("created_at", { ascending: false })
        .limit(200);
      logs = lg ?? [];
    }

    return { items, profile, address, wallet, logs, fx };
  });

// ============================================================
// Deduct from customer wallet — with log
// ============================================================
export const deductCustomerWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { customerUserId: string; amountCad: number; note?: string; batchId: string; customerCode: string }) => d)
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    if (!data.batchId || !data.customerCode || !Number.isFinite(data.amountCad) || !(data.amountCad > 0) || Math.abs(data.amountCad * 100 - Math.round(data.amountCad * 100)) > 0.0001) throw new Error("请指定批次、客户和有效扣款金额（最多两位小数）");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const {data: profile,error: profileError} = await supabaseAdmin.from('profiles').select('customer_code').eq('id',data.customerUserId).single();
    if (profileError || profile.customer_code !== data.customerCode) throw new Error('客户号与扣款账户不一致');
    const feeRef = 'delivery-extra:' + data.batchId + ':' + data.customerCode;

    const { data: w } = await supabaseAdmin
      .from("wallets")
      .select("balance_cad")
      .eq("user_id", data.customerUserId)
      .maybeSingle();
    const current = Number(w?.balance_cad ?? 0);
    const next = current - Number(data.amountCad);

    // type "spend" is not in the trigger's credit list, so it debits
    // wallets.balance_cad directly — no manual balance write needed.
    const { error: terr } = await supabaseAdmin.from("wallet_transactions").insert({
      user_id: data.customerUserId,
      type: "spend",
      amount_cad: Number(data.amountCad),
      status: "completed",
      channel: "admin",
      ref_no: feeRef,
      note: `批次 ${data.batchId} 客户 ${data.customerCode} 额外费用：${data.note || "派送费用扣款"}`,
    } as any);
    if (terr?.code === '23505') throw new Error('该客户在此批次的额外费用已有扣款记录，请刷新查看，未重复扣款');
    if (terr) throw new Error(terr.message);

    await logAction(
      supabaseAdmin,
      context.userId,
      "delivery_queue.deduct",
      data.customerUserId,
      {
        amount_cad: data.amountCad,
        balance_before: current,
        balance_after: next,
      },
      data.note ?? undefined,
    );

    return { ok: true, balance_cad: next };
  });

// ============================================================
// Bulk status change for a customer (all pending -> dispatched/cancelled)
// ============================================================
export const bulkUpdateCustomerDelivery = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      customerUserId?: string | null;
      customerCode?: string | null;
      status: "dispatched" | "cancelled" | "pending";
      ids?: string[];
      batchId?: string | null;
    }) => d,
  )
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const patch: any = { status: data.status };
    if (data.status === "dispatched") patch.dispatched_by = context.userId;

    let notificationTargets: Array<{ source_batch_id: string | null; customer_code: string | null }> = [];
    if (data.status === "dispatched") {
      let targetQuery = supabaseAdmin
        .from("delivery_queue")
        .select("source_batch_id,customer_code")
        .eq("status", "pending");
      if (data.ids?.length) targetQuery = targetQuery.in("id", data.ids);
      else if (data.customerUserId) targetQuery = targetQuery.eq("customer_user_id", data.customerUserId);
      else if (data.customerCode) targetQuery = targetQuery.eq("customer_code", data.customerCode);
      else throw new Error("缺少目标");
      if (data.batchId !== undefined) {
        targetQuery = data.batchId
          ? targetQuery.eq("source_batch_id", data.batchId)
          : targetQuery.is("source_batch_id", null);
      }
      const { data: targets, error: targetError } = await targetQuery;
      if (targetError) throw new Error(targetError.message);
      notificationTargets = targets ?? [];
    }

    let q = supabaseAdmin.from("delivery_queue").update(patch);
    if (data.ids && data.ids.length) q = q.in("id", data.ids);
    else {
      q = q.eq("status", "pending");
      if (data.customerUserId) q = q.eq("customer_user_id", data.customerUserId);
      else if (data.customerCode) q = q.eq("customer_code", data.customerCode);
      else throw new Error("缺少目标");
    }
    if (data.batchId !== undefined) q = data.batchId ? q.eq('source_batch_id', data.batchId) : q.is('source_batch_id', null);
    const { error } = await q;
    if (error) throw new Error(error.message);

    if (data.status === "dispatched") {
      const uniqueTargets = new Map<string, { batchId: string; customerCode: string }>();
      for (const target of notificationTargets) {
        const batchId = target.source_batch_id;
        const customerCode = target.customer_code?.trim();
        if (batchId && customerCode) {
          uniqueTargets.set(`${batchId}:${customerCode}`, { batchId, customerCode });
        }
      }
      if (uniqueTargets.size) {
        const { recordWecomDailyDispatched } = await import("./wecom-daily-notify.server");
        for (const target of uniqueTargets.values()) {
          await recordWecomDailyDispatched(supabaseAdmin, target.batchId, target.customerCode);
        }
      }
    }

    if (data.status !== "dispatched") await logAction(
      supabaseAdmin,
      context.userId,
      `delivery_queue.bulk_${data.status}`,
      data.customerUserId || data.customerCode || "batch",
      { ...data },
    );
    return { ok: true };
  });

// ============================================================
// Add tracking event / note for delivery
// ============================================================
export const addDeliveryTrackingEvent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { queueItemId: string; statusZh: string; locationZh?: string }) => d)
  .handler(async ({ data, context }) => {
    await assertStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: item } = await supabaseAdmin
      .from("delivery_queue")
      .select("*")
      .eq("id", data.queueItemId)
      .maybeSingle();
    if (!item) throw new Error("记录不存在");

    // Resolve the actual waybills, including forwarding orders and nested cartons.
    const { error: trackingError } = await (supabaseAdmin as any).rpc("add_delivery_unit_tracking", {
      _queue_id: item.id,
      _zh: data.statusZh,
      _location: data.locationZh ?? null,
    });
    if (trackingError) throw new Error(`物流轨迹保存失败：${trackingError.message}`);

    await logAction(
      supabaseAdmin,
      context.userId,
      "delivery_queue.tracking",
      data.queueItemId,
      { status_zh: data.statusZh, location_zh: data.locationZh ?? null },
      data.statusZh,
    );

    return { ok: true };
  });
