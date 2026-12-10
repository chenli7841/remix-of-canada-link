import fs from 'node:fs';
import ts from 'typescript';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const require = createRequire(import.meta.url);
let queries = [];
function load(file) {
  const exports = {};
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX}}).outputText;
  new Function('exports','require',js)(exports, name => {
    if (name === '@tanstack/react-query') return {useQuery: options => {queries.push(options);return {data:[]};}, useQueryClient:()=>({})};
    if (name === '@tanstack/react-start') return {useServerFn:()=>()=>{throw new Error('Unexpected photo request');}};
    if (name.includes('driver-language')) return {useDriverLanguage:()=>({t:s=>s})};
    if (name === '@/lib/auth') return {useAuth:()=>({user:{id:'driver'}})};
    if (name.startsWith('@/') || name === './DeliveryPhotoViewer') return {};
    return require(name);
  });
  return exports;
}
const {CargoPhotos} = load('src/components/CargoPhotos.tsx');
const html = renderToStaticMarkup(React.createElement('div', null,
  Array.from({length:500}, (_,i)=>React.createElement(CargoPhotos,{key:i,kind:'carton',refId:String(i),lazy:true,canUpload:true}))));
assert.equal(queries.length,500);
assert.ok(queries.every(q=>q.enabled === false && !q.refetchInterval && q.refetchOnWindowFocus === false));
assert.equal((html.match(/查看 \/ 上传货物照片/g)||[]).length,500);
assert.ok(!html.includes('<img'));
queries=[];
const {DeliveryBatchPhotos} = load('src/components/admin/DeliveryBatchPhotos.tsx');
renderToStaticMarkup(React.createElement(DeliveryBatchPhotos,{batchId:'batch',customerCode:'08642',lazy:true}));
assert.equal(queries[0].enabled,false);
assert.ok(!queries[0].refetchInterval);
console.log('PASS: 500 closed cargo photo panels and closed batch photos schedule zero reads or polling');
