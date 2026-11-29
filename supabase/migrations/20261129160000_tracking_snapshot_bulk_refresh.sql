-- Tracking summaries store only the primary waybill. Do not build all sibling
-- timelines for every event in a bulk receiving transaction.
create or replace function public.refresh_order_tracking(_kind text,_id uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare p jsonb; primary_id uuid; w record; ev jsonb; creation jsonb;
begin
 if _id is null then return; end if;
 if _kind='order' then
  select to_jsonb(o) into p from orders o where id=_id for update;
 elsif _kind='forwarding' then
  select to_jsonb(f) into p from forwarding_orders f where id=_id for update;
 else return; end if;
 if p is null then return; end if;
 select primary_waybill_id into primary_id from order_tracking_snapshots where kind=_kind and parent_id=_id;
 select id,waybill_no into w from waybills
 where (_kind='order' and order_id=_id) or (_kind='forwarding' and forwarding_id=_id)
 order by (id=primary_id) desc nulls last,created_at,id limit 1;
 creation:=jsonb_build_object('status_zh','订单已生成','status_en','Order created',
  'event_time',p->>'created_at','source','admin_action',
  'source_ref',coalesce(p->>'order_no',p->>'request_no'),
  'location_zh',p->>'warehouse','location_en',p->>'warehouse');
 select coalesce(jsonb_agg(e.obj order by e.event_time,e.id),'[]'::jsonb) into ev from (
  select distinct on (t.status_zh,coalesce(t.location_zh,''),date_trunc('minute',t.event_time))
   t.id,t.event_time,jsonb_build_object('id',t.id,'status_zh',t.status_zh,'status_en',t.status_en,
    'location_zh',t.location_zh,'location_en',t.location_en,'event_time',t.event_time,
    'source',t.source,'source_ref',t.source_ref) obj
  from tracking_events t join shipments s on s.id=t.shipment_id where s.tracking_no=w.waybill_no
  and t.status_zh not in ('订单已生成','订单已创建')
  and lower(coalesce(t.status_en,'')) not in ('order created','shipment created')
  order by t.status_zh,coalesce(t.location_zh,''),date_trunc('minute',t.event_time),t.event_time,t.id
 ) e;
 insert into order_tracking_snapshots(kind,parent_id,primary_waybill_id,events)
 values(_kind,_id,w.id,jsonb_build_array(creation)||ev)
 on conflict(kind,parent_id) do update set primary_waybill_id=excluded.primary_waybill_id,
  events=excluded.events,updated_at=now();
end $$;
revoke all on function public.refresh_order_tracking(text,uuid) from public,anon,authenticated;
grant execute on function public.refresh_order_tracking(text,uuid) to service_role;

-- Transition tables include the full statement, so each affected parent is
-- refreshed once. UPDATE also refreshes the old shipment's parent; DELETE too.
create or replace function public.sync_tracking_event_statement() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare shipment_ids uuid[]; p record;
begin
 if tg_op='INSERT' then select array_agg(distinct shipment_id) into shipment_ids from new_events;
 elsif tg_op='DELETE' then select array_agg(distinct shipment_id) into shipment_ids from old_events;
 else select array_agg(distinct shipment_id) into shipment_ids from (
  select shipment_id from new_events union select shipment_id from old_events
 ) ids; end if;
 for p in
  select distinct parents.kind,parents.id from waybills w
  join shipments s on s.tracking_no=w.waybill_no
  cross join lateral (values ('order',w.order_id),('forwarding',w.forwarding_id)) parents(kind,id)
  where s.id=any(shipment_ids) and parents.id is not null order by parents.kind,parents.id
 loop perform public.refresh_order_tracking(p.kind,p.id); end loop;
 return null;
end $$;
revoke all on function public.sync_tracking_event_statement() from public,anon,authenticated;
drop trigger if exists unified_tracking_event_snapshot on public.tracking_events;
drop trigger if exists tracking_event_snapshot_insert on public.tracking_events;
drop trigger if exists tracking_event_snapshot_update on public.tracking_events;
drop trigger if exists tracking_event_snapshot_delete on public.tracking_events;
create trigger tracking_event_snapshot_insert after insert on public.tracking_events
 referencing new table as new_events for each statement execute function public.sync_tracking_event_statement();
create trigger tracking_event_snapshot_update after update on public.tracking_events
 referencing old table as old_events new table as new_events for each statement execute function public.sync_tracking_event_statement();
create trigger tracking_event_snapshot_delete after delete on public.tracking_events
 referencing old table as old_events for each statement execute function public.sync_tracking_event_statement();
