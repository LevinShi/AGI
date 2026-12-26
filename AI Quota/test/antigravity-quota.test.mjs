import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {initialAccounts} from '../src/catalog.js';
import {readAntigravityQuota} from '../src/antigravity-quota.mjs';
import {createService} from '../src/service.mjs';
const panel='Gemini Models Weekly limit 93 % left Resets in 6d 20h 5h limit 72 % left Resets in 1h 18m\nClaude and GPT models Weekly limit 100 % left 5h limit 100 % left';
const original=initialAccounts().find(a=>a.id==='antigravity');
test('observed View Usage labels stay assigned to their distinct groups and windows',async()=>{
  const result=await readAntigravityQuota(original,async()=>({stdout:panel}));
  assert.equal(result.source,'antigravity');
  assert.deepEqual(result.pools.map(p=>[p.id,p.remainingPercent,Boolean(p.resetsAt)]),[
    ['gemini-week',93,true],['gemini-h5',72,true],['claude-gpt-week',100,false],['claude-gpt-h5',100,false]]);
  const single=await readAntigravityQuota(original,async()=>({stdout:panel.split('\n')[0]}));
  assert.equal(single.pools.find(p=>p.id==='claude-gpt-week').refreshFailed,true);
  await assert.rejects(readAntigravityQuota(original,async()=>({stdout:'Gemini Models loading'})),/配对/);
});
test('official Settings rows can insert a countdown before the percentage',async()=>{
  const text='Gemini Models Weekly Limit Remaining You have used some of your weekly limit, it will fully refresh in 6 days, 20 hours. 93% Five Hour Limit Remaining You have used some of your 5-hour limit, it will fully refresh in 1 hour, 7 minutes. 72% Claude and GPT models Weekly Limit Remaining 100% Five Hour Limit Remaining 100%';
  const result=await readAntigravityQuota(original,async()=>({stdout:text}));
  assert.deepEqual(result.pools.map(p=>p.remainingPercent),[93,72,100,100]);
  const at=Date.parse(result.observedAt);
  assert.equal(Date.parse(result.pools[0].resetsAt)-at,(6*24+20)*3600000);
  assert.equal(Date.parse(result.pools[1].resetsAt)-at,67*60000);
});
test('legacy pasted account is sampled on startup, every 24 hours, and respects disconnect on restart',async()=>{
  const path=join(await mkdtemp(join(tmpdir(),'qd-ag-')),'records.json');
  const a=await readAntigravityQuota(original,async()=>({stdout:panel}));
  let now=Date.now(),calls=0;
  const adapters={antigravity:async()=>{calls++;return {...a,observedAt:new Date(now).toISOString()}}};
  await writeFile(path,JSON.stringify({version:4,accounts:[{...a,source:'pagecopy',connection:{type:'pagecopy',status:'ready'}}],enabled:[],paMigration:true,paReadersMigration:true,geminiProMigration:true,devinMigration:true}));
  const service=await createService(path,adapters,{now:()=>now});
  await service.tick();await service.tick();assert.equal(calls,1);
  now+=30*60000;await service.tick();assert.equal(calls,1);
  now+=86400000-30*60000;await service.tick();assert.equal(calls,2);
  assert.equal(service.snapshot().accounts[0].source,'antigravity');
  await service.disconnect(a.id);service.close();
  const restarted=await createService(path,adapters,{now:()=>now+86400000});
  await restarted.tick();assert.equal(calls,2);restarted.close();
  assert.equal(JSON.parse(await readFile(path,'utf8')).antigravityReaderMigration,true);
});

test('five-hour lockout countdown does not overwrite the weekly reset',async()=>{
  const text='Gemini Models Weekly Limit Remaining 98% Five Hour Limit Remaining 84% Claude and GPT models Weekly Limit Remaining You have hit your 5-hour limit, so the weekly limit does not currently apply. Your 5-hour limit will refresh in 3 hours, 41 minutes. 23% Five Hour Limit Remaining You have hit your 5-hour limit, it will refresh in 3 hours, 41 minutes. 0%';
  const result=await readAntigravityQuota(original,async()=>({stdout:text}));
  const [, ,week,short]=result.pools;
  assert.equal(week.remainingPercent,23);
  assert.equal(week.resetsAt,null);
  assert.equal(short.remainingPercent,0);
  assert.equal(Date.parse(short.resetsAt)-Date.parse(result.observedAt),221*60000);
});

