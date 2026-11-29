-- Keep existing money/receipts intact; partition identity, never split a paid bill.
alter table public.batch_settlements add column if not exists billing_scope text not null default 'standard' check(billing_scope in ('standard','commercial'));
alter table public.invoices add column if not exists billing_scope text not null default 'standard' check(billing_scope in ('standard','commercial'));
alter table public.surcharges add column if not exists billing_scope text not null default 'standard' check(billing_scope in ('standard','commercial'));
do $$ begin
 if exists(select 1 from batch_settlements s where exists(select 1 from jsonb_array_elements(coalesce(s.fee_breakdown->'per_route','[]')) r where r->>'route_code' in ('TY','TA')) and exists(select 1 from jsonb_array_elements(coalesce(s.fee_breakdown->'per_route','[]')) r where coalesce(r->>'route_code','') not in ('TY','TA'))) then raise exception '发现历史混合账单，需要先核对迁移，不能覆盖已有付款'; end if;
end $$;
update public.batch_settlements s set billing_scope='commercial' where exists(select 1 from jsonb_array_elements(coalesce(s.fee_breakdown->'per_route','[]')) r where r->>'route_code' in ('TY','TA'));
update public.invoices i set billing_scope=s.billing_scope from public.batch_settlements s join public.batches b on b.id=s.batch_id join public.profiles p on p.customer_code=s.customer_code where i.type='batch' and i.user_id=p.id and i.batch_no=b.batch_no;
update public.surcharges x set billing_scope=s.billing_scope from public.batch_settlements s where x.scope='batch' and x.batch_id=s.batch_id and x.customer_code=s.customer_code;
do $$ declare c record; begin
 for c in select conname from pg_constraint where conrelid='public.batch_settlements'::regclass and contype='u' and array(select attname::text from pg_attribute where attrelid=conrelid and attnum=any(conkey) order by attname)=array['batch_id','customer_code'] loop execute format('alter table public.batch_settlements drop constraint %I',c.conname); end loop;
end $$;
create unique index if not exists batch_settlements_scope_key on public.batch_settlements(batch_id,customer_code,billing_scope);

create or replace function public.waybill_billing_scope(w public.waybills) returns text language sql stable set search_path=public as $$
 select case when coalesce(f.route_code,o.route_code) in ('TY','TA') then 'commercial' else 'standard' end
 from (select 1) seed left join public.forwarding_orders f on f.id=w.forwarding_id left join public.orders o on o.id=w.order_id;
$$;
create or replace function public.assert_commercial_bill_hs(bid uuid,code text) returns void language plpgsql security definer set search_path=public as $$
begin
 if exists (
 select 1 from public.waybills w
 left join public.cartons c on c.id=w.carton_id left join public.pallets p on p.id=coalesce(c.pallet_id,w.pallet_id)
 left join public.forwarding_orders f on f.id=w.forwarding_id
 left join public.orders o on o.id=w.order_id
 left join lateral (
   select fi.hs_code from public.forwarding_items fi where fi.forwarding_id=f.id
   union all
   select oi.hs_code from public.order_items oi where oi.order_id=o.id
 ) item on true
 where (
   (w.carton_id is null and w.pallet_id is null and w.assigned_batch_id=bid)
   or (w.carton_id is null and p.batch_id=bid)
   or (w.carton_id is not null and (c.batch_id=bid or p.batch_id=bid))
 ) and coalesce(f.customer_code,o.customer_code)=code and coalesce(f.route_code,o.route_code) in ('TY','TA')
 and not exists(select 1 from public.hs_codes h where h.is_active and regexp_replace(h.hs_code,'[^0-9]','','g')=regexp_replace(coalesce(item.hs_code,''),'[^0-9]','','g') and length(regexp_replace(h.hs_code,'[^0-9]','','g'))=10 and h.mfn_rate>=0 and h.gst_rate>=0 and h.anti_dumping_rate>=0)
 ) then raise exception '商业线路须先核对完整 HS Code 和税率，再确认价格及付款'; end if;
end $$;
revoke all on function public.assert_commercial_bill_hs(uuid,text) from public,anon,authenticated;
grant execute on function public.assert_commercial_bill_hs(uuid,text) to service_role;

