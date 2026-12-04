import type { Product } from "./mock-data";
import type { PublicProduct } from "./shop-public.functions";
import { formatProductPackName } from "./shop-order-unit";

const CAT_EMOJI: Record<string, string> = {
  electronics: "📱",
  fashion: "👗",
  beauty: "💄",
  home: "🛋️",
  food: "🍜",
  "mom-baby": "🍼",
  health: "🌿",
  stationery: "✏️",
};

export function adaptProduct(p: PublicProduct): Product {
  const catSlug = p.category?.slug ?? "home";
  const img = p.cover_url || (Array.isArray(p.images) && p.images[0]) || CAT_EMOJI[catSlug] || "🛍️";
  return {
    slug: p.slug,
    saleMode: p.sale_mode,
    unitsPerOrderPack: p.units_per_order_pack ?? undefined,
    orderPackInnerUnit: p.order_pack_inner_unit || undefined,
    name: { zh: formatProductPackName(p, "zh"), en: formatProductPackName(p, "en") },
    description: {
      zh: p.subtitle ?? p.description ?? "",
      en: p.subtitle_en ?? p.description_en ?? p.subtitle ?? p.description ?? "",
    },
    priceCNY: Number(p.price_cny ?? 0),
    weightKg: p.weight_kg != null && Number.isFinite(Number(p.weight_kg)) && Number(p.weight_kg) > 0
      ? Number(p.weight_kg)
      : undefined,
    category: catSlug,
    image: img,
    purchaseType: "personal",
    moq: 1,
    packQty: p.pack_qty ?? 1,
    packWeightKg: p.pack_weight_kg ?? undefined,
    availableRouteCodes: [],
    personalRouteCodes: [],
    businessRouteCodes: [],
  } as Product;
}

export function adaptCategories(cats: { id: string; parent_id?: string | null; slug: string; name: string; name_en: string | null }[]) {
  return cats.map((c) => ({
    slug: c.slug,
    id: c.id,
    parentId: c.parent_id ?? null,
    name: { zh: c.name, en: c.name_en ?? c.name },
    icon: CAT_EMOJI[c.slug] ?? "🛍️",
  }));
}
