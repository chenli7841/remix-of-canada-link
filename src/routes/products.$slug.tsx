import { ProductImage } from "@/components/site/ProductImage";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useApp } from "@/lib/i18n";
import { useCart } from "@/lib/cart";

import {
  Check,
  Plane,
  Ship,
  Truck,
  ShoppingCart,
  Minus,
  Plus,
  Calculator,
  MapPin,
  PackageCheck,
  Clock,
  Anchor,
  Layers,
  Tag,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { getPublicProduct, listPublicRoutes } from "@/lib/shop-public.functions";
import { adaptProduct } from "@/lib/shop-adapter";
import { getOrderUnit, formatProductPackName } from "@/lib/shop-order-unit";
import { supabase } from "@/integrations/supabase/client";
import { ShareButtons } from "@/components/site/ShareButtons";

const sb = supabase as any;

const productQO = (slug: string) =>
  queryOptions({
    queryKey: ["public", "product", slug],
    queryFn: () => getPublicProduct({ data: { slug } }),
  });
export const Route = createFileRoute("/products/$slug")({
  loader: ({ params, context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(productQO(params.slug)),
    ]),
  head: ({ params, loaderData }) => {
    const p = Array.isArray(loaderData) ? (loaderData[0] as any)?.product : (loaderData as any)?.product;
    const url = `https://china-to-canada-shopper.lovable.app/products/${params.slug}`;
    const title = p ? `${formatProductPackName(p, "zh")} - SinoCargo` : "Product - SinoCargo";
    const desc = (p?.subtitle ?? p?.description ?? "").toString().slice(0, 155);
    const img = p?.cover_url as string | undefined;
    return {
      meta: [
        { title },
        { name: "description", content: desc },
        { property: "og:title", content: p?.name ?? title },
        { property: "og:description", content: desc },
        { property: "og:type", content: "product" },
        { property: "og:url", content: url },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: p?.name ?? title },
        { name: "twitter:description", content: desc },
        ...(img
          ? [
              { property: "og:image", content: img },
              { name: "twitter:image", content: img },
            ]
          : []),
      ],
      links: [{ rel: "canonical", href: url }],
      scripts: p
        ? [
            {
              type: "application/ld+json",
              children: JSON.stringify({
                "@context": "https://schema.org",
                "@type": "Product",
                name: formatProductPackName(p, "zh"),
                description: desc,
                image: img ? [img] : undefined,
                sku: p.slug,
                brand: p.brand ? { "@type": "Brand", name: p.brand } : undefined,
                offers: {
                  "@type": "Offer",
                  priceCurrency: "CNY",
                  price: Number(p.price_cny ?? 0),
                  availability:
                    (p.total_stock ?? 0) > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
                  url,
                },
              }),
            },
          ]
        : undefined,
    };
  },
  notFoundComponent: () => (
    <div className="mx-auto max-w-7xl px-4 py-20 text-center">
      <h1 className="font-display text-3xl font-bold">Product not found</h1>
      <Link to="/products" className="mt-4 inline-block text-brand hover:underline">
        ← Back to shop
      </Link>
    </div>
  ),
  errorComponent: ({ error }) => <div className="p-10 text-center text-destructive">{error instanceof Error ? error.message : String(error)}</div>,
  component: ProductDetail,
});

