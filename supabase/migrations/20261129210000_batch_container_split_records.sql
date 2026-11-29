-- Batch handling records are deliberately independent of physical/billing membership.
create table if not exists public.batch_container_split_records (
  batch_id uuid not null references public.batches(id) on delete cascade,
  container_type text not null check (container_type in ('pallet', 'carton')),
  container_id uuid not null,
  container_no text not null,
  children jsonb not null default '[]',
  created_at timestamptz not null default now(),
  created_by uuid not null,
  primary key (batch_id, container_type, container_id)
);
alter table public.batch_container_split_records enable row level security;
revoke all on public.batch_container_split_records from anon, authenticated;
grant all on public.batch_container_split_records to service_role;

create or replace function public.set_batch_container_split_record(
  p_batch_id uuid, p_container_type text, p_container_id uuid,
  p_split boolean, p_operator_id uuid, p_operator_name text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_batch uuid; v_no text; v_children jsonb; v_before jsonb; v_after jsonb;
begin
  if not coalesce(public.has_role(p_operator_id, 'owner') or public.has_role(p_operator_id, 'manager'), false) then
    raise exception '仅总负责人或主管可调整批次拆分记录';
  end if;
  if p_container_type is null or p_container_type not in ('pallet','carton') or p_split is null then
    raise exception '无效的批次拆分操作';
  end if;
  perform 1 from public.batches where id=p_batch_id for update;
  if not found then raise exception '批次不存在'; end if;
  if p_container_type='pallet' then
    select batch_id, pallet_no into v_batch,v_no from public.pallets where id=p_container_id for update;
    select coalesce(jsonb_agg(x.item order by x.item->>'number'),'[]'::jsonb) into v_children from (
      select jsonb_build_object('type','carton','id',id,'number',carton_no) item from public.cartons where pallet_id=p_container_id
      union all
      select jsonb_build_object('type','waybill','id',id,'number',waybill_no) from public.waybills where pallet_id=p_container_id and carton_id is null
    ) x;
  else
    select case when c.pallet_id is not null then p.batch_id else c.batch_id end,c.carton_no into v_batch,v_no
      from public.cartons c left join public.pallets p on p.id=c.pallet_id
      where c.id=p_container_id for update of c;
    select coalesce(jsonb_agg(jsonb_build_object('type','waybill','id',id,'number',waybill_no) order by waybill_no),'[]'::jsonb)
      into v_children from public.waybills where carton_id=p_container_id;
  end if;
  if v_no is null or v_batch is distinct from p_batch_id then
    raise exception '箱号或托盘不属于当前批次，请刷新后重试';
  end if;
  select to_jsonb(r) into v_before from public.batch_container_split_records r
    where batch_id=p_batch_id and container_type=p_container_type and container_id=p_container_id;
  if p_split then
    if v_before is not null then return v_before; end if;
    insert into public.batch_container_split_records(batch_id,container_type,container_id,container_no,children,created_by)
      values(p_batch_id,p_container_type,p_container_id,v_no,v_children,p_operator_id)
      returning to_jsonb(batch_container_split_records) into v_after;
  else
    if v_before is null then return jsonb_build_object('restored',true); end if;
    delete from public.batch_container_split_records
      where batch_id=p_batch_id and container_type=p_container_type and container_id=p_container_id;
    v_after := jsonb_build_object('restored',true,'container_id',p_container_id);
  end if;
  insert into public.admin_action_logs(entity_type,entity_id,action,before,after,operator_id,operator_name,note)
    values('batch',p_batch_id,case when p_split then 'batch_container_split' else 'batch_container_restore' end,
      v_before,v_after,p_operator_id,p_operator_name,
      (case when p_split then '本批次拆分记录：' else '恢复本批次装载记录：' end)||v_no||'；保留箱号、托盘、内部关联及全部计费数据');
  return v_after;
end $$;
revoke all on function public.set_batch_container_split_record(uuid,text,uuid,boolean,uuid,text) from public,anon,authenticated;
grant execute on function public.set_batch_container_split_record(uuid,text,uuid,boolean,uuid,text) to service_role;
