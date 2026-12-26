import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHarkPanel, readHarkQuota } from '../src/hark-reader.mjs';
import {harkTextObservation} from '../src/hark-history.mjs';
import {harkPreviousMonthlyReset} from '../src/hark-panel.js';

const panel={lines:['0% of daily limit used','2% of monthly limit used','Daily resets Tomorrow at 1:03 PM','Monthly resets Dec 6, 2026 at 9:36 AM'],
  captured:Date.parse('2026-11-24T06:00:00Z'),zone:'America/Los_Angeles',plan:'hark Pro'};
test('closed Hark reads the billing page directly without requesting accessibility', async () => {
  const calls = [];
  const response = await readHarkQuota({
    appIsRunning: async () => false,
    readApp: async () => { calls.push('native'); },
    readWeb: async () => { calls.push('web'); return panel; }
  });
  assert.deepEqual(calls, ['web']);
  assert.equal(response.fields.pools[1].remainingPercent, 98);
});

test('Hark reads web quota and chat together, with the running app as a fallback', async () => {
  const calls = [];
  await readHarkQuota({
    appIsRunning: async () => true,
    readApp: async () => { calls.push('native'); return panel; },
    readWeb: async () => { calls.push('web'); return panel; }
  });
  assert.deepEqual(calls, ['web']);
  calls.length=0;
  const native=await readHarkQuota({appIsRunning:async()=>true,readApp:async()=>{calls.push('app');return panel;},
    readWeb:async()=>{calls.push('web');throw Error('offline');}});
  assert.deepEqual(calls,['web','app']);assert.equal(native.source,'app');
  await assert.rejects(readHarkQuota({
    appIsRunning: async () => false,
    readWeb: async () => { throw Object.assign(new Error(), {code:'auth'}); }
  }), {code:'auth', message:/Tabbit/});
});
test('Hark binds text only to the same membership and excludes partial history from capacity extrapolation',()=>{
  const to=30*86400000,subject='a'.repeat(64),events=[{id:'b'.repeat(64),at:to-1,role:'user',tokens:10},
    {id:'c'.repeat(64),at:to-8*86400000,role:'assistant',tokens:50}];
  const sample={subject,from:0,to,events,note:'主时间线'};
  const bound=harkTextObservation(sample);
  assert.equal(bound.webTextMeter.coverage,'partial');assert.equal(bound.webTextMeter.events.length,2);
  assert.equal(bound.capacitySubject,subject);
  assert.equal(harkTextObservation({...sample,subject:null}).unboundTextObservation.tokens,10);
  assert.equal(harkTextObservation({}).unboundTextObservation,undefined);
});
test('Hark monthly subtotal uses the local reset boundary and skips ambiguous month ends',()=>{
  const zone='America/Los_Angeles';
  assert.equal(harkPreviousMonthlyReset('2026-11-06T17:36:00Z',zone),'2026-10-06T16:36:00.000Z');
  assert.equal(harkPreviousMonthlyReset('2026-02-28T17:36:00Z',zone),null);
  const end='2026-12-06T17:36:00Z',at=Date.parse('2026-11-24T06:00Z'),start=Date.parse('2026-11-06T17:36:00Z');
  const data={subject:'a'.repeat(64),to:at,from:at-30*86400000,note:'部分可见',events:[
    {id:'b'.repeat(64),role:'user',tokens:12345,at:start-1},{id:'c'.repeat(64),role:'assistant',tokens:2000,at:start+1}]};
  assert.match(harkTextObservation(data,{resetsAt:end,remainingPercent:98},zone).webTextMeter.note,/本周期可见文本 0.2 万 Token，月额度已用 2%/);
});
test('Hark official daily/monthly consumption and browser-local reset times',()=>{
  const result = parseHarkPanel(panel);
  assert.equal(result.plan,'Hark Pro');
  assert.deepEqual(result.pools.map(p=>[p.bucket,p.remainingPercent,p.resetsAt]),[
    ['other',100,'2026-11-24T21:03:00.000Z'],['month',98,'2026-12-06T17:36:00.000Z']]);
});
test('Hark rejects missing, conflicting or out-of-range usage and omits unrecognized dates',()=>{
  for(const lines of [[],[...panel.lines,'98% of monthly limit used'],['0% of daily limit used','101% of monthly limit used']])
    assert.throws(()=>parseHarkPanel({...panel,lines}));
  assert.equal(parseHarkPanel({...panel,lines:panel.lines.slice(0,2)}).pools[0].resetsAt,null);
});

test('Hark recognizes WebKit split reset captions and narrow spaces around the clock',()=>{
  const report = parseHarkPanel({...panel,lines:[...panel.lines.slice(0,2),'Daily resets','Tomorrow at 1:03\u202fPM','Monthly resets\nDec 6, 2026 at 9:36\u202fAM']});
  assert.deepEqual(report.pools.map(p=>p.resetsAt),['2026-11-24T21:03:00.000Z','2026-12-06T17:36:00.000Z']);
});
