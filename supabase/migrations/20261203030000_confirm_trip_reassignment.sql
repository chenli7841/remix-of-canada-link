BEGIN;
CREATE OR REPLACE FUNCTION public.admin_assign_delivery_trip_confirmed(
 _actor uuid,_id uuid,_driver uuid,_origin uuid,_ids uuid[],_route jsonb,_confirmation jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t public.driver_trips; item record; n integer; driver_name_value text;
 snapshot jsonb; conflicts jsonb; moved integer:=0;
BEGIN
 IF NOT coalesce((public.has_role(_actor,'owner') OR public.has_role(_actor,'manager') OR public.has_role(_actor,'warehouse_cn') OR public.has_role(_actor,'warehouse_ca')),false) THEN
  RAISE EXCEPTION '没有分配司机派送趟的权限';
 END IF;
 -- Same serialization order as scanning, followed by trip locks and queue locks.
 PERFORM pg_advisory_xact_lock(hashtextextended('driver_load_unit',0));
 PERFORM pg_advisory_xact_lock(hashtextextended(_id::text,0));
 SELECT * INTO t FROM public.driver_trips WHERE id=_id;
 IF t.id IS NOT NULL THEN
  IF t.created_by IS DISTINCT FROM _actor OR t.driver_id<>_driver OR t.origin_id IS DISTINCT FROM _origin THEN RAISE EXCEPTION '该生成请求已使用'; END IF;
  RETURN jsonb_build_object('id',_id,'requiresConfirmation',false);
 END IF;
 IF NOT coalesce(public.has_role(_driver,'driver'),false) THEN RAISE EXCEPTION '所选人员没有司机权限'; END IF;
 SELECT full_name INTO driver_name_value FROM public.profiles WHERE id=_driver;
 IF NOT FOUND THEN RAISE EXCEPTION '司机不存在'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.app_settings WHERE key='driver-origin:'||_origin::text AND value->>'active'='true' AND length(trim(value->>'address'))>0) THEN RAISE EXCEPTION '起始点未启用'; END IF;
 n:=(SELECT count(DISTINCT x) FROM unnest(_ids) x);
 IF n<1 OR n>10000 THEN RAISE EXCEPTION '请选择派送单位'; END IF;
 PERFORM id FROM public.driver_trips WHERE id IN (SELECT trip_id FROM public.driver_trip_items WHERE queue_id=ANY(_ids)) OR loading_trip_id IN (SELECT trip_id FROM public.driver_trip_items WHERE queue_id=ANY(_ids)) ORDER BY id FOR UPDATE;
 PERFORM id FROM public.delivery_queue WHERE id=ANY(_ids) ORDER BY id FOR UPDATE;
 IF (SELECT count(*) FROM public.delivery_queue WHERE id=ANY(_ids) AND status='pending' AND nullif(trim(customer_code),'') IS NOT NULL)<>n THEN RAISE EXCEPTION '部分派送单位状态已变化，请刷新'; END IF;
 SELECT jsonb_build_object('driverId',_driver,'originId',_origin,'units',jsonb_agg(jsonb_build_object('id',q.id,'tripId',i.trip_id) ORDER BY q.id)) INTO snapshot
 FROM public.delivery_queue q LEFT JOIN public.driver_trip_items i ON i.queue_id=q.id WHERE q.id=ANY(_ids);
 SELECT coalesce(jsonb_agg(jsonb_build_object('code',q.code,'tripId',i.trip_id,'driverName',s.driver_name,'createdAt',s.created_at) ORDER BY q.code),'[]'::jsonb) INTO conflicts
 FROM public.driver_trip_items i JOIN public.delivery_queue q ON q.id=i.queue_id JOIN public.driver_trips s ON s.id=i.trip_id WHERE q.id=ANY(_ids);
 IF (jsonb_array_length(conflicts)>0 AND _confirmation IS DISTINCT FROM snapshot) OR (_confirmation IS NOT NULL AND _confirmation IS DISTINCT FROM snapshot) THEN
  RETURN jsonb_build_object('requiresConfirmation',true,'confirmation',snapshot,'conflicts',conflicts);
 END IF;
 INSERT INTO public.driver_trips(id,driver_id,driver_name,source,created_by,origin_id,revision,route_revision,route,generated_at)
 VALUES(_id,_driver,coalesce(nullif(driver_name_value,''),'司机'),'admin',_actor,_origin,1,1,_route,now());
 FOR item IN SELECT * FROM public.driver_trip_items WHERE queue_id=ANY(_ids) LOOP
  UPDATE public.driver_trips SET delivery_unit_ids=array_remove(delivery_unit_ids,item.queue_id),route=public.driver_route_without_unit(route,item.queue_id),revision=revision+1
   WHERE loading_trip_id=item.trip_id AND item.queue_id=ANY(delivery_unit_ids);
  UPDATE public.driver_trips SET route=public.driver_route_without_unit(route,item.queue_id),revision=revision+1 WHERE id=item.trip_id;
  UPDATE public.driver_trip_items SET trip_id=_id,sequence=NULL,created_at=now() WHERE id=item.id;
  INSERT INTO public.admin_action_logs(entity_type,entity_id,action,operator_id,before,after,note)
  VALUES('delivery_queue',item.queue_id::text,'确认重新分配司机趟次',_actor,jsonb_build_object('trip_id',item.trip_id,'sequence',item.sequence),jsonb_build_object('trip_id',_id,'driver_id',_driver),'后台二次确认；清除原上车序号；不扣款、不确认派送');
  moved:=moved+1;
 END LOOP;
 INSERT INTO public.driver_trip_items(trip_id,queue_id,sequence)
 SELECT _id,x,NULL FROM (SELECT DISTINCT unnest(_ids) x) q WHERE NOT EXISTS(SELECT 1 FROM public.driver_trip_items i WHERE i.queue_id=q.x);
 INSERT INTO public.admin_action_logs(entity_type,entity_id,action,operator_id,note,after)
 VALUES('driver_trip',_id::text,'生成司机派送趟',_actor,'后台勾选分配，无上车序号',jsonb_build_object('driver_id',_driver,'origin_id',_origin,'units',n,'reassigned',moved));
 RETURN jsonb_build_object('id',_id,'requiresConfirmation',false,'reassigned',moved);
END $$;
REVOKE ALL ON FUNCTION public.admin_assign_delivery_trip_confirmed(uuid,uuid,uuid,uuid,uuid[],jsonb,jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_assign_delivery_trip_confirmed(uuid,uuid,uuid,uuid,uuid[],jsonb,jsonb) TO service_role;
COMMIT;
