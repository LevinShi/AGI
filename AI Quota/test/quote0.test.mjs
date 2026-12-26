import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQuote0 } from '../src/quote0.mjs';
import { quote0Options, quote0Summary, quote0Canvas } from '../src/quote0-view.js';
import { initialAccounts } from '../src/catalog.js';
import { createQuotaServer } from '../src/server.mjs';

const instant = Date.parse('2026-10-13T02:00:00Z');
function account(overrides = {}) {
  return { ...initialAccounts().find(account => account.id === 'chatgpt'), source: 'codex', observedAt: new Date(instant).toISOString(), connection: { type: 'codex', status: 'ready' },
    coverage: { month: 'not_applicable' }, pools: [{ id: 'h5', bucket: 'h5', remainingPercent: 12, boundaryKind: 'reset', resetsAt: new Date(instant + 3600_000).toISOString() }], ...overrides };
}
async function harness(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'quota-quote0-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'quote0.json');
  let key = null;
  const secrets = { async get() { return key; }, async set(value) { key = value; }, async delete() { key = null; } };
  const requests = [];
  const state = { time: instant, accounts: [account()] };
  const fetchImpl = async (url, init) => { requests.push({ url, init }); return Response.json(init.method === 'GET' ? [{ type: 'CANVAS_API', key: 'canvas_1' }] : { message: 'accepted' }); };
  const args = { path, snapshot: () => ({ accounts: state.accounts }), secrets, fetchImpl, now: () => state.time, ...options };
  const q = await createQuote0(args); t.after(() => q.close());
  return { q, path, dir, requests, state, secrets, args };
}
const config = { deviceId: 'AA:BB:CC:DD:EE:FF', taskKey: '', accountIds: ['chatgpt'], apiKey: 'dot_app_synthetic_test_key_only', autoSync: true };

test('e-ink projection keeps unknown, N/A, independent pools and per-pool freshness distinct', () => {
  let summary = quote0Summary([account()], ['chatgpt'], instant);
  assert.deepEqual(summary.rows[0].cells.map(c => c.text), ['12%', '?', '—']);
  assert.equal(summary.rows[0].cells[0].low, true);
  assert.match(summary.reset, /恢复 Codex 5h 10\/13 11:00/);
  assert.match(summary.dataTime, /10\/13 10:00 新加坡/);
  summary = quote0Summary([account()], ['chatgpt'], instant + 3600_000);
  assert.equal(summary.rows[0].cells[0].text, '12%!');
  assert.equal(summary.rows[0].cells[0].low, false);
  assert.match(summary.reset, /到点待刷新/);
  const pool = { id: 'month', bucket: 'month', remainingPercent: 70, observedAt: new Date(instant - 48 * 3600_000).toISOString(), refreshFailed: true };
  summary = quote0Summary([account({ pools: [pool] })], ['chatgpt'], instant);
  assert.equal(summary.rows[0].cells[2].text, '70%*');
  assert.match(summary.dataTime, /10\/11 10:00/);
  summary = quote0Summary([account({ pools: [pool, { ...pool, id: 'second' }] })], ['chatgpt'], instant);
  assert.equal(summary.rows[0].cells[2].text, '多池');
});

test('canvas fits 296x152 and sends no account aliases, plans or credentials', () => {
  const accounts = initialAccounts().slice(0, 4).map(a => account({ ...a, alias: 'PRIVATE_ALIAS', plan: 'PRIVATE_PLAN', secret: 'PRIVATE_SECRET' }));
  const summary = quote0Summary(accounts, accounts.map(a => a.id), instant);
  const canvas = quote0Canvas(summary);
  const root = canvas.windowData.default[0];
  assert.equal(root.props.style.width + 12, 296); assert.equal(root.props.style.height + 12, 152);
  assert.ok(root.props.children.reduce((height, n) => height + n.props.style.height, 0) <= 140);
  assert.doesNotMatch(JSON.stringify(canvas), /PRIVATE_/);
});

