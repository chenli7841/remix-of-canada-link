BEGIN;
-- Check/confirm assignments before Google calls; save rechecks the returned snapshot.
DO $migration$
DECLARE definition text;
BEGIN
 definition:=pg_get_functiondef('public.admin_assign_delivery_trip_confirmed(uuid,uuid,uuid,uuid,uuid[],jsonb,jsonb)'::regprocedure);
 IF position('requiresPlanning' in definition)=0 THEN
  IF position('INSERT INTO public.driver_trips' in definition)=0 THEN RAISE EXCEPTION 'Unexpected assignment function'; END IF;
  definition:=replace(definition,'INSERT INTO public.driver_trips', 'IF _route IS NULL THEN RETURN jsonb_build_object(''requiresPlanning'',true,''requiresConfirmation'',false,''confirmation'',snapshot); END IF; INSERT INTO public.driver_trips');
  EXECUTE definition;
 END IF;
END $migration$;
CREATE OR REPLACE FUNCTION public.save_replanned_driver_route(_actor uuid,_trip uuid,_revision integer,_ids uuid[],_route jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t public.driver_trips; actual uuid[]; route_ids uuid[];
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('driver_load_unit',0));
 SELECT * INTO t FROM public.driver_trips WHERE id=_trip FOR UPDATE;
 IF t.id IS NULL THEN RAISE EXCEPTION '派送趟不存在'; END IF;
 IF t.driver_id<>_actor AND NOT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=_actor AND role IN ('owner','manager','warehouse_cn','warehouse_ca')) THEN RAISE EXCEPTION '无权重新规划此趟'; END IF;
 IF t.revision<>_revision THEN RAISE EXCEPTION '包裹分配已变化，请刷新后重新规划'; END IF;
 PERFORM q.id FROM public.delivery_queue q JOIN public.driver_trip_items i ON i.queue_id=q.id WHERE i.trip_id=coalesce(t.loading_trip_id,t.id) AND (t.loading_trip_id IS NULL OR q.id=ANY(t.delivery_unit_ids)) ORDER BY q.id FOR UPDATE OF q;
 SELECT array_agg(q.id ORDER BY q.id) INTO actual FROM public.delivery_queue q JOIN public.driver_trip_items i ON i.queue_id=q.id
 WHERE i.trip_id=coalesce(t.loading_trip_id,t.id) AND (t.loading_trip_id IS NULL OR q.id=ANY(t.delivery_unit_ids)) AND q.status='pending';
 IF coalesce(cardinality(actual),0)=0 OR actual IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(_ids) x) THEN RAISE EXCEPTION '待派送包裹已变化，请刷新后重新规划'; END IF;
 SELECT array_agg(id::uuid ORDER BY id::uuid) INTO route_ids FROM jsonb_array_elements(_route->'plans') p CROSS JOIN LATERAL jsonb_array_elements(p->'stops') s CROSS JOIN LATERAL jsonb_array_elements(s->'customers') c CROSS JOIN LATERAL jsonb_array_elements_text(c->'ids') id;
 IF route_ids IS DISTINCT FROM actual THEN RAISE EXCEPTION '线路包裹不完整'; END IF;
 UPDATE public.driver_trips SET route=_route,revision=revision+1,route_revision=revision+1,generated_at=now() WHERE id=_trip;
 INSERT INTO public.admin_action_logs(entity_type,entity_id,action,operator_id,before,after,note)
 VALUES('driver_trip',_trip::text,'Google重新规划派送线路',_actor,jsonb_build_object('route',t.route),jsonb_build_object('route',_route),'只重排待派送站点；不改包裹归属、不扣款、不派送');
 RETURN _trip;
END $$;
REVOKE ALL ON FUNCTION public.save_replanned_driver_route(uuid,uuid,integer,uuid[],jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_replanned_driver_route(uuid,uuid,integer,uuid[],jsonb) TO service_role;
COMMIT;
