import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeMuse, parseMusePanel } from '../src/muse-client.mjs';
import { percentOf } from '../src/domain.js';
import { initialAccounts } from '../src/catalog.js';
import {museObservation,museSampleNote} from '../src/muse-history.mjs';
const account = initialAccounts().find(a=>a.providerId==='muse');
const sample = {status:200,observedAt:'2030-06-05T12:00:00Z',plan:'Muse Free',usage:{percentUsed:0,resetsAt:1907280000,state:'METERED'},cadence:'Weekly limit resets on Jun 10',topupBalance:1000,topupTotal:1000};
test('partial Muse history preserves separate weekly-cycle and trailing-seven-day figures',()=>{
  const history={at:Date.now(),scanned:2,sevenTokens:120,sevenInput:35,sevenOutput:85,sevenMessages:4,cycleTokens:21,cyclePct:10};
  assert.equal(museObservation(history).tokens,120);
  assert.equal(museObservation({...history,sevenOutput:84}),null);
  assert.equal(museObservation({...history,scanned:0}),null);
  assert.match(museSampleNote(history),/本周重置后观察到 0\.0021 万，同次额度已用 10%/);
  assert.doesNotMatch(museSampleNote({...history,cycleTokens:undefined}),/本周重置后/);
});
test('Muse weekly usage and non-expiring extras remain distinct, without treating internal units as tokens',()=>{
  const result=decodeMuse(account,sample);
  assert.equal(result.pools[0].bucket,'week'); assert.equal(percentOf(result.pools[0]),100);
  assert.equal(result.pools[0].resetsAt,new Date(1907280000000).toISOString());
  assert.equal(result.pools[1].bucket,'other'); assert.equal(result.pools[1].remaining,undefined);
  assert.equal(percentOf(result.pools[1]),100); assert.equal(result.pools[1].boundaryKind,'expiry');
});
test('Muse unknown cadence is not invented and malformed reads cannot become zero usage',()=>{
  assert.equal(decodeMuse(account,{...sample,cadence:'Unknown'}).pools[0].bucket,'other');
  assert.throws(()=>decodeMuse(account,{...sample,usage:{state:'METERED'}}),{code:'schema'});
  assert.throws(()=>decodeMuse(account,{status:401}),{code:'auth'});
});

test('Muse reads subscription and additional token percentages from separate settings rows', () => {
  const fields = parseMusePanel(['Settings','Usage','Free plan','Weekly limit resets on Nov 16','33% used','Additional tokens','Never expires','0% used (1B tokens left)']);
  const a = decodeMuse(account, fields);
  assert.equal(percentOf(a.pools[0]),67);
  assert.equal(a.pools[0].resetLabel,'Nov 16'); assert.equal(a.pools[0].resetsAt,null);
  assert.equal(percentOf(a.pools[1]),100);
  assert.equal(parseMusePanel(['Usage','Weekly limit resets on Nov 16','Additional tokens','0% used']).status,502);
});

test('a fresh Muse read replaces an old reset rather than advancing it arithmetically', () => {
  const old = { ...account, pools: [{ id: 'subscription', resetsAt: '2026-10-10T17:20:28.000Z' }] };
  const value = decodeMuse(old, { ...sample, observedAt: '2026-10-22T09:00:00Z', usage: { state: 'METERED', percentUsed: 3, resetsAt: 1792868135 } });
  assert.equal(value.pools[0].resetsAt, new Date(1792868135000).toISOString());
  assert.equal(value.pools[0].usedPercent, 3);
  assert.equal(value.connection.status, 'ready');
});
