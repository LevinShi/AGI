import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createCapacityCache} from '../src/capacity-cache.mjs';
import {initialAccounts} from '../src/catalog.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'quota-capacity-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  return join(dir,'test.json');
}
const tick = () => new Promise(resolve=>setTimeout(resolve,5));
async function waitFor(fn) {
  for (let n=0;n<300;n++) {
    const result=fn();
    if (result) return result;
    await tick();
  }
  assert.fail('容量读取超时');
}
const account = id => ({id,providerId:id, plan:'Pro',source:id,capacitySubject:'a'.repeat(64),
  pools:[{id:'week',bucket:'week'}],connection:{status:'ready'}});
const estimate = (id,cap=123) => ({id,items:[{pool:'week',capacity:cap,referenceModel:'Opus 5.5 Medium'}]});

test('publishes fast rows independently, persists the last good pool after failure, and separates changed account identities',async t=>{
  const path=await fixture(t);
  let release, clock=Date.now();
  const accounts=[account('devin'),account('gemini')];
  const state={accounts,history:[{id:'devin',provider:'devin',plan:'Pro',capacitySubject:'a'.repeat(64),at:clock}]};
  const snapshot=()=>state;
  const options={path,snapshot,now:()=>clock};
  let cache=await createCapacityCache({...options, calculate:async (_accounts,_samples,_now,id)=>{
    if (id==='gemini') await new Promise(resolve=>{release=resolve;});
    return estimate(id);
  }});
  const first=cache.report();
  assert.deepEqual(first.refreshing,['devin','gemini']);
  assert.equal(first.accounts[0].sampleCount,1);
  const partial=await waitFor(()=>{const r=cache.report();return r.refreshing.length===1 && r;});
  assert.equal(partial.accounts[0].items[0].capacity,123);
  release();
  await waitFor(()=>!cache.report().pending);
  await cache.close();
  assert.equal((await stat(path)).mode & 0o777,0o600);
  let mode='temporary', calls=0;
  cache=await createCapacityCache({...options,calculate:async (_a,_h,_t,id)=>{
    calls++;
    return {id,items:[{pool:'week',referenceModel:'Opus 5.5 Medium',transient:mode==='temporary',reason:'样本缺失'}]};
  }});
  assert.equal(cache.report().pending,false);
  assert.equal(calls,0);
  cache.report({force:true});
  await waitFor(()=>!cache.report().pending);
  const retained=cache.report().accounts[0].items[0];
  assert.equal(retained.capacity,123); assert.ok(retained.stale);
  accounts[0].capacitySubject='b'.repeat(64);
  const changed=cache.report().accounts[0];
  assert.equal(changed.sampleCount,0);assert.equal(changed.items.length,0);
  mode='insufficient';
  await waitFor(()=>!cache.report().pending);
  assert.equal(cache.report().accounts[0].items[0].capacity,undefined);
  cache.report({force:true});
  await waitFor(()=>!cache.report().pending);
  assert.equal(cache.report().accounts[1].items[0].capacity,undefined);
  await cache.close();
});

test('capacity worker skips hidden, disconnected, disabled and demo sources',async t=>{
  const accounts=[{...account('gemini'),visible:false},{...account('muse'),connection:{status:'disconnected'}},
    {...account('cue'),capacityEnabled:false},{...account('devin'),source:'demo'}];
  const cache=await createCapacityCache({path:await fixture(t),snapshot:()=>({accounts,history:[]}),calculate:()=>assert.fail('unexpected read')});
  const r=cache.report();
  assert.equal(r.accounts.length,3);assert.ok(!r.pending);
  await cache.close();
});

