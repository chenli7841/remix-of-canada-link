import { createFileRoute } from "@tanstack/react-router";
import { normalizeScanCode } from "@/lib/scan-normalize";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST,OPTIONS",
  "access-control-allow-headers": "content-type,authorization,x-eplus-wecom-token",
  "cache-control": "no-store",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", ...CORS },
});
const text = (v: unknown) => typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();

function authorized(request: Request) {
  const expected = process.env["WECOM_AI_SERVICE_TOKEN"] ?? "";
  const supplied = request.headers.get("x-eplus-wecom-token")
    || request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
  return expected.length >= 24 && supplied.length === expected.length && supplied === expected;
}

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4)), (c) => c.charCodeAt(0));
async function signUpdate(payload: Record<string, unknown>) {
  const encoded = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(process.env["WECOM_AI_SERVICE_TOKEN"] ?? ""), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded)));
  return `${encoded}.${b64url(signature)}`;
}
async function verifyUpdate(token: string) {
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(process.env["WECOM_AI_SERVICE_TOKEN"] ?? ""), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("HMAC", key, unb64url(signature), new TextEncoder().encode(encoded));
  if (!ok) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(unb64url(encoded)));
    return Number(payload.exp) > Date.now() ? payload : null;
  } catch { return null; }
}

function firstHeader(request: Request, names: string[]) {
  for (const name of names) {
    const value = request.headers.get(name)?.trim();
    if (value) return value;
  }
  return "";
}

async function resolveCustomer(admin: any, body: any, request: Request) {
  const { resolveWechatCustomer } = await import("@/lib/wechat-identity.server");
  const headerUserid = firstHeader(request, ["x-eplus-wecom-userid", "x-wecom-userid", "x-wework-userid", "x-wxwork-userid", "x-userid", "userid"]);
  const headerChatId = firstHeader(request, ["x-eplus-wecom-chatid", "x-wecom-chatid", "x-wework-chatid", "x-wxwork-chatid", "x-chatid", "chatid"]);
  return resolveWechatCustomer(admin, {
    chat_id: headerChatId || body.chat_id || body.open_chat_id,
    external_userid: headerUserid || body.external_userid,
    visitor_biz_id: body.visitor_biz_id,
    group_name: body.group_name,
  });
}

async function findOwnedPackage(admin: any, userId: string, raw: unknown) {
  const { resolveScanInput } = await import("@/lib/scan-resolve.server");
  const code = await resolveScanInput(admin, raw);
  if (!code) return null;
  if (code.length > 120 || !/^[A-Z0-9._\/-]+$/i.test(code)) return { code: "", key: "", found: false };
  const key = normalizeScanCode(code);
  const [fo, order, waybill] = await Promise.all([
    admin.from("forwarding_orders").select("*").eq("user_id", userId)
      .or(`request_no.eq.${code},tracking_no.eq.${code},domestic_tracking_no.eq.${code},intl_tracking_no.eq.${code}`).limit(1),
    admin.from("orders").select("*").eq("user_id", userId)
      .or(`order_no.eq.${code},tracking_no.eq.${code},domestic_tracking_no.eq.${code},intl_tracking_no.eq.${code}`).limit(1),
    admin.from("waybills").select("*").eq("user_id", userId)
      .or(`waybill_no.eq.${code},intl_tracking_no.eq.${code},mark_no.eq.${code}`).limit(1),
  ]);
  let parent: any = fo.data?.[0] ?? order.data?.[0] ?? null;
  let parentKind: "forwarding" | "order" | null = fo.data?.[0] ? "forwarding" : order.data?.[0] ? "order" : null;
  const directWaybill = waybill.data?.[0] ?? null;
  if (!parent && directWaybill?.forwarding_id) {
    const r = await admin.from("forwarding_orders").select("*").eq("id", directWaybill.forwarding_id).eq("user_id", userId).maybeSingle();
    parent = r.data; parentKind = r.data ? "forwarding" : null;
  }
  if (!parent && directWaybill?.order_id) {
    const r = await admin.from("orders").select("*").eq("id", directWaybill.order_id).eq("user_id", userId).maybeSingle();
    parent = r.data; parentKind = r.data ? "order" : null;
  }
  if (!parent && !directWaybill) return { code, key, found: false };
  let q = admin.from("waybills").select("id,waybill_no,status,shipping_method,weight_kg,length_cm,width_cm,height_cm,eta,intl_tracking_no,batch_no,box_no,pallet_no,assigned_batch_id,carton_id,pallet_id,payment_status,freight_cad,duty_cad,clearance_cad,insurance_cad,surcharge_cad,created_at,updated_at").eq("user_id", userId);
  if (parentKind === "forwarding") q = q.eq("forwarding_id", parent.id);
  else if (parentKind === "order") q = q.eq("order_id", parent.id);
  else q = q.eq("id", directWaybill.id);
  const { data: waybills } = await q.order("created_at");
  const batchIds = [...new Set((waybills ?? []).map((w: any) => w.assigned_batch_id).filter(Boolean))];
  const cartonIds = [...new Set((waybills ?? []).map((w: any) => w.carton_id).filter(Boolean))];
  const [batches, cartons] = await Promise.all([
    batchIds.length ? admin.from("batches").select("id,batch_no,status,shipping_method,planned_ship_date,eta_date,departed_at,arrived_at").in("id", batchIds) : { data: [] },
    cartonIds.length ? admin.from("cartons").select("id,carton_no,status,batch_id,pallet_id").in("id", cartonIds) : { data: [] },
  ]);
  const { data: trackingData } = await admin.rpc("track_by_any_no", { _input: code });
  const tracking = Array.isArray(trackingData) ? trackingData[0] ?? null : trackingData ?? null;
  return { code, key, found: true, parent_kind: parentKind, parent, waybills: waybills ?? [], batches: batches.data ?? [], cartons: cartons.data ?? [], tracking };
}

