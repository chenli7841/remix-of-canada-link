-- Reusable customer catalog entries, linked to commercial forwarding items.
alter table public.my_items add column if not exists name_en text;
alter table public.my_items add column if not exists hs_alias_conflicts text[] not null default '{}';
alter table public.forwarding_items add column if not exists catalog_item_id uuid references public.my_items(id) on delete set null;

create or replace function public.sync_forwarding_customer_catalog()
returns trigger language plpgsql security definer set search_path=public as $$
declare owner_id uuid; route text; item_id uuid; sku_value text; code text; h record;
begin
 select user_id,route_code into owner_id,route from forwarding_orders where id=new.forwarding_id;
 if owner_id is null then new.catalog_item_id:=null; return new; end if;
 -- TY and TA are the existing commercial sea/air routes.
 if route is null or route not in ('TY','TA') then
   if tg_op='INSERT' then new.catalog_item_id:=null; return new;
   elsif old.catalog_item_id is null then new.catalog_item_id:=null; return new; end if;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('customer-catalog:'||owner_id,0));
 sku_value:=nullif(btrim(new.extras->>'sku'),'');
 -- Never trust a caller-supplied catalog ID, even when inserted via a staff API.
 if tg_op='UPDATE' then
   select id into item_id from my_items where id=old.catalog_item_id and user_id=owner_id;
 end if;
 if item_id is null then
   select id into item_id from my_items where user_id=owner_id and
     ((sku_value is not null and lower(btrim(sku))=lower(sku_value)) or
      (sku_value is null and nullif(btrim(sku),'') is null and lower(btrim(name))=lower(btrim(new.name))
       and coalesce(lower(btrim(material)),'')=coalesce(lower(btrim(coalesce(new.material,new.extras->>'material'))),'')
       and coalesce(lower(btrim(brand)),'')=coalesce(lower(btrim(coalesce(new.brand,new.extras->>'brand'))),'')))
   order by created_at,id limit 1;
 end if;
 code:=coalesce(nullif(new.hs_code,''),nullif(new.extras->>'hscode',''),'');
 if tg_op='UPDATE' and new.hs_code is distinct from old.hs_code then code:=coalesce(new.hs_code,''); end if;
 select * into h from hs_codes where regexp_replace(hs_code,'[^0-9]','','g')=regexp_replace(code,'[^0-9]','','g') and length(regexp_replace(code,'[^0-9]','','g'))=10 and is_active limit 1;
 if item_id is null and route in ('TY','TA') then
   insert into my_items(user_id,name,hs_code,sku,declared_value_cad,inner_qty,material,origin,brand,mfn_rate,gst_rate,sima_involved)
   values(owner_id,btrim(new.name),coalesce(h.hs_code,code),sku_value,new.unit_price_cad,
     coalesce(new.inner_qty,nullif(new.extras->>'inner_qty','')::integer),
     coalesce(new.material,new.extras->>'material'),coalesce(new.origin,new.extras->>'origin','China'),
     coalesce(new.brand,new.extras->>'brand'),coalesce(h.mfn_rate,0),coalesce(h.gst_rate,0),coalesce(h.sima_involved,false)) returning id into item_id;
 elsif item_id is not null and tg_op='UPDATE' and new.hs_code is distinct from old.hs_code then
   update my_items set hs_code=coalesce(h.hs_code,code),mfn_rate=coalesce(h.mfn_rate,0),gst_rate=coalesce(h.gst_rate,0),sima_involved=coalesce(h.sima_involved,false) where id=item_id and user_id=owner_id;
 end if;
 new.catalog_item_id:=item_id;
 return new;
end $$;
revoke all on function public.sync_forwarding_customer_catalog() from public;
create trigger zzz_forwarding_customer_catalog before insert or update on public.forwarding_items
for each row execute function public.sync_forwarding_customer_catalog();

-- Append names only. Customer input must never overwrite official titles/rates.
-- Conflicting names are surfaced on the item instead of creating ambiguous matches.
create or replace function public.append_customer_item_hs_aliases()
returns trigger language plpgsql security definer set search_path=public as $$
declare target_id uuid; label text; conflicts text[]:='{}';
begin
 if tg_op='UPDATE' and new.name is not distinct from old.name and new.name_en is not distinct from old.name_en and new.hs_code is not distinct from old.hs_code then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('customer-hs-aliases',0));
 select id into target_id from hs_codes where regexp_replace(hs_code,'[^0-9]','','g')=regexp_replace(new.hs_code,'[^0-9]','','g') and length(regexp_replace(new.hs_code,'[^0-9]','','g'))=10 and is_active order by id limit 1;
 if target_id is null then new.hs_alias_conflicts:='{}'; return new; end if;
 for label in select distinct btrim(n) from unnest(array[new.name,new.name_en]) n where nullif(btrim(n),'') is not null loop
   if exists(select 1 from hs_codes h where h.id<>target_id and h.is_active and (lower(btrim(h.name_zh))=lower(label) or lower(btrim(h.name_en))=lower(label) or exists(select 1 from unnest(h.aliases) a where lower(btrim(a))=lower(label)))) then
     conflicts:=array_append(conflicts,label);
   else
     update hs_codes h set aliases=array_append(coalesce(h.aliases,'{}'),label)
     where h.id=target_id and lower(btrim(coalesce(h.name_zh,'')))<>lower(label) and lower(btrim(coalesce(h.name_en,'')))<>lower(label)
       and not exists(select 1 from unnest(h.aliases) a where lower(btrim(a))=lower(label));
   end if;
 end loop;
 new.hs_alias_conflicts:=conflicts;
 return new;
end $$;
revoke all on function public.append_customer_item_hs_aliases() from public;
create trigger my_items_hs_aliases before insert or update on public.my_items
for each row execute function public.append_customer_item_hs_aliases();
