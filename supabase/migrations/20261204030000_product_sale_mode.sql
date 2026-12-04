-- Selling format is independent of logistics and of the old personal/business flags.
BEGIN;

CREATE OR REPLACE FUNCTION public.infer_product_sale_mode(product_name text, product_description text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  WITH unit AS (
    SELECT regexp_replace(coalesce((regexp_match(coalesce(product_description, ''),
      '销售单位[[:space:]]*[:：][[:space:]]*([^。；;，,\n]+)'))[1], ''), '[a-zA-Z]+[[:space:]]*$', '') AS value
  )
  SELECT CASE
    WHEN btrim(value) IN ('中包','大包','中盒','大盒','箱','提','扎') THEN 'pack'
    WHEN coalesce(product_name, '') ~ '(?:[2-9]|[1-9][0-9]+)[[:space:]]*(个装|袋装|支装|瓶装|盒装|包组合|支组合)' THEN 'pack'
    WHEN coalesce(product_name, '') ~ '[0-9]+[gG克][[:space:]]*[*×xX]?[[:space:]]*(?:[2-9]|[1-9][0-9]+)[[:space:]]*(板|包|袋|个|支|瓶)' THEN 'pack'
    WHEN btrim(value) IN ('个','件','支','条','瓶','罐','厅','杯','片','小包','小盒') THEN 'single'
    ELSE 'unknown'
  END FROM unit;
$$;

ALTER TABLE public.products ADD COLUMN sale_mode_override text
  CHECK (sale_mode_override IS NULL OR sale_mode_override IN ('single', 'pack', 'unknown'));
ALTER TABLE public.products ADD COLUMN units_per_order_pack integer CHECK (units_per_order_pack > 0);
ALTER TABLE public.products ADD COLUMN order_pack_inner_unit text;
ALTER TABLE public.products ADD COLUMN sale_mode text GENERATED ALWAYS AS
  (coalesce(sale_mode_override, CASE WHEN units_per_order_pack > 1 THEN 'pack' ELSE public.infer_product_sale_mode(name, coalesce(nullif(description, ''), subtitle)) END)) STORED;
CREATE INDEX products_active_sale_mode_idx ON public.products(sale_mode, created_at DESC) WHERE status = 'active';

-- Only use an explicit weight-times-count / weight-plus-count statement in the source title.
WITH explicit_counts AS (
  SELECT id, coalesce(
    regexp_match(name, '[0-9]+[gG克][[:space:]]*[*×xX]?[[:space:]]*([0-9]{1,4})[[:space:]]*(板|包|袋|个|支|瓶)'),
    regexp_match(name, '([0-9]{1,4})[[:space:]]*(个|袋|支|瓶|盒)装')
  ) AS parts
  FROM public.products WHERE sku LIKE 'ABIDA-%'
)
UPDATE public.products p SET units_per_order_pack = (e.parts[1])::integer, order_pack_inner_unit = e.parts[2]
FROM explicit_counts e WHERE p.id = e.id AND e.parts IS NOT NULL AND (e.parts[1])::integer > 1;

COMMIT;