async function invoke(request: Request) {
  if (!authorized(request)) return json({ ok: false, result_code: "unauthorized" }, 401);
  let body: any;
  try { body = await request.json(); } catch { return json({ ok: false, result_code: "invalid_json" }, 400); }
  const { supabaseAdmin: admin } = await import("@/integrations/supabase/client.server");
  const action = text(body.action);
  if (action === "capabilities") return json({ ok: true, service: "eplus-wecom-customer-tools", version: "1.0.0", identity: ["chat_id", "external_userid", "visitor_biz_id"], tools: [
    { action: "get_customer_context", description: "检查当前企业微信会话绑定的 EPLUS 客户" },
    { action: "list_my_addresses", description: "查询当前客户自己的收货地址" },
    { action: "query_my_package", required: ["tracking_number"], description: "查询订单、运单、物流状态、批次、箱号和费用" },
    { action: "list_my_package_photos", required: ["tracking_number"], description: "查询包裹照片的十分钟短时链接" },
    { action: "list_my_batches", description: "查询客户批次、运单、客户批次费用及预计到货日期" },
    { action: "diagnose_my_pending_intake", required: ["tracking_number"], description: "诊断滞留、到仓扫描和未入库情况" },
    { action: "get_forwarding_options", description: "查询可用集运线路和默认地址" },
    { action: "prepare_forwarding_order", description: "校验并预览创建运单，不直接创建" },
    { action: "confirm_forwarding_order", required: ["idempotency_key"], description: "客户明确确认后创建运单" },
    { action: "prepare_forwarding_update", required: ["tracking_number", "patch"], description: "生成运单修改前后对照和确认令牌" },
    { action: "confirm_forwarding_update", required: ["confirmation_token"], description: "客户明确确认后执行运单修改" },
  ] });
  const customer = await resolveCustomer(admin, body, request);
  if (!customer.found || !customer.user_id || !customer.customer_code) {
    return json({
      ok: false,
      result_code: customer.result_code,
      message: customer.message,
      package: {
        found: false,
        result_code: customer.result_code,
        message: customer.message,
      },
    });
  }
  if (action === "get_customer_context") return json({ ok: true, result_code: "customer_resolved", customer: { customer_code: customer.customer_code, display_name: customer.customer_display_name, verified: customer.verified } });
  if (action === "list_my_addresses") {
    const { data, error } = await admin.from("addresses").select("id,recipient,phone,line1,line2,city,province,postal_code,country,destination_code,is_default").eq("user_id", customer.user_id).order("is_default", { ascending: false }).limit(10);
    return error ? json({ ok: false, result_code: "query_failed" }) : json({ ok: true, addresses: data ?? [] });
  }
  if (["query_my_package", "get_my_order"].includes(action)) {
    const result = await findOwnedPackage(admin, customer.user_id, body.tracking_number ?? body.order_number);
    if (result && !result.found && result.code) {
      const { data: detained } = await admin.from("detained_packages")
        .select("domestic_tracking_no,status,created_at,released_at,note")
        .eq("domestic_tracking_no", result.code)
        .order("created_at", { ascending: false })
        .limit(1);
      const record = detained?.[0];
      if (record) {
        return json({
          ok: true,
          result_code: "detained",
          package: {
            ...result,
            found: true,
            record_kind: "detained",
            detained_status: record.status,
            detained_at: record.created_at,
            released_at: record.released_at,
            note: record.note,
            message: record.released_at ? "该单号曾滞留，现已释放" : "该单号当前处于滞留中",
          },
        });
      }
    }
    return json({ ok: Boolean(result?.found), result_code: result?.found ? "found" : "not_found", package: result });
  }
  if (action === "list_my_batches") {
    const { data: wbs } = await admin.from("waybills").select("id,waybill_no,status,payment_status,assigned_batch_id").eq("user_id", customer.user_id).not("assigned_batch_id", "is", null);
    const ids = [...new Set((wbs ?? []).map((w: any) => w.assigned_batch_id).filter(Boolean))];
    if (!ids.length) return json({ ok: true, batches: [] });
    const [{ data: batches }, { data: fees }] = await Promise.all([
      admin.from("batches").select("id,batch_no,status,shipping_method,planned_ship_date,eta_date,departed_at,arrived_at").in("id", ids).order("planned_ship_date", { ascending: false }),
      admin.from("batch_settlements").select("batch_id,billing_scope,confirmed,is_paid,subtotal_cad,fee_breakdown,snapshot_at").eq("customer_code", customer.customer_code).in("batch_id", ids),
    ]);
    return json({ ok: true, currency: "CAD", batches: (batches ?? []).map((b: any) => ({ ...b, waybills: (wbs ?? []).filter((w: any) => w.assigned_batch_id === b.id), fees: (fees ?? []).filter((f: any) => f.batch_id === b.id) })) });
  }
  if (action === "list_my_package_photos") {
    const result: any = await findOwnedPackage(admin, customer.user_id, body.tracking_number);
    if (!result?.found) return json({ ok: false, result_code: "not_found" });
    const photos: any[] = [];
    const targets = (result.waybills ?? []).flatMap((wb: any) => [
      { kind: "waybill", id: wb.id, waybill_no: wb.waybill_no },
      wb.carton_id ? { kind: "carton", id: wb.carton_id, waybill_no: wb.waybill_no } : null,
      wb.pallet_id ? { kind: "pallet", id: wb.pallet_id, waybill_no: wb.waybill_no } : null,
    ].filter(Boolean));
    const seen = new Set<string>();
    for (const target of targets) {
      const targetKey = `${target.kind}:${target.id}`;
      if (seen.has(targetKey)) continue;
      seen.add(targetKey);
      const prefix = `cargo/${target.kind}/${target.id}`;
      const listed = await admin.storage.from("delivery-proofs").list(prefix, { limit: 50, sortBy: { column: "created_at", order: "desc" } });
      for (const file of listed.data ?? []) if (file.name.endsWith(".jpg")) {
        const signed = await admin.storage.from("delivery-proofs").createSignedUrl(`${prefix}/${file.name}`, 600);
        if (signed.data?.signedUrl) photos.push({ waybill_no: target.waybill_no, source: target.kind, name: file.name, url: signed.data.signedUrl, expires_in_seconds: 600 });
      }
    }
    return json({ ok: true, photos });
  }
  if (action === "diagnose_my_pending_intake") {
    const code = await (await import("@/lib/scan-resolve.server")).resolveScanInput(admin, body.tracking_number);
    const mine = await findOwnedPackage(admin, customer.user_id, code);
    const { data: detained } = await admin.from("detained_packages").select("domestic_tracking_no,status,created_at,released_at,note").eq("domestic_tracking_no", code).order("created_at", { ascending: false }).limit(1);
    const { data: scans } = await admin.from("receiving_scans").select("code,scanned_at").eq("code", code).order("scanned_at").limit(5);
    return json({ ok: true, result_code: mine?.found ? "customer_order_found" : detained?.length ? "detained_without_customer_order" : "not_found", order: mine, detained: detained?.[0] ?? null, scans: scans ?? [] });
  }
  if (action === "prepare_forwarding_update") {
    const result: any = await findOwnedPackage(admin, customer.user_id, body.tracking_number ?? body.order_number);
    if (!result?.found || result.parent_kind !== "forwarding") return json({ ok: false, result_code: "forwarding_not_found" });
    const current = result.parent;
    const statuses = new Set((result.waybills ?? []).map((w: any) => String(w.status)));
    if (!["pending", "procurement"].includes(String(current.status)) || current.payment_status === "paid" || [...statuses].some((s) => !["pending", "procurement"].includes(s))) {
      return json({ ok: false, result_code: "order_not_editable", message: "订单已入库、付款或进入运输阶段，请联系人工客服修改" });
    }
    const patch: Record<string, string | boolean | null> = {};
    if (body.patch?.domestic_tracking_no !== undefined) {
      const n = normalizeScanCode(body.patch.domestic_tracking_no);
      if (!n || n.length > 100) return json({ ok: false, result_code: "invalid_tracking_number" });
      patch.domestic_tracking_no = n;
    }
    if (body.patch?.note !== undefined) patch.note = text(body.patch.note).slice(0, 500) || null;
    if (body.patch?.address_id !== undefined) {
      const addressId = text(body.patch.address_id);
      const { data: address } = await admin.from("addresses").select("id").eq("id", addressId).eq("user_id", customer.user_id).maybeSingle();
      if (!address) return json({ ok: false, result_code: "address_not_found" });
      patch.address_id = addressId;
    }
    if (body.patch?.insured !== undefined) patch.insured = body.patch.insured === true;
    if (!Object.keys(patch).length) return json({ ok: false, result_code: "empty_patch" });
    if (patch.domestic_tracking_no && patch.domestic_tracking_no !== current.domestic_tracking_no) {
      const [{ data: foDup }, { data: orderDup }] = await Promise.all([
        admin.from("forwarding_orders").select("id").eq("domestic_tracking_no", patch.domestic_tracking_no).neq("id", current.id).limit(1),
        admin.from("orders").select("id").eq("domestic_tracking_no", patch.domestic_tracking_no).limit(1),
      ]);
      if (foDup?.length || orderDup?.length) return json({ ok: false, result_code: "duplicate_tracking_number" });
    }
    const before = { domestic_tracking_no: current.domestic_tracking_no ?? null, note: current.note ?? null, address_id: current.address_id ?? null, insured: Boolean(current.insured) };
    const token = await signUpdate({ uid: customer.user_id, id: current.id, before, patch, version: current.updated_at, exp: Date.now() + 10 * 60_000 });
    return json({ ok: true, result_code: "confirmation_required", order_number: current.request_no, before, after: { ...before, ...patch }, confirmation_token: token, expires_in_seconds: 600, confirmation_text: "请核对修改前后内容，确认无误后回复“确认修改”。" });
  }
  if (action === "confirm_forwarding_update") {
    const payload: any = await verifyUpdate(text(body.confirmation_token));
    if (!payload || payload.uid !== customer.user_id) return json({ ok: false, result_code: "invalid_or_expired_confirmation" });
    const { data: current } = await admin.from("forwarding_orders").select("id,request_no,status,payment_status,updated_at,domestic_tracking_no,note,address_id,insured").eq("id", payload.id).eq("user_id", customer.user_id).maybeSingle();
    if (!current || current.updated_at !== payload.version) return json({ ok: false, result_code: "order_changed", message: "订单资料已经变化，请重新检查后再确认" });
    const { data: wbs } = await admin.from("waybills").select("status").eq("forwarding_id", current.id);
    if (!["pending", "procurement"].includes(String(current.status)) || current.payment_status === "paid" || (wbs ?? []).some((w: any) => !["pending", "procurement"].includes(String(w.status)))) {
      return json({ ok: false, result_code: "order_not_editable" });
    }
    const patch = payload.patch as Record<string, string | boolean | null>;
    const { data: updated, error } = await admin.from("forwarding_orders").update(patch).eq("id", current.id).eq("user_id", customer.user_id).eq("updated_at", current.updated_at).select("id").maybeSingle();
    if (error) return json({ ok: false, result_code: "update_failed" });
    if (!updated) return json({ ok: false, result_code: "order_changed", message: "订单资料已经变化，请重新检查后再确认" });
    const { recordAdminLog } = await import("@/lib/admin-log");
    await recordAdminLog(admin, { entity_type: "forwarding", entity_id: current.id, action: "wecom_customer_update", operator_id: customer.user_id, before: payload.before, after: patch, note: "客户通过企业微信确认修改" });
    return json({ ok: true, result_code: "updated", order_number: current.request_no, changed: patch });
  }
  if (["get_forwarding_options", "prepare_forwarding_order", "confirm_forwarding_order"].includes(action)) {
    const path = action === "get_forwarding_options" ? "/api/public/ai-forwarding-options" : "/api/public/ai-create-forwarding-order";
    const payload = { ...body, action: undefined, customer_code: undefined, user_id: undefined, confirm: action === "confirm_forwarding_order" };
    const res = await fetch(new URL(path, request.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json; charset=utf-8", ...CORS } });
  }
  return json({ ok: false, result_code: "unknown_action" }, 400);
}

export const Route = createFileRoute("/api/public/wecom-customer-tools")({ server: { handlers: {
  OPTIONS: async () => new Response(null, { status: 204, headers: CORS }),
  POST: async ({ request }) => invoke(request),
} } });