test('weekly lockout suppresses only the inactive 5h reading, including after a previous success',async()=>{
  const text='Gemini Models Weekly Limit Remaining You have used some of your weekly limit, it will fully refresh in 9 hours, 16 minutes. 35% Five Hour Limit Remaining You have used some of your 5-hour limit, it will fully refresh in 4 hours, 39 minutes. 100% Claude and GPT models Weekly Limit Remaining You have hit your weekly limit, it refreshes in 6 days, 7 hours. 0% Five Hour Limit Remaining You have hit your weekly limit, the 5-hour limit does not currently apply. Your weekly limit will fully refresh in 6 days, 7 hours.';
  const previous=await readAntigravityQuota(original,async()=>({stdout:panel}));
  const read=stdout=>readAntigravityQuota(previous,async()=>({stdout}));
  const result=await read(text);
  const at=Date.parse(result.observedAt);
  assert.deepEqual(result.pools.map(p=>[p.id,p.remainingPercent,(Date.parse(p.resetsAt)-at)/60000]),[
    ['gemini-week',35,556],['gemini-h5',100,279],['claude-gpt-week',0,9060]]);
  for(const [input,failed] of [[text.replace(' 0%',' 1%'),'claude-gpt'],[text.replace('does not currently apply','loading'),'claude-gpt'],[text.replace('35%',''),'gemini']]){
    const partial=await read(input);
    assert.equal(partial.connection.status,'ready');
    for(const p of partial.pools){
      assert.equal(!!p.refreshFailed,p.id.startsWith(failed));
      if(p.refreshFailed)assert.equal(p.observedAt,previous.observedAt);
    }
  }
  assert.equal((await readAntigravityQuota(result,async()=>({stdout:panel}))).pools.length,4);
});

test('Cola accepts renamed monthly credits without counting permanent credits',async()=>{
  const {parseSubscriptionPage}=await import('../src/subscription-page.js');
  const p=parseSubscriptionPage('cola','进阶会员卡\n月度积分\n到期时间 2027-01-11\n已用 5,736 / 共 33,000 剩余 27,264\n永久积分 剩余 1500',Date.UTC(2026,11,20)).pools[0];
  assert.equal(p.remaining,27264);
  assert.equal(p.resetDay,'2027-01-11');
});

test('AGY compares the observed login with the Pro binding and rejects a different account',async t=>{
 const path=join(await mkdtemp(join(tmpdir(),'qd-ag-match-')),'records.json');
 const pro=initialAccounts().find(a=>a.providerId==='geminipro');
 const login='a'.repeat(64);
 let subject=login;
 const ag=await readAntigravityQuota(original,async()=>({stdout:"account "+subject+"\n"+panel}));
 await writeFile(path,JSON.stringify({version:4,accounts:[pro,ag],geminiBindings:{[pro.id]:login},enabled:[ag.id],paMigration:true,paReadersMigration:true,geminiProMigration:true,devinMigration:true}));
 const service=await createService(path,{antigravity:async()=>({...ag,agyLogin:subject})},{now:()=>Date.now()+60000});
 t.after(()=>service.close());
 const snap=()=>service.snapshot().accounts.find(a=>a.id===ag.id);
 assert.equal(snap().verifiedSubject,true);
 assert.equal(snap().agyLogin,undefined);
 subject='b'.repeat(64);
 await service.refresh(ag.id);
 assert.equal(snap().connection.status,'auth_required');
});

test('AG full pools need no timer; either family can refresh alone with its own timestamp',async()=>{
  const {projectAccount,cleanAccount}=await import('../src/domain.js');
  const {quotaViews}=await import('../src/catalog.js');
  const gem='Gemini Models Weekly Limit Remaining You have used some of your weekly limit, it will fully refresh in 2 days, 14 hours. 100% Five Hour Limit Remaining You have used some of your 5-hour limit, it will fully refresh in 3 hours, 15 minutes. 98%';
  const claude='Claude and GPT models Weekly Limit Remaining 100% Five Hour Limit Remaining 100%';
  const read=async(a,stdout)=>cleanAccount(await readAntigravityQuota(a,async()=>({stdout})));
  const first=await read(original,gem+' '+claude);
  assert.deepEqual(first.pools.map(p=>[p.remainingPercent,!!p.resetsAt]),[[100,true],[98,true],[100,false],[100,false]]);
  assert.ok(first.pools.every(p=>p.observedAt===first.observedAt));
  const old=new Date(Date.now()-3600000).toISOString();
  for(const p of first.pools)p.observedAt=old;
  for(const [text,ok] of [[gem,'gemini'],[claude,'claude']]){
    const a=await read(first,text);
    for(const view of quotaViews(a)){
      const fresh=view.displayKey===ok;
      assert.equal(projectAccount(view).health,fresh?'ok':'error');
      assert.equal(view.observedAt,fresh?a.observedAt:old);
      assert.ok(view.pools.every(p=>p.observedAt===view.observedAt));
    }
  }
});
