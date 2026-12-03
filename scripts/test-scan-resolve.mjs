import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
function load(file, require = () => {}) {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { module, exports: module.exports, require, Error });
  return module.exports;
}
const normalize = load('src/lib/scan-normalize.ts');
const { resolveScanInput } = load('src/lib/scan-resolve.server.ts', () => normalize);
test('old labels normalize and resolve to the canonical number', async () => {
  const result = await resolveScanInput({ rpc: async (name, args) => {
    assert.equal(name, 'resolve_scan_code');
    assert.equal(args._input, 'SCHP020060912583');
    return { data: 'SCHP020062609110002', error: null };
  } }, ' ｓｃｈｐ ０２００６０９１２５８３ ');
  assert.equal(result, 'SCHP020062609110002');
});
test('ambiguous aliases cannot fall through to another lookup', async () => {
  await assert.rejects(resolveScanInput({ rpc: async () => ({ error: { message: 'multiple matches' } }) }, 'old'), /multiple matches/);
});
test('transport failures do not silently reuse an old number', async () => {
  await assert.rejects(resolveScanInput({ rpc: async () => { throw Error('offline'); } }, 'old'), /offline/);
});
test('unknown codes remain normalized for existing intake behavior', async () => {
  assert.equal(await resolveScanInput({ rpc: async () => ({data: 'NEW123'}) }, ' new 123 '), 'NEW123');
});
