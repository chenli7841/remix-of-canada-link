import { normalizeScanCode } from "./scan-normalize";

/** 把扫描内容还原成数据库里实际存的单号（先精确，再按字母数字容错）；找不到时返回整理后的号码。 */
export async function resolveScanInput(db: any, raw: unknown): Promise<string> {
  const n = normalizeScanCode(raw);
  if (!n) return "";
  const { data, error } = await db.rpc("resolve_scan_code", { _input: n });
  // Never hide ambiguous aliases or a failed lookup behind an exact-match fallback.
  if (error) throw new Error(error.message || "单号识别失败，请稍后重试");
  return typeof data === "string" && data ? data : n;
}
