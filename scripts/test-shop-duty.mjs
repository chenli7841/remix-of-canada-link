import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const exports = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/duty.server.ts','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText,{exports,console});
function database({version=2,customs=true}={}) {
  return { from(table) {
    const filters={}; let head=false;
    const query={select(_cols,options){head=!!options?.head;return this;},eq(k,v){filters[k]=v;return this;},in(){return this;},
      async maybeSingle(){return {data: table==='orders'?{id:'order',route_id:'route',shop_billing_version:version}:table==='app_settings'?{value:{cny_per_cad:5}}:{enabled:customs,threshold_cad:0}};},
      then(resolve){
        const data=table==='order_items'?(filters.waybill_id?[]:[{id:'item',name_zh:'杯子',quantity:10,subtotal_cny:1000,product_id:'product',hs_code:'123'}]):
          table==='products'?[{id:'product',hs_code:'123',customs_mfn_rate:0.99}]:
          table==='hs_codes'?[{hs_code:'123',mfn_rate:0.1,gst_rate:0.05,anti_dumping_rate:0}]:[];
        return Promise.resolve({data,count:head?2:undefined,error:null}).then(resolve);
      }}; return query;
  }};
}
test('new shop split waybills tax only their allocated goods, using route and HS library',async()=>{
  const admin=database();
  const a=await exports.computeOrderWaybillDutyBreakdown(admin,{id:'a',order_id:'order',items_summary:[{order_item_id:'item',quantity:4,subtotal_cny:400}]});
  const b=await exports.computeOrderWaybillDutyBreakdown(admin,{id:'b',order_id:'order',items_summary:[{order_item_id:'item',quantity:6,subtotal_cny:600}]});
  assert.equal(a.declared_cad+b.declared_cad,200);
  assert.equal(a.duty_cad+b.duty_cad,30);
  assert.equal(a.items[0].quantity_per_waybill+b.items[0].quantity_per_waybill,10);
});
test('route with included customs charges no extra duty',async()=>{
  const result=await exports.computeOrderWaybillDutyBreakdown(database({customs:false}),{id:'a',order_id:'order',items_summary:[{order_item_id:'item',quantity:10,subtotal_cny:1000}]});
  assert.equal(result.duty_cad,0);
});
test('missing split allocation fails instead of charging all goods twice',async()=>{
  await assert.rejects(()=>exports.computeOrderWaybillDutyBreakdown(database(),{id:'a',order_id:'order'}),/尚未分配物品/);
  await assert.rejects(()=>exports.computeOrderWaybillDutyBreakdown(database({version:1}),{id:'a',order_id:'order'}),/不能把整单商品重复计税/);
});
