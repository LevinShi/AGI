import test from 'node:test';
import assert from 'node:assert/strict';
import {collectCapacityHistory,restoreLastObservedPools,spendWindows,corroboratedFiveHourWindow,summarizeSamples,creditCalibration} from '../src/token-capacity.mjs';
import {cursorCsvRows} from '../src/agent-usage.mjs';
const end=Date.UTC(2026,10,24),day=86400000;
test('a weekly cycle uses one sample despite repeated refreshes and rejects reset anomalies',()=>{
  const rows=[10,20,30].map((used,i)=>({reset:end,at:end-(4-i)*day,used}));
  assert.deepEqual(spendWindows(rows,{bucket:'week'},'minimax'),[{start:end-7*day,end:end-2*day,spent:30}]);
  assert.deepEqual(spendWindows([...rows,{...rows.at(-1),used:5,at:end-day}],{bucket:'week'},'minimax'),[]);
  assert.deepEqual(spendWindows(rows.slice(0,1),{bucket:'month'},'cursor'),[]);
  assert.deepEqual(spendWindows(rows.slice(0,1),{bucket:'week'},'antigravity'),[]);
});
test('Cola increase starts a new interval and monthly basis governs the conversion',()=>{
  const rows=[1000,980,1200,900].map((balance,i)=>({balance,base:1000,at:end+i*day}));
  assert.deepEqual(spendWindows(rows,{},'cola',1000),[{start:end+2*day+1,end:end+3*day,spent:30}]);
  assert.deepEqual(spendWindows(rows,{},'cola',2000),[]);
});
test('weights by actual percent spent, excludes insufficient intervals, refuses unpaired credit rows',()=>{
  assert.equal(summarizeSamples([{tokens:60,spent:10},{tokens:120,spent:40},{tokens:999,spent:1}]).capacity,360);
  assert.equal(creditCalibration([{date:'2026-11-23',points:3,accountTokens:60}],20).capacity,400);
  assert.equal(creditCalibration([{date:'2026-11-23',points:3,accountTokens:null}],20),null);
});
test('quota history excludes demo, unready and duplicate readings',()=>{
  const a={id:'chatgpt',providerId:'chatgpt',source:'codex',plan:'pro',observedAt:new Date(end).toISOString(),connection:{status:'ready'},pools:[{id:'codex-primary',bucket:'week',usedPercent:20,resetsAt:new Date(end+day).toISOString()}]};
  const result=collectCapacityHistory([], [a,{...a,id:'demo',source:'demo'},{...a,id:'bad',connection:{status:'error'}}],end);
  assert.equal(result.length,1);assert.deepEqual(collectCapacityHistory(result,[a],end),result);
});
test('subscription-only billing ignores on-demand events without changing usage statistics',()=>{
  const csv='Date,Kind,Model,Total Tokens\n2026-11-23T13:00:00Z,Included,m,30\n2026-11-23T13:00:01Z,On-Demand,m,90';
  assert.equal(cursorCsvRows(csv,end-day,end,true)[0].tokens,30);
  assert.equal(cursorCsvRows(csv,end-day,end)[0].tokens,120);
  assert.throws(()=>cursorCsvRows('Date,Model,Total Tokens',end-day,end,true));
});

test('rounded five-hour countdown needs independent, stable observations from the same pool',()=>{
  const last={at:end,reset:end+4*3600000,used:23};
  const prior={at:end-20*60000,reset:last.reset+100000,used:22};
  assert.equal(corroboratedFiveHourWindow([prior,last]).spent,23);
  assert.equal(corroboratedFiveHourWindow([last]),null);
  assert.equal(corroboratedFiveHourWindow([{...prior,reset:last.reset+4*60000},last]),null);
  assert.equal(corroboratedFiveHourWindow([{...prior,used:60},last]),null);
});

