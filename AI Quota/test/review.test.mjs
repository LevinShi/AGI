import test from 'node:test';
import assert from 'node:assert/strict';
import {quotaViews} from '../src/catalog.js';
import {capacityByPool,gradeEstimate,subscriptionValues,availableNow,sortByRecovery,projectAccount,effectiveReset,comparePlans} from '../src/domain.js';
import {createRefreshPolicy,recordRead} from '../src/refresh-policy.mjs';
import {createAgentUsageReaders} from '../src/agent-usage.mjs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
const base={pool:'m',capacity:10000,tokens:1000,spent:10};
const points=[{start:1,end:2,tokens:500,spent:8,uncachedTokens:40},{start:3,end:4,tokens:500,spent:8,uncachedTokens:30}];
test('Plus 单周期的误差带，缓存拆分、模拟和文本等级',()=>{
  const plus=gradeEstimate(base,'chatgpt');
  assert.equal(plus.tier,'B');assert.deepEqual(plus.range,[9090,11112]);
  const full={...base,spent:16,samples:points};
  assert.equal(gradeEstimate(full,'minimax').tier,'A');
  assert.equal(gradeEstimate({...full,cycleEnd:5},'chatgpt').tier,'B');
  assert.equal(gradeEstimate(full,'minimax').uncachedTokens,70);
  for(const other of [{stale:true},{method:'模拟'},{samples:[points[0],points[0]]},{samples:points.map(s=>({...s,uncachedTokens:null}))}]){
    assert.equal(gradeEstimate({...full,...other},'zcode').tier,'B');
  }
  assert.equal(gradeEstimate(full,'cursor').tier,'B');
  assert.equal(gradeEstimate(full,'geminipro').tier,'C');
});
const row=(id,purchaseId=id,providerId=id)=>({id,purchaseId,providerId,purchase:{amount:10,currency:'USD',months:1},pools:[{id:'m'}],cells:{month:{pools:[{id:'m'}]},week:{pools:[]}}});
test('共享取最大、未知只报上限、试用排除、缺失与异种口径不合计，范围重叠标近似',()=>{
 const rows=[{...row('cursor','c'),displayKey:'grok'},row('grokbot','c'),{...row('trial','c'),trial:true},row('single'),row('geminipro','g'),row('antigravity','g'),row('cue','text'),row('unknown','u','antigravity')];
 // Exercise explicit shared/unknown settings separately from the owner's independent pools.
 rows[0].purchase.independence={'cursor.grok':'shared'};
 rows[1].purchase.independence={'grokbot.default':'shared'};
 rows.at(-1).purchase.independence={'unknown.default':'unknown'};
 const data=new Map(rows.map(r=>[r.id,[{...base,capacity:r.id==='cursor'?5000:10000}]]));
 data.delete('trial');
 const v=subscriptionValues(rows,data);
 assert.equal(v.get('c').monthlyTotal,10000);
 assert.equal(v.get('c').overlap,true);
 assert.equal(v.get('g').tier,'C');
 assert.equal(v.get('g').monthlyTotal,null);
 assert.equal(v.get('u').upper,true);
 assert.ok(comparePlans(v.get('single'),v.get('u'))<0);
 assert.ok(comparePlans(v.get('single'),v.get('text'))<0);
 data.delete('cursor');
 assert.equal(subscriptionValues(rows,data).get('c').perDollar,null);
});
test('5h 已空优先显示该重置，异常不给建议',()=>{
 const t=Date.now(),stamp=n=>new Date(t+n).toISOString();
 const account=(pct,status='ready')=>projectAccount({providerId:'antigravity',displayKey:'claude',connection:{status},observedAt:stamp(0),pools:[
   {id:'w',bucket:'week',remainingPercent:80,resetsAt:stamp(30000000)},{id:'s',bucket:'h5',remainingPercent:pct,resetsAt:stamp(60000)}]},t);
 const blocked=account(0),live=account(10),error=account(90,'error');
 assert.equal(availableNow(blocked),0);assert.equal(effectiveReset(blocked).id,'s');
 assert.deepEqual(sortByRecovery([blocked,error,live],'priority',t),[live,blocked,error]);
 assert.equal(error.health,'error');assert.equal(account(0,'auth_required').health,'auth');
 assert.equal(projectAccount({},t).health,'never');
 assert.equal(projectAccount({...live,observedAt:stamp(-86400001)},t).health,'stale');
 assert.equal(projectAccount(live,t+61000).health,'awaiting');
});
test('冷启禁止 B/C、空闲门槛和手动串行',async()=>{
 let clock=0,idle=false,active=0,peak=0;
 const policy=createRefreshPolicy({now:()=>clock,isIdle:()=>idle,hasBrowser:()=>false});
 const run=async()=>{recordRead('read');active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,2));active--;};
 await policy.dispatch('cola',true,run);clock=601000;
 await policy.dispatch('cue',true,run);await policy.dispatch('cursor',true,run);
 assert.deepEqual(policy.audit().counts,{});
 idle=true;await Promise.all(['cola','antigravity','cue','gemini'].map(t=>policy.dispatch(t,true,run)));
 assert.equal(peak,1);assert.equal(policy.audit().events.length,4);
});
test('用量跨进程缓存按区间隔离，缺缓存不启动网页',async()=>{
 const dir=await mkdtemp(tmpdir()+'/quota-cache-'),file=dir+'/usage';
 try{
  const now=Date.parse('2026-12-11T00:00Z'),filter={from:'2026-12-01',to:'2026-12-11'};
  const data={agent:'Cursor',usageAvailable:true,rows:[{tokens:25}],issues:[]};
  await writeFile(file,JSON.stringify([[JSON.stringify(['Cursor',filter.from,filter.to]),{time:now,data}]]));
  const read=createAgentUsageReaders(null,()=>now,undefined,undefined,file);
  assert.deepEqual(await read('Cursor',false,filter),data);
  assert.equal((await read('Cursor',false)).usageAvailable,false);
 }finally{await rm(dir,{recursive:true});}
});

