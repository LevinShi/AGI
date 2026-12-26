import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createService} from '../src/service.mjs';
import {parseSubscriptionPage} from '../src/subscription-page.js';
import {initialAccounts} from '../src/catalog.js';
import {projectAccount} from '../src/domain.js';
import {quote0Summary} from '../src/quote0-view.js';
test('Gemini Chrome current and weekly used become remaining, not CLI or marketing plan factors',()=>{
 const f=parseSubscriptionPage('gemini','用量上限\nPRO\n目前使用量\n已使用 12% 將於上午9:29重設\n每週上限 將於11月12日重設 已使用 0%\n升級至 Google AI Ultra');
 assert.equal(f.plan,'Google AI PRO');assert.deepEqual(f.pools.map(p=>[p.bucket,p.remainingPercent]),[['h5',88],['week',100]]);
 assert.throws(()=>parseSubscriptionPage('gemini','Google AI Ultra\n5-hour: 2x\nWeekly: 50%'));
 assert.throws(()=>parseSubscriptionPage('gemini','Weekly: used 106%'));
});
test('Cola headline is a monthly amount, does not double count breakdown, dates are not resets',()=>{
 const f=parseSubscriptionPage('cola','进阶会员卡 会员续订时间：11-27\n总积分\n10,805\n月度 Auto 积分\n4,000\n月度通用积分\n6,805');
 const a={...initialAccounts().find(a=>a.id==='cola'),...f,connection:{type:"cola",status:"ready"},observedAt:new Date().toISOString()};
 const p=projectAccount(a);assert.equal(p.primaryReset.remaining,10805);assert.equal(p.primaryReset.percent,null);
 assert.equal(f.renewalLabel,'11-27');assert.equal(f.plan,'进阶会员卡');assert.equal(p.primaryReset.resetsAt,undefined);
 assert.equal(quote0Summary([a],['cola']).rows[0].cells[2].text,'?');
 assert.equal(parseSubscriptionPage('cola','总积分 0').pools[0].remaining,0);
 assert.throws(()=>parseSubscriptionPage('cola','月度通用积分 1000\n月度 Auto 积分 1000'));
});
test('old subscriptions migrate, custom visibility survives restarts, hidden accounts remain stored and are not refreshed or sent',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'selection-'));t.after(()=>rm(dir,{force:true,recursive:true}));const file=join(dir,'quotas.json');
 const old=initialAccounts().filter(a=>!['cola','geminipro','antigravity'].includes(a.id)).map(({visible,...a})=>a);
 await writeFile(file,JSON.stringify({version:3,accounts:old,enabled:['kimi','youmind','chatgpt'],orderCustomized:true}));
 const seen=[];const read=async a=>{seen.push(a.id);return a};const adapters={codex:read,kimi:read,youmind:read};
 let s=await createService(file,adapters);let snap=s.snapshot();assert.equal(snap.accounts.filter(a=>a.id==='cola').length,1);
 assert.deepEqual(snap.accounts.filter(a=>!a.visible).map(a=>a.id).sort(),['kimi','youmind']);await s.tick();assert.deepEqual(seen,['chatgpt']);
 await s.setVisible(['kimi','cola']);await s.refreshAll();assert.deepEqual(seen,['chatgpt','kimi']);
 await s.readPageCopy('cola','总积分 910\nprivate unrelated phrase');await assert.rejects(s.readPageCopy('cola','不含积分总数'));
 assert.equal(s.snapshot().accounts.find(a=>a.id==='cola').pools[0].remaining,910);assert.doesNotMatch(await readFile(file,'utf8'),/private unrelated/);
 assert.deepEqual(quote0Summary(s.snapshot().accounts,['chatgpt','cola']).rows.map(r=>r.name),['Cola']);
 s.close();s=await createService(file,adapters);assert.deepEqual(s.snapshot().accounts.filter(a=>a.visible).map(a=>a.id).sort(),['cola','kimi']);
 await s.setVisible([]);assert.equal(s.snapshot().accounts.filter(a=>a.visible).length,0);assert.equal(s.snapshot().accounts.length,initialAccounts().length);
 await assert.rejects(s.setVisible(['invalid']));s.close();
});
test('custom cards, appearance and Cola baseline survive restart and later readings', async t => {
  const dir = await mkdtemp(join(tmpdir(),'quota-custom-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const file = join(dir,'records.json');
  let svc = await createService(file,{});
  const id = await svc.add('custom','Devin');
  await svc.setAppearance('compact');
  await svc.setMonthlyBase('cola',800);
  await svc.readPageCopy('cola','总积分 600');
  svc.close();
  svc = await createService(file,{});
  const snap = svc.snapshot();
  assert.equal(snap.appearance,'compact');
  assert.equal(snap.accounts.find(a=>a.id===id).alias,'Devin');
  assert.equal(quote0Summary(snap.accounts,['cola']).rows[0].cells[2].text,'75%');
  await svc.readPageCopy('cola','总积分 0');
  assert.equal(projectAccount(svc.snapshot().accounts.find(a=>a.id==='cola')).primaryReset.percent,0);
  await assert.rejects(svc.setMonthlyBase('cola',0));
  svc.close();
});
test('ZCode screen uses only labelled windows and retains the official observation time', async () => {
  const {decodeZCodePanel} = await import('../src/subscription-readers.mjs');
  const a = {id:'zcode',providerId:'zcode'};
  const text = '最近刷新时间：2026/11/11 21:16\n5 小时剩余 27% 11月11日 23:07 每周剩余\n47% 11月17日 23:25 ZCode MCP\n100% 11月12日 08:00';
  const result=decodeZCodePanel(a,text);
  assert.equal(result.observedAt,new Date(2026,10,11,21,16).toISOString());
  assert.deepEqual(result.pools.map(p=>[p.bucket,p.remainingPercent]),[['h5',27],['week',47]]);
  assert.equal(result.pools[1].resetsAt,new Date(2026,10,17,23,25).toISOString());
  assert.throws(()=>decodeZCodePanel(a,text.replace('每周剩余','没有周窗口')));
});
test('panel excerpts survive a failed scheduled read; the same automatic source resumes after restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'official-panels-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = join(dir, 'records.json');
  let clock = Date.UTC(2026, 0, 1), allowed = false;
  const calls = [];
  const pages = {gemini:'目前使用量 已使用 17%\n每週上限 已使用 29%', cola:'总积分 640'};
  const {subscriptionRecord} = await import('../src/subscription-readers.mjs');
  const adapters = Object.fromEntries(Object.keys(pages).map(id => [id, async account => {
    calls.push(id);
    if (!allowed) throw new Error('panel unavailable');
    return subscriptionRecord(account, parseSubscriptionPage(id, pages[id]), id, clock);
  }]));
  let svc = await createService(file, adapters, {now:() => clock});
  const row = id => svc.snapshot().accounts.find(a => a.id === id);
  for (const id of Object.keys(pages)) {
    await svc.connect(id,id);
    await svc.readPageCopy(id,pages[id]);
  }
  const excerpts = Object.fromEntries(Object.keys(pages).map(id => [id,row(id)]));
  svc.close();
  svc = await createService(file, adapters, {now:() => clock});
  calls.length = 0;
  clock += 24 * 60 * 60_000;
  await svc.tick();
  assert.deepEqual(calls.sort(), ['cola','gemini']);
  for (const id of Object.keys(pages)) {
    assert.equal(row(id).connection.status,'error');
    assert.equal(row(id).source,'pagecopy');
    assert.equal(row(id).observedAt,excerpts[id].observedAt);
    assert.deepEqual(row(id).pools,excerpts[id].pools);
  }
  allowed = true; clock += 15 * 60_000;
  await svc.tick();
  assert.equal(calls.length,2);
  await svc.refreshAll();
  for (const id of Object.keys(pages)) {
    assert.equal(row(id).source,id);
    assert.equal(row(id).connection.status,'ready');
    assert.equal(row(id).observedAt,new Date(clock).toISOString());
  }
  svc.close();
});

test('Gemini keeps both Chrome reset times on their respective quota windows across a Singapore date boundary', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  try {
    const text = '目前使用量\n已使用 0%\n將於上午7:29重設\n每週上限\n將於 11月19日下午5:29重設\n已使用 1%';
    const fields = parseSubscriptionPage('gemini',text,Date.parse('2026-11-14T14:00:00Z'));
    assert.deepEqual(fields.pools.map(p => p.resetsAt), ['2026-11-14T15:29:00.000Z','2026-11-20T01:29:00.000Z']);
    const next = parseSubscriptionPage('gemini','目前使用量 已使用 2% 将于上午12:10重置\n每周上限 已使用 8%', Date.parse('2026-12-31T07:00:00Z'));
    assert.deepEqual(next.pools.map(p => p.resetsAt), ['2026-12-31T08:10:00.000Z',null]);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('Tabbit Gemini and Antigravity keep all six windows and their sources distinct', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quota-gemini-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = join(dir, 'quota.json');
  const now = Date.parse('2026-11-24T02:00:00Z');
  const paid = 'PRO\n目前用量\n已使用 0%\n重設時間：下午10:26\n每週上限\n重設時間：11月23日下午6:26\n已使用 0%';
  const anti = 'Gemini Models Weekly limit 94 % left\nResets in 6d 23h 5h limit 78 % left\nResets in 4h 31m\nClaude and GPT models Weekly limit 100 % left\n5h limit 100 % left';
  const service = await createService(file, {}, {now:()=>now});
  await service.readPageCopy('geminipro', paid);
  await service.readPageCopy('antigravity', anti);
  assert.equal(service.observedUsage('gemini').length, 0);
  assert.deepEqual(service.observedUsage('geminipro').map(row => row.used), [0,0]);
  assert.deepEqual(service.observedUsage('antigravity').map(row => row.used), [6,22,0,0]);
  const pools = service.snapshot().accounts.find(account => account.id==='antigravity').pools;
  assert.equal(pools.find(p=>p.id==='gemini-h5').resetsAt, '2026-11-24T06:31:00.000Z');
  assert.equal(pools.find(p=>p.id==='claude-gpt-h5').resetsAt, null);
  await assert.rejects(service.readPageCopy('antigravity', 'Gemini Models Weekly Limit Remaining 70%'));
  service.close();
});
