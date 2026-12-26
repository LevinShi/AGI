import test from 'node:test';
import assert from 'node:assert/strict';
import {visibleTextTokens} from '../src/visible-text.js';
import {cleanAccount,formatWanTokens} from '../src/domain.js';
import {quotaTextWindows,countTextEvents,webTextCapacity} from '../src/text-capacity.mjs';

const subject='a'.repeat(64);
const pool={id:'gemini-week',bucket:'week'};
const account={id:'jio',providerId:'gemini',plan:'Pro',capacitySubject:subject,source:'gemini',pools:[pool]};
const sample=(at,used,reset=8000)=>({at,used,reset,id:'jio',provider:'gemini',pool:pool.id,plan:'Pro',capacitySubject:subject});
const event=(at,tokens,precisionMs=1)=>({at,tokens,precisionMs,id:String(at).padStart(64,'0')});
const meter={version:1,unit:'visible-text',from:100,to:400,observedAt:400,subject,coverage:'recent',kind:'turn',events:[event(155,60),event(320,40)]};
test('plan capacities keep the same unit across large limits and small text samples',()=>{
  assert.deepEqual([0,1,584,19467,46054938].map(formatWanTokens),['0 万','0.0001 万','0.0584 万','1.95 万','4,605 万']);
});
test('text proxy counts Unicode code points and excludes outer page whitespace',()=>{
  assert.equal(visibleTextTokens(' A😀中BC '),3);
  assert.equal(visibleTextTokens(''),0);
});
test('text identities, fractional time boundaries and incomplete pages remain separate',async()=>{
  const history=[sample(101,4),sample(400,8)];
  const result=await webTextCapacity({...account,webTextMeter:meter},pool,history);
  assert.equal(result.capacity,2500);
  const prompt=await webTextCapacity({...account,webTextMeter:{...meter,kind:'prompt'}},pool,history);
  assert.equal(prompt.capacity,undefined);assert.equal(prompt.inputCapacity,2500);
  assert.equal(countTextEvents({...meter,events:[event(100,12,60)]},{start:101,end:400}),null);
  assert.equal(countTextEvents({...meter,coverage:'partial'},{start:101,end:400}),null);
  assert.equal((await webTextCapacity({...account,webTextMeter:meter},pool,[history[0],{...history[1],capacitySubject:'b'.repeat(64)}])).capacity,undefined);
});
test('estimates respect reset boundaries, declines, coverage and approximate reset lower bounds',()=>{
  const scope={id:'jio',provider:'gemini',subject,plan:'Pro',pool:pool.id,from:100,to:1000};
  assert.equal(quotaTextWindows([sample(200,4),sample(240,5),sample(260,0),sample(300,1)],scope).length,0);
  assert.equal(quotaTextWindows([sample(120,4,250),sample(260,9,500)],scope).length,0);
  const approximate=[{...sample(120,5,null),resetEarliestAt:230},{...sample(200,9,null),resetEarliestAt:230}];
  assert.equal(quotaTextWindows(approximate,scope)[0].spent,4);
  assert.equal(quotaTextWindows([approximate[0],{...approximate[1],at:240}],scope).length,0);
});
test('cleaning web observations preserves aggregates without conversation content and detects conflicting events',()=>{
  const a={...account,webTextMeter:{...meter,events:[{...meter.events[0],body:'private'},...meter.events]}};
  const persisted=cleanAccount(a).webTextMeter;
  assert.equal(persisted.events.length,2);
  assert.equal(persisted.events[0].body,undefined);
  assert.equal(cleanAccount({...a,capacitySubject:'b'.repeat(64)}).webTextMeter,undefined);
  const conflict=cleanAccount({...a,webTextMeter:{...meter,events:[...meter.events,event(155,200)]}}).webTextMeter;
  assert.equal(conflict.coverage,'partial');
  assert.equal(conflict.events.length,1);
});

test('overlapping collections use newer records and a gap remains uncovered',async()=>{
  const {mergeTextMeter}=await import('../src/text-capacity.mjs');
  const fresh={...meter,from:300,to:550,observedAt:550,events:[event(401,3)]};
  const merged=mergeTextMeter(meter,fresh);
  assert.equal(merged.from,meter.from);assert.deepEqual(merged.events.map(e=>e.at),[155,401]);
  assert.equal(mergeTextMeter({...meter,to:299},fresh),fresh);
  assert.equal(mergeTextMeter({...meter,subject:'x'},fresh),fresh);
});

test('a partially read older prefix is shown but excluded from comparable activity',()=>{
  const m={...meter,completeFrom:230};
  assert.equal(countTextEvents(m,{start:101,end:390}),null);
  assert.equal(countTextEvents(m,{start:230,end:390}).tokens,40);
  assert.equal(cleanAccount({...account,webTextMeter:m}).webTextMeter.completeFrom,230);
});

