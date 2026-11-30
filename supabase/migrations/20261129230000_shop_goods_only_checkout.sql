-- New purchases pay for goods only. Historical orders retain their original contract.
BEGIN;
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS shop_billing_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS goods_paid_cny numeric,
  ADD COLUMN IF NOT EXISTS goods_invoice_id uuid REFERENCES public.invoices(id),
  ADD COLUMN IF NOT EXISTS checkout_request_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS orders_checkout_request_unique
  ON public.orders(user_id,checkout_request_id) WHERE checkout_request_id IS NOT NULL;
ALTER TABLE public.orders ALTER COLUMN shipping_method DROP NOT NULL;
COMMENT ON COLUMN public.orders.shop_billing_version IS '2: goods invoice is separate; payment_status refers to logistics only';
COMMENT ON COLUMN public.orders.goods_paid_cny IS 'Immutable goods payment snapshot; never included in logistics invoices';

CREATE OR REPLACE FUNCTION public.sync_order_shipment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NEW.shop_billing_version=2 AND NEW.shipping_method IS NULL THEN RETURN NEW; END IF;
  IF NEW.tracking_no IS NOT NULL AND NEW.tracking_no<>'' THEN
    INSERT INTO public.shipments(order_id,tracking_no,shipping_method,status)
      VALUES(NEW.id,NEW.tracking_no,NEW.shipping_method,'created')
      ON CONFLICT(tracking_no) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.quote_shop_order(_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE
  it jsonb; p public.products; v public.product_variants; qty integer;
  price numeric; subtotal numeric := 0; discount numeric := 0; coupon jsonb;
  lines jsonb := '[]'::jsonb;
BEGIN
  IF jsonb_typeof(_payload->'items') IS DISTINCT FROM 'array'
     OR jsonb_array_length(_payload->'items') = 0 THEN
    RETURN jsonb_build_object('ok',false,'reason','购物车是空的');
  END IF;
  FOR it IN SELECT jsonb_array_elements(_payload->'items') LOOP
    SELECT * INTO p FROM public.products WHERE slug=it->>'slug' AND status='active';
    IF p.id IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','商品已下架或不存在'); END IF;
    IF COALESCE(it->>'quantity','') !~ '^[1-9][0-9]{0,5}$' THEN
      RETURN jsonb_build_object('ok',false,'reason','商品数量必须为正整数');
    END IF;
    qty := (it->>'quantity')::integer;
    v := NULL;
    IF NULLIF(it->>'variant_id','') IS NOT NULL THEN
      SELECT * INTO v FROM public.product_variants
      WHERE id=(it->>'variant_id')::uuid AND product_id=p.id AND is_active;
      IF v.id IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','商品规格已失效，请重新选择'); END IF;
    ELSIF EXISTS (SELECT 1 FROM public.product_variants WHERE product_id=p.id AND is_active) THEN
      RETURN jsonb_build_object('ok',false,'reason','请选择商品规格');
    END IF;
    price := COALESCE(v.price_cny,p.price_cny);
    IF price IS NULL OR price < 0 THEN RETURN jsonb_build_object('ok',false,'reason','商品售价未设置'); END IF;
    subtotal := subtotal + round(price*qty,2);
    lines := lines || jsonb_build_object(
      'slug',p.slug,'product_slug',p.slug,'product_id',p.id,'name',p.name,
      'sku',COALESCE(v.sku,p.sku),'cover_url',p.cover_url,
      'variant_id',v.id,'attrs_snapshot',v.attrs,'quantity',qty,
      'price_cny',price,'subtotal_cny',round(price*qty,2),
      'freight_cny',0,'customs_cny',0,'insurance_cny',0,'units',0,
      'logistics_pending',true);
  END LOOP;
  IF NULLIF(_payload->>'coupon_code','') IS NOT NULL THEN
    coupon := public.validate_coupon(_payload->>'coupon_code',subtotal);
    IF COALESCE((coupon->>'ok')::boolean,false) THEN
      discount := LEAST(subtotal,GREATEST(COALESCE((coupon->>'discount_cny')::numeric,0),0));
    END IF;
  END IF;
  RETURN jsonb_build_object('ok',true,'billing_version',2,'logistics_pending',true,
    'lines',lines,'subtotal_cny',subtotal,'discount_cny',discount,
    'freight_cny',0,'shipping_total',0,'customs_cny',0,'insurance_cny',0,
    'total_cny',subtotal-discount,'routes','[]'::jsonb,'coupon',coupon);
END $$;

CREATE OR REPLACE FUNCTION public._shop_cart_reprice(_cart_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE c public.shop_carts; q jsonb; items jsonb; l jsonb;
  sub numeric; effective numeric; discount numeric; coupon jsonb;
BEGIN
  SELECT * INTO c FROM public.shop_carts WHERE id=_cart_id FOR UPDATE;
  IF c.id IS NULL OR c.status <> 'active' THEN RETURN; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('slug',product_slug,
    'variant_id',variant_id,'quantity',quantity)),'[]'::jsonb)
  INTO items FROM public.shop_cart_items WHERE cart_id=_cart_id;
  IF jsonb_array_length(items)=0 THEN
    UPDATE public.shop_carts SET subtotal_cny=0,freight_cny=0,customs_cny=0,
      insurance_cny=0,discount_cny=0,total_cny=0,effective_subtotal_cny=0,
      effective_total_cny=0,route_code=NULL,shipping_method=NULL,needs_route=false,quoted_at=now(),quote_snapshot=NULL WHERE id=_cart_id;
    RETURN;
  END IF;
  q := public.quote_shop_order(jsonb_build_object('items',items));
  IF NOT COALESCE((q->>'ok')::boolean,false) THEN RAISE EXCEPTION '%',q->>'reason'; END IF;
  FOR l IN SELECT jsonb_array_elements(q->'lines') LOOP
    UPDATE public.shop_cart_items SET unit_price_cny=(l->>'price_cny')::numeric,
      line_subtotal_cny=(l->>'subtotal_cny')::numeric,line_freight_cny=0,
      line_customs_cny=0,line_insurance_cny=0,chargeable_kg=0,units=0,mode='personal'
    WHERE cart_id=_cart_id AND product_slug=l->>'slug'
      AND variant_id IS NOT DISTINCT FROM NULLIF(l->>'variant_id','')::uuid;
  END LOOP;
  sub := (q->>'subtotal_cny')::numeric;
  SELECT COALESCE(sum(COALESCE(override_unit_price_cny,unit_price_cny)*quantity),0)
    INTO effective FROM public.shop_cart_items WHERE cart_id=_cart_id;
  discount := 0;
  IF NULLIF(c.coupon_code,'') IS NOT NULL THEN
    coupon := public.validate_coupon(c.coupon_code,effective);
    IF COALESCE((coupon->>'ok')::boolean,false) THEN
      discount := LEAST(effective,GREATEST(COALESCE((coupon->>'discount_cny')::numeric,0),0));
    END IF;
  END IF;
  UPDATE public.shop_carts SET subtotal_cny=sub,freight_cny=0,customs_cny=0,
    insurance_cny=0,discount_cny=discount,total_cny=GREATEST(sub-discount,0),
    effective_subtotal_cny=effective,
    effective_total_cny=COALESCE(c.override_total_cny,GREATEST(effective-discount,0)),
    route_code=NULL,shipping_method=NULL,needs_route=false,quoted_at=now(),quote_snapshot=q WHERE id=_cart_id;
