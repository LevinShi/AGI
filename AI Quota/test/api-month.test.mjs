import test from 'node:test';
import assert from 'node:assert/strict';
import {monthlyApiValue} from '../src/domain.js';
import {agyWeek} from '../src/token-capacity.mjs';
import {webTextCapacity} from '../src/text-capacity.mjs';
test('monthly API value uses model rates and split, independent of purchase',()=>{
 const v=monthlyApiValue({providerId:'devin'},{tokens:100,uncachedTokens:50,outputTokens:10},[1e6,3e6]);
 assert.ok(Math.abs(v.mean-7.4)<1e-8);
 assert.ok(Math.abs(v.half-3.7)<1e-8);
 assert.equal(monthlyApiValue({providerId:'cue'},{},[1,2]),null);
});
test('rounded weekly countdowns pair without crossing a recharge',async()=>{
 const s=(at,used,reset)=>({at,used,reset});
 const rows=[s(1,0,100),s(1000,6,1e8),s(5000,20,1e8+2000000)];
 const v=await agyWeek(rows,async w=>{
  assert.equal(w.start,1001);
  return {issues:[],rows:[{model:'gemini-4-neon',tokens:140,uncachedTokens:30,outputTokens:10},{model:'claude',tokens:200}]};
 });
 assert.equal(v.capacity,1000);
 assert.equal(await agyWeek([rows[1],s(5000,2,1e8)],()=>{}),null);
});
test('web estimate uses only paired account and observed replies for that week',async()=>{
 const account={id:'g',providerId:'geminipro',capacitySubject:'a',plan:'Pro',webTextMeter:{subject:'a',kind:'prompt',coverage:'partial',from:0,to:5000,events:[10,20,30,0].map((outputTokens,i)=>({at:1000+i,tokens:5,precisionMs:1,outputTokens}))}};
 const p={id:'gemini-week',bucket:'week'};
 const sample={id:'g',provider:'geminipro',pool:p.id,plan:'Pro',reset:604800000,at:4500,used:4,capacitySubject:'a'};
 const read=r=>webTextCapacity(account,p,[r]);
 assert.equal((await read(sample)).capacity,2500);
 assert.equal((await read({...sample,capacitySubject:'b'})).capacity,undefined);
 assert.equal((await read({...sample,used:0})).capacity,undefined);
});
import {capacityByPool,formatApiValue} from '../src/domain.js';
test('monthly value and per dollar both inherit the half-width, free has no ratio',()=>{
 const rows=[0,100,10].map(amount=>({id:String(amount),providerId:'devin',pools:[{id:'m',bucket:'month'}],purchase:{amount,currency:'USD',months:1}}));
 const views=capacityByPool(rows,new Map(rows.map(r=>[r.id,[{pool:'m',capacity:1e6}]])),'capacity-return-desc');
 assert.deepEqual(views.map(v=>v.row.id),['10','100','0']);
 assert.equal(views[2].apiReturn,null);
 assert.equal(views[0].apiReturn.half,views[0].apiValue.half/10);
 assert.equal(views[0].apiReturn.mean,views[0].apiValue.mean/10);
 assert.match(formatApiValue(views[0].monthlyWan),/100 ± 20/);
});
import {cursorCsvRows} from '../src/agent-usage.mjs';
import {cursorGrokMonth} from '../src/reference-capacity.mjs';
test('Cursor combined write column reconciles, excluding bot in the 4.7 pool',()=>{
 const rows=cursorCsvRows('Date,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens\n2026-10-01,Included,grok-4.7-high,40,30,50,10,100',0,Date.now()+1e12,true,true);
 assert.equal(rows[0].uncachedTokens,40);
 assert.equal(rows[0].outputTokens,10);
 const account={providerId:'cursor',source:'cursor',id:'c',plan:'pro',pools:[{id:'autoPercentUsed',resetsAt:new Date(4000).toISOString()}]};
 const record={id:'c',subject:null,plan:'pro',nextReset:4000,reset:3000,start:1,end:2000,spent:10,rows:[...rows,{model:'grok-bot-default',tokens:9000}]};
 assert.equal(cursorGrokMonth(account,record)[0].capacity,1000);
});
