import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseSubscriptionPage} from '../src/subscription-page.js';
import {cleanAccount} from '../src/domain.js';
import {verifiedCapacitySamples} from '../src/verified-capacity.mjs';
import {makeDevinWeekRecord,readDevinWeeklyCalibration} from '../src/devin-weekly-calibration.mjs';

const scope={id:'gemini',provider:'gemini',plan:'Pro',pool:'gemini-week',capacitySubject:'a'.repeat(64)};
const point=(at,used,capacityTokens,overrides={})=>({...scope,reset:90,at,used,capacityTokens,...overrides});
test('native counters require two separate observations in the same verified account, cycle, pool and model',()=>{
  assert.deepEqual(verifiedCapacitySamples([point(10,1,0),point(20,21,100),point(22,100,300)],scope),[{start:10,end:20,spent:20,tokens:100}]);
  for (const change of [{reset:91},{pool:'gemini-h5'},{plan:'Ultra'},{capacitySubject:'b'.repeat(64)},{provider:'geminipro'},{capacityTokens:undefined},{used:4}]) {
    assert.deepEqual(verifiedCapacitySamples([point(10,1,0),point(20,15,900,change)],scope),[]);
  }
  assert.deepEqual(verifiedCapacitySamples([point(10,5,100),point(20,25,200),point(21,10,190)],scope),[]);
  assert.deepEqual(verifiedCapacitySamples([point(10,5,100),point(20,25,200)],scope,{model:'claude-opus-5-5-medium'}),[]);
});
test('explicit per-window used token counter survives native validation; copied or unbound readings do not',()=>{
  const raw='PRO\nCurrent usage\n0% used\nUsed tokens: 0\nWeekly limit\n15% used\nTokens used: 12,345\nContext window: 1,000,000 tokens';
  const fields=parseSubscriptionPage('gemini',raw);
  const base={id:scope.id,providerId:'gemini',source:'gemini',capacitySubject:scope.capacitySubject,...fields};
  assert.deepEqual(cleanAccount(base).pools.map(p=>p.capacityTokens),[0,12345]);
  for (const mod of [{source:'pagecopy'},{capacitySubject:'unknown'}]) {
    const a=cleanAccount({...base,...mod});
    assert.equal(a.capacitySubject,undefined);
    assert(a.pools.every(p=>p.capacityTokens===undefined));
  }
});
test('Devin frozen user calibration is restricted to the same account, plan and weekly pool',async()=>{
  const account={id:'one',providerId:'devin',source:'devin',plan:'Test plan',capacitySubject:scope.capacitySubject};
  const usage={usageAvailable:true,issues:[],localMetering:{requestFingerprint:'b'.repeat(64)},rows:[
    {model:'claude-opus-5-5-high',tokens:300,requests:3},
    {model:'claude-opus-5-5-medium',tokens:160,requests:2},
    {model:'compactor',tokens:40,requests:1}]};
  const record=makeDevinWeekRecord(account,{start:1,end:100},usage);
  const file=join(await mkdtemp(join(tmpdir(),'quota-calibration-')),'fixture');
  await writeFile(file,JSON.stringify(record),{mode:0o600});
  assert.equal((await readDevinWeeklyCalibration(account,{id:'week'},file)).capacity,460);
  for(const mod of [{id:'two'},{providerId:'cursor'},{capacitySubject:'c'.repeat(64)},{plan:'other'},{source:'pagecopy'}]) {
    assert.equal(await readDevinWeeklyCalibration({...account,...mod},{id:'week'},file),null);
  }
  assert.equal(await readDevinWeeklyCalibration(account,{id:'day'},file),null);
});

import {devinNativeCounters} from '../src/devin-client.mjs';
test('Devin only attributes a native counter to Medium with complete same-pool evidence',()=>{
  const realShape={weekly_percentage:31,daily_percentage:0,overage_balance:612,weekly_reset_at:'2026-11-02T08:00:00Z'};
  assert.deepEqual(devinNativeCounters(realShape),{});
  const count={...realShape,weekly_tokens_used:100,weekly_tokens_by_model:{'claude-opus-5-5-medium':80,'claude-opus-5-5-high':20}};
  assert.deepEqual(devinNativeCounters(count),{week:{used:31,capacityTokens:100}});
  assert.equal(devinNativeCounters({...count,weekly_tokens_by_model:{'claude-opus-5-5-medium':100}}).week.capacityModel,'claude-opus-5-5-medium');
});
