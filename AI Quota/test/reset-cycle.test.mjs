import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseSubscriptionPage} from '../src/subscription-page.js';
import {quotaViews} from '../src/catalog.js';
import {cleanAccount,projectAccount} from '../src/domain.js';
import {quote0Summary} from '../src/quote0-view.js';
import {latestWeeklyItem} from '../src/capacity-cache.mjs';
import {estimateCapacities} from '../src/token-capacity.mjs';
const t=Date.parse('2026-12-12T13:00Z'), day=86400000;
test('general grants exclude Auto, rewards, daily reset and renewal; calendar only',()=>{
 const data=parseSubscriptionPage('cola','总积分 38,000\n月度 Auto 积分\n已用 10 / 共 5000，12-16 刷新\n月度通用积分\n已用 1,500 / 共 33,000，12-27 刷新\n永久积分\n续订时间：2027-04-02',t);
 const a=cleanAccount({...data,id:'cola',providerId:'cola',source:'cola',monthlyBase:38000});
 const p=projectAccount(a,t).primaryReset;
 assert.equal(p.remaining,31500);assert.equal(p.limit,33000);assert.equal(p.resetDay,'2026-12-27');assert.equal(p.resetsAt,null);
 assert.equal(parseSubscriptionPage('cola','总积分 11\n会员续订时间：12-25',t).pools[0].boundaryKind,'unknown');
});
test('AG blocking text uses 5h only; ink screen takes Gemini only',()=>{
 const data=parseSubscriptionPage('antigravity','Gemini Models Weekly Limit Remaining 35% Resets in 1 day, 2 hours Five Hour Limit Remaining 89% Claude and GPT models Weekly Limit Remaining You have hit your 5-hour limit, so the weekly limit does not currently apply. Your 5-hour limit will refresh in 3 hours, 41 minutes. 23% Five Hour Limit Remaining 0% It will refresh in 3 hours and 41 minutes.',t);
 const a={...data,id:'antigravity',providerId:'antigravity',observedAt:new Date(t).toISOString(),source:'antigravity',connection:{status:'ready'}};
 const c=projectAccount(quotaViews(a)[1],t);
 assert.equal(c.cells.week.pools[0].resetsAt,null);
 assert.equal(Date.parse(c.primaryReset.resetsAt),t+221*60000);
 assert.deepEqual(quote0Summary([a],[a.id],t).rows[0].cells.map(x=>x.text),['89%','35%','—']);
});
test('combine independent closed weeks or partial week leakage',()=>{
 const samples=[20,10,4].map((n,i)=>({start:t-n*day,end:t-(n-1)*day,spent:50,tokens:(i+1)*1000}));
 assert.equal(latestWeeklyItem({bucket:'week',samples},t).capacity,3000);
});
test('Plus closed week uses matching plan and requests only',async()=>{
 const reset=t-day, start=reset-day;
 const quotaEvents=Array.from({length:9},(_,i)=>({model:'gpt-6.2-sol',time:start+i*60000,tokens:120,quota:{plan:'plus',used:10+i,reset}}));
 const a={id:'chatgpt',providerId:'chatgpt',plan:'plus',pools:[{id:'codex-secondary',bucket:'week'}]};
 const r=await estimateCapacities([a],[{provider:'chatgpt',id:a.id,pool:'codex-secondary',plan:'plus',at:start,reset,used:10}],async()=>({issues:[],quotaEvents}),t);
 assert.equal(r[0].items[0].capacity,12000);assert.equal(r[0].items[0].referenceModel,'GPT 6.2 Sol');
});
test('Cola monthly batch expiry is independent of membership renewal',()=>{
 const pool=parseSubscriptionPage('cola','进阶会员卡 续订时间：2027-11-11\n月度通用积分\n到期时间 2027-01-11\n剩余 98%\n已用 358 / 共 33,000 剩余 32,642\n永久积分 剩余 0%',t).pools[0];
 assert.equal(pool.resetLabel,'01/11 到期');assert.equal(pool.remaining,32642);assert.equal(pool.limit,33000);
});
test('full AG pool is explicit and has no sibling reset',()=>{
 const data=parseSubscriptionPage('antigravity','Gemini Models Weekly Limit Remaining 35% Resets in 1d 2h Five Hour Limit Remaining 100% Claude and GPT models Weekly Limit Remaining 100% Five Hour Limit Remaining 100%',t);
 const claude=data.pools.find(p=>p.id==='claude-gpt-week');
 assert.equal(claude.resetsAt,null);assert.equal(claude.resetLabel,'满额');
});
test('local-only refresh bypasses browser adapters even when due',async t=>{
 const {initialAccounts}=await import('../src/catalog.js');
 const {createService}=await import('../src/service.mjs');
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const dir=await mkdtemp(tmpdir()+'/qd-local-');
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=dir+'/data.json',ids=['cola','antigravity','chatgpt','devin','cursor','geminipro'];
 const accounts=initialAccounts().filter(a=>ids.includes(a.id)).map(a=>({...a,visible:true,source:a.id==='chatgpt'?'codex':a.id,connection:{status:'ready',type:a.id==='chatgpt'?'codex':a.id}}));
 await writeFile(file,JSON.stringify({accounts,enabled:ids,version:4}));
 const seen=[],adapters=Object.fromEntries(accounts.map(a=>[a.source,async data=>{seen.push(data.id);return data}]));
 const s=await createService(file,adapters);
 try {await s.refreshAll({localOnly:true}); assert.deepEqual(seen.sort(),['chatgpt']);}
 finally{s.close()}
});
