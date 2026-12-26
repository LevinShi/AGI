import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {usageWindow} from '../src/agent-usage.mjs';
import {splitBillReader} from '../src/additional-usage.mjs';
import {aggregateKimiRequests,kimiUsage} from '../src/kimi-usage.mjs';
import {decodeYouMindUsage} from '../src/youmind-usage.mjs';
import {createCodexUsageReader} from '../src/codex-usage.mjs';

const now=Date.parse('2026-11-21T14:00:00Z');
test('date filter uses Singapore inclusive days and rejects impossible, future, inverted or excessive dates',()=>{
 const w=usageWindow(now,{from:'2026-09-01',to:'2026-09-21'});
 assert.equal(w.start,Date.parse('2026-08-31T16:00Z'));assert.equal(w.end,Date.parse('2026-09-21T16:00Z')-1);
 for(const f of [{from:'2026-02-30',to:'2026-03-01'},{from:'2026-11-21',to:'2026-11-20'},{from:'2026-11-21',to:'2026-11-22'},{from:'2024-01-01',to:'2026-11-21'},{from:'2026-09-01'}])assert.throws(()=>usageWindow(now,f));
});
test('simultaneous billing windows cannot reuse results from a different end date',async()=>{
 let calls=0;const read=splitBillReader(async w=>{calls++;return [{model:'cursor-model',tokens:w.today==='2026-09-02'?2:3}]},()=>now);
 const [a,b]=await Promise.all([read('Cursor',{first:'2026-09-01',today:'2026-09-02'}),read('Cursor',{first:'2026-09-01',today:'2026-09-03'})]);
 assert.equal(calls,2);assert.equal(a.rows[0].tokens,2);assert.equal(b.rows[0].tokens,3);
});
test('Kimi counts completed response once, not usage.record or turn aggregates',async t=>{
 const root=await mkdtemp(join(tmpdir(),'qd-kimi-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,'one'));await mkdir(join(root,'copy'));
 const time=Date.parse('2026-09-20T16:00Z'),usage={inputOther:10,inputCacheRead:20,inputCacheCreation:3,output:5};
 const records=[{type:'profile.bind',modelAlias:'kimi-code/model'}, {type:'usage.record',model:'kimi-code/model',usage,time}, {type:'context.append_loop_event',time,event:{type:'step.end',messageId:'request-1',usage,llmServerDecodeMs:100}}, {type:'token_counting.turn_recorded',usage,time}];
 const body=records.map(r=>JSON.stringify(r)).join('\n');
 for(const d of ['one','copy'])await writeFile(join(root,d,'wire.jsonl'),body);
 const r=await kimiUsage({start:time,end:time},root);
 assert.deepEqual(r.rows,[{date:'2026-09-21',model:'kimi-code/model',tokens:38,uncachedTokens:15,requests:1,timedTokens:4,timedMs:100}]);assert.equal(r.localMetering.duplicateCopies,1);
 const item={id:'r',model:'m',time,usage};
 const conflict=aggregateKimiRequests([item,{...item,usage:{...usage,output:6}}],{start:time,end:time});assert.equal(conflict.rows.length,0);assert.equal(conflict.localMetering.conflictingRequests,1);
});
const fields=['chat','writing','search','image','audio','video','parsing','sprite','computer','spatialModel','other'];
const bucket=(date,points)=>({date,...Object.fromEntries(fields.map(k=>[k,k==='chat'?points:0]))});
const report=rows=>({dailyBreakdown:rows,currentPeriodStartDate:rows[0].date,currentPeriodEndDate:rows.at(-1).date,summary:{totalConsumed:rows.reduce((a,b)=>a+b.chat,0)}});
test('YouMind full months plus current month counted once; partial inaccessible months remain unknown',()=>{
 const monthly=report([bucket('2026-09',958),bucket('2026-10',30642),bucket('2026-11',0)]);
 const daily=report(Array.from({length:30},(_,i)=>bucket(new Date(Date.parse('2026-10-23')+i*86400000).toISOString().slice(0,10),i===2?237:0)));
 const r=decodeYouMindUsage(monthly,daily,{first:'2026-09-01',today:'2026-11-21'});
 assert.equal(r.creditSummary.total,31600);assert.equal(r.creditSummary.periods.length,3);assert.equal(r.usageAvailable,false);assert.deepEqual(r.rows,[]);
 const partial=decodeYouMindUsage(monthly,daily,{first:'2026-09-15',today:'2026-11-21'});
 assert.equal(partial.creditSummary.total,null);assert.equal(partial.creditSummary.knownTotal,30642);assert.equal(partial.creditSummary.complete,false);
 assert.equal(decodeYouMindUsage(monthly,daily,{first:'2026-10-24',today:'2026-10-26'}).creditSummary.total,237);
 assert.throws(()=>decodeYouMindUsage({...monthly,summary:{totalConsumed:1}},daily,{first:'2026-09-01',today:'2026-11-21'}));
});
test('Codex arbitrary dates include September and do not leak another concurrent window',async t=>{
 const root=await mkdtemp(join(tmpdir(),'qd-date-'));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'sessions'));
 const rows=[{type:'session_meta',payload:{id:'s'}},{type:'turn_context',payload:{model:'gpt'}},{timestamp:'2026-09-20T16:00:00Z',type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{total_tokens:50},last_token_usage:{total_tokens:50}}}}];
 await writeFile(join(root,'sessions/rollout-a.jsonl'),rows.map(JSON.stringify).join('\n'));
 const read=createCodexUsageReader(root,()=>now);
 const [old,current]=await Promise.all([read(usageWindow(now,{from:'2026-09-01',to:'2026-09-21'})),read()]);
 assert.equal(old.days.find(d=>d.date==='2026-09-21').models[0].tokens,50);assert.equal(current.days.flatMap(d=>d.models).length,0);
});

import {runInNewContext} from 'node:vm';
import {zcodeCreditRows} from '../src/agent-usage.mjs';
test('serialized ZCode parser supports non-30-day windows without outer scope dependencies',()=>{
 const parse=runInNewContext('('+zcodeCreditRows.toString()+')');
 const rows=parse({xTime:['2026-11-20','2026-11-21'],modelDataList:[{modelName:'GLM',totalCreditsUsage:['1','2'],totalTokensUsage:['10','20']}]},'2026-11-20','2026-11-21');
 assert.equal(rows.length,2);assert.equal(rows[1].points,2);
});
