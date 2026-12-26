import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectAccount, sortByRecovery, cueResetEstimate, beijingTime, beijingInput, fromBeijingInput } from '../src/domain.js';
import { initialAccounts } from '../src/catalog.js';
import { createService } from '../src/service.mjs';

const now = Date.parse('2026-10-22T09:00:00Z');
const at = hours => new Date(now + hours * 3600000).toISOString();
const pool = (id, bucket, hours, label = id) => ({ id, bucket, label, resetsAt: at(hours), remainingPercent: 60, boundaryKind: 'reset' });
const account = (providerId, pools) => projectAccount({ ...initialAccounts().find(a => a.providerId === providerId), observedAt: at(0), connection: { status: 'ready' }, pools }, now);

test('primary recovery follows the requested quota, even when a different quota resets earlier', () => {
  const pro = account('chatgpt', [pool('h', 'h5', 1), pool('w', 'week', 120)]);
  assert.equal(pro.primaryReset.id, 'w');
  assert.equal(pro.primaryResetLabel, '周重置');
  assert.equal(pro.nextReset.id, 'h');
  for (const id of ['minimax', 'zcode']) {
    const a = account(id, [pool('h', 'h5', 1), pool('w', 'week', 48, 'Coding Plan'), pool('mcp', 'week', 2, 'MCP')]);
    assert.equal(a.primaryReset.id, id === 'zcode' ? 'w' : 'mcp');
    assert.equal(a.primaryResetLabel, '周重置');
  }
  const kimi = account('kimi', [pool('h', 'h5', 1), pool('w', 'week', 4), pool('monthCode', 'month', 3), pool('month-total', 'month', 72)]);
  assert.equal(kimi.primaryReset.id, 'month-total');
  const cursor = account('cursor', [pool('totalPercentUsed', 'month', 1), pool('apiPercentUsed', 'month', 2), pool('autoPercentUsed', 'month', 48)]);
  assert.equal(cursor.primaryReset.id, 'autoPercentUsed');
  assert.match(cursor.primaryResetLabel, /Cursor/);
});

test('missing primary time never falls back to a short window or another model pool', () => {
  for (const id of ['chatgpt', 'kimi', 'zcode', 'minimax']) assert.equal(account(id, [pool('h', 'h5', 1)]).primaryReset, null);
  assert.equal(account('cursor', [pool('apiPercentUsed', 'month', 2)]).primaryReset, null);
  const a = account('minimax', [{ ...pool('w', 'week', 48), resetsAt: null }, pool('h', 'h5', 1)]);
  assert.equal(a.primaryReset.resetsAt, null);
  assert.equal(account('grokbot', [{ ...pool('trial', 'other', 1), boundaryKind: 'expiry' }]).primaryReset, null);
});

test('ascending and descending use primary timestamps; past and unknown stay last; ties are stable', () => {
  const a = account('zcode', [pool('w', 'week', 48), pool('h', 'h5', 1)]);
  const b = account('minimax', [pool('w', 'week', 24)]);
  const past = account('muse', [pool('s', 'week', -24)]);
  const missing = account('cursor', []);
  const equal = { ...b, id: 'same-time' };
  const source = [a, past, b, missing, equal];
  assert.deepEqual(sortByRecovery(source, 'reset-asc', now).map(a => a.id), [b.id, equal.id, a.id, past.id, missing.id]);
  assert.deepEqual(sortByRecovery(source, 'reset-desc', now).map(a => a.id), [a.id, b.id, equal.id, past.id, missing.id]);
  assert.deepEqual(sortByRecovery(source, 'manual', now), source);
  assert.equal(source[1], past);
});

test('Shanghai display and manual entry ignore the host timezone including DST', () => {
  const previous = process.env.TZ;
  try {
    for (const zone of ['America/Los_Angeles', 'UTC', 'Asia/Singapore']) {
      process.env.TZ = zone;
      assert.equal(beijingTime('2026-11-01T17:30:00Z', true), '2026-11-02 01:30 新加坡时间');
      assert.equal(beijingInput('2026-11-01T17:30:00Z'), '2026-11-02T01:30');
      assert.equal(fromBeijingInput('2026-11-02T01:30'), '2026-11-01T17:30:00.000Z');
    }
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

test('sort mode persists across restart and manual reordering restores manual mode without losing accounts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quota-recovery-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'quotas.json');
  const service = await createService(path, {}); t.after(() => service.close());
  const ids = service.snapshot().accounts.map(a => a.id);
  await service.setSortMode('group-reset');
  await service.setSortMode('capacity-week-desc','capacity');
  await assert.rejects(service.setSortMode('capacity-month-desc','quota'), /排序方式/);
  const restarted = await createService(path, {}); t.after(() => restarted.close());
  assert.equal(restarted.snapshot().sortMode, 'group-reset');
  assert.equal(restarted.snapshot().capacityRank,'capacity-week-desc');
  assert.deepEqual(restarted.snapshot().accounts.map(a => a.id), ids);
  await assert.rejects(restarted.setSortMode('invalid'), /排序方式/);
  await restarted.reorder([...ids].reverse());
  assert.equal(restarted.snapshot().sortMode, 'manual');
  assert.equal(restarted.snapshot().capacityRank,null);
  assert.deepEqual(restarted.snapshot().accounts.map(a => a.id), [...ids].reverse());
});

test('Cue relative-day precision participates in global order without storing a clock time',()=>{
  const observedAt='2026-11-24T02:00:00Z',time=Date.parse(observedAt);
  const cue={providerId:'cue',observedAt,primaryReset:{resetLabel:'1 天后重置'}};
  const other={providerId:'hark',primaryReset:{resetsAt:'2026-12-06T17:36:00Z'}};
  assert.equal(cueResetEstimate(cue),time+86400000);
  assert.equal(cue.primaryReset.resetsAt,undefined);
  assert.deepEqual(sortByRecovery([other,cue],'reset-asc',time),[cue,other]);
  assert.deepEqual(sortByRecovery([cue,other],'reset-desc',time),[other,cue]);
});

test('group order uses upcoming resets inside each group and keeps manual order intact', () => {
  const a = (providerId, hours) => ({ providerId, primaryReset: hours == null ? null : { resetsAt: at(hours) } });
  const source = [a('kimi', 1), a('cursor', 6), a('cola', null), a('muse', -2), a('hark', 2), a('devin', 3), a('zcode', 4), a('chatgpt', 1)];
  assert.deepEqual(sortByRecovery(source, 'group-reset', now).map(row => row.providerId),
    ['devin', 'cursor', 'cola', 'hark', 'muse', 'chatgpt', 'zcode', 'kimi']);
  assert.equal(sortByRecovery(source, 'manual', now)[0].providerId, 'kimi');
});