test('saving credentials uses the secret store; status and JSON never contain the key', async t => {
  const { q, path, secrets } = await harness(t);
  const result = await q.configure(config);
  assert.equal(result.deviceId, 'AABBCCDDEEFF');
  assert.equal(await secrets.get(), config.apiKey);
  assert.doesNotMatch(JSON.stringify(result) + await readFile(path, 'utf8'), /synthetic_test_key/);
  await q.configure({ ...config, apiKey: '' }); assert.equal(await secrets.get(), config.apiKey);
  await assert.rejects(q.configure({ ...config, accountIds: ['chatgpt', 'chatgpt'] }), /不同/);
  await assert.rejects(q.configure({ ...config, deviceId: 'https://evil.test/' }), /序列号/);
  await assert.rejects(q.configure({ ...config, apiKey: 'bad-key' }), /API Key/);
});

test('five large rows and seven compact rows fit with source timestamp and no truncation', () => {
  const accounts = initialAccounts().filter(a => a.visible !== false).slice(0, 7).map(a => account({ ...a }));
  for (const count of [5, 7]) {
    const summary = quote0Summary(accounts, quote0Options(accounts).map(a => a.id), instant, count);
    assert.equal(summary.rows.length, count);
    const canvas = quote0Canvas(summary, { rowCount: count });
    const children = canvas.windowData.default[0].props.children;
    assert.equal(children.length, count + 2);
    assert.ok(children.reduce((sum, item) => sum + item.props.style.height, 0) <= 140);
    assert.equal(children[2].props.style.fontSize, count === 5 ? 15 : 12);
    assert.equal(children.at(-1).props.children[0].props.children,summary.dataTime);
    assert.doesNotMatch(JSON.stringify(canvas), /恢复 |旧值|待刷新/);
  }
});

test('seven-row preferences persist and old four-row configurations gain the fifth source', async t => {
  const { q, state, path, args } = await harness(t);
  state.accounts = initialAccounts().map(a => ({...a,visible:true}));
  const ids = quote0Options(state.accounts).slice(0, 7).map(a => a.id);
  await q.configure({ ...config, rowCount: 7, accountIds: ids });
  const restored = await createQuote0(args); t.after(() => restored.close());
  assert.equal(restored.status().rowCount, 7);
  assert.deepEqual(restored.status().accountIds, ids);
  await assert.rejects(q.configure({ ...config, rowCount: 5, accountIds: ids }), /1–5/);
  await assert.rejects(q.configure({ ...config, rowCount: 9, accountIds: ids }), /布局/);
  const previous = { version: 1, deviceId: 'AABBCCDDEEFF', taskKey: 'canvas_1', accountIds: ['kimi', 'chatgpt', 'cursor', 'minimax'], autoSync: true, keyConfigured: true };
  await writeFile(path, JSON.stringify(previous));
  const upgraded = await createQuote0(args); t.after(() => upgraded.close());
  assert.equal(upgraded.status().rowCount, 5);
  assert.deepEqual(upgraded.status().accountIds, ['kimi', 'chatgpt', 'cursor:grok', 'cursor:other', 'minimax']);
  assert.equal(upgraded.status().taskKey, 'canvas_1');
  assert.equal(upgraded.status().keyConfigured, true);
});

