import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import ts from 'typescript';

const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpile(source, { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 })).toString('base64');
const helperUrl = moduleUrl(readFileSync('src/lib/product-image.ts', 'utf8'));
const { supplierImageUrl, cachedProductImage } = await import(helperUrl);
const { serveProductImage } = await import(moduleUrl(readFileSync('src/lib/product-image-cache.server.ts', 'utf8').replace('"./product-image"', JSON.stringify(helperUrl))));
const source = 'https://images.frxs.com/Product/2026/1/8/test.jpg?x-oss-process=image/resize,m_fixed,w_400,h_400';
const request = () => new Request('https://shopper.epluscanada.com' + cachedProductImage(source));

test('only public supplier images are accepted', () => {
  assert.equal(supplierImageUrl(source), new URL(source).href);
  for (const invalid of ['http://images.frxs.com/Product/a.jpg', 'https://images.frxs.com.evil.test/Product/a.jpg', 'https://user:pass@images.frxs.com/Product/a.jpg', 'https://images.frxs.com/Product/a.svg', 'https://images.frxs.com/Product/a.jpg?token=secret', 'https://127.0.0.1/Product/a.jpg']) assert.equal(supplierImageUrl(invalid), null);
  assert.equal(cachedProductImage('/local.jpg'), '/local.jpg');
});
test('invalid input never triggers a fetch', async () => {
  const response = await serveProductImage(new Request('https://shopper.epluscanada.com/api/public/product-image?src=http://localhost'), undefined, () => { throw Error('must not fetch'); });
  assert.equal(response.status, 400);
});
test('second request hits cache with identical bytes and no upstream cookies', async () => {
  const saved = new Map();
  const cache = { match: async key => saved.get(key.url)?.clone(), put: async (key, value) => { saved.set(key.url, value); } };
  let calls = 0;
  const fetchImage = async (url, options) => {
    calls++;
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, undefined);
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/jpeg', 'Set-Cookie': 'private=yes' } });
  };
  const miss = await serveProductImage(request(), cache, fetchImage);
  assert.equal(miss.headers.get('X-Product-Image-Cache'), 'MISS');
  assert.equal(miss.headers.get('set-cookie'), null);
  const hit = await serveProductImage(request(), cache, fetchImage);
  assert.equal(hit.headers.get('X-Product-Image-Cache'), 'HIT');
  assert.deepEqual([...new Uint8Array(await hit.arrayBuffer())], [1, 2, 3]);
  assert.equal(calls, 1);
});
test('origin errors and oversized images are not cached', async () => {
  const cache = { match: async () => undefined, put: async () => assert.fail('must not cache') };
  for (const response of [new Response('html', { headers: { 'content-type': 'text/html' } }), new Response('bad', { status: 404 }), new Response('large', { headers: { 'content-type': 'image/jpeg', 'content-length': '9000000' } })]) {
    const result = await serveProductImage(request(), cache, async () => response);
    assert.ok(result.status >= 400);
    assert.equal(result.headers.get('cache-control'), 'no-store');
  }
  assert.equal((await serveProductImage(request(), cache, async () => { throw Error('redirect or network failure'); })).status, 502);
});
test('cache outage still delivers image', async () => {
  const cache = { match: async () => { throw Error('down'); }, put: async () => { throw Error('down'); } };
  assert.equal((await serveProductImage(request(), cache, async () => new Response('image', { headers: { 'content-type': 'image/png' } }))).status, 200);
});
