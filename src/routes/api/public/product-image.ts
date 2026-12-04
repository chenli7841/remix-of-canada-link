import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/product-image")({
  server: { handlers: { GET: async ({ request }) => {
    const { serveProductImage } = await import("@/lib/product-image-cache.server");
    const cache = (globalThis as typeof globalThis & { caches?: CacheStorage & { default?: Cache } }).caches?.default;
    return serveProductImage(request, cache);
  } } },
});