CREATE OR REPLACE FUNCTION public.confirm_batch_invoice_v2(_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  bill_scope text := coalesce(_payload->>'billing_scope','standard');
  bid uuid := (_payload->>'batch_id')::uuid;
  code text := _payload->>'customer_code';
  op uuid := (_payload->>'operator_id')::uuid;
  snap jsonb := _payload->'snapshot';
  lines jsonb := _payload->'lines';
  uid uuid; bno text; inv public.invoices%ROWTYPE; st public.batch_settlements%ROWTYPE;
  dirty timestamptz;
  amount numeric; line_total numeric; f numeric; c numeric; i numeric; o numeric; n integer;
BEGIN
  IF bill_scope NOT IN ('standard','commercial') THEN RAISE EXCEPTION '无效账单类别'; END IF;
  IF NOT public.is_staff(op) OR (auth.role() IS DISTINCT FROM 'service_role' AND auth.uid() IS DISTINCT FROM op) THEN RAISE EXCEPTION 'Forbidden'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(bid::text || ':' || code, 0));
  SELECT batch_no,fees_dirty_at INTO STRICT bno,dirty FROM public.batches WHERE id=bid FOR UPDATE;
  IF dirty IS DISTINCT FROM (_payload->>'expected_dirty_at')::timestamptz THEN RAISE EXCEPTION '费用在确认期间发生变化，请刷新后重新确认'; END IF;
  IF bill_scope='commercial' THEN PERFORM public.assert_commercial_bill_hs(bid,code); END IF;
  SELECT id INTO STRICT uid FROM public.profiles WHERE customer_code=code;
  SELECT * INTO st FROM public.batch_settlements WHERE batch_id=bid AND customer_code=code AND billing_scope=bill_scope FOR UPDATE;
  IF st.is_paid THEN RAISE EXCEPTION '已付款账单不能重新确认'; END IF;
  SELECT count(*) INTO n FROM public.invoices WHERE user_id=uid AND type='batch' AND batch_no=bno AND billing_scope=bill_scope AND status IN ('unpaid','overdue','paid');
  IF n>1 THEN RAISE EXCEPTION '同一客户批次有多张有效账单，请先核对，不能自动覆盖'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE user_id=uid AND type='batch' AND batch_no=bno AND billing_scope=bill_scope AND status IN ('unpaid','overdue','paid') FOR UPDATE;
  IF inv.status='paid' THEN RAISE EXCEPTION '已有已付款账单，不能重新确认'; END IF;
  IF coalesce(inv.paid_cad,0)>0 OR EXISTS(SELECT 1 FROM public.offline_payments WHERE invoice_id=inv.id) THEN RAISE EXCEPTION '账单已有收款记录，请先核对，不能重新生成'; END IF;
  IF st.confirmed AND st.fee_breakdown->>'billing_version'='2' THEN
    IF inv.id IS NULL OR st.fee_breakdown->>'invoice_id' IS DISTINCT FROM inv.id::text OR round(inv.total_cny*inv.fx_rate,2) IS DISTINCT FROM st.subtotal_cad THEN RAISE EXCEPTION '已确认快照与账单不一致，请先取消确认'; END IF;
    RETURN jsonb_build_object('ok',true,'invoice_id',inv.id,'invoice_no',inv.invoice_no);
  END IF;
  IF jsonb_typeof(lines) IS DISTINCT FROM 'array' OR jsonb_array_length(lines)=0 THEN RAISE EXCEPTION '缺少账单明细'; END IF;
  amount := (snap->>'subtotal_cad')::numeric;
  SELECT sum((x->>'amount_cny')::numeric), sum((x->>'freight_cny')::numeric), sum((x->>'customs_cny')::numeric), sum((x->>'insurance_cny')::numeric), sum((x->>'other_cny')::numeric)
    INTO line_total,f,c,i,o FROM jsonb_array_elements(lines) x;
  IF amount IS NULL OR amount<0 OR round(line_total,2) IS DISTINCT FROM amount OR round(f+c+i+o,2) IS DISTINCT FROM amount THEN RAISE EXCEPTION '账单总额、分类金额和明细不一致'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(lines) x WHERE (x->>'amount_cny') IS NULL OR (x->>'amount_cny')::numeric IS DISTINCT FROM ((x->>'freight_cny')::numeric+(x->>'customs_cny')::numeric+(x->>'insurance_cny')::numeric+(x->>'other_cny')::numeric)) THEN RAISE EXCEPTION '账单明细缺少金额或分类不一致'; END IF;
  -- CAD amounts use fx_rate=1 in legacy *_cny columns; all readers multiply by fx_rate.
  IF inv.id IS NULL THEN
    INSERT INTO public.invoices(billing_scope,user_id,type,status,batch_no,subtotal_cny,total_cny,freight_cny,customs_cny,insurance_cny,other_cny,fx_rate,currency,due_date,created_by,note)
    VALUES(bill_scope,uid,'batch','unpaid',bno,amount,amount,f,c,i,o,1,'CAD',current_date+7,op,'批次 '||bno||' · 已确认账单 v2') RETURNING * INTO inv;
  ELSE
    UPDATE public.invoices SET subtotal_cny=amount,total_cny=amount,freight_cny=f,customs_cny=c,insurance_cny=i,other_cny=o,fx_rate=1,currency='CAD',note='批次 '||bno||' · 已确认账单 v2' WHERE id=inv.id RETURNING * INTO inv;
    DELETE FROM public.invoice_items WHERE invoice_id=inv.id;
  END IF;
  INSERT INTO public.invoice_items(invoice_id,description,amount_cny,freight_cny,customs_cny,insurance_cny,other_cny,meta)
  SELECT inv.id,x->>'description',(x->>'amount_cny')::numeric,(x->>'freight_cny')::numeric,(x->>'customs_cny')::numeric,(x->>'insurance_cny')::numeric,(x->>'other_cny')::numeric,x->'meta' FROM jsonb_array_elements(lines) x;
  INSERT INTO public.batch_settlements(batch_id,customer_code,billing_scope,confirmed,confirmed_by,confirmed_at,subtotal_cad,waybill_count,carton_count,pallet_count,route_codes,is_paid,fee_breakdown,snapshot_at,calc_version)
  VALUES(bid,code,bill_scope,true,op,now(),amount,(snap->>'waybill_count')::integer,(snap->>'carton_count')::integer,(snap->>'pallet_count')::integer,snap->>'route_codes',false,
    (snap->'fee_breakdown')||jsonb_build_object('invoice_id',inv.id,'invoice_no',inv.invoice_no,'billing_version',2),now(),2)
  ON CONFLICT(batch_id,customer_code,billing_scope) DO UPDATE SET confirmed=true,confirmed_by=op,confirmed_at=now(),subtotal_cad=excluded.subtotal_cad,waybill_count=excluded.waybill_count,carton_count=excluded.carton_count,pallet_count=excluded.pallet_count,route_codes=excluded.route_codes,fee_breakdown=excluded.fee_breakdown,snapshot_at=excluded.snapshot_at,calc_version=2;
  RETURN jsonb_build_object('ok',true,'invoice_id',inv.id,'invoice_no',inv.invoice_no);
