import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { supplierImageUrl } from '../src/lib/product-image.ts';
import { productImageAssets } from '../src/lib/product-image-assets.ts';

// This job reads only the public catalog with the same anonymous key as the storefront.
const client = readFileSync('src/integrations/supabase/client.ts', 'utf8');
const base = client.match(/const SUPABASE_URL = "([^"]+)"/)[1];
const key = client.match(/const SUPABASE_PUBLISHABLE_KEY = "([^"]+)"/)[1];
const urls = new Set();
let products = 0;
for (let offset = 0; ; offset += 500) {
  const query = new URLSearchParams({ select: 'cover_url,images,detail_blocks', status: 'eq.active', order: 'id', limit: '500', offset: String(offset) });
  const response = await fetch(`${base}/rest/v1/products?${query}`, { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error(`Catalog read failed: ${response.status}`);
  const rows = await response.json();
  products += rows.length;
  for (const row of rows) for (const candidate of [row.cover_url, ...(row.images ?? []), ...(row.detail_blocks ?? []).filter(b => b.type === 'image').map(b => b.url)]) {
    const url = typeof candidate === 'string' ? supplierImageUrl(candidate) : null;
    if (url) urls.add(url);
  }
  if (rows.length < 500) break;
}
console.log(JSON.stringify({ products, images: urls.size }));
const manifestPath = 'src/lib/product-image-assets.ts';
const manifest = { ...productImageAssets };
mkdirSync('public/product-images', { recursive: true });
const queue = [...urls];
const errors = [];
let completed = 0, bytes = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
  while (queue.length) {
    const url = queue.shift();
    if (!process.argv.includes('--refresh') && manifest[url] && existsSync('public' + manifest[url])) { completed++; continue; }
    let error;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
        const type = response.headers.get('content-type')?.split(';')[0].toLowerCase();
        const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif' }[type];
        if (!response.ok || !ext) throw Error(`Unexpected response ${response.status} ${type}`);
        const data = Buffer.from(await response.arrayBuffer());
        if (!data.length || data.length > 8 * 1024 * 1024) throw Error('Invalid image size');
        // Content hash permits immutable caching even when a supplier replaces a URL.
        const path = `/product-images/${createHash('sha256').update(data).digest('hex').slice(0, 32)}.${ext}`;
        writeFileSync('public' + path, data);
        manifest[url] = path;
        bytes += data.length;
        error = null;
        break;
      } catch (e) { error = String(e); }
    }
    if (error) errors.push({ url, error });
    completed++;
    if (completed % 100 === 0) console.log(JSON.stringify({ completed, total: urls.size, failed: errors.length }));
  }
}));
writeFileSync(manifestPath, 'export const productImageAssets: Record<string, string> = ' + JSON.stringify(Object.fromEntries(Object.entries(manifest).sort()), null, 2) + ';\n');
writeFileSync('tmp/product-image-sync-report.json', JSON.stringify({ products, images: urls.size, completed, bytes, errors }, null, 2));
console.log(JSON.stringify({ completed, bytes, failed: errors.length }));
if (errors.length) process.exitCode = 1;
