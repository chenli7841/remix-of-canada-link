// Imported catalog descriptions explicitly record the supplier's selling unit.
// This is not the legacy logistics pack_qty or the number of pieces inside a box.
const UNITS: Record<string, string> = {
  个: "item", 件: "item", 支: "piece", 条: "bar", 包: "pack", 袋: "bag",
  小包: "small pack", 中包: "medium pack", 大包: "large pack", 盒: "box",
  小盒: "small box", 中盒: "medium box", 大盒: "large box", 箱: "case",
  瓶: "bottle", 罐: "can", 厅: "can", 桶: "tub", 杯: "cup", 板: "tray",
  片: "piece", 套: "set", 提: "bundle", 组: "set", 扎: "bundle", 斤: "jin",
  公斤: "kg", 千克: "kg",
};

export function getOrderUnit(description: string | null | undefined) {
  const raw = description?.match(/销售单位\s*[:：]\s*([^。；;，,\n]+)/)?.[1].trim();
  if (!raw) return null;
  const normalized = raw.replace(/[a-z]+$/i, "").trim();
  const en = UNITS[normalized];
  return en ? { zh: normalized, en, packed: /[包袋盒箱瓶罐厅桶杯板套提组扎]$/.test(normalized) } : null;
}

/** Append only a verified pack count; the supplier's original name stays intact. */
export function formatProductPackName(p: {
  name: string;
  name_en?: string | null;
  description?: string | null;
  subtitle?: string | null;
  units_per_order_pack?: number | null;
  order_pack_inner_unit?: string | null;
}, lang: "zh" | "en") {
  const name = lang === "en" ? p.name_en || p.name : p.name;
  const count = p.units_per_order_pack;
  if (count == null || !Number.isInteger(count) || count < 1) return name;
  const unit = getOrderUnit(p.description) ?? getOrderUnit(p.subtitle);
  const inner = p.order_pack_inner_unit?.trim() || "件";
  const suffix = lang === "zh"
    ? `（${count}${inner}/${unit?.zh || "包装"}）`
    : ` (${count} ${UNITS[inner] || "unit"}${count !== 1 ? "s" : ""}/${unit?.en || "pack"})`;
  return name.includes(suffix.trim()) ? name : name + suffix;
}