function ProductDetail() {
  const { slug } = Route.useParams();
  const { data } = useSuspenseQuery(productQO(slug));
  if (!data.product) throw notFound();

  const dp = data.product as any;
  const product = adaptProduct(dp);
  const rawVariants = (data as any).variants as any[] | undefined;
  const related = ((data as any).related ?? []) as any[];
  const stock = dp.total_stock;

  // 规格按价格从低到高排——服务端已经 order 过一次，这里再做一次稳定排序兜底
  // （不依赖数据库返回顺序）。同价按建单时间，没有 created_at 就保持原始顺序。
  const variants = useMemo(() => {
    return [...(rawVariants ?? [])].sort((a: any, b: any) => {
      const priceDiff = Number(a.price_cny ?? 0) - Number(b.price_cny ?? 0);
      if (priceDiff !== 0) return priceDiff;
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      return ta - tb;
    });
  }, [rawVariants]);

  const mode: string = "personal";

  const { lang, formatPrice, t, currency, cnyToCad } = useApp();

  // English falls back to the Chinese copy when a translation hasn't been filled in yet
  // (same convention as adaptProduct's name/description fallback).
  const originLocation = lang === "en" ? dp.origin_location_en || dp.origin_location : dp.origin_location;
  const packagingNote = lang === "en" ? dp.packaging_note_en || dp.packaging_note : dp.packaging_note;
  const leadTimeNote = lang === "en" ? dp.lead_time_note_en || dp.lead_time_note : dp.lead_time_note;
  const originPortNote = lang === "en" ? dp.origin_port_note_en || dp.origin_port_note : dp.origin_port_note;
  const hasPackagingInfo = packagingNote || leadTimeNote || originPortNote;
  const faqItems = (Array.isArray(dp.faq_items) ? dp.faq_items : [])
    .filter((f: any) => f?.q && f?.a)
    .map((f: any) => ({
      q: lang === "en" ? f.q_en || f.q : f.q,
      a: lang === "en" ? f.a_en || f.a : f.a,
    }));
  const trustPoints = (Array.isArray(dp.trust_points) ? dp.trust_points : [])
    .map((p: any) => (typeof p === "string" ? { text: p, text_en: "" } : p))
    .filter((p: any) => p?.text)
    .map((p: any) => (lang === "en" ? p.text_en || p.text : p.text));

  const { add } = useCart();
  const minQty = 1;
  const stepQty = 1;
  const [qty, setQty] = useState(minQty);
  useEffect(() => {
    if (qty < minQty) setQty(minQty);
  }, [minQty]);
  // 默认选中排序后第一个"有库存的启用规格"；如果没有任何规格有库存，退回排序后第一个启用规格。
  // variants 已经是启用 (is_active=true) + 按价格从低到高排过的了。
  const defaultVariantId = useMemo(() => {
    const inStock = variants.find((v: any) => Number(v.stock ?? 0) > 0);
    return (inStock ?? variants[0])?.id ?? null;
  }, [variants]);
  const [selVariantId, setSelVariantId] = useState<string | null>(defaultVariantId);
  const selVariant = variants.find((v: any) => v.id === selVariantId) ?? null;
  // Supabase 的 numeric 列过来是字符串（保精度），不显式转成 Number 的话，formatPrice 里的
  // toLocaleString 在字符串上不会真正格式化——选规格后价格看着"没变"或小数位不对，就是这个。
  const effectivePriceCNY = selVariant?.price_cny != null ? Number(selVariant.price_cny) : product.priceCNY;
  const effectiveStock = selVariant ? Number(selVariant.stock ?? 0) : stock;
  const orderUnit = getOrderUnit(dp.description) ?? getOrderUnit(dp.subtitle);
  const orderUnitLabel = orderUnit?.[lang];

  // 规格/产品重量、尺寸、包装数据的取值优先级：选中规格 > 商品默认值。
  // 0 是合法的规格重量/尺寸吗？不是——0 说明这个字段没真正填过，按"空"处理去看下一级。
  // 严禁 `variant.weight_kg || product.weight_kg`：weight_kg = 0 会被 || 误判成"没有"从而错误回退。
  const hasNum = (v: any) => v != null && Number(v) > 0;
  const pickField = (variantVal: any, productVal: any): number | null => {
    if (hasNum(variantVal)) return Number(variantVal);
    if (hasNum(productVal)) return Number(productVal);
    return null;
  };

  // 单件/销售单位——只有规格上有，商品级别没有对应字段可回退（products 表没有 length_cm 等列）
  const unitLengthCm = hasNum(selVariant?.length_cm) ? Number(selVariant.length_cm) : null;
  const unitWidthCm = hasNum(selVariant?.width_cm) ? Number(selVariant.width_cm) : null;
  const unitHeightCm = hasNum(selVariant?.height_cm) ? Number(selVariant.height_cm) : null;

  // 包装件数/重量/尺寸/体积——规格 > 商品默认值
  const packQty = pickField(selVariant?.pack_qty, dp.pack_qty) ?? 1;
  const packLengthCm = pickField(selVariant?.pack_length_cm, dp.pack_length_cm);
  const packWidthCm = pickField(selVariant?.pack_width_cm, dp.pack_width_cm);
  const packHeightCm = pickField(selVariant?.pack_height_cm, dp.pack_height_cm);
  const packVolumeM3 = pickField(selVariant?.pack_volume_m3, dp.pack_volume_m3);

  // 价格卡 / 运费试算展示用哪套数据，按当前采购模式切：个人 = 单件，商业 = 整包
  const displayWeightKg = product.weightKg ?? null;
  const displayDims =
    mode === "business"
      ? packLengthCm && packWidthCm && packHeightCm
        ? `${packLengthCm}×${packWidthCm}×${packHeightCm} cm${packVolumeM3 ? ` · ${packVolumeM3}m³` : ""}`
        : packVolumeM3
          ? `${packVolumeM3}m³`
          : null
      : unitLengthCm && unitWidthCm && unitHeightCm
        ? `${unitLengthCm}×${unitWidthCm}×${unitHeightCm} cm`
        : null;

  const gallery = [dp.cover_url, ...(Array.isArray(dp.images) ? dp.images : [])].filter(Boolean) as string[];
  const [activeImg, setActiveImg] = useState(0);
  const currentImg = gallery[activeImg];
  // 选中的 SKU 有自己的图就优先显示；没有就还是走商品封面/画廊那一套，不受影响。
  const displayImg = selVariant?.image_url || currentImg;
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  const totalCustomsRate =
    Number(dp.customs_mfn_rate ?? 0) + Number(dp.customs_gst_rate ?? 0) + Number(dp.customs_antidumping_rate ?? 0);

  const otherPrice =
    currency === "CNY" ? `≈ CA$${cnyToCad(effectivePriceCNY).toFixed(2)}` : `≈ ¥${effectivePriceCNY.toFixed(0)}`;

  // Supabase numeric 列过来是字符串——原样塞进购物车会让下游的加总/运费计算变成字符串拼接
  // 而不是数字相加。undefined 保持 undefined（字段真的没填），非空一律转成 Number。
  const numOrUndef = (v: any): number | undefined => (v == null ? undefined : Number(v));

  const handleAdd = () => {
    if (qty < minQty) return;
    const cartVariant = selVariant
      ? {
          id: selVariant.id,
          sku: selVariant.sku,
          label: [selVariant.attrs?.color, selVariant.attrs?.size].filter(Boolean).join(" / ") || selVariant.sku,
          priceCNY: effectivePriceCNY,
          lengthCm: numOrUndef(selVariant.length_cm),
          widthCm: numOrUndef(selVariant.width_cm),
          heightCm: numOrUndef(selVariant.height_cm),
          packQty: numOrUndef(selVariant.pack_qty),
          packLengthCm: numOrUndef(selVariant.pack_length_cm),
          packWidthCm: numOrUndef(selVariant.pack_width_cm),
          packHeightCm: numOrUndef(selVariant.pack_height_cm),
        }
      : undefined;
    add(product, qty, cartVariant);
    toast.success(lang === "zh" ? `已加入购物车 ×${qty}` : `Added ×${qty} to cart`);
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:py-14">
      <nav className="mb-6 text-xs text-ink-soft">
        <Link to="/" className="hover:text-foreground">
          {t("nav.home")}
        </Link>
        <span className="mx-2">/</span>
        <Link to="/products" className="hover:text-foreground">
          {t("nav.products")}
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">{product.name[lang]}</span>
      </nav>

      <div className="grid gap-8 lg:grid-cols-[42fr_58fr]">
        {/* Left: gallery + compact info — sticky on desktop, scoped to this row only
            (the sticky box's own height matches the row via grid stretch, so it stops
            exactly where the row ends — never overlaps "商品详情" below). */}
        <div className="lg:sticky lg:top-24">
          <div className="relative overflow-hidden rounded-3xl border border-border bg-gradient-to-br from-accent via-surface to-accent">
            {displayImg ? (
              <button
                type="button"
                onClick={() => setLightboxSrc(displayImg)}
                className="block aspect-square h-full w-full cursor-zoom-in"
                title={lang === "zh" ? "点击放大" : "Click to enlarge"}
              >
                <ProductImage src={displayImg} alt={product.name[lang]} loading="eager" fetchPriority="high" decoding="async" className="h-full w-full object-cover" />
              </button>
            ) : (
              <div className="grid aspect-square place-items-center text-[12rem]">{product.image}</div>
            )}
          </div>
          {gallery.length > 1 && (
            <div className="mt-3 grid grid-cols-5 gap-2">
              {gallery.slice(0, 5).map((url, i) => (
                <button
                  key={i}
                  onClick={() => setActiveImg(i)}
                  className={`aspect-square overflow-hidden rounded-lg border-2 transition ${i === activeImg ? "border-brand" : "border-border hover:border-ink-soft"}`}
                >
                  <ProductImage src={url} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                </button>
              ))}
            </div>
          )}

          {/* Compact info panel — pack note / origin / packaging / material / HS code.
              Reads existing fields only; anything empty just doesn't render. */}
          {(packQty > 1 || originLocation || hasPackagingInfo || dp.material || dp.hs_code) && (
            <div className="mt-4 rounded-2xl border border-border bg-surface p-4 space-y-3">
              {packQty > 1 && (
                <InfoRow
                  icon={<PackageCheck className="h-3.5 w-3.5" />}
                  label={lang === "zh" ? `${packQty} 个/包` : `${packQty}/pack`}
                  value={
                    lang === "zh" ? "价格、重量、体积均按整包计算" : "Price, weight & volume shown per pack"
                  }
                />
              )}
              {originLocation && (
                <InfoRow icon={<MapPin className="h-3.5 w-3.5" />} label={lang === "zh" ? "货源地" : "Sourced from"} value={originLocation} />
              )}
              {packagingNote && (
                <InfoRow icon={<PackageCheck className="h-3.5 w-3.5" />} label={lang === "zh" ? "包装规格" : "Packaging"} value={packagingNote} />
              )}
              {leadTimeNote && (
                <InfoRow icon={<Clock className="h-3.5 w-3.5" />} label={lang === "zh" ? "生产周期" : "Lead time"} value={leadTimeNote} />
              )}
              {originPortNote && (
                <InfoRow icon={<Anchor className="h-3.5 w-3.5" />} label={lang === "zh" ? "起运地" : "Origin port"} value={originPortNote} />
              )}
              {dp.material && (
                <InfoRow icon={<Layers className="h-3.5 w-3.5" />} label={lang === "zh" ? "材质" : "Material"} value={dp.material} />
              )}
              {dp.hs_code && <InfoRow icon={<Tag className="h-3.5 w-3.5" />} label="HS Code" value={dp.hs_code} mono />}
            </div>
          )}
        </div>

        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {mode === "business" && (
              <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                MOQ {dp.moq}
              </span>
            )}
            <span className="text-xs text-ink-soft">
              {lang === "zh" ? "库存" : "Stock"}: {effectiveStock}
            </span>
          </div>
          {orderUnitLabel && (
            <div className="mb-2 inline-flex rounded-lg bg-accent px-3 py-1.5 text-sm font-bold text-foreground">
              {lang === "zh" ? `按${orderUnitLabel}销售 · 1${orderUnitLabel}起订` : `Sold per ${orderUnitLabel} · Minimum 1`}
            </div>
          )}
          <h1 className="font-display text-3xl font-bold sm:text-4xl">{product.name[lang]}</h1>
          {dp.brand && (
            <div className="mt-1 text-sm text-ink-soft">
              {lang === "zh" ? "品牌" : "Brand"}: {dp.brand}
            </div>
          )}
          <p className="mt-3 text-ink-soft">{product.description[lang]}</p>
          <div className="mt-4">
            <ShareButtons
              url={`https://china-to-canada-shopper.lovable.app/products/${dp.slug}`}
              title={product.name[lang]}
              image={dp.cover_url}
            />
          </div>

          <div className="mt-6 rounded-2xl border border-border bg-surface p-6">
            <div className="flex items-baseline gap-3">
              <span className="font-display text-4xl font-bold text-brand-gradient">
                {formatPrice(effectivePriceCNY)}
              </span>
              <span className="text-sm text-ink-soft">{otherPrice}</span>
              {dp.compare_price_cad != null && Number(dp.compare_price_cad) > 0 && (
                <span className="text-sm text-ink-soft line-through">CA${Number(dp.compare_price_cad).toFixed(2)}</span>
              )}
            </div>
            <div className="mt-2 text-xs text-ink-soft">
              {orderUnitLabel ? (lang === "zh" ? `每${orderUnitLabel}售价` : `Price per ${orderUnitLabel}`) : t("product.from")}
              {displayWeightKg != null && ` · ${t("product.weight")} ${displayWeightKg}kg`}
              {displayDims && ` · ${displayDims}`}
            </div>
          </div>
          <p className="mt-4 rounded-xl border border-border p-4 text-sm text-ink-soft">
            {lang === "zh" ? "售价仅为商品价格。运费、关税待定；入库选线路并量尺后，另行支付物流费用。" : "The price covers goods only. Freight and duty are pending and paid separately after warehouse intake and measurement."}
          </p>

          {/* SKU selection — sorted cheapest-first, compact 2-col grid, capped height + internal scroll */}
          {variants.length > 0 && (
            <div className="mt-6 rounded-2xl border border-border bg-surface p-5">
              <div className="mb-3 flex items-center justify-between text-sm font-display font-bold">
                <span>{lang === "zh" ? "规格选择" : "Choose variant"}</span>
                {selVariant && (
                  <span className="font-mono text-[11px] font-normal text-ink-soft">SKU {selVariant.sku}</span>
                )}
              </div>
              <div
                className="grid grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2"
                style={{ maxHeight: 360 }}
              >
                {variants.map((v: any) => {
                  const label = [v.attrs?.color, v.attrs?.size].filter(Boolean).join(" / ");
                  const active = v.id === selVariantId;
                  const vStock = Number(v.stock ?? 0);
                  const out = vStock <= 0;
                  return (
                    <button
                      key={v.id}
                      onClick={() => !out && setSelVariantId(v.id)}
                      disabled={out}
                      className={`flex flex-col gap-1 rounded-xl border px-3 py-2 text-left text-xs transition ${
                        active ? "border-brand bg-brand/5" : "border-border hover:border-brand/40"
                      } ${out ? "cursor-not-allowed opacity-40" : ""}`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="truncate font-mono text-[10px] text-ink-soft">{v.sku}</span>
                        {active && <Check className="h-3.5 w-3.5 shrink-0 text-brand" />}
                      </div>
                      {label && <span className="truncate font-medium">{label}</span>}
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="font-display font-bold text-brand-gradient">
                          {formatPrice(Number(v.price_cny ?? 0))}
                        </span>
                        {out ? (
                          <span className="shrink-0 text-[10px] text-rose-500">
                            {lang === "zh" ? "缺货" : "Out"}
                          </span>
                        ) : (
                          vStock <= 10 && (
                            <span className="shrink-0 text-[10px] text-amber-600 dark:text-amber-400">
                              {lang === "zh" ? `余${vStock}` : `${vStock} left`}
                            </span>
                          )
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {orderUnitLabel && (
            <div className="mt-6 space-y-1 rounded-xl border border-border bg-surface p-4 text-sm">
              <div className="font-semibold">{lang === "zh" ? `订购单位：1${orderUnitLabel}` : `Ordering unit: 1 ${orderUnitLabel}`}</div>
              {packagingNote && <div className="text-ink-soft">{lang === "zh" ? "包装规格：" : "Pack specification: "}{packagingNote}</div>}
              {dp.units_per_order_pack != null && Number(dp.units_per_order_pack) > 0 ? (
                <div className="font-semibold">{lang === "zh" ? `每${orderUnitLabel}内含 ${dp.units_per_order_pack}${dp.order_pack_inner_unit || "件"} · 本次合计 ${qty * Number(dp.units_per_order_pack)}${dp.order_pack_inner_unit || "件"}` : `Contains ${dp.units_per_order_pack} units · ${qty * Number(dp.units_per_order_pack)} units in this order`}</div>
              ) : !packagingNote && orderUnit?.packed ? <div className="text-ink-soft">{lang === "zh" ? "包装内数量：待核实" : "Items per package: not yet confirmed"}</div> : null}
              <div className="text-ink-soft">{lang === "zh" ? `本次订购：${qty}${orderUnitLabel} · 商品小计 ${formatPrice(effectivePriceCNY * qty)}` : `Order quantity: ${qty} ${orderUnitLabel}${qty > 1 ? "s" : ""} · Subtotal ${formatPrice(effectivePriceCNY * qty)}`}</div>
            </div>
          )}
          <div className="mt-6 flex items-stretch gap-3">
            <div className="inline-flex items-center rounded-full border border-border bg-surface">
              <button
                onClick={() => setQty(Math.max(minQty, qty - stepQty))}
                className="grid h-12 w-12 place-items-center text-ink-soft hover:text-foreground"
              >
                <Minus className="h-4 w-4" />
              </button>
              <span className="min-w-12 px-1 text-center font-semibold">{qty}{orderUnitLabel && <span className="ml-1 text-xs text-ink-soft">{orderUnitLabel}</span>}</span>
              <button
                onClick={() => setQty(qty + stepQty)}
                className="grid h-12 w-12 place-items-center text-ink-soft hover:text-foreground"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
            <button
              onClick={handleAdd}
              disabled={effectiveStock <= 0 || qty < minQty}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-cta-gradient px-6 py-4 text-sm font-semibold text-cta-foreground shadow-elevated transition hover:brightness-110 disabled:opacity-50"
            >
              <ShoppingCart className="h-4 w-4" />
              {effectiveStock <= 0
                ? lang === "zh"
                  ? "暂时缺货"
                  : "Out of stock"
                : qty < minQty
                  ? lang === "zh"
                    ? `至少 ${minQty} 件`
                    : `Min ${minQty}`
                  : t("product.add")}
            </button>
          </div>

          {trustPoints.length > 0 && (
            <ul className="mt-6 space-y-2 text-sm text-ink-soft">
              {trustPoints.map((line: string, i: number) => (
                <li key={i} className="flex items-start gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Detail blocks — full page width, below the two-column fold. Images keep their
          original order and each other's relative order to text/video blocks (text/video
          span the full row; consecutive images pack into the grid: 1/row on phones,
          2/row from sm, 4/row from lg). object-contain so tall spec/pricing images never
          get their text or dimensions cropped. */}
      {Array.isArray(dp.detail_blocks) && dp.detail_blocks.length > 0 && (
        <section className="mt-16">
          <h2 className="mb-6 font-display text-2xl font-bold">{lang === "zh" ? "商品详情" : "Product Details"}</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {dp.detail_blocks.map((b: any, i: number) => {
              if (b.type === "image" && b.url)
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setLightboxSrc(b.url)}
                    className="cursor-zoom-in overflow-hidden rounded-2xl border border-border bg-surface"
                    title={lang === "zh" ? "点击放大" : "Click to enlarge"}
                  >
                    <ProductImage src={b.url} alt="" loading="lazy" decoding="async" className="aspect-[3/4] w-full object-contain" />
                  </button>
                );
              if (b.type === "video" && b.url)
                return (
                  <video
                    key={i}
                    src={b.url}
                    controls
                    preload="none"
                    className="col-span-full w-full rounded-2xl border border-border bg-black"
                  />
                );
              if (b.type === "text" && b.content)
                return (
                  <p key={i} className="col-span-full whitespace-pre-wrap text-base leading-relaxed text-foreground">
                    {lang === "en" ? b.content_en || b.content : b.content}
                  </p>
                );
              return null;
            })}
          </div>
        </section>
      )}

      {/* FAQ */}
      {faqItems.length > 0 && (
        <section className="mt-16">
          <h2 className="mb-6 font-display text-2xl font-bold">{lang === "zh" ? "常见问题" : "FAQ"}</h2>
          <div className="divide-y divide-border rounded-2xl border border-border bg-surface px-5">
            {faqItems.map((f: any, i: number) => (
              <details key={i} className="group py-4" open={i === 0}>
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold">
                  {f.q}
                  <span className="text-ink-soft transition group-open:rotate-45">
                    <Plus className="h-4 w-4" />
                  </span>
                </summary>
                <p className="mt-2 text-sm leading-relaxed text-ink-soft">{f.a}</p>
              </details>
            ))}
          </div>
        </section>
      )}

      {/* Related products — same category, picked automatically */}
      {related.length > 0 && (
        <section className="mt-16">
          <h2 className="mb-6 font-display text-2xl font-bold">{lang === "zh" ? "相关推荐" : "You may also like"}</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {related.map((r: any) => (
              <Link
                key={r.slug}
                to="/products/$slug"
                params={{ slug: r.slug }}
                className="group overflow-hidden rounded-2xl border border-border bg-surface transition hover:border-brand/40"
              >
                <div className="aspect-square overflow-hidden bg-accent">
                  {r.cover_url && (
                    <ProductImage
                      src={r.cover_url}
                      loading="lazy"
                      decoding="async"
                      alt={r.name}
                      className="h-full w-full object-cover transition group-hover:scale-105"
                    />
                  )}
                </div>
                <div className="p-3">
                  <div className="line-clamp-2 text-xs font-medium leading-snug">
                    {formatProductPackName(r, lang)}
                  </div>
                  <div className="mt-1.5 font-display text-sm font-bold text-brand-gradient">
                    {formatPrice(Number(r.price_cny ?? 0))}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      <Lightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
    </div>
  );
}

function InfoRow({ icon, label, value, mono }: { icon: ReactNode; label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-accent text-brand">{icon}</span>
      <div className="min-w-0">
        <div className="text-[11px] font-semibold text-foreground">{label}</div>
        <div className={`mt-0.5 text-[11px] leading-relaxed text-ink-soft ${mono ? "font-mono" : ""}`}>{value}</div>
      </div>
    </div>
  );
}
function QRow({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-wider text-ink-soft">{k}</dt>
      <dd className="font-semibold">{v}</dd>
    </div>
  );
}

// 简单遮罩放大图——不支持拖拽/滚轮缩放，图片按屏幕大小自适应铺满，点遮罩/右上角
// X/Esc 关闭。SKU 主图和"商品详情"图片区都用它，同一个组件。
function Lightbox({ src, onClose }: { src: string | null; onClose: () => void }) {
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [src, onClose]);
  if (!src) return null;
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/80 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute right-4 top-4 grid h-10 w-10 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20"
      >
        <X className="h-5 w-5" />
      </button>
      <img
        src={src}
        alt=""
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] max-w-[90vw] cursor-default rounded-lg object-contain"
      />
    </div>
  );
}
