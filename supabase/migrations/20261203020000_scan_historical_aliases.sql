BEGIN;

-- Preserve the installed resolver and loading workflow; only extend number resolution.
DO $migration$
DECLARE definition text; original text;
BEGIN
  definition := pg_get_functiondef('public.resolve_scan_code(text)'::regprocedure);
  original := definition;
  IF position('-- historical-alias-resolution' in definition)=0 THEN
    definition := replace(definition, '  k := public.scan_key(n);', $patch$
  k := public.scan_key(n);
  -- historical-alias-resolution: reject collisions instead of choosing a parcel.
  DECLARE hits text[];
  BEGIN
    SELECT array_agg(DISTINCT x.no) INTO hits FROM (
      SELECT waybill_no AS no FROM public.waybills w
       WHERE public.scan_key(w.waybill_no)=k OR EXISTS(SELECT 1 FROM unnest(w.aliases) a WHERE public.scan_key(a)=k)
      UNION SELECT order_no FROM public.orders o
       WHERE public.scan_key(o.order_no)=k OR EXISTS(SELECT 1 FROM unnest(o.aliases) a WHERE public.scan_key(a)=k)
      UNION SELECT request_no FROM public.forwarding_orders f
       WHERE public.scan_key(f.request_no)=k OR EXISTS(SELECT 1 FROM unnest(f.aliases) a WHERE public.scan_key(a)=k)
      UNION SELECT carton_no FROM public.cartons WHERE public.scan_key(carton_no)=k
      UNION SELECT pallet_no FROM public.pallets WHERE public.scan_key(pallet_no)=k
      UNION SELECT batch_no FROM public.batches WHERE public.scan_key(batch_no)=k
    ) x;
    IF cardinality(hits)>1 THEN
      RAISE EXCEPTION '该单号对应多个记录，请扫描当前完整单号或人工核对' USING ERRCODE='P0001';
    ELSIF cardinality(hits)=1 THEN RETURN hits[1]; END IF;
  END;
$patch$);
    IF definition=original THEN RAISE EXCEPTION 'Unexpected scan resolver definition'; END IF;
    EXECUTE definition;
  END IF;

  definition := pg_get_functiondef('public.driver_load_unit(uuid,uuid,text)'::regprocedure);
  IF position('public.resolve_scan_code(_code)' in definition)=0 THEN
    original := definition;
    definition := replace(definition, 'public.scan_key(_code)', 'public.scan_key(public.resolve_scan_code(_code))');
    IF definition=original THEN RAISE EXCEPTION 'Unexpected loading function definition'; END IF;
  END IF;
  definition := replace(definition, 'dq.ref_id=s.waybill_id::text', 'dq.ref_id::text=s.waybill_id::text');
  -- Queue labels may themselves predate renumbering; match the stable waybill ID too.
  definition := replace(definition, 'where public.scan_key(code)=c and status=''pending'';',
    'where status=''pending'' and (public.scan_key(code)=c or (kind=''waybill'' and exists(select 1 from public.waybills w where w.id::text=delivery_queue.ref_id::text and public.scan_key(w.waybill_no)=c)));');
  EXECUTE definition;
END $migration$;

COMMIT;