END $$;

CREATE OR REPLACE FUNCTION public.cancel_batch_invoice_scoped(_batch_id uuid,_customer_code text,_operator_id uuid,_billing_scope text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE uid uuid; bno text;
BEGIN
  IF _billing_scope NOT IN ('standard','commercial') OR _billing_scope IS NULL THEN RAISE EXCEPTION '无效账单类别'; END IF;
  IF NOT public.is_staff(_operator_id) OR (auth.role() IS DISTINCT FROM 'service_role' AND auth.uid() IS DISTINCT FROM _operator_id) THEN RAISE EXCEPTION 'Forbidden'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(_batch_id::text||':'||_customer_code,0));
  SELECT batch_no INTO STRICT bno FROM public.batches WHERE id=_batch_id FOR UPDATE;
  SELECT id INTO STRICT uid FROM public.profiles WHERE customer_code=_customer_code;
  PERFORM 1 FROM public.invoices WHERE user_id=uid AND type='batch' AND batch_no=bno AND billing_scope=_billing_scope FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.invoices WHERE user_id=uid AND type='batch' AND batch_no=bno AND billing_scope=_billing_scope AND (status='paid' OR coalesce(paid_cad,0)>0)) THEN RAISE EXCEPTION '已有收款记录的账单不能取消确认'; END IF;
  UPDATE public.batch_settlements SET confirmed=false,confirmed_at=null,confirmed_by=null,fee_breakdown=fee_breakdown-'invoice_id'-'invoice_no'-'billing_version' WHERE batch_id=_batch_id AND customer_code=_customer_code AND billing_scope=_billing_scope;
  UPDATE public.invoices SET status='void',note=coalesce(note,'')||' · 取消确认' WHERE user_id=uid AND type='batch' AND batch_no=bno AND billing_scope=_billing_scope AND status IN ('unpaid','overdue');
