import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
function load(file,require=()=>({})){const module={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{module,exports:module.exports,require,Error});return module.exports;}
const {optimizeDriverStops,pendingRouteStops}=load('src/lib/driver-route-planner.ts');
const {driverTripPrintHtml}=load('src/lib/driver-trip-print.ts',()=>({stopLabel:i=>String.fromCharCode(65+i)}));
test('Google ordering retains all parcels and chains sheets',async()=>{
 const stops=Array.from({length:24},(_,i)=>({address:`Address ${i}`,customers:[{ids:[String(i)]}]}));const calls=[];
 const result=await optimizeDriverStops(stops,'Origin',async input=>{calls.push(input);return {order:input.addresses.map((_,i)=>i).reverse(),map:'map'};});
 assert.equal(calls.length,2);assert.equal(calls[0].optimize,true);assert.equal(calls[1].origin,'Address 0');assert.equal(calls[1].keepFirst,true);
 assert.equal(result.route.plans.flatMap(p=>p.stops).length,24);assert.equal(result.route.plans[0].stops[0],stops[20]);
});
test('bad Google results and missing maps cannot be saved',async()=>{
 for(const response of [{order:[0,0],map:'map'},{order:[0,1],map:null}]) await assert.rejects(optimizeDriverStops([{address:'a'},{address:'b'}],'origin',async()=>response));
});
test('replan keeps only pending parcels and merges equal addresses',()=>{
 const route={plans:[{stops:[{address:'A',customers:[{ids:['one','done'],groups:[{ids:['one','done']}]}]},{address:'a',customers:[{ids:['two']}]}]}]};
 const stops=pendingRouteStops(route,new Set(['one','two']));assert.equal(stops.length,1);assert.deepEqual(Array.from(stops[0].customers.flatMap(c=>c.ids)),['one','two']);
 assert.throws(()=>pendingRouteStops(route,new Set(['missing'])));
});
test('Letter print breaks large customers into bounded rows and separates maps',()=>{
 const items=Array.from({length:76},(_,i)=>({queue_id:String(i),sequence:i+1,unit:{status:'pending',code:`TEST${i}`}}));
 const trip={driver_name:'Test',items,route:{plans:[{origin:'Origin',stops:[{address:'Long address',customers:[{customer_code:'00000',name:'<Test>',phone:'123',ids:items.map(i=>i.queue_id)}]}]}]}};
 const html=driverTripPrintHtml(trip,['data:image/png;base64,AAAA'],s=>s,'Test');
 assert.match(html,/size:Letter portrait/);assert.match(html,/class="map-page"/);assert.match(html,/<\/table><\/section><section class="map-page">/);assert.equal((html.match(/<tr><td>/g)||[]).length,19);assert.match(html,/&lt;Test&gt;/);
 for(const item of items)assert.equal(html.split(` · ${item.unit.code} · `).length-1,1);
});