test('an unbound text sample is visible without authorizing a capacity prediction',async()=>{
  const input={...account,id:'muse',providerId:'muse',source:'muse',capacitySubject:null,
    webTextIssue:'未取得稳定会员标识',unboundTextObservation:{observedAt:500,days:7,tokens:340,inputTokens:100,outputTokens:240,messages:2,body:'private'}};
  const cleaned=cleanAccount(input);
  const result=await webTextCapacity(cleaned,pool,[sample(100,4),sample(400,8)]);
  assert.equal(result.observedTextTokens,340);
  assert.equal(result.capacity,undefined);
  assert.equal(cleaned.unboundTextObservation.body,undefined);
  assert.equal(cleanAccount({...input,source:'manual'}).unboundTextObservation,undefined);
});

test('a Gemini full-week starting balance assumption produces a labeled input-only estimate',async()=>{
  const start=Date.UTC(2026,10,20,1,29),reset=start+7*86400000,at=start+3*86400000;
  const m={...meter,kind:'prompt',from:start-86400000,to:at+60_000,observedAt:at+60_000,
    events:[event(at-86400000,584,60_000)]};
  const result=await webTextCapacity({...account,webTextMeter:m},pool,[sample(at,3,reset)]);
  assert.equal(result.inputCapacity,19467);
  assert.equal(result.capacity,undefined);
  assert.equal(result.samples[0].anchored,true);
  const missing=await webTextCapacity({...account,webTextMeter:{...m,completeFrom:start+1}},pool,[sample(at,3,reset)]);
  assert.equal(missing.inputCapacity,undefined);
});

test('a same-account conversation example never adds its output to a metered input window',async()=>{
  const c={subject,turns:1,inputTokens:10,outputTokens:300,observedAt:400,body:'private'};
  const a=cleanAccount({...account,webTextMeter:{...meter,kind:'prompt'},webConversationSample:c});
  assert.equal(a.webConversationSample.body,undefined);
  const result=await webTextCapacity(a,pool,[sample(101,4),sample(400,8)]);
  assert.equal(result.inputCapacity,2500);
  assert.match(result.evidence,/回答 0.03 万/);
  assert.equal(cleanAccount({...account,webConversationSample:{...c,subject:'b'.repeat(64)}}).webConversationSample,undefined);
});

test('a complete set of dated replies upgrades a matched cycle without double counting prompts',async()=>{
  const {mergeTextMeter}=await import('../src/text-capacity.mjs');
  const m={...meter,kind:'prompt',events:meter.events.map((e,i)=>({...e,outputTokens:100*(i+1)}))};
  const history=[sample(101,4),sample(400,8)];
  const fresh={...m,events:[meter.events[0],m.events[1]]};
  assert.equal((await webTextCapacity({...account,webTextMeter:fresh},pool,history)).inputCapacity,2500);
  const merged=mergeTextMeter(cleanAccount({...account,webTextMeter:m}).webTextMeter,fresh);
  const result=await webTextCapacity({...account,webTextMeter:merged},pool,history);
  assert.equal(result.capacity,10000);
  assert.equal(result.capacityBasis,'visible-turn');
  assert.equal(result.inputCapacity,undefined);
});

test('two later readings can match complete replies despite an older unanswered prompt in that week',async()=>{
  const m={...meter,kind:'prompt',events:[event(155,60),{...event(320,40),outputTokens:60}]};
  const history=[sample(101,2),sample(251,4),sample(400,8)];
  const result=await webTextCapacity({...account,webTextMeter:m},pool,history);
  assert.equal(result.capacity,2500);
  assert.equal(result.samples[0].start,251);
});

test('web Q&A anchored to a scheduled reset needs corroborating same-cycle usage movement',async()=>{
  const start=Date.UTC(2026,10,20),reset=start+7*86400000;
  const m={...meter,kind:'prompt',from:start-1000,to:start+9000,observedAt:start+9000,
    events:[{...event(start+1000,100),outputTokens:200},{...event(start+6000,100),outputTokens:200}]};
  const first=sample(start+4000,2,reset),last=sample(m.to,3,reset);
  const measure=async readings=>(await webTextCapacity({...account,webTextMeter:m},pool,readings)).capacity;
  assert.equal(await measure([last]),undefined);
  assert.equal(await measure([first,{...last,used:2}]),undefined);
  assert.equal(await measure([first,last]),20000);
  assert.equal(await measure([{...first,capacitySubject:'b'.repeat(64)},last]),undefined);
});