END $$;

CREATE OR REPLACE FUNCTION public.settle_confirmed_batch_invoice_v2(_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  bill_scope text:=coalesce(_payload->>'billing_scope','standard');
  bid uuid:=(_payload->>'batch_id')::uuid; uid uuid:=(_payload->>'customer_user_id')::uuid;
  code text; bno text; inv public.invoices%ROWTYPE; st public.batch_settlements%ROWTYPE;
  amount numeric; expected numeric:=(_payload->>'expected_cad')::numeric; result jsonb; n integer;
BEGIN
  IF bill_scope NOT IN ('standard','commercial') THEN RAISE EXCEPTION '无效账单类别'; END IF;
  SELECT customer_code INTO STRICT code FROM public.profiles WHERE id=uid;
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF auth.uid() IS NULL OR (auth.uid()<>uid AND NOT public.is_staff(auth.uid())) THEN RAISE EXCEPTION 'Forbidden'; END IF;
    IF NOT public.is_staff(auth.uid()) AND (_payload->>'method' IS DISTINCT FROM 'wallet' OR NOT coalesce((_payload->>'enforce_balance')::boolean,false)) THEN RAISE EXCEPTION 'Forbidden'; END IF;
  END IF;
  IF coalesce(_payload->>'method','') NOT IN ('wallet','emt','cash') THEN RAISE EXCEPTION '不支持的收款方式'; END IF;
  IF coalesce((_payload->>'discount_cad')::numeric,0)<>0 THEN RAISE EXCEPTION '收款不能追加折扣，请取消确认后修改费用再确认'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(bid::text||':'||code,0));
  SELECT batch_no INTO STRICT bno FROM public.batches WHERE id=bid FOR UPDATE;
  SELECT * INTO st FROM public.batch_settlements WHERE batch_id=bid AND customer_code=code AND billing_scope=bill_scope FOR UPDATE;
  IF st.confirmed IS DISTINCT FROM true OR st.fee_breakdown->>'billing_version' IS DISTINCT FROM '2' THEN RAISE EXCEPTION '请先确认价格并生成统一账单'; END IF;
  SELECT count(*) INTO n FROM public.invoices WHERE user_id=uid AND type='batch' AND batch_no=bno AND billing_scope=bill_scope AND status IN ('unpaid','overdue','paid');
  IF n<>1 THEN RAISE EXCEPTION '账单不存在或存在重复账单，请先核对'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id=(st.fee_breakdown->>'invoice_id')::uuid AND user_id=uid AND type='batch' AND batch_no=bno AND billing_scope=bill_scope FOR UPDATE;
  IF inv.id IS NULL OR inv.status NOT IN ('unpaid','overdue','paid') THEN RAISE EXCEPTION '关联账单不存在或已失效'; END IF;
  IF bill_scope='commercial' THEN PERFORM public.assert_commercial_bill_hs(bid,code); END IF;
  IF inv.status='paid' THEN RETURN jsonb_build_object('ok',false,'reason','already_paid'); END IF;
  IF EXISTS(SELECT 1 FROM public.offline_payments WHERE invoice_id=inv.id) THEN RAISE EXCEPTION '账单已有线下收款记录，请先核对，不能重复结算'; END IF;
  amount:=round(inv.total_cny*inv.fx_rate,2);
  IF inv.fx_rate IS NULL OR inv.fx_rate<=0 OR amount IS NULL OR expected IS NULL OR amount IS DISTINCT FROM expected OR amount IS DISTINCT FROM st.subtotal_cad THEN RAISE EXCEPTION '账单、批次显示与扣款金额不一致，请刷新并核对'; END IF;
  IF round((SELECT sum(amount_cny) FROM public.invoice_items WHERE invoice_id=inv.id)*inv.fx_rate,2) IS DISTINCT FROM amount THEN RAISE EXCEPTION '账单明细与总额不一致，禁止收款'; END IF;
  IF amount=0 THEN RETURN jsonb_build_object('ok',false,'reason','nothing_to_pay'); END IF;
  result:=public.settle_batch_customer_txn(_payload||jsonb_build_object('customer_code',code,'discount_cad',0));
  IF (result->>'ok')::boolean AND ((result->>'paid_cad')::numeric IS DISTINCT FROM amount OR result->>'invoice_id' IS DISTINCT FROM inv.id::text) THEN RAISE EXCEPTION '实际结算金额或账单发生变化，交易已回滚'; END IF;
  IF (result->>'ok')::boolean AND _payload->>'method' IN ('emt','cash') THEN
    INSERT INTO public.offline_payments(invoice_id,method,amount_cad,reference,paid_at,note,recorded_by,attachment_url)
    VALUES(inv.id,coalesce(_payload->'receipt'->>'method',CASE WHEN _payload->>'method'='emt' THEN 'interac' ELSE 'cash' END),amount,_payload->>'ref_no',coalesce((_payload->'receipt'->>'paid_at')::timestamptz,now()),_payload->>'note',(_payload->>'operator_id')::uuid,_payload->'receipt'->>'attachment_url');
  END IF;
  RETURN result;