test('accounting projections use each allowance once and share refresh identity',async()=>{
  const {quotaViews}=await import('../src/catalog.js');
  const {projectAccount,sortByRecovery}=await import('../src/domain.js');
  const pool=(id,n)=>({id,bucket:'month',remainingPercent:90,resetsAt:new Date(end+n*day).toISOString(),boundaryKind:'reset'});
  const account={id:'cursor-one',providerId:'cursor',pools:[pool('autoPercentUsed',2),pool('apiPercentUsed',1),pool('totalPercentUsed',3)]};
  const views=quotaViews({...account,items:account.pools.map(p=>({pool:p.id}))});
  assert.deepEqual(views.map(v=>[v.id,v.displayGroup,v.items.map(i=>i.pool)]),[
    ['cursor-one','coding',['autoPercentUsed']],['cursor-one','claude',['apiPercentUsed']]
  ]);
  assert.deepEqual(sortByRecovery(views.map(v=>projectAccount(v,end)),'reset-asc',end).map(v=>v.displayKey),['other','grok']);
  const ag=quotaViews({id:'ag',providerId:'antigravity',pools:['gemini-week','claude-gpt-h5','gemini-h5','claude-gpt-week'].map(id=>({id}))});
  assert.deepEqual(ag.map(v=>v.pools.length),[2,2]);
});

test('two Gemini subscriptions keep distinct observed counters and hidden sources add no observation',()=>{
  const snapshot={id:'gemini',providerId:'gemini',source:'gemini',capacitySubject:'a'.repeat(64),plan:'Pro',connection:{status:'ready'},observedAt:new Date(end).toISOString(),pools:[{id:'web-week',bucket:'week',usedPercent:16,capacityTokens:800}]};
  const rows=collectCapacityHistory([], [snapshot,{...snapshot,id:'geminipro',providerId:'geminipro',source:'geminipro',capacitySubject:'b'.repeat(64)},{...snapshot,id:'wrong',source:'geminipro'},{...snapshot,id:'hidden',visible:false}],end);
  assert.deepEqual(rows.map(r=>[r.id,r.capacitySubject,r.capacityTokens]),[['gemini','a'.repeat(64),800],['geminipro','b'.repeat(64),800]]);
});

test('a last-success daily observation restores a failed Cue card without refreshing its timestamp',()=>{
  const observedAt=new Date(end-day).toISOString();
  const account={id:'cue',providerId:'cue',source:'cue',observedAt,connection:{status:'error'},pools:[{id:'cue-week',bucket:'week',remainingPercent:50}]};
  const daily={id:'cue',agent:'cue',source:'cue',pool:'cue-week',used:50,at:observedAt};
  assert.equal(restoreLastObservedPools([],[account],[daily],end)[0].at,end-day);
  assert.deepEqual(restoreLastObservedPools([],[account],[{...daily,used:70}],end),[]);
});

test('pool identities survive multiple model families, account aliases and quota sorting',async()=>{
  const {quotaViews}=await import('../src/catalog.js');
  const {projectAccount,sortByRecovery}=await import('../src/domain.js');
  const families=['codex','other'];
  const pools=families.flatMap((scope,k)=>['h5','week'].map(bucket=>({id:scope+bucket,scope,bucket,
    remainingPercent:50,resetsAt:new Date(end+(2-k)*day).toISOString(),boundaryKind:'reset'})));
  const a={id:'custom-id',providerId:'chatgpt',alias:'工作',pools};
  const rows=quotaViews(a);
  assert.deepEqual(rows.map(r=>r.poolName),families);
  assert.ok(rows.every(r=>r.productName==='ChatGPT' && r.id===a.id && r.displayGroup==='coding' && r.pools.length===2));
  const sorted=mode=>sortByRecovery(rows.map(r=>projectAccount(r,end)),mode,end).map(r=>r.poolName);
  assert.deepEqual(sorted('reset-asc'),['other','codex']);
  assert.deepEqual(sorted('reset-desc'),['codex','other']);
});

test('capacity ranking compares raw totals within each pool and period and keeps incomplete inputs last',async()=>{
  const {rankPoolRows,wanTokenNumber}=await import('../src/domain.js');
  const row=(id,week,month)=>({id,cells:{week:{pools:[{id:week}]},month:{pools:[{id:month}]}}});
  const rows=[row('jio','week','month'),row('shared','w1','m1'),row('shared','w2','m2'),row('zero','w','m')];
  const estimates=new Map([['jio',[{pool:'week',inputCapacity:999999}]],['shared',[
    {pool:'w1',capacity:46054938},{pool:'m1',capacity:47},{pool:'w2',capacity:46054939},{pool:'m2',capacity:18}
  ]],['zero',[{pool:'w',capacity:0}]]]);
  assert.equal(wanTokenNumber(46054938),'4,605');
  assert.deepEqual(rankPoolRows(rows,estimates,'capacity-week-desc'),[rows[2],rows[1],rows[3],rows[0]]);
  assert.deepEqual(rankPoolRows(rows,estimates,'capacity-month-desc'),[rows[1],rows[2],rows[0],rows[3]]);
});

