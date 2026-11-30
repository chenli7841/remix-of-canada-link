import { normalizeScanCode } from "@/lib/scan-normalize";
import { CameraScanButton } from "@/components/admin/CameraScanButton";
import { logActionLabel, logEntityLabel } from "@/lib/admin-log-labels";
import { useReturnReminder } from '@/components/admin/useReturnReminder';
import { createFileRoute, Link } from "@tanstack/react-router";
import {readIntakeReminder} from '@/lib/intake-reminder.functions';
import { useServerFn } from "@tanstack/react-start";
import { useState, useRef, useEffect } from "react";
import { intakeScanSearch, intakeScanCommit, markDetained, intakeScanReceiveWaybill, intakeScanReceiveOrder } from "@/lib/scan.functions";
import { Page } from "@/lib/admin-shared";
import { InventoryIntakePanel } from "@/components/admin/InventoryIntakePanel";
import { listPublicRoutes } from "@/lib/shop-public.functions";
import { ScanLine, Search, Package, AlertTriangle, Loader2, Check, StickyNote } from "lucide-react";

export const Route = createFileRoute("/admin/intake-scan")({ component: IntakeScanPage });

type Candidate = any;

function IntakeScanPage() {
  const search = useServerFn(intakeScanSearch);
  const commit = useReturnReminder(intakeScanCommit);
  const receiveWb = useReturnReminder(intakeScanReceiveWaybill);
  const receiveOrder = useReturnReminder(intakeScanReceiveOrder);
  const detain = useServerFn(markDetained);
  const readReminder = useServerFn(readIntakeReminder);
  const [reminder,setReminder]=useState<{note:string;number:string}|null>(null);
  const reminderResolve=useRef<((ok:boolean)=>void)|null>(null);
  const checkReminder=async(kind:'order'|'forwarding',id:string,number:string)=>{
    const r=await readReminder({data:{kind,id}});
    if(!r.intake_reminder)return true;
    setReminder({note:r.note||'备注为空，请联系订单负责人核实额外操作',number});
    return new Promise<boolean>(resolve=>{reminderResolve.current=resolve;});
  };
  const closeReminder=(ok:boolean)=>{setReminder(null);reminderResolve.current?.(ok);reminderResolve.current=null;};

  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [matchType, setMatchType] = useState<"exact" | "fuzzy" | "waybill" | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [picked, setPicked] = useState<Candidate | null>(null);
  const [boxCount, setBoxCount] = useState(1);
  const [weight, setWeight] = useState<string>("");
  const [routeCode, setRouteCode] = useState("");
  const [routes, setRoutes] = useState<any[]>([]);
  const loadRoutes = useServerFn(listPublicRoutes);
  useEffect(() => { loadRoutes().then(r => setRoutes(r.items ?? [])); }, []);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [log, setLog] = useState<{ time: string; code: string; action: string }[]>([]);
  const [waybillNote, setWaybillNote] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  // 候选分三种：
  //   "auto-new"      待入库、订单内没有运单（海运/箱数未知路线首次扫描）→ 默认1箱直接入库，不问
  //   "auto-existing" 已有运单，但全部还是 pending（箱数已知路线下单时就已生成运单，还没物理收货）→ 直接收件，不问
  //   "manual"        已有运单，且至少一张已经推进过状态（真正二次触碰）→ 显示卡片，人工填箱数覆盖重建
  const classifyCandidate = (cand: Candidate): "auto-new" | "auto-existing" | "manual" => {
    const cnt = cand.existing_waybill_count ?? 0;
    if (cnt === 0) return "auto-new";
    const wbs = (cand.existing_waybills ?? []) as { status?: string }[];
    const allPending = wbs.length > 0 && wbs.every((w) => w.status === "pending");
    return allPending ? "auto-existing" : "manual";
  };

  const handleCandidate = async (cand: Candidate, c: string) => {
    setBusy(true);
    try { if(!await checkReminder(cand.kind,cand.id,cand.display_no))return; }
    catch(e:any){setMsg({ok:false,text:e.message});return;} finally {setBusy(false);}
    if (cand.kind === "order" && cand.shop_billing_version === 2) {
      if (cand.route_code) { await autoReceiveOrder(cand, c); return; }
      setPicked(cand); setRouteCode(""); setBoxCount(1); return;
    }
    const kind = classifyCandidate(cand);
    if (kind === "manual") {
      setPicked(cand);
      setBoxCount(cand.existing_waybill_count || cand.box_count || 1);
      return;
    }
    setBusy(true); setMsg(null);
    try {
      const r: any = await commit({ data: { parentKind: cand.kind, parentId: cand.id, boxCount: 1 } });
      const label = kind === "auto-existing" ? `直接收件 ${r.waybills.length} 单（已有运单）` : `生成 1 单`;
      setMsg({ ok: true, text: `✓ ${label} (${r.parentNo})，面单请在量尺称重保存时打印` });
      setLog(l => [{ time: new Date().toLocaleTimeString("zh-CN", { hour12: false }), code: c, action: `入库 ${cand.display_no} → ${r.waybills.length}单` }, ...l].slice(0, 30));
      reset();
    } catch (err: any) {
      setMsg({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const onSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const c = normalizeScanCode(code);
    if (!c || busy || reminder) return;
    setBusy(true); setMsg(null); setPicked(null);
    try {
      const r: any = await search({ data: { code: c } });
      setMatchType(r.match);
      setCandidates(r.candidates ?? []);
      if (r.match === "waybill" && r.waybill) {
        // 运单号 → 直接入库（面单在量尺称重保存时打印）
        try {
          const wb=r.waybill;
          if(wb.order_id || wb.forwarding_id){
            if(!await checkReminder(wb.order_id?'order':'forwarding',wb.order_id||wb.forwarding_id,wb.waybill_no))return;
          }
          await receiveWb({ data: { waybillId: r.waybill.id } });
          const note = r.waybill.parent_buyer_note || r.waybill.parent_note;
          const noteText = note ? ` | 客户备注: ${note}` : "";
          setMsg({ ok: true, text: `✓ 运单 ${r.waybill.waybill_no} 已收件${noteText}` });
          setWaybillNote(note || null);
          setLog(l => [{ time: new Date().toLocaleTimeString("zh-CN", { hour12: false }), code: c, action: `运单收件 ${r.waybill.waybill_no}${noteText}` }, ...l].slice(0, 30));
          // keep the note visible — only clear input
          setCode(""); setCandidates([]); setPicked(null); setMatchType(null);
          setTimeout(() => inputRef.current?.focus(), 50);
        } catch (err: any) {
          setMsg({ ok: false, text: `运单收件失败: ${err.message}` });
        }
      } else if (r.match === "exact" && r.candidates.length === 1) {
        const cand = r.candidates[0];
        if (cand.kind === "order" && cand.via === "order_no" && cand.shop_billing_version !== 2) {
          await autoReceiveOrder(cand, c);
        } else {
          await handleCandidate(cand, c);
        }
      } else if (r.match === "fuzzy" && r.candidates.length === 0) {
        // 无任何匹配 — 自动登记滞留
        try {
          await detain({ data: { code: c } });
          setMsg({ ok: true, text: `× 无任何匹配 — 已自动登记滞留: ${c}` });
          setLog(l => [{ time: new Date().toLocaleTimeString("zh-CN", { hour12: false }), code: c, action: "自动滞留登记" }, ...l].slice(0, 30));
          reset();
        } catch (err: any) {
          setMsg({ ok: false, text: `自动滞留失败: ${err.message}` });
        }
      }
    } catch (err: any) {
      setMsg({ ok: false, text: err.message });
    } finally { setBusy(false); }
  };

  const autoReceiveOrder = async (cand: Candidate, c: string) => {
    try {
      if(!await checkReminder('order',cand.id,cand.display_no))return;
      const r: any = await receiveOrder({ data: { orderId: cand.id } });
      const ids = (r.waybills ?? []).map((w: any) => w.id);
      setMsg({ ok: true, text: `✓ 电商订单 ${r.parentNo} 已按 ${ids.length} 个运单全部收件` });
      setLog(l => [{ time: new Date().toLocaleTimeString("zh-CN", { hour12: false }), code: c, action: `电商订单收件 ${r.parentNo} → ${ids.length}单` }, ...l].slice(0, 30));
      reset();
    } catch (err: any) {
      setMsg({ ok: false, text: `电商订单收件失败: ${err.message}` });
    }
  };


  const doIntake = async () => {
    if (!picked) return;
    const overwrite = (picked.existing_waybill_count ?? 0) > 0;
    setBusy(true); setMsg(null);
    try {
      if(!await checkReminder(picked.kind,picked.id,picked.display_no))return;
      const r = await commit({ data: { parentKind: picked.kind, parentId: picked.id, boxCount, routeCode: routeCode || undefined, weightPerBox: weight ? Number(weight) : undefined, overwrite } });
      setMsg({ ok: true, text: `✓ 已${overwrite ? "覆盖重建为" : "生成"} ${r.waybills.length} 个运单 (${r.parentNo})，面单请在量尺称重保存时打印` });
      setLog(l => [{ time: new Date().toLocaleTimeString("zh-CN", { hour12: false }), code: normalizeScanCode(code), action: `${overwrite ? "覆盖重建" : "入库"} ${picked.display_no} → ${r.waybills.length}单` }, ...l].slice(0, 30));
      reset();
    } catch (err: any) { setMsg({ ok: false, text: err.message }); } finally { setBusy(false); }
  };

  const doDetain = async () => {
    const c = normalizeScanCode(code);
    if (!c) return;
    setBusy(true); setMsg(null);
    try {
      await detain({ data: { code: c } });
      setMsg({ ok: true, text: `✓ 已登记滞留: ${c}` });
      setLog(l => [{ time: new Date().toLocaleTimeString("zh-CN", { hour12: false }), code: c, action: "滞留登记" }, ...l].slice(0, 30));
      reset();
    } catch (err: any) { setMsg({ ok: false, text: err.message }); } finally { setBusy(false); }
  };

  const reset = () => {
    setCode(""); setCandidates([]); setPicked(null); setMatchType(null); setBoxCount(1); setWeight("");
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  return (
    <Page title="入库扫描" subtitle="运单号/电商订单号 → 直接收件; 集运订单号/国内单号 → 手动输入箱数生成运单; 无匹配 → 自动登记滞留">
      {reminder&&<div role="alertdialog" aria-modal="true" aria-labelledby="intake-reminder-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80"><div className="w-full max-w-xl space-y-4 rounded-2xl border-2 border-amber-400 bg-slate-900 p-6"><h2 id="intake-reminder-title" className="text-xl font-bold text-amber-300">入库额外操作提醒</h2><p className="font-mono">{reminder.number}</p><p className="whitespace-pre-wrap text-lg text-amber-100">{reminder.note}</p><p>请查看备注并安排额外操作后继续入库。</p><div className="flex gap-4"><button className="rounded bg-amber-500 px-4 py-2 text-black" onClick={()=>closeReminder(true)}>已查看备注，继续入库</button><button onClick={()=>closeReminder(false)}>暂不入库</button></div></div></div>}
      <div className="mx-auto max-w-4xl space-y-4">
        <form onSubmit={onSearch} className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          <label className="text-xs font-semibold text-slate-300 inline-flex items-center gap-1.5"><ScanLine className="h-4 w-4 text-brand"/>扫描单号 (运单号 / 电商订单号 / 集运订单号 / 国内单号 均可)</label>
          <div className="mt-2 flex gap-2">
            <input ref={inputRef} value={code} onChange={(e) => setCode(e.target.value)}
              placeholder="扫描或输入任意单号后按回车 — 运单号→自动收件; 订单号/国内号→手动输入箱数"
              className="flex-1 rounded-md border border-brand/40 bg-white/5 px-3 py-2.5 text-sm text-slate-100 focus:border-brand focus:outline-none"
              autoComplete="off"/>
            <button type="submit" disabled={busy} className="rounded-md bg-brand px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {busy ? <Loader2 className="h-4 w-4 animate-spin"/> : <Search className="h-4 w-4"/>}
            </button>
          </div>
          {msg && <div className={`mt-2 text-sm ${msg.ok ? "text-emerald-300" : "text-rose-300"}`}>{msg.text}</div>}
        </form>
        <CameraScanButton disabled={busy} onScan={setCode} />

        <InventoryIntakePanel beforeReceive={async(id,number)=>{setBusy(true);try{return await checkReminder('forwarding',id,number);}finally{setBusy(false);}}} />


        {waybillNote && (
          <div className="rounded-2xl border-2 border-amber-500/60 bg-amber-500/10 p-4">
            <div className="flex items-start gap-2">
              <StickyNote className="mt-0.5 h-5 w-5 flex-shrink-0 text-amber-300"/>
              <div className="flex-1">
                <div className="text-[11px] font-bold uppercase tracking-wider text-amber-300">客户备注 (上次扫描运单)</div>
                <div className="mt-1 text-sm font-semibold text-amber-100 whitespace-pre-wrap">{waybillNote}</div>
              </div>
              <button onClick={() => setWaybillNote(null)} className="text-amber-300/70 hover:text-amber-200"><AlertTriangle className="h-3 w-3 rotate-45"/></button>
            </div>
          </div>
        )}

        {matchType && (
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-200">
                {matchType === "exact" ? "✓ 找到精确匹配" : candidates.length ? `⚠ 无精确匹配，最近 ${candidates.length} 条相似单` : "× 无任何匹配"}
              </h3>
              <button onClick={doDetain} disabled={busy} className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-300 hover:bg-amber-500/20">
                <AlertTriangle className="h-3 w-3"/>登记滞留
              </button>
            </div>

            {candidates.length > 0 && (
              <div className="space-y-1.5">
                {candidates.map((c) => {
                  const noteText = c.buyer_note || c.note || null;
                  return (
                    <button key={c.id} onClick={() => handleCandidate(c, normalizeScanCode(code))} disabled={busy}
                      className={`w-full text-left rounded-md border px-3 py-2 text-xs transition disabled:opacity-50 ${picked?.id === c.id ? "border-brand bg-brand/10" : "border-white/10 bg-white/5 hover:bg-white/10"}`}>
                      <div className="flex items-center justify-between">
                        <div className="font-mono font-semibold text-slate-200">
                          {c.kind === "order" ? "订单" : "集运"} {c.display_no}
                        </div>
                        <div className="font-mono text-slate-400">{c.customer_code ?? "—"}</div>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-slate-400">
                        <span>国内单号: <span className="font-mono text-slate-300">{c.domestic_tracking_no ?? "—"}</span></span>
                        <span>箱数: {c.box_count ?? "—"}</span>
                        <span>线路: {c.route_code ?? "—"}</span>
                        <span>目的地: {c.destination_code ?? "—"}</span>
                        <span>状态: {c.status}</span>
                        {c.existing_waybill_count > 0 && (
                          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-1.5 text-emerald-300">
                            已有 {c.existing_waybill_count} 单
                          </span>
                        )}
                      </div>
                      {c.existing_waybill_count > 0 && (
                        <div className="mt-1 font-mono text-[10px] text-emerald-200/80">
                          {(c.existing_waybills ?? []).map((w: any) => w.waybill_no).join(" · ")}
                        </div>
                      )}
                      {noteText && (
                        <div className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-100">
                          <StickyNote className="mr-1 inline h-3 w-3 text-amber-300"/><span className="font-semibold">客户备注:</span> {noteText}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {picked && (() => {
              const pickedNote = picked.buyer_note || picked.note || null;
              return (
                <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
                  {picked.shop_billing_version === 2 && !picked.route_code && (
                    <label className="mb-3 block text-xs">入库运输线路
                      <select value={routeCode} onChange={e => setRouteCode(e.target.value)} className="ml-2 rounded border bg-background p-2">
                        <option value="">请选择线路</option>
                        {routes.map(r => <option key={r.id} value={r.code}>{r.code} · {r.name_zh}</option>)}
                      </select>
                      <p className="mt-1 text-slate-400">保留原电商订单号；按实际箱数生成运单，量尺后另算物流费用。</p>
                    </label>
                  )}
                  <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-emerald-300">
                    <span>已选: {picked.display_no}</span>
                    {picked.existing_waybill_count > 0 && (
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-300">
                        已入库过 {picked.existing_waybill_count} 单 · 提交将删除并按新箱数重新生成
                      </span>
                    )}
                  </div>
                  {picked.existing_waybill_count > 0 && (
                    <div className="mb-3 font-mono text-[10px] text-amber-200/80">
                      将被替换: {(picked.existing_waybills ?? []).map((w: any) => w.waybill_no).join(" · ")}
                    </div>
                  )}
                  {pickedNote && (
                    <div className="mb-3 rounded-md border-2 border-amber-500/60 bg-amber-500/10 p-2">
                      <div className="flex items-start gap-2">
                        <StickyNote className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-300"/>
                        <div>
                          <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">客户备注</div>
                          <div className="text-sm font-semibold text-amber-100 whitespace-pre-wrap">{pickedNote}</div>
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="text-[11px] text-slate-400">箱数
                      <input type="number" min={1} max={200} value={boxCount}
                        onChange={(e) => setBoxCount(Math.max(1, Number(e.target.value)))}
                        className="mt-1 block w-24 rounded-md border border-white/10 bg-white/5 px-2 py-1.5 text-sm text-slate-100"/>
                    </label>
                    <label className="text-[11px] text-slate-400">每箱重量 (kg, 可空)
                      <input value={weight} onChange={(e) => setWeight(e.target.value)} placeholder="可留空"
                        className="mt-1 block w-32 rounded-md border border-white/10 bg-white/5 px-2 py-1.5 text-sm text-slate-100"/>
                    </label>
                    <button onClick={doIntake} disabled={busy} className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500/90 disabled:opacity-50">
                      <Package className="h-4 w-4"/>
                      {picked.existing_waybill_count > 0 ? `覆盖重建 (${boxCount}单)` : `入库 (${boxCount}单)`}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        <div className="rounded-2xl border border-white/5 bg-white/[0.02] p-4">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-300">本次操作记录</span>
            <Link to="/admin/detained" className="text-brand hover:underline">查看滞留单 →</Link>
          </div>
          {log.length === 0 ? <div className="py-2 text-center text-xs text-slate-500">暂无</div> :
            <ul className="space-y-1 text-xs">
              {log.map((l, i) => (
                <li key={i} className="flex items-center gap-2 rounded-md bg-white/[0.02] px-2 py-1">
                  <Check className="h-3 w-3 text-emerald-400"/>
                  <span className="font-mono text-[10px] text-slate-500">{l.time}</span>
                  <span className="font-mono text-slate-300">{l.code}</span>
                  <span className="text-slate-400">— {logActionLabel(l.action)}</span>
                </li>
              ))}
            </ul>}
        </div>
      </div>
    </Page>
  );
}
