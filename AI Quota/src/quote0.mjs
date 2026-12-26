import { readFile, writeFile, mkdir, rename, chmod } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { quote0Secrets } from './quote0-secrets.mjs';
import { quote0Options, QUOTE0_DEFAULT_ACCOUNTS, quote0RowCount, quote0FillAccounts, quote0Summary, quote0Canvas, quote0TestSummary } from './quote0-view.js';


const API = 'https://dot.mindreset.tech/api/authV2/open/device/';
function normalizeDevice(value) {
  if (typeof value !== 'string') throw new Error('请填写设备序列号');
  const text = value.trim();
  const id = /^(?:[a-fA-F0-9]{2}[:-]){5}[a-fA-F0-9]{2}$/.test(text) ? text.replace(/[:-]/g, '') : text;
  if (!/^[a-zA-Z0-9_-]{6,80}$/.test(id)) throw new Error('设备序列号格式无效，请从 Dot App 复制');
  return id;
}
function inkLayout(accounts, ids, count, strict=false) {
  const options=quote0Options(accounts);
  const legacy=new Set(accounts.filter(a=>a.providerId==='cursor').map(a=>a.id));
  const expanded=ids.flatMap(id=>legacy.has(id)?[id+':grok',id+':other']:[id]);
  const accountIds=expanded.filter(id=>options.some(a=>a.id===id));
  if((strict && expanded.length!==accountIds.length)||new Set(accountIds).size!==accountIds.length||accountIds.length>8)
    throw new Error(`请选择 1–${count} 个不同的额度池`);
  const rowCount=accountIds.length<=count?count:accountIds.length<=7?7:8;
  return {accountIds,rowCount};
}
function validatedConfig(input, accounts) {
  if (!input || typeof input !== 'object') throw new Error('设备配置无效');
  const deviceId = normalizeDevice(input.deviceId);
  const taskKey = typeof input.taskKey === 'string' ? input.taskKey.trim() : '';
  if (taskKey && !/^[a-zA-Z0-9_-]{1,160}$/.test(taskKey)) throw new Error('内容标识格式无效，请通过“检查连接”获取');
  const accountIds = input.accountIds;
  const rowCount = input.rowCount ?? 5;
  if (![5, 7, 8].includes(rowCount)) throw new Error('请选择 5、7 或 8 行布局');
  const error=new Error(`请选择 1–${rowCount} 个不同的额度池`);
  if(!Array.isArray(accountIds)||!accountIds.length||accountIds.length>rowCount)throw error;
  return { version: 1, deviceId, taskKey, ...inkLayout(accounts,accountIds,rowCount,true), autoSync: input.autoSync === true };
}