test('existing snapshots migrate on startup; periodic captures respect visibility, disconnect and restarts',async t=>{
  const {createService}=await import('../src/service.mjs');
  const path=await fixture(t), accounts=initialAccounts();
  let clock=Date.now(), reads=0;
  Object.assign(accounts.find(a=>a.id==='gemini'),{
    ...account('gemini'),observedAt:new Date(clock).toISOString(),
    pools:[{id:'gemini-h5',bucket:'h5',remainingPercent:70}],connection:{type:'gemini',status:'ready'},
  });
  const initial={id:'chatgpt',provider:'chatgpt',pool:'codex-primary',bucket:'week',plan:'Pro',at:clock-90000,used:27};
  await writeFile(path,JSON.stringify({version:4,accounts,enabled:['gemini'],capacityHistory:[initial],paReadersMigration:true,
    devinMigration:true,geminiProMigration:true,paMigration:true}));
  const options={now:()=>clock};
  const adapters={gemini:async a=>{
    reads++;return {...a,source:'gemini',observedAt:new Date(clock).toISOString(),connection:{type:'gemini',status:'ready'}};
  }};
  let service=await createService(path,adapters,options);
  const file=path+'.capacity-samples.json';
  assert.ok(JSON.parse(await readFile(file)).samples.find(s=>s.id==='chatgpt'));
  clock+=86400000-1;await service.tick();assert.equal(reads,0);
  clock++;await service.tick();assert.equal(reads,1);
  service.close();
  service=await createService(path,adapters,options);
  await service.tick();assert.equal(reads,1);
  await service.setVisible([]);clock+=86400000;await service.tick();assert.equal(reads,1);
  await service.setVisible(['gemini']);await service.tick();assert.equal(reads,2);
  const samples=service.capacityHistory().filter(s=>s.id==='gemini');
  assert.equal(samples.length,3);
  await service.disconnect('gemini');clock+=48*3600000;await service.tick();assert.equal(reads,2);
  assert.equal((await stat(file)).mode & 0o777,0o600);
  service.close();
});

test('Gemini subjects stay bound across refresh and restart, distinct from the other subscription, until explicitly disconnected', async t=>{
  const {createService}=await import('../src/service.mjs');
  const file=await fixture(t);
  let subject='a'.repeat(64), balance=90, now=Date.now();
  const adapters=Object.fromEntries(['gemini','geminipro'].map(provider=>[provider,async a=>({
    ...a,source:provider,capacitySubject:subject,observedAt:new Date(now).toISOString(),
    pools:[{id:'week',bucket:'week',remainingPercent:balance}],connection:{type:provider,status:'ready'},
  })]));
  let svc=await createService(file,adapters,{now:()=>now});
  const row=id=>svc.snapshot().accounts.find(a=>a.id===id);
  await svc.connect('gemini','gemini');
  await svc.connect('geminipro','geminipro');
  assert.equal(row('geminipro').connection.status,'auth_required');
  assert.equal(row('geminipro').pools.length,0);
  subject='b'.repeat(64);await svc.refresh('geminipro',true);
  assert.equal(row('geminipro').connection.status,'ready');
  now+=60000;balance=40;subject='c'.repeat(64);
  await svc.refresh('gemini',true);
  assert.equal(row('gemini').connection.status,'auth_required');
  assert.equal(row('gemini').pools[0].remainingPercent,90);
  assert.equal(row('gemini').capacitySubject,'a'.repeat(64));
  subject=undefined;await svc.refresh('gemini',true);assert.equal(row('gemini').capacitySubject,'a'.repeat(64));
  await svc.disconnect('gemini');svc.close();svc=await createService(file,adapters,{now:()=>now});
  subject='b'.repeat(64);await svc.connect('gemini','gemini');
  assert.equal(row('gemini').connection.status,'auth_required');
  subject='c'.repeat(64);await svc.refresh('gemini',true);
  assert.equal(row('gemini').capacitySubject,subject);assert.equal(row('gemini').pools[0].remainingPercent,40);
  assert.equal(svc.capacityHistory().filter(s=>s.id==='gemini' && s.capacitySubject==='b'.repeat(64)).length,0);
  svc.close();
});

test('manual recalculation shares one batch and peeks never trigger work',async t=>{
  const accounts=[account('cursor'),account('grokbot')],calls=[];
  const cache=await createCapacityCache({path:await fixture(t),snapshot:()=>({accounts,history:[]}),
    calculate:async (_a,_h,_t,id)=>{calls.push(id);await tick();return estimate(id)}});
  assert.equal(cache.peek().pending,false);
  const [a,b]=await Promise.all([cache.recalculate(),cache.recalculate()]);
  assert.deepEqual(calls.sort(),['cursor','grokbot']);
  assert.deepEqual(a,b);assert.equal(a.pending,false);
  assert.equal(cache.peek().accounts[1].items[0].capacity,123);
  await cache.close();
});

test('local billing samples survive restart, cannot cross plans, and never require an online reader',async t=>{
  const {createBillingSamples}=await import('../src/billing-samples.mjs');
  const path=await fixture(t),a=account('grokbot'),w={start:10,end:50};
  const cache=await createBillingSamples(path);
  await cache.store(a,[{...w,rows:[{model:'grok-bot-default',tokens:111}]}]);
  const restored=await createBillingSamples(path);
  assert.equal(restored.read(a)[0].rows[0].tokens,111);
  assert.equal(restored.read({...a,plan:'new'}),undefined);
  assert.equal(restored.read({...a,capacitySubject:'other'}),undefined);
});
