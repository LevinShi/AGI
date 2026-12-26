import test from 'node:test';
import assert from 'node:assert/strict';
import {activityMeter,activityPrompt} from '../src/gemini-activity.mjs';
import {visibleTextTokens} from '../src/visible-text.js';
const subject='a'.repeat(64),now=Date.parse('2026-11-24T05:00:00Z');
const base={subject,observedAt:now,zone:'America/Los_Angeles'};
const row=(n,clock,overrides={})=>({id:String(n).repeat(64),tokens:n,clock,day:'20261123',...overrides});
test('only labeled user prompts count, excluding UI text and wrapper',()=>{
  assert.equal(activityPrompt('提到「abcdef 中文」'),'abcdef 中文');
  assert.equal(visibleTextTokens(activityPrompt('收到以下提示：abcd中')),2);
  assert.equal(activityPrompt('Visited Gemini Apps'),null);
});
test('scopes logged activity to one account, maps minute precision, narrows coverage after a clipped record',()=>{
  const r={...base,rows:[row(3,'晚上8:10 •  •'),row(2,'清晨6:51 •  •',{clipped:true}),row(1,'上午2:00 •')]};
  assert.equal(activityMeter(r,'b'.repeat(64)),null);
  const m=activityMeter(r,subject);
  assert.equal(m.kind,'prompt');assert.equal(m.coverage,'recent');
  assert.equal(m.completeFrom,Date.parse('2026-11-23T14:52:00Z'));
  assert.deepEqual(m.events.map(r=>r.tokens),[1,2,3]);
  assert.equal(m.events[2].at,Date.parse('2026-11-24T04:10:00Z'));
  assert.equal(m.events[2].precisionMs,60000);
});
test('ambiguous timestamps and colliding events leave partial coverage',()=>{
  const r=row(3,'1:30 AM •',{day:'20261101'});
  assert.equal(activityMeter({...base,rows:[r,r,row(1,'5:00 AM •',{day:'20261023'})]},subject).coverage,'partial');
  const duplicate=row(2,'7:10 PM');
  const result=activityMeter({...base,rows:[duplicate,duplicate]},subject);
  assert.equal(result.events.length,1); assert.equal(result.coverage,'partial');
});
test('only verified replies on full prompt rows can supplement token estimates',()=>{
  const input={...base,rows:[
    row(3,'7:30 PM',{outputTokens:21}),
    row(2,'7:29 PM',{outputTokens:20,clipped:true}),
    row(1,'7:28 PM',{outputTokens:-2})]};
  assert.deepEqual(activityMeter(input,subject).events.map(e=>e.outputTokens),[undefined,undefined,21]);
});

test('Chrome matches expanded localized prompts to a dated activity and rejects short ambiguous prefixes',async()=>{
  const {execFileSync}=await import('node:child_process');
  execFileSync('/usr/bin/python3',['-I','-B','-c',`
import importlib.util,datetime,hashlib
s=importlib.util.spec_from_file_location("activity","src/gemini-activity.py")
a=importlib.util.module_from_spec(s);s.loader.exec_module(a)
now=datetime.datetime(2026,11,23,22,0).timestamp()*1000
assert a.detail_minute("今天 上午6:28",now)==("20261123","上午6:28")
assert a.detail_minute("11月21日 上午8:50",now)==("20261121","上午8:50")
assert a.same_preview("abcdefghijkl…","abcdefghijklmnopqrstuvwxyz")
assert not a.same_preview("abc…","abcdefghijklmnopqrstuvwxyz")
subject=hashlib.sha256(b"Quota Desk:gemini-account:v1:example@example.org").hexdigest()
head='<button aria-label="Google Account: A (example@example.org)"></button>'
turn='<div class="conversation-container"><user-query><p class="query-text">Question</p></user-query><model-response><message-content>abcdefgh</message-content></model-response></div>'
assert a.thread_output(head+turn,subject,"Question")==2
assert a.thread_output(head+turn+turn,subject,"Question")==0
assert a.thread_output(head+turn,"b"*64,"Question")==0
`]);
});