test('同一张账单的六个池各自显示，缺一池不会覆盖同订阅其他池',()=>{
  const rows=[];
  const estimates=new Map();
  for(const [id,bill,windows] of [
    ['cursor','cursor',[['autoPercentUsed','month',500],['apiPercentUsed','month',0]]],
    ['grokbot','cursor',[['grok','week',300]]],
    ['geminipro','geminipro',[['gemini-week','week',null]]],
    ['antigravity','geminipro',[['claude-gpt-week','week',200],['claude-gpt-h5','h5',50],['gemini-h5','h5',100]]]
  ]){
    const pools=windows.map(([id,bucket])=>({id,bucket}));
    rows.push(...quotaViews({...row(id,bill),pools}).map(r=>projectAccount(r)));
    estimates.set(id,windows.map(([pool,bucket,capacity])=>({pool,bucket,capacity})));
  }
  const display=capacityByPool(rows,estimates,'manual');
  assert.equal(display.length,6);
  assert.equal(new Set(display.map(v=>v.key)).size,6);
  assert.deepEqual(display.map(v=>v.row.purchaseId),['cursor','cursor','cursor','geminipro','geminipro','geminipro']);
  assert.equal(display[0].equivalent,500);
  assert.equal(display[1].equivalent,0);
  assert.equal(display[2].windows.week.capacity,300);
  assert.equal(display[3].equivalent,null);
  assert.equal(display[4].windows.h5.capacity,100);
  assert.equal(display[4].equivalent,null);
  assert.equal(display[4].windows.week,undefined);
  assert.equal(display[5].windows.h5.capacity,50);
  assert.equal(display[5].windows.week.capacity,200);
  assert.ok(Math.abs(display[5].equivalent-200*365.2425/84)<1e-8);
  assert.equal(display[5].apiValue.model,'Opus 5.5 Medium');
  assert.ok(display[5].apiValue.mean>0);
  assert.equal(capacityByPool(rows,estimates,'capacity-equivalent-desc')[0].row.id,'grokbot');
  assert.equal(capacityByPool(rows,estimates,'capacity-dollar-desc').at(-1).equivalent,null);
  assert.equal(quotaViews({providerId:'cola'})[0].poolName,'进阶会员卡');
});