export async function createQuote0({ path, snapshot, secrets = quote0Secrets(path), fetchImpl = fetch, now = Date.now }) {
  let config = { version: 1, deviceId: '', taskKey: '', accountIds: QUOTE0_DEFAULT_ACCOUNTS, rowCount: 5, autoSync: false, keyConfigured: false };
  let storageWarning = '';
  try {
    const raw = await readFile(path, 'utf8');
    if (raw.length > 32_768) throw new Error();
    const stored = JSON.parse(raw);
    if (stored.version !== 1) throw new Error();
    const available = snapshot().accounts;
    const count = quote0RowCount(stored.rowCount);
    if (!Array.isArray(stored.accountIds) || (!stored.accountIds.length && stored.autoSync) || stored.accountIds.length > count || new Set(stored.accountIds).size !== stored.accountIds.length) throw new Error();
    const {accountIds:retained,rowCount}=inkLayout(available,stored.accountIds,count);
    const ids = stored.rowCount === undefined ? quote0FillAccounts(available, retained, rowCount) : retained;
    stored.accountIds = ids;
    if (!ids.length) stored.autoSync = false;
    // Removing an account must not prevent the main application from starting.
    config = { ...stored, deviceId: normalizeDevice(stored.deviceId), accountIds: stored.accountIds, keyConfigured: stored.keyConfigured === true };
    config = { version: 1, deviceId: config.deviceId, taskKey: typeof stored.taskKey === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(stored.taskKey) ? stored.taskKey : '', accountIds: config.accountIds, rowCount, autoSync: stored.autoSync === true, keyConfigured: config.keyConfigured };
  } catch (error) { if (error.code !== 'ENOENT') storageWarning = '墨水屏配置无法读取，已暂停同步；请重新保存设置。原文件已保留'; }
  let lastSentAt = null, lastMessage = '', busy = false, closed = false, hash = '', nextAttempt = 0, lastPreview = null;
  if (secrets.initialize) {
    const previouslyConfigured = config.keyConfigured;
    try {
      const stored = await secrets.initialize({ migrate: previouslyConfigured });
      config.keyConfigured = stored.available;
      if (stored.migrated) lastMessage = 'API Key 已迁移至本机文件，后续同步无需钥匙串授权';
      else if (previouslyConfigured && !stored.available) lastMessage = '已停止请求钥匙串授权；请重新粘贴一次 API Key 并保存，设备及布局设置已保留';
    } catch (error) { config.keyConfigured = false; lastMessage = error.message; }
  }
  let queue = Promise.resolve();
  const exclusive = action => {
    const next = queue.catch(() => {}).then(async () => { if (closed) throw new Error('墨水屏同步已停止'); return action(); });
    queue = next; return next;
  };
  async function save() {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await chmod(dirname(path), 0o700);
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' });
    await rename(tmp, path);
  }
  async function request(route, body) {
    const key = await secrets.get();
    if (!key) throw new Error('尚未保存 API Key，请在设置中填写');
    let response;
    try {
      response = await fetchImpl(`${API}${encodeURIComponent(config.deviceId)}/${route}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15_000), redirect: 'error' });
    } catch { throw new Error('无法连接 Dot 服务，请检查网络后重试'); }
    if (!response.ok) {
      const message = { 400: 'Dot 未接受请求，请检查设备序列号或内容设置', 401: 'API Key 无效或已过期，请重新填写', 403: '此 API Key 没有该设备的访问权限', 404: '设备或 Canvas 内容不存在，请在 Dot 循环列表添加 Canvas API', 429: 'Dot 请求过于频繁，稍后再试' }[response.status] || 'Dot 服务暂时无法更新设备，请稍后再试';
      // Never forward a server's response body: it may echo credentials or payloads.
      throw new Error(message);
    }
    try { return await response.json(); } catch { throw new Error('Dot 返回格式无法识别，请稍后重试'); }
  }
  async function findTask() {
    const data = await request('loop/list');
    if (!Array.isArray(data)) throw new Error('Dot 内容列表格式无法识别');
    const tasks = data.filter(item => item.type === 'CANVAS_API' && typeof item.key === 'string');
    let task = config.taskKey ? tasks.find(item => item.key === config.taskKey) : tasks.length === 1 ? tasks[0] : tasks.find(item => item.taskAlias === 'Quota Desk');
    if (!task) throw new Error(tasks.length > 1 ? '找到多个 Canvas 内容，请在设置中选择 Quota Desk 内容' : '请在 Dot App 的设备循环列表添加 Canvas API 内容');
    config.taskKey = task.key;
    await save();
    return task;
  }
  const preview = () => quote0Summary(snapshot().accounts, config.accountIds, now(), config.rowCount);
  const status = () => ({ ...config, lastSentAt, lastMessage: storageWarning || lastMessage, busy, preview: preview() });
  async function send(test = false, force = true) {
    if (!config.deviceId || !config.keyConfigured) { if (force) throw new Error('请先保存设备序列号和 API Key'); return status(); }
    const summary = test ? quote0TestSummary() : preview();
    if (!summary.rows.length) throw new Error('选中的账户已不存在，请重新选择');
    const displayHash = () => createHash('sha256').update(JSON.stringify([config.deviceId, config.taskKey, config.rowCount, summary.rows])).digest('hex');
    const nextHash = displayHash();
    if (!force && (hash === nextHash || now() < nextAttempt)) return status();
    busy = true;
    try {
      if (!config.taskKey) await findTask();
      await request('canvas', { taskType: 'loop', taskKey: config.taskKey, refreshNow: true, taskAlias: 'Quota Desk', ...quote0Canvas(summary, { test, rowCount: config.rowCount }) });
      lastSentAt = new Date(now()).toISOString();
      lastMessage = test ? '测试卡已提交；设备休眠时会在醒来后显示' : '额度摘要已提交；设备休眠时会在醒来后显示';
      if (!test) { hash = displayHash(); lastPreview = summary; }
      // A test card remains visible until the user chooses to send real data.
      nextAttempt = now() + (test ? 5 * 60_000 : 60_000);
    } catch (error) { lastMessage = error.message; nextAttempt = now() + 5 * 60_000; throw error; }
    finally { busy = false; }
    return status();
  }
  return {
    status,
    async configure(input) { return exclusive(async () => {
      const next = validatedConfig(input, snapshot().accounts);
      const key = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
      if (key && !/^dot_app_[a-zA-Z0-9_-]{8,512}$/.test(key)) throw new Error('API Key 格式无效，应以 dot_app_ 开头');
      if (key) await secrets.set(key);
      config = { ...next, keyConfigured: !!key || config.keyConfigured };
      hash = ''; nextAttempt = now() + 60_000; lastMessage = '配置已保存'; lastPreview = null;
      await save(); storageWarning = ''; return status();
    }); },
    async check() { return exclusive(async () => {
      if (!config.deviceId || !config.keyConfigured) throw new Error('请先保存设备序列号和 API Key');
      const data = await request('loop/list');
      if (!Array.isArray(data)) throw new Error('Dot 内容列表格式无法识别');
      const tasks = data.filter(t => t.type === 'CANVAS_API' && typeof t.key === 'string').map(t => ({ key: t.key, name: typeof t.taskAlias === 'string' ? t.taskAlias.slice(0, 100) : 'Canvas API' }));
      if (!tasks.length) throw new Error('连接成功，但循环列表里没有 Canvas API；请先在 Dot App 添加');
      if (!config.taskKey && tasks.length === 1) { config.taskKey = tasks[0].key; await save(); }
      lastMessage = '账户授权有效，已找到 Canvas 内容'; return { ...status(), tasks };
    }); },
    send: ({ test = false } = {}) => exclusive(() => send(test)),
    async tick() {
      if (closed || !config.autoSync || now() < nextAttempt) return;
      // Only one automatic job is queued; slow requests never accumulate work.
      nextAttempt = now() + 60_000;
      return exclusive(async () => {
        if (!config.autoSync) return;
        nextAttempt = 0;
        try { await send(false, false); } catch { /* error is visible in status; retry after cooldown */ }
      }).catch(() => {});
    },
    async forget() { return exclusive(async () => { await secrets.delete(); config.autoSync = false; config.keyConfigured = false; hash = ''; lastMessage = '已删除本机保存的密钥'; await save(); return status(); }); },
    close() { closed = true; },
    get lastPreview() { return lastPreview; }
  };
}
