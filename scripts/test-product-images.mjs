import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { supplierImageUrl, cachedProductImage } from '../src/lib/product-image.ts';
import { productImageAssets } from '../src/lib/product-image-assets.ts';

test('only supplier product images use local CDN assets', () => {
  assert.ok(Object.keys(productImageAssets).length > 0);
  for (const [source, path] of Object.entries(productImageAssets)) {
    assert.equal(supplierImageUrl(source), source);
    assert.equal(cachedProductImage(source), path);
    assert.match(path, /^\/product-images\/[a-f0-9]{32}\.(jpg|png|webp|avif|gif)$/);
  }
});
test('every referenced image exists and matches its immutable content hash', () => {
  for (const path of new Set(Object.values(productImageAssets))) {
    const data = readFileSync('public' + path);
    assert.ok(data.length > 0 && data.length <= 8 * 1024 * 1024);
    assert.equal(createHash('sha256').update(data).digest('hex').slice(0, 32), path.split('/').at(-1).split('.')[0]);
  }
});
test('unknown and non-supplier images retain their original URL', () => {
  for (const src of ['/local.jpg', 'https://example.com/image.jpg', 'https://images.frxs.com/Product/not-synced.jpg', 'https://images.frxs.com/Product/a.jpg?token=private']) assert.equal(cachedProductImage(src), src);
  for (const src of ['http://images.frxs.com/Product/a.jpg', 'https://images.frxs.com.evil.test/Product/a.jpg', 'https://user:pass@images.frxs.com/Product/a.jpg', 'https://127.0.0.1/Product/a.jpg']) assert.equal(supplierImageUrl(src), null);
});
