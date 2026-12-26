import test from 'node:test';
import assert from 'node:assert/strict';
import {cursorCsvRows,usageWindow} from '../src/agent-usage.mjs';

test('Cursor uses billed total once, counts metered calls and splits UTC+8 midnight',()=>{
  const lo=Date.parse('2026-11-10T15:59:59Z');
  const csv='Date,Kind,Model,Total Tokens,Output Tokens\r\n'
    +'"2026-11-10T15:59:59Z","Included","model, pro","100","20"\r\n'
    +'"2026-11-10T16:00:00Z","Included","model, pro","10","3"\r\n'
    +'"2026-11-10T16:00:00Z","Included","model, pro","10","3"\r\n'
    +'"2026-11-10T16:00:01Z","Included","automation","0","0"\r\n';
  assert.deepEqual(cursorCsvRows(csv,lo,lo+86400000),[
    {date:'2026-11-10',model:'model, pro',tokens:100,requests:1},
    {date:'2026-11-11',model:'model, pro',tokens:20,requests:2}]);
  assert.throws(()=>cursorCsvRows(csv.replace('Total Tokens','Points'),lo,lo+86400000));
  assert.equal(usageWindow(lo+1000).first,'2026-10-13');
});

import {splitBillReader,quotaObservations} from '../src/additional-usage.mjs';
test('one Cursor bill supplies two disjoint views, even on simultaneous refresh',async()=>{
  let calls=0;
  const rows=[{model:'grok-bot-default',tokens:20},{model:'cursor-model',tokens:11},{model:'grok-4',tokens:3}];
  const read=splitBillReader(async()=>{calls++;return rows;},()=>1000);
  const [cursor,grok]=await Promise.all(['Cursor','Grok Bot'].map(a=>read(a,{first:'2026-11-11'},true)));
  assert.equal(calls,1);assert.deepEqual(grok.rows,[rows[0]]);assert.deepEqual(cursor.rows,rows.slice(1));
});
test('snapshot history retains last actual observation per Singapore day across failed attempts',()=>{
  const a={id:'g',providerId:'gemini',source:'pagecopy',pools:[{id:'week',label:'周',remainingPercent:97}]};
  const observe=(prev,iso,left)=>quotaObservations(prev,[{...a,observedAt:iso,pools:[{...a.pools[0],remainingPercent:left}]}],Date.parse('2026-11-13T10:00:00Z'));
  let rows=observe([],'2026-11-11T14:00:00Z',97);
  rows=observe(rows,'2026-11-11T15:00:00Z',92);rows=observe(rows,'2026-11-11T16:00:00Z',90);
  rows=observe(rows,'2026-11-11T14:00:00Z',97);
  assert.deepEqual(rows.map(r=>[r.date,r.used]),[['2026-11-11',8],['2026-11-12',10]]);
});

import {zcodeCreditRows} from '../src/agent-usage.mjs';
test('ZCode accepts exactly the Singapore billing dates after midnight and preserves decimal credits',()=>{
  const {first,today}=usageWindow(Date.parse('2026-11-13T17:00:00Z'));
  const xTime=Array.from({length:30},(_,i)=>new Date(Date.parse(first+'T00:00Z')+86400000*i).toISOString().slice(0,10));
  const m={modelName:'GLM',totalCreditsUsage:xTime.map(()=> '0.3250'),totalTokensUsage:xTime.map(()=> '21')};
  const rows=zcodeCreditRows({xTime,modelDataList:[m]},first,today);
  assert.deepEqual(rows.at(-1),{date:'2026-11-14',model:'GLM',points:0.325,accountTokens:21});
  assert.throws(()=>zcodeCreditRows({xTime:xTime.with(10,xTime[9]),modelDataList:[m]},first,today));
  assert.throws(()=>zcodeCreditRows({xTime,modelDataList:[{...m,totalCreditsUsage:m.totalCreditsUsage.with(1,null)}]},first,today));
});

test('one statistics tab supplies local Grokbuild and exact included Grokbot windows, repeated calculations do not query it',async()=>{
  const {cursorUsage}=await import('../src/agent-usage.mjs');
  const {estimateCapacities}=await import('../src/token-capacity.mjs');
  const start=Date.now()-86400000,end=start+3600000,reset=start+7*86400000;
  const cursor={providerId:'cursor',id:'cursor',plan:'pro',pools:[{id:'autoPercentUsed',bucket:'month',resetsAt:new Date(reset).toISOString()}]};
  const bot={providerId:'grokbot',id:'grokbot',plan:'pro',pools:[{id:'grok',bucket:'week'}]};
  const history=[{provider:bot.id,id:bot.id,plan:bot.plan,pool:'grok',at:end,used:25,reset}];
  const saved=new Map(),bills={read:a=>saved.get(a.id),store:async(a,d)=>saved.set(a.id,d)};
  let tabs=0,exports=0,events=0;
  const run=async(_,program)=>{
    tabs++;
    const fetch=async url=>{
      if(url.includes('export-usage')){
        exports++;
        const row=(time,kind,model)=>[new Date(time).toISOString(),kind,model,100].join(',');
        return new Response(['Date,Kind,Model,Total Tokens',row(end,'Included','grok-bot-default'),row(end,'Paid','grok-bot-default'),row(end+1,'Included','grok-bot-default'),row(end,'Included','grok-4.7-high')].join('\n'));
      }
      if(url.includes('usage-summary'))return Response.json({membershipType:'pro',billingCycleStart:new Date(start),billingCycleEnd:new Date(reset),individualUsage:{plan:{enabled:true,autoPercentUsed:25}}});
      events++;
      return Response.json({totalUsageEventsCount:1,usageEventsDisplay:[{usageEventId:'one',kind:'USAGE_EVENT_KIND_INCLUDED_IN_PRO',model:'grok-4.7-high',chargedCents:10,tokenUsage:{inputTokens:150},subscriptionProductId:'pro-legacy'}]});
    };
    const execute=new Function('page','fetch','return (async()=>{'+program+'})()');
    return execute({locator:()=>({evaluate:fn=>fn()})},fetch);
  };
  const context={cursor,bot,bills,windows:[{start,end}]};
  const rows=await cursorUsage({start,end:end+2},{context,run});
  assert.equal(rows.reduce((n,r)=>n+r.tokens,0),400);
  for(let i=0;i<2;i++){
    const result=await estimateCapacities([cursor,bot],history,null,Date.now(),{bills});
    assert.deepEqual(result.map(r=>r.items[0].capacity),[600,400]);
  }
  assert.deepEqual([tabs,exports,events],[1,1,1]);
  await cursorUsage({start,end:end+2},{context,run});
  assert.equal(events,1);
});