test('official task discovery and payload use explicit loop task; redirects and errors are bounded', async t => {
  const { q, requests } = await harness(t);
  await q.configure(config); await q.check(); await q.send();
  const post = requests.at(-1);
  assert.equal(post.url, 'https://dot.mindreset.tech/api/authV2/open/device/AABBCCDDEEFF/canvas');
  assert.equal(post.init.redirect, 'error');
  assert.equal(post.init.headers.Authorization, `Bearer ${config.apiKey}`);
  const payload = JSON.parse(post.init.body);
  assert.equal(payload.taskType, 'loop'); assert.equal(payload.taskKey, 'canvas_1'); assert.equal(payload.refreshNow, true);
  assert.ok(payload.windowData.default.length);
  assert.doesNotMatch(post.init.body, /dot_app_|主账户/);
  const failing = await harness(t, { fetchImpl: async () => Response.json({ message: `LEAK ${config.apiKey}` }, { status: 401 }) });
  await failing.q.configure(config);
  await assert.rejects(failing.q.check(), error => /API Key 无效/.test(error.message) && !error.message.includes(config.apiKey));
});

test('multiple Canvas contents require selection and never overwrite the first implicitly', async t => {
  const { q, requests } = await harness(t, { fetchImpl: async () => Response.json([{ type: 'CANVAS_API', key: 'one' }, { type: 'CANVAS_API', key: 'two' }]) });
  await q.configure(config);
  await assert.rejects(q.send(), /多个 Canvas/);
  assert.equal(requests.length, 0);
});

test('automatic synchronization sends changes once, preserves test cards and observes reset boundaries', async t => {
  const { q, state, requests } = await harness(t);
  await q.configure(config);
  state.time += 60_000; await q.tick();
  assert.equal(requests.filter(r => r.init.method === 'POST').length, 1);
  state.time += 60_000; await q.tick();
  assert.equal(requests.filter(r => r.init.method === 'POST').length, 1);
  state.time = instant + 3600_000; await q.tick();
  assert.equal(requests.filter(r => r.init.method === 'POST').length, 2);
  assert.match(requests.at(-1).init.body, /12%!/);
  await q.send({ test: true });
  state.accounts[0].pools[0].remainingPercent = 30;
  state.time += 60_000; await q.tick();
  assert.equal(requests.filter(r => r.init.method === 'POST').length, 3);
  state.time += 5 * 60_000; await q.tick();
  assert.equal(requests.filter(r => r.init.method === 'POST').length, 4);
  await q.forget(); state.time += 10 * 60_000; await q.tick();
  assert.equal(requests.filter(r => r.init.method === 'POST').length, 4);
});

test('failed requests back off; changing content and restarts recover without blocking quota service', async t => {
  let failures = 0;
  const { q, state, path, args } = await harness(t, { fetchImpl: async () => { failures++; return Response.json({}, { status: 500 }); } });
  await q.configure(config); state.time += 60_000; await q.tick(); assert.equal(failures, 1);
  state.time += 60_000; await q.tick(); assert.equal(failures, 1);
  state.time += 5 * 60_000; await q.tick(); assert.equal(failures, 2);
  state.accounts = initialAccounts().filter(a => a.id !== 'chatgpt');
  const restarted = await createQuote0(args); t.after(() => restarted.close());
  assert.ok(restarted.status().accountIds.every(id => id !== 'chatgpt'));
  await writeFile(path, 'invalid json');
  const damaged = await createQuote0(args); t.after(() => damaged.close());
  assert.equal(damaged.status().autoSync, false); assert.match(damaged.status().lastMessage, /原文件已保留/);
  assert.equal(await readFile(path, 'utf8'), 'invalid json');
});

