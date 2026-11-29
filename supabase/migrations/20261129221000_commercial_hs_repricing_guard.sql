-- A failed recalculation remains locked until explicitly retried successfully.
create table public.commercial_hs_repricing (
 customer_code text primary key,
 token uuid not null,
 batch_ids uuid[] not null,
 reconfirm_ids uuid[] not null default '{}',
 state text not null check(state in ('running','failed')),
 operator_id uuid not null,
 updated_at timestamptz not null default now()
);
alter table public.commercial_hs_repricing enable row level security;
revoke all on public.commercial_hs_repricing from anon,authenticated;
grant all on public.commercial_hs_repricing to service_role;

create function public.begin_commercial_hs_repricing(_code text,_batches uuid[],_operator uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare job public.commercial_hs_repricing%rowtype; bid uuid; ids uuid[]; confirms uuid[]; tok uuid:=gen_random_uuid();
begin
 if auth.role() is distinct from 'service_role' or not public.is_staff(_operator) then raise exception 'Forbidden'; end if;
 perform pg_advisory_xact_lock(hashtextextended('hs:'||_code,0));
 select * into job from public.commercial_hs_repricing where customer_code=_code for update;
 if job.state='running' then raise exception '该客户正在重算商业费用，请稍后再试'; end if;
 select array_agg(distinct x order by x) into ids from unnest(coalesce(_batches,'{}')||coalesce(job.batch_ids,'{}')) x;
 confirms:=coalesce(job.reconfirm_ids,'{}');
 foreach bid in array coalesce(ids,'{}') loop
   perform pg_advisory_xact_lock(hashtextextended(bid::text||':'||_code,0));
   perform 1 from public.batches where id=bid for update;
   if exists(select 1 from public.batch_settlements where batch_id=bid and customer_code=_code and billing_scope='commercial' and is_paid) then raise exception '已付款商业账单不能修改 HS Code'; end if;
   if exists(select 1 from public.batch_settlements where batch_id=bid and customer_code=_code and billing_scope='commercial' and confirmed) then confirms:=array_append(confirms,bid); end if;
   perform public.cancel_batch_invoice_scoped(bid,_code,_operator,'commercial');
 end loop;
 insert into public.commercial_hs_repricing(customer_code,token,batch_ids,reconfirm_ids,state,operator_id)
 values(_code,tok,coalesce(ids,'{}'),confirms,'running',_operator)
 on conflict(customer_code) do update set token=excluded.token,batch_ids=excluded.batch_ids,reconfirm_ids=excluded.reconfirm_ids,state='running',operator_id=_operator,updated_at=now();
 return jsonb_build_object('token',tok,'batch_ids',ids,'reconfirm_ids',confirms);
end $$;

create function public.guard_commercial_item_hs_payment() returns trigger language plpgsql security definer set search_path=public as $$
declare parent_id uuid; code text; route text;
begin
 if new.hs_code is not distinct from old.hs_code then return new; end if;
 if tg_table_name='forwarding_items' then
   parent_id:=new.forwarding_id;
   select customer_code,route_code into code,route from public.forwarding_orders where id=parent_id;
 else
   parent_id:=new.order_id;
   select customer_code,route_code into code,route from public.orders where id=parent_id;
 end if;
 if route not in ('TY','TA') then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('hs:'||code,0));
 if exists(select 1 from public.waybills w where (w.forwarding_id=parent_id or w.order_id=parent_id) and w.payment_status='paid') then raise exception '已付款商业运单不能修改 HS Code'; end if;
 if exists(select 1 from public.batch_settlements s where s.customer_code=code and s.billing_scope='commercial' and s.confirmed and exists(
   select 1 from public.waybills w left join public.cartons c on c.id=w.carton_id left join public.pallets p on p.id=coalesce(c.pallet_id,w.pallet_id)
   where (w.forwarding_id=parent_id or w.order_id=parent_id) and (s.batch_id=w.assigned_batch_id or s.batch_id=c.batch_id or s.batch_id=p.batch_id)
 )) then raise exception '请从商业账单修改 HS Code，先解除原价格确认并重算'; end if;
 return new;
end $$;
create trigger guard_forwarding_item_hs_payment before update of hs_code on public.forwarding_items for each row execute function public.guard_commercial_item_hs_payment();
create trigger guard_order_item_hs_payment before update of hs_code on public.order_items for each row execute function public.guard_commercial_item_hs_payment();
revoke all on function public.begin_commercial_hs_repricing(text,uuid[],uuid) from public,anon,authenticated;
grant execute on function public.begin_commercial_hs_repricing(text,uuid[],uuid) to service_role;

-- Confirmation/payment cannot race a multi-step HS recomputation.
do $$ declare d text; anchor text:='IF bill_scope=''commercial'' THEN PERFORM public.assert_commercial_bill_hs(bid,code); END IF;'; fn text;
begin
 foreach fn in array array['confirm_batch_invoice_v2','settle_confirmed_batch_invoice_v2'] loop
   d:=pg_get_functiondef(('public.'||fn||'(jsonb)')::regprocedure);
   if position(anchor in d)=0 then raise exception 'Unexpected billing function %',fn; end if;
   d:=replace(d,anchor,anchor||E'\n IF bill_scope=''commercial'' AND EXISTS(SELECT 1 FROM public.commercial_hs_repricing WHERE customer_code=code) THEN RAISE EXCEPTION ''商业费用重算未完成，请先完成 HS 重算再确认或付款''; END IF;');
   execute d;
 end loop;
end $$;
