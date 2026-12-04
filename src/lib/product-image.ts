import { productImageAssets } from "./product-image-assets.ts";

const IMAGE_HOSTS = new Set(["images.frxs.com", "images.erp2.frxs.com"]);

/** Only public supplier product images may use our cache; never signed/user URLs. */
export function supplierImageUrl(src: string): string | null {
  try {
    const url = new URL(src);
    if (url.protocol !== "https:" || !IMAGE_HOSTS.has(url.hostname) || url.port || url.username || url.password || url.hash) return null;
    if (!/^\/Product\/[a-zA-Z0-9/_.-]+\.(?:jpe?g|png|webp|avif|gif)$/i.test(url.pathname)) return null;
    const keys = [...url.searchParams.keys()];
    if (keys.length > 1 || keys.some(key => key !== "x-oss-process")) return null;
    const transform = url.searchParams.get("x-oss-process");
    if (transform && !/^image\/resize,m_(fixed|pad),w_400,h_400(?:,color_[A-Fa-f0-9]{6})?$/.test(transform)) return null;
    return url.href;
  } catch { return null; }
}

export function cachedProductImage(src: string): string {
  const source = supplierImageUrl(src);
  return (source && productImageAssets[source]) || src;
}