test('quote endpoints retain local authorization and do not expose secrets in snapshot or errors', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quota-quote-server-')); t.after(() => rm(dir, { recursive: true, force: true }));
  let key;
  const app = await createQuotaServer({ dataPath: join(dir, 'quotas.json'), adapters: {}, quote0Options: { secrets: { async set(v) { key = v; }, async get() { return key; }, async delete() { key = null; } }, fetchImpl: async () => Response.json([{ type: 'CANVAS_API', key: 'test_canvas' }]) } });
  t.after(() => app.close());
  const origin = `http://127.0.0.1:${app.port}`;
  assert.equal((await fetch(origin + '/api/quote0')).status, 401);
  const html = await (await fetch(origin)).text();
  const token = html.match(/name="quota-token" content="([a-f0-9]+)"/)[1];
  const headers = { 'X-Quota-Token': token, 'Content-Type': 'application/json' };
  const saved = await fetch(origin + '/api/quote0/config', { method: 'POST', headers, body: JSON.stringify(config) });
  assert.equal(saved.status, 200); assert.doesNotMatch(await saved.text(), /synthetic_test_key/);
  const read = await fetch(origin + '/api/quote0', { headers }); assert.equal(read.status, 200); assert.doesNotMatch(await read.text(), /synthetic_test_key/);
  const cross = await fetch(origin + '/api/quote0', { headers: { ...headers, Origin: 'https://evil.test' } }); assert.equal(cross.status, 403);
  const snapshot = await fetch(origin + '/api/snapshot', { headers }); assert.doesNotMatch(await snapshot.text(), /dot_app_/);
});

test('ink labels identify the app and each monthly pool on separate rows', () => {
  const pool=(id,bucket,remainingPercent)=>({id,bucket,remainingPercent});
  const rows=[
    ['antigravity',[pool('claude-gpt-week','week',0),pool('gemini-week','week',26)]],
    ['geminipro',[pool('gemini-week','week',98)]],
    ['cursor',[pool('apiPercentUsed','month',0),pool('totalPercentUsed','month',50),pool('autoPercentUsed','month',99.5)]],
    ['grokbot',[]],['cola',[]],['hark',[pool('hark-day','other',48)]],['muse',[]]
  ].map(([id,pools])=>account({id,providerId:id,pools,coverage:{h5:'not_applicable',week:'not_applicable'}}));
  const summary=quote0Summary(rows,rows.flatMap(a=>a.id==='cursor'?['cursor:grok','cursor:other']:a.id),instant,8);
  assert.deepEqual(summary.rows.map(r=>r.name),['Antigravity','Gemini','Grok','Other Models','Grokbot','Cola','Hark','Muse']);
  assert.equal(summary.rows[0].cells[1].text,'26%');
  for(const rowCount of [5,7,8]){
    const lines=quote0Canvas(summary,{rowCount}).windowData.default[0].props.children.slice(1,-1);
    for(const line of lines)assert.equal(line.props.children.reduce((n,c)=>n+c.props.style.width,0),284);
    assert.deepEqual(lines[2].props.children.map(c=>c.props.children),['Grok','','','>99%']);
    assert.deepEqual(lines[3].props.children.map(c=>c.props.children),['Other Models','','','0%']);
    assert.equal(lines[3].props.children.at(-1).props.style.backgroundColor,'#000');
    if(rowCount===7)assert.equal(lines[6].props.children[1].props.children,'日48%');
  }
});

test('saved seven-source layout keeps both monthly pools and the final account', async t=>{
  const {state,path,args}=await harness(t);
  state.accounts=initialAccounts();
  const accountIds=['antigravity','chatgpt','zcode','geminipro','cursor','grokbot','cola'];
  await writeFile(path,JSON.stringify({version:1,deviceId:'AABBCCDDEEFF',accountIds,rowCount:7,autoSync:true}));
  const q=await createQuote0(args);t.after(()=>q.close());
  const status=q.status();
  assert.equal(status.rowCount,8);
  assert.deepEqual(status.preview.rows.map(r=>r.name),['Antigravity','Codex','ZCode','Gemini','Grok','Other Models','Grokbot','Cola']);
  const children=quote0Canvas(status.preview,{rowCount:8}).windowData.default[0].props.children;
  assert.equal(children.length,10);
  assert.ok(children.reduce((n,x)=>n+x.props.style.height,0)<=140);
  await q.configure({...config,accountIds:['cursor:other','grokbot']});
  const restored=await createQuote0(args);t.after(()=>restored.close());
  assert.deepEqual(restored.status().preview.rows.map(r=>r.name),['Other Models','Grokbot']);
});
