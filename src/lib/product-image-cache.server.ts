import { supplierImageUrl } from "./product-image";

type EdgeCache = Pick<Cache, "match" | "put">;
const MAX_BYTES = 8 * 1024 * 1024;
const fail = (status: number, reason = "invalid-source") => new Response(null, { status, headers: { "Cache-Control": "no-store", "X-Product-Image-Error": reason } });

export async function serveProductImage(request: Request, cache?: EdgeCache, fetchImage: typeof fetch = fetch): Promise<Response> {
  const incoming = new URL(request.url);
  const source = supplierImageUrl(incoming.searchParams.get("src") ?? "");
  if (!source) return fail(400);
  const key = new Request(`${incoming.origin}/api/public/product-image?src=${encodeURIComponent(source)}`);
  try {
    const hit = await cache?.match(key);
    if (hit) {
      const response = new Response(hit.body, hit);
      response.headers.set("X-Product-Image-Cache", "HIT");
      return response;
    }
  } catch { /* A cache failure must not prevent origin delivery. */ }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const upstream = await fetchImage(source, { redirect: "error", signal: controller.signal, headers: { Accept: "image/avif,image/webp,image/*" } });
    const type = upstream.headers.get("content-type")?.split(";")[0].toLowerCase();
    if (!upstream.ok || !upstream.body || !type || !/^image\/(jpeg|png|webp|avif|gif)$/.test(type)) {
      await upstream.body?.cancel();
      return fail(502, !upstream.ok ? `upstream-${upstream.status}` : `unsupported-${type ?? "empty"}`);
    }
    if (Number(upstream.headers.get("content-length")) > MAX_BYTES) {
      await upstream.body.cancel();
      return fail(413, "too-large");
    }
    const reader = upstream.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); return fail(413, "too-large"); }
      chunks.push(value);
    }
    if (!size) return fail(502, "empty-image");
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const response = new Response(bytes, { headers: {
      "Content-Type": type,
      "Content-Length": String(size),
      "Cache-Control": "public, max-age=86400, s-maxage=604800",
      "X-Content-Type-Options": "nosniff",
      "X-Product-Image-Cache": cache ? "MISS" : "BYPASS",
    } });
    // Await insertion so a subsequent request can immediately use the cached copy.
    try { await cache?.put(key, response.clone()); } catch { /* Serve the image even when cache storage is unavailable. */ }
    return response;
  } catch { return fail(502, controller.signal.aborted ? "timeout" : "fetch-failed"); }
  finally { clearTimeout(timeout); }
}