END $$;


-- Preserve installed wallet locking, membership and parent payment synchronization.
do $$ declare d text; begin
 d:=replace(pg_get_functiondef('public.settle_batch_customer_txn(jsonb)'::regprocedure),chr(13),'');
 if position('v_billing_scope' in d)>0 then return; end if;
 if position('v_batch_id      uuid' in d)=0 or position('WHERE user_id = v_user AND type = ''batch'' AND batch_no = v_batch_no' in d)=0 or position('ON CONFLICT (batch_id, customer_code)' in d)=0 then raise exception '结算函数已变化，请先核对'; end if;
 d:=replace(d,'v_batch_id      uuid','v_billing_scope text := coalesce(_payload->>''billing_scope'',''standard'');'||chr(10)||'  v_batch_id      uuid');
 d:=replace(d,'AND w.payment_status IS DISTINCT FROM ''paid''','AND public.waybill_billing_scope(w)=v_billing_scope AND w.payment_status IS DISTINCT FROM ''paid''');
 d:=replace(d,'WHERE user_id = v_user AND type = ''batch'' AND batch_no = v_batch_no','WHERE user_id = v_user AND type = ''batch'' AND batch_no = v_batch_no AND billing_scope=v_billing_scope');
 d:=replace(d,'batch_settlements (batch_id, customer_code, is_paid, paid_at)','batch_settlements (batch_id, customer_code, billing_scope, is_paid, paid_at)');
 d:=replace(d,'VALUES (v_batch_id, v_code, true, now())','VALUES (v_batch_id, v_code, v_billing_scope, true, now())');
 d:=replace(d,'ON CONFLICT (batch_id, customer_code)','ON CONFLICT (batch_id, customer_code,billing_scope)');
 execute d;
end $$;
-- Legacy cancellation must not touch both bills.
create or replace function public.cancel_batch_invoice_v2(_batch_id uuid,_customer_code text,_operator_id uuid) returns void language plpgsql security definer set search_path=public as $$ begin raise exception '请刷新页面后选择商业或普通账单再取消确认'; end $$;
revoke all on function public.cancel_batch_invoice_scoped(uuid,text,uuid,text) from public,anon;
grant execute on function public.cancel_batch_invoice_scoped(uuid,text,uuid,text) to authenticated,service_role;