test('reference model estimates reject mixed, unbound or partial quota intervals',async()=>{
  const {codexReferenceSamples,matchesReference}=await import('../src/token-capacity.mjs');
  assert.ok(matchesReference('zcode','GLM-5.3-Flash'));assert.ok(!matchesReference('zcode','GLM-5.4'));
  assert.ok(matchesReference('minimax','minimax/MiniMax-M3.1-Flash'));
  assert.ok(!matchesReference('chatgpt','gpt-6.2-astra'));
  const e=(time,used,model='gpt-6-astra')=>({time,tokens:100,model,quota:{used,reset:200000000,plan:'prolite'}});
  const events=Array.from({length:12},(_,i)=>e(10+i,i));
  const samples=codexReferenceSamples(events,200000000,'prolite');
  assert.deepEqual(samples.map(s=>[s.tokens,s.spent]),[[500,5],[500,5]]);
  assert.equal(summarizeSamples(samples).capacity,10000);
  assert.deepEqual(codexReferenceSamples(events,300000000,'prolite'),[]);
  assert.deepEqual(codexReferenceSamples(events,200000000,'plus'),[]);
  assert.deepEqual(codexReferenceSamples([e(1,0),e(2,1),e(3,2),e(10000000,12)],200000000,'prolite'),[]);
  assert.deepEqual(codexReferenceSamples(events.map((r,i)=>i%4===0?{...r,model:'gpt-6.2-astra'}:r),200000000,'prolite'),[]);
});

test('套餐合计同一购买记录的各池月值，未知不作零，排序使用完整套餐',async()=>{
  const {monthlyUsd,equivalentMonthlyCapacity,subscriptionValues,rankPoolRows}=await import('../src/domain.js');
  const plan={currency:'CNY',amount:862,months:12,unitsPerUsd:6.677};
  assert.equal(monthlyUsd(plan),862/6.677/12);
  assert.equal(monthlyUsd({paid:true}),null);
  const shared={currency:'USD',amount:192,months:12};
  const row=(id,purchase,purchaseId=id)=>({id,purchaseId,purchase,cells:{week:{pools:[{id:'w'}]},month:{pools:[{id:'m'}]}}});
  const week=row('weekly',shared,'plan'),month=row('monthly',shared,'plan'),zero=row('zero',shared);
  const free=row('free',{...shared,amount:0}),missing=row('unknown',{paid:true});
  const weekly=[{pool:'w',capacity:700}];
  const both=[...weekly,{pool:'m',capacity:1600}];
  const estimates=new Map([[week.id,weekly],[month.id,both],[zero.id,[...weekly,{pool:'m',capacity:0}]],[free.id,both],[missing.id,both]]);
  assert.equal(equivalentMonthlyCapacity(month,both),1600);
  const rows=[free,month,missing,zero,week], plans=subscriptionValues(rows,estimates);
  assert.ok(Math.abs(plans.get('plan').perDollar-(700*365.2425/84+1600)/16)<1e-9);
  assert.equal(plans.get('zero').perDollar,0);
  assert.equal(plans.get('free').perDollar,null);
  assert.equal(plans.get('unknown').perDollar,null);
  estimates.delete(week.id);
  assert.equal(subscriptionValues(rows,estimates).get('plan').perDollar,null);
  // Visibility filters may hide one member; sorting retains the whole-plan valuation.
  assert.deepEqual(rankPoolRows([zero,month],estimates,'capacity-dollar-desc',plans),[month,zero]);
  estimates.set(week.id,weekly);
  assert.deepEqual(rankPoolRows([free,month,missing,zero,week],estimates,'capacity-dollar-desc'),[month,week,zero,free,missing]);
});
