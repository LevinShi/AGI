import {test} from 'node:test';
import assert from 'node:assert/strict';
import {colaReference,cursorReference,antigravityClaudeReference} from '../src/reference-capacity.mjs';

const day=86400000,at=Date.parse('2026-11-12T00:00:00Z');
const reference={model:'claude-opus-5-5',effort:'medium',requests:10,tokens:90000,cost:9,composition:[10000,5000,70000,5000]};
const other={model:'deepseek-flash',requests:1,tokens:10000,cost:1};
const ledger=async()=>({rows:[reference,other],issues:[]});
test('Cola verifies membership and reward credits, excludes Auto, avoids overlapping wallet samples',async()=>{
  const snapshots=[{at,balance:38000},{at:at+day,balance:33000},{at:at+day*3,balance:31000}];
  const actual={baselineAt:at,at:at+day*3,grants:38000,balance:31000,memberUsed:5000,rewardUsed:1000,generalUsed:6000,autoUsed:1000};
  const result=await colaReference(snapshots,ledger,[actual]);
  assert.equal(result.capacity,Math.round(90000*33000/5400));assert.equal(result.tokens,90000);
  assert.equal((await colaReference(snapshots,ledger)).capacity,undefined);
});
test('Cursor uses charged cents in the corresponding pool and standard exact effort',()=>{
  const l={auto:10,api:20,rows:[{model:'grok-4.7-high',tokens:1000,cents:10,requests:5},{model:'grok-4.7-medium-fast',tokens:9000,cents:20,requests:9},{model:'claude-opus-5-5-high',tokens:1200,cents:18,requests:4}]};
  assert.equal(cursorReference(l,'autoPercentUsed').capacity,30000);
  assert.equal(cursorReference(l,'apiPercentUsed').capacity,undefined);
  assert.match(cursorReference(l,'apiPercentUsed',[reference]).method,/模拟/);
  assert.equal(cursorReference({...l,rows:[...l.rows,{model:'unknown',cents:1}]},'autoPercentUsed').capacity,undefined);
});
test('Antigravity samples must have the same reset and identifiable Medium-only third-party use',async()=>{
  const r=[{at,used:0,reset:at+day},{at:at+3600000,used:10,reset:at+day}];
  const ok=async()=>({rows:[{...reference,model:'Claude Opus 5.5 Medium'},{model:'Gemini 4 Neon',tokens:100}],issues:[]});
  assert.equal((await antigravityClaudeReference(r,ok)).capacity,900000);
  assert.equal((await antigravityClaudeReference([r[0],{...r[1],reset:at+2*day}],ok)).capacity,undefined);
  assert.equal((await antigravityClaudeReference(r,ledger)).capacity,undefined);
});

test('exhaustion calibration separates weekly High spend and counts the short window only once', async()=>{
  const {calibratedClaudePools}=await import('../src/antigravity-calibration.mjs');
  const a={id:'a',providerId:'antigravity',plan:'Pro',source:'antigravity'};
  const record={version:1,id:'a',plan:'Pro',short:{remaining:0,blockedAt:at+3000,resetAt:at+6000,medium:600,requests:2,edgeTokens:5},
    week:{start:at,firstAt:at+1000,lastAt:at+4000,end:at+7*day,highBefore:400,highAfter:200,firstUsed:20,lastUsed:60,mediumAfter:600}};
  assert.deepEqual(calibratedClaudePools(a,record).map(x=>x.capacity),[600,2000]);
  assert.deepEqual(calibratedClaudePools({...a,id:'another'},record),[]);
  assert.deepEqual(calibratedClaudePools(a,{...record,week:{...record.week,end:at+day}}),[]);
});

test('Antigravity full week uses one measured Medium cycle including rounded reset and missing initial clock',async()=>{
  const pool='claude-gpt-week',reset=at+7*day;
  const rows=[{pool,at,used:0},{pool,at:at+100,used:50,reset},{pool,at:at+200,used:100,reset:reset-1800000}];
  const read=async w=>({issues:[],rows:[{model:'claude-opus-5-5-medium',tokens:w.end===at+100?300:310,requests:2}]});
  assert.equal((await antigravityClaudeReference(rows,read)).capacity,610);
  assert.equal((await antigravityClaudeReference(rows,ledger)).capacity,undefined);
  assert.equal((await antigravityClaudeReference([...rows.slice(0,2),{...rows[2],reset:reset+day}],read)).capacity,undefined);
});

test('completed Cursor month scales from pre-cap charges and displays only an equivalent week',async()=>{
  const {cursorCompletedMonth}=await import('../src/reference-capacity.mjs');
  const {capacityByPool}=await import('../src/domain.js');
  const end=at+30*day,nextReset=end+31*day;
  const account={id:'c',providerId:'cursor',source:'cursor',plan:'pro',pools:[{id:'apiPercentUsed',resetsAt:new Date(nextReset).toISOString()}]};
  const record={version:1,id:'c',plan:'pro',subject:null,start:at,end,nextReset,beforeAt:at+day,beforeUsed:25,beforeCents:300,finalAt:end-1,finalUsed:100,totalCents:1390,composition:[1000000,0,0,0],rates:[4,5,.2,20],requests:20};
  const items=cursorCompletedMonth(account,record);
  const [view]=capacityByPool([account],new Map([['c',items]]),'capacity-week-desc');
  assert.equal(view.windows.week.capacity,700000);
  assert.equal(view.windows.week.derived,true);
  assert.equal(view.windows.month.capacity,3000000);
  assert.equal(view.equivalent,3000000);
  assert.equal(view.tier,'B');
  for(const override of [{nextReset:end},{subject:'other'},{finalUsed:95},{totalCents:400},{composition:[]}]){
    assert.deepEqual(cursorCompletedMonth(account,{...record,...override}),[]);
  }
});
