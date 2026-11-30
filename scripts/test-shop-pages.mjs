import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
function render(file,{empty=false}={}) {
  let component;
  const item={slug:'test',nameZh:'测试商品',nameEn:'Test product',priceCNY:100,quantity:2,weightKg:1,image:'📦',variantId:'variant',purchaseType:'personal'};
  const items=empty?[]:[item];
  const cart={items,selectedItems:items,selectedCount:items.length,selectedSubtotalCNY:200,selectedWeightKg:2,isSelected:()=>true,serverLineFor:()=>null};
  const deps={
    '@tanstack/react-router':{createFileRoute:()=>config=>{component=config.component;return {useParams:()=>({slug:'test'}),useSearch:()=>({})};},Link:({children})=>React.createElement('a',null,children),useNavigate:()=>()=>{},notFound:()=>Error('missing')},
    '@tanstack/react-start':{useServerFn:f=>f},
    '@tanstack/react-query':{queryOptions:o=>o,useSuspenseQuery:()=>({data:{product:{slug:'test',name:'测试商品',price_cny:100,total_stock:10,images:[],trust_points:[]},variants:[{id:'variant',price_cny:100,stock:10}],related:[]}})},
    '@/lib/cart':{useCart:()=>cart,cartLineKey:i=>i.slug,serverLineTotal:i=>i.line_subtotal_cny},
    '@/lib/i18n':{useApp:()=>({lang:'zh',currency:'CAD',formatPrice:n=>`CA$${n/5}`,cnyToCad:n=>n/5,t:k=>k})},
    '@/lib/shop-public.functions':{getPublicProduct:()=>{},listPublicRoutes:()=>{}},
    '@/lib/shop-adapter':{adaptProduct:()=>({slug:'test',name:{zh:'测试商品',en:'Test'},priceCNY:100,description:{zh:'商品说明',en:'Description'}})},
    '@/integrations/supabase/client':{supabase:{}},
    '@/components/site/ShareButtons':{ShareButtons:()=>null},
    sonner:{toast:{success(){},error(){}}},
  };
  const exports={};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,
    {exports,console,require:id=>id in deps?deps[id]:require(id)});
  return renderToStaticMarkup(React.createElement(component));
}
test('cart supports selected and empty states without route restrictions',()=>{
  assert.match(render('src/routes/cart.tsx'),/仅支付商品款/);
  assert.match(render('src/routes/cart.tsx',{empty:true}),/购物车是空的/);
});
test('checkout renders deferred freight and goods-only payment',()=>{
  const html=render('src/routes/_authenticated/checkout.tsx');
  assert.match(html,/本次仅支付商品款/); assert.match(html,/待定/);
  assert.doesNotMatch(html,/请选择运输线路/);
});
test('product uses unified price and defers logistics',()=>{
  const html=render('src/routes/products.$slug.tsx');
  assert.match(html,/运费、关税待定/); assert.doesNotMatch(html,/运费试算|ptype.personal|ptype.business/);
});
