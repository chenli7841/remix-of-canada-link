/** Explicit commercial billing volume does not overwrite measured dimensions. */
export function reportedWaybillVolumeM3(w: any): number {
  const override = w.weight_snapshot?.billing_volume_m3;
  if (override != null && Number.isFinite(Number(override)) && Number(override) >= 0) return Number(override);
  return Number(w.length_cm ?? 0) * Number(w.width_cm ?? 0) * Number(w.height_cm ?? 0) / 1e6;
}
