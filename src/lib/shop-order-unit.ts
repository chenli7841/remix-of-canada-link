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
  const cleaned = raw.replace(/[a-z]+$/i, "").trim();
  const wholePack = /^整(?:盒|袋|箱|包|桶|件)$/.test(cleaned);
  const normalized = wholePack ? cleaned.slice(1) : cleaned;
  const en = UNITS[normalized];
  return en ? { zh: normalized, en, wholePack, packed: /[包袋盒箱瓶罐厅桶杯板套提组扎]$/.test(normalized) } : null;
}

/** Extract only an explicitly declared number of retail units from a source title. */
export function getExplicitPackCount(name: string) {
  const match = name.match(/\d+(?:\.\d+)?[gG克]\s*[*×xX]?\s*(\d{1,4})\s*(板|包|袋|个|支|瓶)/)
    ?? name.match(/(\d{1,4})\s*(个|袋|支|瓶|盒)装/);
  const count = match ? Number(match[1]) : 0;
  return count > 1 ? { units_per_order_pack: count, order_pack_inner_unit: match![2] } : null;
}

/** Import classification must reflect the unit for which the supplier quotes its price. */
export function inferAbidaSaleMode(name: string, description: string | null | undefined,
  confirmedCount?: number | null): "single" | "pack" | "unknown" {
  const orderUnit = getOrderUnit(description);
  const unit = orderUnit?.zh;
  if (orderUnit?.wholePack) return "pack";
  if ((confirmedCount ?? 0) > 1 || getExplicitPackCount(name)) return "pack";
  if (unit && ["中包", "大包", "中盒", "大盒", "箱", "提", "扎"].includes(unit)) return "pack";
  if (unit && ["个", "件", "支", "条", "瓶", "罐", "厅", "杯", "片", "小包", "小盒"].includes(unit)) return "single";
  // Ordinary bag/box/pack can be a single retail unit OR a multipack. Do not guess.
  return "unknown";
}

/** Append only a verified pack count; the supplier's original name stays intact. */
export function formatProductPackName(p: {
  name: string;
  name_en?: string | null;
  description?: string | null;
  subtitle?: string | null;
  units_per_order_pack?: number | null;
  order_pack_inner_unit?: string | null;
  sale_mode?: "single" | "pack" | "unknown";
}, lang: "zh" | "en") {
  const name = lang === "en" ? p.name_en || p.name : p.name;
  const count = p.units_per_order_pack;
  const unit = getOrderUnit(p.description) ?? getOrderUnit(p.subtitle);
  if (count == null || !Number.isInteger(count) || count < 1) {
    // An explicit commercial purchasing unit is a specification even if its count is not known.
    if (p.sale_mode !== "pack" || !unit) return name;
    const suffix = lang === "zh" ? `（按${unit.zh}采购）` : ` (sold per ${unit.en})`;
    return name.includes(suffix.trim()) ? name : name + suffix;
  }
  const inner = p.order_pack_inner_unit?.trim() || "件";
  const suffix = lang === "zh"
    ? `（${count}${inner}/${unit?.zh || "包装"}）`
    : ` (${count} ${UNITS[inner] || "unit"}${count !== 1 ? "s" : ""}/${unit?.en || "pack"})`;
  return name.includes(suffix.trim()) ? name : name + suffix;
}