END $$;

CREATE OR REPLACE FUNCTION public.place_shop_order(_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  uid uuid := auth.uid(); cid uuid := NULLIF(_payload->>'cart_id','')::uuid;
  c public.shop_carts; q jsonb; items jsonb; l jsonb; ci public.shop_cart_items;
  customer text; sub numeric := 0; discount numeric := 0; total numeric;
  fx numeric := public.current_fx_cny_to_cad(); need numeric; balance numeric;
  coupon jsonb; coupon_id uuid; coupon_code text;
  oid uuid; ono text; iid uuid; ino text; price numeric; lines jsonb := '[]'::jsonb;
  request_id uuid := NULLIF(_payload->>'checkout_request_id','')::uuid;
  previous public.orders;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  -- Serialize purchases for a wallet, including purchases in separate browser tabs.
  SELECT balance_cad INTO balance FROM public.wallets WHERE user_id=uid FOR UPDATE;
  IF request_id IS NOT NULL THEN
    SELECT * INTO previous FROM public.orders WHERE user_id=uid AND checkout_request_id=request_id;
    IF previous.id IS NOT NULL THEN
      SELECT invoice_no INTO ino FROM public.invoices WHERE id=previous.goods_invoice_id;
      RETURN jsonb_build_object('ok',true,'invoice_id',previous.goods_invoice_id,'invoice_no',ino,
        'order_ids',jsonb_build_array(previous.id),'orders_count',1,'total_cny',previous.goods_paid_cny,
        'logistics_pending',true,'replayed',true);
    END IF;
  END IF;
  IF cid IS NOT NULL THEN
    SELECT * INTO c FROM public.shop_carts WHERE id=cid AND user_id=uid FOR UPDATE;
    IF c.id IS NULL OR c.status <> 'active' THEN RAISE EXCEPTION '购物车不存在或已结算'; END IF;
    PERFORM public._shop_cart_reprice(cid);
    SELECT * INTO c FROM public.shop_carts WHERE id=cid;
    SELECT jsonb_agg(jsonb_build_object('slug',product_slug,'variant_id',variant_id,'quantity',quantity))
      INTO items FROM public.shop_cart_items WHERE cart_id=cid;
    coupon_code := c.coupon_code;
  ELSE
    items := _payload->'items'; coupon_code := _payload->>'coupon_code';
  END IF;
  q := public.quote_shop_order(jsonb_build_object('items',items));
  IF NOT COALESCE((q->>'ok')::boolean,false) THEN RAISE EXCEPTION '%',q->>'reason'; END IF;
  FOR l IN SELECT jsonb_array_elements(q->'lines') LOOP
    price := (l->>'price_cny')::numeric;
    IF cid IS NOT NULL THEN
      SELECT * INTO ci FROM public.shop_cart_items WHERE cart_id=cid
        AND product_slug=l->>'slug' AND variant_id IS NOT DISTINCT FROM NULLIF(l->>'variant_id','')::uuid;
      IF ci.override_unit_price_cny IS NOT NULL THEN
        l := l || jsonb_build_object('list_price_cny',price,'price_override_reason',ci.override_reason);
        price := ci.override_unit_price_cny;
      END IF;
    END IF;
    IF price < 0 THEN RAISE EXCEPTION '商品售价不能为负数'; END IF;
    l := l || jsonb_build_object('price_cny',price,'subtotal_cny',round(price*(l->>'quantity')::int,2));
    sub := sub+(l->>'subtotal_cny')::numeric; lines := lines || l;
  END LOOP;
  IF NULLIF(coupon_code,'') IS NOT NULL THEN
    coupon := public.validate_coupon(coupon_code,sub);
    IF COALESCE((coupon->>'ok')::boolean,false) THEN
      discount := LEAST(sub,GREATEST(COALESCE((coupon->>'discount_cny')::numeric,0),0));
      SELECT id INTO coupon_id FROM public.coupons WHERE code=coupon_code;
    END IF;
  END IF;
  total := COALESCE(c.override_total_cny,sub-discount);
  IF total < 0 OR fx IS NULL OR fx <= 0 THEN RAISE EXCEPTION '商品金额或汇率无效'; END IF;
  need := round(total*fx,2);
  -- No orders, invoices or paid flags may be written before this check.
  IF COALESCE(balance,0)<need THEN
    RETURN jsonb_build_object('ok',false,'reason','insufficient','need_cad',need,'balance_cad',COALESCE(balance,0));
  END IF;
  SELECT customer_code INTO customer FROM public.profiles WHERE id=uid;
  IF customer IS NULL THEN RAISE EXCEPTION '客户资料未完成'; END IF;
  ono := public.gen_short_no('SO',customer,'XX',now());
  INSERT INTO public.orders(user_id,source,order_no,tracking_no,status,payment_status,shop_billing_version,
    goods_paid_cny,customer_code,subtotal_cny,shipping_cny,customs_cny,insurance_cny,
    total_cny,discount_cny,coupon_id,shipping_method,route_code,route_id,box_count,
    address_snapshot,note,payment_method,price_override_reason,overridden_by,checkout_request_id)
  VALUES(uid,'shop',ono,ono,'procurement','unpaid',2,total,customer,sub,0,0,0,total,
    discount,coupon_id,NULL,NULL,NULL,0,_payload->'address_snapshot',_payload->>'note',
    'wallet',c.override_reason,c.overridden_by,request_id) RETURNING id INTO oid;
  FOR l IN SELECT jsonb_array_elements(lines) LOOP
    INSERT INTO public.order_items(order_id,product_id,product_slug,sku,name_zh,image_url,
      unit_price_cny,quantity,subtotal_cny,purchase_type,paid,variant_id,attrs_snapshot,
      list_price_cny,price_override_reason)
    VALUES(oid,(l->>'product_id')::uuid,l->>'slug',l->>'sku',l->>'name',l->>'cover_url',
      (l->>'price_cny')::numeric,(l->>'quantity')::int,(l->>'subtotal_cny')::numeric,
      'personal',true,NULLIF(l->>'variant_id','')::uuid,l->'attrs_snapshot',
      NULLIF(l->>'list_price_cny','')::numeric,l->>'price_override_reason');
  END LOOP;
  INSERT INTO public.invoices(user_id,type,status,subtotal_cny,freight_cny,customs_cny,
    insurance_cny,total_cny,paid_cny,fx_rate,currency,paid_at,paid_cad,note)
  VALUES(uid,'shop','paid',sub,0,0,0,total,total,fx,'CNY',now(),need,'商品款（不含物流费用）: '||ono)
  RETURNING id,invoice_no INTO iid,ino;
  INSERT INTO public.invoice_items(invoice_id,order_id,description,freight_cny,customs_cny,insurance_cny,amount_cny)
    VALUES(iid,oid,'商品款 '||ono,0,0,0,total);
  UPDATE public.orders SET goods_invoice_id=iid WHERE id=oid;
  INSERT INTO public.wallet_transactions(user_id,type,amount_cny,amount_cad,fx_rate_cny_to_cad,status,channel,note)
    VALUES(uid,'spend',total,need,fx,'completed','wallet','Shop goods invoice '||ino);
  IF cid IS NOT NULL THEN UPDATE public.shop_carts SET status='ordered',updated_at=now() WHERE id=cid; END IF;
  RETURN jsonb_build_object('ok',true,'invoice_id',iid,'invoice_no',ino,'order_ids',jsonb_build_array(oid),
    'orders_count',1,'total_cny',total,'paid_cad',need,'logistics_pending',true);
END $$;

-- Keep the legacy trigger for historic contracts, but goods payment never pays freight.
DO $$ DECLARE definition text; BEGIN
  definition := pg_get_functiondef('public.recompute_order_payment_from_items()'::regprocedure);
  IF position('shop_billing_version' in definition)=0 THEN
    IF position('IF oid IS NULL THEN RETURN NULL; END IF;' in definition)=0 THEN
      RAISE EXCEPTION 'Unexpected payment trigger; inspect before migrating';
    END IF;
    definition := replace(definition,'IF oid IS NULL THEN RETURN NULL; END IF;',
      'IF oid IS NULL THEN RETURN NULL; END IF;
       IF EXISTS (SELECT 1 FROM public.orders WHERE id=oid AND shop_billing_version=2) THEN RETURN NULL; END IF;');
    EXECUTE definition;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public._shop_cart_reprice(uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.place_shop_order(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.place_shop_order(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.quote_shop_order(jsonb) TO anon,authenticated;
COMMIT;
