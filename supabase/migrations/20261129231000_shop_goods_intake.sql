BEGIN;
-- A row lock makes concurrent scans/retries reuse the same children.
CREATE OR REPLACE FUNCTION public.intake_shop_order_v2(_order_id uuid,_route_code text,_box_count integer,_weight_kg numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.orders; r public.shipping_routes; ids jsonb; summary jsonb; i integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_staff(auth.uid()) THEN RAISE EXCEPTION 'Staff only'; END IF;
  IF _box_count IS NULL OR _box_count<1 OR _box_count>200 OR _weight_kg<0 THEN RAISE EXCEPTION '箱数或重量无效'; END IF;
  SELECT * INTO o FROM public.orders WHERE id=_order_id FOR UPDATE;
  IF o.id IS NULL OR o.shop_billing_version<>2 THEN RAISE EXCEPTION '不是新版电商订单'; END IF;
  IF o.status='cancelled' OR o.goods_invoice_id IS NULL THEN RAISE EXCEPTION '订单已取消或商品款未付'; END IF;
  SELECT * INTO r FROM public.shipping_routes WHERE code=_route_code AND is_active;
  IF r.id IS NULL THEN RAISE EXCEPTION '请选择有效运输线路'; END IF;
  IF o.route_id IS NOT NULL AND o.route_id<>r.id THEN RAISE EXCEPTION '已入库订单请使用线路修改功能'; END IF;
  SELECT jsonb_agg(id) INTO ids FROM public.waybills WHERE order_id=o.id;
  IF ids IS NOT NULL THEN RETURN jsonb_build_object('ok',true,'reused',true,'waybill_ids',ids); END IF;
  UPDATE public.orders SET route_id=r.id,route_code=r.code,shipping_method=r.shipping_method,
    destination_code=r.destination_code,status='received',box_count=_box_count WHERE id=o.id;
  -- This is a billing allocation; actual dimensions/weights are recorded at measurement.
  SELECT jsonb_agg(jsonb_build_object('order_item_id',id,'name',COALESCE(name_zh,name_en),
    'quantity',quantity::numeric/_box_count,'unit_price_cny',unit_price_cny,
    'subtotal_cny',subtotal_cny/_box_count,'allocation','equal'))
    INTO summary FROM public.order_items WHERE order_id=o.id;
  FOR i IN 1.._box_count LOOP
    INSERT INTO public.waybills(order_id,user_id,shipping_method,status,payment_status,weight_kg,items_summary)
      VALUES(o.id,o.user_id,r.shipping_method,'received','unpaid',_weight_kg,COALESCE(summary,'[]'::jsonb));
  END LOOP;
  INSERT INTO public.admin_action_logs(entity_type,entity_id,action,operator_id,before,after,note)
    VALUES('order',o.id::text,'shop_intake',auth.uid(),jsonb_build_object('route_code',o.route_code,'box_count',o.box_count),
      jsonb_build_object('route_code',r.code,'box_count',_box_count,'order_no',o.order_no),
      '电商入库选线路并生成运单；保留原订单号及商品款，物流未付款');
  SELECT jsonb_agg(id) INTO ids FROM public.waybills WHERE order_id=o.id;
  RETURN jsonb_build_object('ok',true,'reused',false,'waybill_ids',ids);
END $$;
REVOKE ALL ON FUNCTION public.intake_shop_order_v2(uuid,text,integer,numeric) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.intake_shop_order_v2(uuid,text,integer,numeric) TO authenticated;
COMMIT;
