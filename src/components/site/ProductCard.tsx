import { ProductImage } from "@/components/site/ProductImage";
import { Link, useNavigate } from "@tanstack/react-router";
import { useApp } from "@/lib/i18n";
import { useCart } from "@/lib/cart";
import type { Product } from "@/lib/mock-data";
import { ShoppingCart } from "lucide-react";
import { toast } from "sonner";
import { getOrderUnit } from "@/lib/shop-order-unit";

export function ProductCard({ p, eager = false, priority = false }: { p: Product; eager?: boolean; priority?: boolean }) {
  const { lang, formatPrice, t } = useApp();
  const { add } = useCart();
  const navigate = useNavigate();
  const orderUnit = getOrderUnit(p.description.zh);

  const handleAdd = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    navigate({ to: "/products/$slug", params: { slug: p.slug } });
  };

  return (
    <Link
      to="/products/$slug"
      params={{ slug: p.slug }}
      className="group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-surface transition-all hover:-translate-y-1 hover:shadow-elevated"
    >
      <div className="relative grid aspect-square place-items-center overflow-hidden bg-gradient-to-br from-accent to-surface text-7xl">
        {/^https?:\/\//.test(p.image) ? (
          <ProductImage src={p.image} alt={p.name[lang]} loading={eager ? "eager" : "lazy"} fetchPriority={priority ? "high" : "auto"} decoding="async" width={400} height={400} className="h-full w-full object-cover" />
        ) : (
          <span>{p.image}</span>
        )}
        {p.badge && (
          <span className="absolute left-3 top-3 rounded-full bg-cta px-2.5 py-0.5 text-xs font-semibold text-cta-foreground">
            {p.badge[lang]}
          </span>
        )}
        <button
          onClick={handleAdd}
          aria-label={t("product.add")}
          className="absolute bottom-3 right-3 grid h-9 w-9 translate-y-2 place-items-center rounded-full bg-foreground text-background opacity-0 shadow-elevated transition-all hover:scale-110 group-hover:translate-y-0 group-hover:opacity-100"
        >
          <ShoppingCart className="h-4 w-4" />
        </button>
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        {(orderUnit || p.saleMode === "single" || p.saleMode === "pack") && (
          <span className="self-start rounded-md bg-accent px-2 py-1 text-xs font-bold text-foreground">
            {p.saleMode === "single" ? (lang === "zh" ? "个人采购" : "Personal purchasing") : p.saleMode === "pack" ? (lang === "zh" ? "商业采购" : "Business purchasing") : null}
            {orderUnit && (lang === "zh" ? `${p.saleMode === "single" || p.saleMode === "pack" ? " · " : ""}按${orderUnit.zh}销售 · 1${orderUnit.zh}起订` : `${p.saleMode === "single" || p.saleMode === "pack" ? " · " : ""}Sold per ${orderUnit.en} · Min 1`)}
            {p.unitsPerOrderPack != null && p.unitsPerOrderPack > 1 && (lang === "zh" ? ` · 内含${p.unitsPerOrderPack}${p.orderPackInnerUnit || "件"}` : ` · ${p.unitsPerOrderPack} units inside`)}
          </span>
        )}
        <h3 className="line-clamp-2 text-sm font-semibold leading-snug">{p.name[lang]}</h3>
        <p className="line-clamp-2 text-xs text-ink-soft">{p.description[lang]}</p>
        <div className="text-[11px] text-ink-soft">{lang === "zh" ? "运费、关税待入库后另付" : "Freight and duty paid after intake"}</div>
        <div className="mt-auto flex items-end justify-between pt-2">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-ink-soft">{orderUnit ? (lang === "zh" ? `每${orderUnit.zh}售价` : `Per ${orderUnit.en}`) : t("product.from")}</div>
            <div className="font-display text-lg font-bold text-brand-gradient">{formatPrice(p.priceCNY)}</div>
          </div>
          {p.weightKg != null && p.weightKg > 0 && (
            <span className="text-xs text-ink-soft">{p.weightKg} kg</span>
          )}
        </div>
      </div>
    </Link>
  );
}
