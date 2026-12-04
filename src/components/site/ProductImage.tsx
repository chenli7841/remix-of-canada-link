import { useState, type ImgHTMLAttributes } from "react";
import { cachedProductImage } from "@/lib/product-image";

export function ProductImage({ src, onError, ...props }: ImgHTMLAttributes<HTMLImageElement> & { src: string }) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const cached = cachedProductImage(src);
  return <img {...props} src={failedSource === src ? src : cached} onError={event => {
    if (cached !== src && failedSource !== src) setFailedSource(src);
    else onError?.(event);
  }} />;
}
