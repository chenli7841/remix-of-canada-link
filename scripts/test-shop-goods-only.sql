-- Run after the migration inside the SAME transaction; caller must ROLLBACK.
DO $$
DECLARE uid uuid; cid uuid; product record; q jsonb; r jsonb; replay jsonb;
  oid uuid; request uuid:=gen_random_uuid(); before_count bigint; before_balance numeric;
  after_balance numeric; expected numeric; payment text; children bigint;
BEGIN
  SELECT id INTO uid FROM public.profiles WHERE customer_code='00000';
  IF uid IS NULL THEN RAISE EXCEPTION 'Test customer 00000 missing'; END IF;
  PERFORM set_config('request.jwt.claim.sub',uid::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',uid,'role','authenticated')::text,true);
  SELECT p.id,p.slug,v.id AS variant_id INTO product FROM public.products p
    JOIN public.product_variants v ON v.product_id=p.id AND v.is_active
    WHERE p.status='active' AND COALESCE(v.price_cny,p.price_cny)>0 ORDER BY p.slug,v.id LIMIT 1;
  IF product.id IS NULL THEN RAISE EXCEPTION 'No active test product'; END IF;
  q := public.quote_shop_order(jsonb_build_object('items',jsonb_build_array(
    jsonb_build_object('slug',product.slug,'variant_id',product.variant_id,'quantity',2)),
    'route_code','INVALID','mode','business'));
  IF NOT (q->>'ok')::boolean OR (q->>'freight_cny')::numeric<>0
    OR (q->>'customs_cny')::numeric<>0 OR (q->>'insurance_cny')::numeric<>0
    OR (q->>'total_cny')::numeric<>(q->>'subtotal_cny')::numeric THEN
    RAISE EXCEPTION 'Goods-only quote failed: %',q;
  END IF;
  SELECT id INTO cid FROM public.shop_carts WHERE user_id=uid AND status='active';
  IF cid IS NULL THEN INSERT INTO public.shop_carts(user_id) VALUES(uid) RETURNING id INTO cid; END IF;
  DELETE FROM public.shop_cart_items WHERE cart_id=cid;
  UPDATE public.shop_carts SET coupon_code=NULL,override_total_cny=NULL WHERE id=cid;
  INSERT INTO public.shop_cart_items(cart_id,product_id,product_slug,variant_id,quantity,mode,override_unit_price_cny,override_reason)
    VALUES(cid,product.id,product.slug,product.variant_id,2,'business',10,'ROLLBACK TEST');
  PERFORM public._shop_cart_reprice(cid);
  IF (SELECT effective_total_cny FROM public.shop_carts WHERE id=cid) <>20
    OR (SELECT needs_route FROM public.shop_carts WHERE id=cid) THEN
    RAISE EXCEPTION 'Cart override or deferred route failed';
  END IF;
  INSERT INTO public.wallets(user_id,balance_cny,balance_cad) VALUES(uid,0,0)
    ON CONFLICT(user_id) DO UPDATE SET balance_cad=0;
  SELECT count(*) INTO before_count FROM public.orders WHERE user_id=uid;
  r:=public.place_shop_order(jsonb_build_object('cart_id',cid,'checkout_request_id',request));
  IF r->>'reason' IS DISTINCT FROM 'insufficient'
    OR (SELECT count(*) FROM public.orders WHERE user_id=uid)<>before_count THEN
    RAISE EXCEPTION 'Insufficient balance wrote an order: %',r;
  END IF;
  UPDATE public.wallets SET balance_cad=100000 WHERE user_id=uid;
  SELECT balance_cad INTO before_balance FROM public.wallets WHERE user_id=uid;
  r:=public.place_shop_order(jsonb_build_object('cart_id',cid,'checkout_request_id',request));
  IF NOT COALESCE((r->>'ok')::boolean,false) THEN RAISE EXCEPTION 'Order failed: %',r; END IF;
  oid:=(r->'order_ids'->>0)::uuid;
  SELECT count(*) INTO children FROM public.waybills WHERE order_id=oid;
  SELECT payment_status INTO payment FROM public.orders WHERE id=oid;
  IF children<>0 OR payment<>'unpaid'
    OR NOT EXISTS(SELECT 1 FROM public.orders WHERE id=oid AND shop_billing_version=2
      AND goods_paid_cny=20 AND goods_invoice_id IS NOT NULL AND route_id IS NULL
      AND route_code IS NULL AND shipping_method IS NULL AND box_count=0 AND tracking_no=order_no) THEN
    RAISE EXCEPTION 'Root order, route or payment separation failed';
  END IF;
  expected:=round(20*public.current_fx_cny_to_cad(),2);
  SELECT balance_cad INTO after_balance FROM public.wallets WHERE user_id=uid;
  IF before_balance-after_balance<>expected THEN RAISE EXCEPTION 'Wrong wallet debit'; END IF;
  replay:=public.place_shop_order(jsonb_build_object('cart_id',cid,'checkout_request_id',request));
  IF replay->'order_ids' IS DISTINCT FROM r->'order_ids'
    OR (SELECT balance_cad FROM public.wallets WHERE user_id=uid)<>after_balance THEN
    RAISE EXCEPTION 'Duplicate request charged twice';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.invoices WHERE id=(r->>'invoice_id')::uuid
    AND type='shop' AND status='paid' AND total_cny=20 AND freight_cny=0 AND customs_cny=0 AND insurance_cny=0) THEN
    RAISE EXCEPTION 'Goods invoice includes logistics charges';
  END IF;
  RAISE NOTICE 'PASS: quote, staff override, insufficient balance, goods invoice, logistics unpaid, no waybills, stable number, duplicate request';
END $$;
