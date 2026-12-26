import {geminiTextDays} from './gemini-activity.mjs';
import {tier,interval} from './refresh-policy.mjs';
import {mergeTextMeter} from './text-capacity.mjs';
import {writePrivateJson} from './capacity-cache.mjs';
import {collectCapacityHistory, restoreLastObservedPools, readCapacityBackups} from './token-capacity.mjs';
import {quotaObservations} from './additional-usage.mjs';
import {parseSubscriptionPage} from './subscription-page.js';
import {subscriptionRecord} from './subscription-readers.mjs';
import { readFile, mkdir, chmod, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { initialAccounts, APP_ICONS, THEMES, PROVIDERS, providerVisible, recommendedOrder, reorderAccounts } from './catalog.js';
import { cleanAccount, CAPACITY_RANKS, RESET_SORT_MODES } from './domain.js';
import { AdapterError, decodeCodexBar } from './adapters.mjs';
import { liveAdapters, providerForConnector } from './providers.mjs';
import { closeLocalClients } from './local-clients.mjs';

export const AUTO_REFRESH_MS = 24 * 60 * 60_000;
export async function createService(path, adapters = liveAdapters, { now = Date.now, policy } = {}) {
  let accounts = initialAccounts(), orderCustomized = false;
  let sortMode = 'priority', capacityRank = null, appearance = 'large', theme = 'system', icon = 'terracotta';
  let needsPaReaders = false;
  // Personal purchases live beside this account store and never enter release packages.
  const billingPath = path + '.subscriptions.json';
  let subscriptions = {};
  try {
    subscriptions = JSON.parse(await readFile(billingPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('无法读取本地订阅价格表');
  }
  // Store only per-view accounting policy beside the private purchase record.
  let changedPolicy=false;
  // Replace the conservative defaults once for the owner's confirmed pools.
  // Keep the purchase IDs (one bill), trial flags and later explicit edits.
  if(subscriptions.purchases && !subscriptions.independentPoolsV1){
    for(const [account,keys] of Object.entries({cursor:['grok','other'],grokbot:['default'],
      gemini:['default'],geminipro:['web'],antigravity:['gemini','claude']})){
      const plan=subscriptions.purchases[subscriptions.accounts?.[account]];
      if(!plan)continue;
      plan.independence??={};
      plan.trial??={};
      for(const key of keys){
        const k=account+'.'+key;
        plan.independence[k]='independent';
        plan.trial[k]??=false;
      }
    }
    const cola=subscriptions.purchases[subscriptions.accounts?.cola];
    if(cola?.name?.includes('进阶会员卡'))cola.name='进阶会员卡';
    subscriptions.independentPoolsV1=true;
    changedPolicy=true;
  }
  if(changedPolicy)await writePrivateJson(billingPath,JSON.stringify(subscriptions,null,2));
  function proSubject(){
    const pro=accounts.find(a=>a.providerId==='geminipro'&&a.visible!==false);
    return pro && geminiBindings.get(pro.id);
  }
  function accountSnapshot({webTextMeter,webConversationSample,webActivityMisses,agyLogin,...account}) {
    if(account.providerId==='antigravity')account.verifiedSubject=account.connection?.status==='ready' && !!agyLogin && agyLogin===proSubject();
    const purchaseId = subscriptions?.accounts?.[account.id];
    const purchase = subscriptions?.purchases?.[purchaseId];
    return structuredClone(purchase ? {...account, purchaseId, purchase} : account);
  }
  const historyPath = path + '.capacity-samples.json';
  let capacityHistory, savedHistoryText;
  try {
    savedHistoryText = await readFile(historyPath, 'utf8');
    const data = JSON.parse(savedHistoryText);
    if (data.version !== 1 || !Array.isArray(data.samples)) throw new SyntaxError('invalid history');
    capacityHistory = data.samples;
  } catch (error) {
    if (error instanceof SyntaxError) {
      await rename(historyPath,historyPath + '.unreadable-' + randomUUID());
      savedHistoryText = undefined;
    } else if (error.code !== 'ENOENT') throw new Error('无法读取本地额度快照，原文件已保留。');
    capacityHistory = await readCapacityBackups(path);
  }
  let usageHistory = [], addedDevin = false, addedGeminiPro = false;
  let storedGeminiBindings, needsAntigravityReader = true;
  let enabled = null, storedAttempts = {}, storeVersion = 0;
  try {
    const text = await readFile(path, 'utf8');
    if (text.length > 32 * 1024 * 1024) throw new Error('存储文件过大');
    const data = JSON.parse(text);
    if (![1, 2, 3, 4].includes(data.version) || !Array.isArray(data.accounts) || data.accounts.length > 40) throw new Error('存储版本或账户数量不兼容');
    if(Array.isArray(data.capacityHistory))capacityHistory.push(...data.capacityHistory);
    usageHistory=Array.isArray(data.usageHistory)?data.usageHistory:[];
    storedGeminiBindings = data.geminiBindings;
    appearance = data.appearance === 'compact' ? 'compact' : 'large';
    if(APP_ICONS.some(i=>i.id===data.icon))icon=data.icon;
    if(THEMES.some(t=>t.id===data.theme))theme=data.theme;
    accounts = data.accounts.map(cleanAccount);
    if (data.version < 4) for (const candidate of initialAccounts().filter(a => ['gemini','cola'].includes(a.providerId))) {
      if (accounts.length < 40 && !accounts.some(a => a.providerId === candidate.providerId || a.id === candidate.id)) accounts.push(candidate);
    }
    if (!data.devinMigration && accounts.length < 40 && !accounts.some(a=>a.providerId==='devin')) {
      accounts.push(initialAccounts().find(a=>a.providerId==='devin'));
      addedDevin = true;
    }
    if (!data.geminiProMigration) {
      for (const candidate of initialAccounts().filter(a => ['geminipro','antigravity'].includes(a.providerId))) {
        if (accounts.length >= 40 || accounts.some(a => a.providerId === candidate.providerId || a.id === candidate.id)) continue;
        const index = accounts.findLastIndex(a => ['gemini','geminipro'].includes(a.providerId));
        accounts.splice(index < 0 ? accounts.length : index + 1, 0, candidate);
        if (candidate.providerId === 'geminipro') addedGeminiPro = true;
      }
    }
    needsPaReaders = !data.paReadersMigration;
    needsAntigravityReader = !data.antigravityReaderMigration;
    if (!data.paMigration) {
      for (const candidate of initialAccounts().filter(a => ['cue','hark'].includes(a.providerId))) {
        if (accounts.length < 40 && !accounts.some(a => a.providerId === candidate.providerId || a.id === candidate.id)) {
          accounts.push(candidate);
        }
      }
    }
    orderCustomized = data.orderCustomized === true;
    if ((Object.hasOwn(CAPACITY_RANKS,data.capacityRank)||RESET_SORT_MODES.includes(data.capacityRank))) capacityRank=data.capacityRank;
    if (data.priorityView && RESET_SORT_MODES.includes(data.sortMode)) sortMode = data.sortMode;
    if (!orderCustomized) accounts = recommendedOrder(accounts);
    if (new Set(accounts.map(a => a.id)).size !== accounts.length || accounts.some(a => !PROVIDERS.some(p => p.id === a.providerId))) throw new Error('存储账户无效');
    enabled = data.version >= 2 ? data.enabled || [] : null;
    storeVersion = data.version; storedAttempts = data.lastAttempts || {};
  } catch (error) { if (error.code !== 'ENOENT') throw new Error('无法读取本地记录，原文件已保留。请先检查或备份 .local/quotas.json。'); }
  const isGemini = a => ['gemini','geminipro'].includes(a.providerId);
  const geminiBindings = new Map();
  for (const a of accounts.filter(isGemini)) {
    // Records made before bindings were introduced use the last verified subject.
    const subject = storedGeminiBindings ? storedGeminiBindings[a.id] : a.capacitySubject;
    if (/^[a-f0-9]{64}$/.test(subject ?? '')) geminiBindings.set(a.id,subject);
  }
  const configs = new Map(), inflight = new Map(), generations = new Map(), attempts = new Map();
  // Only connection preferences are persisted. Tokens are read afresh from official clients.
  for (const account of accounts) {
    const type = Object.keys(providerForConnector).find(t => providerForConnector[t] === account.providerId);
    const newSource = account.source === 'none' && ((storeVersion < 3 && ['muse','youmind'].includes(account.providerId)) || (storeVersion < 4 && ['gemini','cola'].includes(account.providerId)));
    const addPaReader = needsPaReaders && ['cue','hark'].includes(account.providerId) && account.source === 'none' && account.connection.type === 'none';
    const addAntigravityReader = needsAntigravityReader && account.providerId === 'antigravity' && ['none','pagecopy'].includes(account.source) && ['none','pagecopy'].includes(account.connection.type);
    const resume = providerVisible(account.providerId) && (enabled ? enabled.includes(account.id) || newSource || addPaReader || addAntigravityReader || (addedDevin && account.providerId==='devin') || (addedGeminiPro && account.providerId==='geminipro') : addAntigravityReader || !['manual','codexbar','pagecopy'].includes(account.source));
    const last = storedAttempts[account.id] ?? Date.parse(account.observedAt);
    if (!addAntigravityReader && Number.isFinite(last) && last > 0 && last <= now()) attempts.set(account.id, last);
    if (type && adapters[type] && resume && ![...configs.values()].some(c => c.type === type)) {
      configs.set(account.id, { type, failures: 0 });
      if (!account.observedAt && !attempts.has(account.id)) account.connection = { type, status: 'connecting', message: '等待首次读取…' };
    }
  }
  capacityHistory=restoreLastObservedPools(capacityHistory,accounts,usageHistory,now());
  usageHistory=quotaObservations(usageHistory,accounts,now());
  capacityHistory = collectCapacityHistory(capacityHistory,accounts,now());
  // User preference changes and sampling attempts often save the same account
  // state. Rebuild the 90-day sample series only after a changed quota reading.
  function sampleKey() {
    return JSON.stringify([Math.floor(now()/86400000),accounts.map(a=>[
      a.id,a.visible,a.plan,a.source,a.capacitySubject,a.monthlyBase,a.connection.status,a.observedAt,a.pools])]);
  }
  let writeQueue = Promise.resolve(), lastSampleKey = sampleKey();
  let sampleText = JSON.stringify({version:1,samples:capacityHistory});
  if (capacityHistory.length && sampleText !== savedHistoryText) {
    await writePrivateJson(historyPath,sampleText);
    savedHistoryText=sampleText;
  }
  const find = id => { const a = accounts.find(a => a.id === id); if (!a) throw new Error('账户不存在'); return a; };
  const bump = id => generations.set(id, (generations.get(id) || 0) + 1);
  function save() {
    usageHistory=quotaObservations(usageHistory,accounts,now());
    const key=sampleKey();
    if (key !== lastSampleKey) {
      capacityHistory=collectCapacityHistory(capacityHistory,accounts,now());
      sampleText=JSON.stringify({version:1,samples:capacityHistory});
      lastSampleKey=key;
    }
    const historyText = sampleText;
    const text = JSON.stringify({ priorityView:true, geminiBindings:Object.fromEntries(geminiBindings), usageHistory, version: 4, devinMigration:true, geminiProMigration:true, paMigration:true, paReadersMigration:true, antigravityReaderMigration:true, orderCustomized, sortMode, capacityRank, appearance, theme, icon, enabled: [...configs.keys()], lastAttempts: Object.fromEntries(attempts), accounts }, null, 2);
    const operation = writeQueue.catch(() => {}).then(async () => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await chmod(dirname(path), 0o700);
      if (savedHistoryText !== historyText) {
        await writePrivateJson(historyPath, historyText);
        savedHistoryText = historyText;
      }
      await writePrivateJson(path, text);
    });
    writeQueue = operation; return operation;
  }
  async function refresh(id, force = false, auto=false) {
    const config=configs.get(id);
    const start=()=>{
      if(configs.get(id)!==config)return;
      if(auto&&policy&&(find(id).visible===false||find(id).connection?.status==='auth_required'||(attempts.has(id)&&now()-attempts.get(id)<interval(config.type))))return;
      return readAccount(id,force);
    };
    return policy && config ? policy.dispatch(config.type,auto,start) : start();
  }
  async function readAccount(id, force) {
    if (inflight.has(id)) return inflight.get(id);
    const account = find(id), config = configs.get(id);
    if (!config) throw new Error('该账户尚未连接自动来源');
    if (!force && now() - (attempts.get(id) || 0) < 15_000) throw new Error('刚刚已刷新，请稍后再试');
    const generation = generations.get(id); attempts.set(id, now());
    // Persist attempts as well as successes: restarts must not produce repeated API calls.
    const scheduledWrite = save();
    scheduledWrite.catch(() => {}); // The operation awaits this below; avoid an early unhandled rejection.
    const operation = (async () => {
      try {
        const result = cleanAccount(await adapters[config.type](structuredClone(account), config));
        if (generations.get(id) !== generation) return;
        const current = find(id);
        if(current.providerId==='antigravity' && result.agyLogin && proSubject() && result.agyLogin!==proSubject()){
          throw new AdapterError('Antigravity 用量面板账号与 Gemini Pro 不一致，请切回对应账号再刷新。','auth');
        }
        if (isGemini(current)) {
          const subject = result.capacitySubject, bound = geminiBindings.get(id);
          if (bound && (!subject || bound !== subject)) {
            throw new AdapterError('浏览器账号与已绑定的 Gemini 订阅不一致或暂时无法核实。请切回原账号；更换订阅可先断开，再重新连接。','auth');
          }
          if (subject && [...geminiBindings].some(([key,value])=>key !== id && value === subject)) {
            throw new AdapterError('这个 Google 账号已绑定另一张 Gemini 订阅。请检查 Chrome 的 Jio 账号和 Tabbit 的付费账号。','auth');
          }
          if (subject) geminiBindings.set(id,subject);
        }
        if (result.capacitySubject && current.webTextMeter?.subject===result.capacitySubject && current.plan===result.plan){
          result.webTextMeter=result.webTextMeter?mergeTextMeter(current.webTextMeter,result.webTextMeter):current.webTextMeter;
        }
        if (!result.webConversationSample && current.webConversationSample?.subject===result.capacitySubject && result.capacitySubject && current.plan===result.plan)
          result.webConversationSample=current.webConversationSample;
        accounts = accounts.map(a => a.id === id ? { ...result, ...(current.monthlyBase ? {monthlyBase:current.monthlyBase} : {}), visible: current.visible, pinned: current.pinned, alias: current.alias } : a);
        config.failures = 0; config.paused = false;
      } catch (error) {
        if (generations.get(id) !== generation) return;
        const current = find(id);
        current.connection = { type: config.type, status: error.code === 'auth' ? 'auth_required' : 'error', message: error instanceof AdapterError ? error.message.slice(0, 160) : '读取失败，保留上次成功值；请稍后重试' };
        config.failures = (config.failures || 0) + 1;
      }
      await scheduledWrite; await save();
    })();
    inflight.set(id, operation);
    try { await operation; } finally { inflight.delete(id); }
  }
  return {
    async refreshGeminiPro() {
      const account = accounts.find(a => a.providerId === 'geminipro' && a.visible !== false && configs.has(a.id));
      if (account && now() - (attempts.get(account.id) || 0) >= 15_000) await refresh(account.id);
      return account ? find(account.id).connection : null;
    },
    capacitySnapshot: () => ({
      accounts:accounts.map(a=>({...structuredClone(a),capacityEnabled:configs.has(a.id) || (a.providerId === 'antigravity' && a.source === 'pagecopy')})),
      history:capacityHistory,
    }),
    capacityHistory: () => capacityHistory,
    devinStatsAccount: () => {
      const account=accounts.find(a=>a.providerId==='devin' && configs.has(a.id));
      return account ? JSON.stringify([account.id,account.capacitySubject||'']) : null;
    },
    geminiDays: w=>{
      const a=accounts.find(a=>a.providerId==='geminipro'&&a.visible!==false);
      return geminiTextDays(a?.webTextMeter,proSubject(),w);
    },
    observedUsage: provider => {
      const ids=new Set(accounts.filter(a=>a.providerId===provider).map(a=>a.id));
      return usageHistory.filter(r=>r.agent===provider && ids.has(r.id));
    },
    snapshot: () => ({ version: 1, sortMode, capacityRank, appearance, theme, icon, accounts: accounts.map(accountSnapshot), refreshing: [...inflight.keys()], autoRefreshMs: AUTO_REFRESH_MS, generatedAt: new Date(now()).toISOString() }),
    async setVisible(ids) {
      if (!Array.isArray(ids) || ids.length > accounts.length || new Set(ids).size !== ids.length || ids.some(id => !accounts.some(a => a.id === id))) throw new Error('显示列表无效，请重新打开设置');
      const selected = new Set(ids); accounts = accounts.map(a => ({...a, visible:selected.has(a.id)})); await save();
    },
    async setAppearance(value = appearance, palette = theme, variant = icon) {
      if (!['compact','large'].includes(value)) throw new Error('样式无效');
      if(!THEMES.some(t=>t.id===palette))throw new Error('主题无效');
      if(!APP_ICONS.some(i=>i.id===variant))throw new Error('图标无效');
      theme = palette; appearance = value; icon = variant; await save();
    },
    async setMonthlyBase(id, total) {
      const a = find(id);
      if (a.providerId !== 'cola' || !Number.isSafeInteger(total) || total <= 0) throw new Error('月度基准须为正整数');
      a.monthlyBase = total; await save();
    },
    async setSortMode(mode, panel) {
      if(panel==='capacity' && (Object.hasOwn(CAPACITY_RANKS,mode)||RESET_SORT_MODES.includes(mode))) capacityRank=mode;
      else if(RESET_SORT_MODES.includes(mode)) { sortMode=mode; capacityRank=null; }
      else throw new Error('排序方式无效');
      await save();
    },
    async reorder(ids) { accounts = reorderAccounts(accounts, ids); orderCustomized = true; sortMode = 'manual'; capacityRank=null; await save(); },
    async readPageCopy(id, text) {
      const old=find(id), observedAt=now();
      const fields=parseSubscriptionPage(old.providerId,text,observedAt);
      const record=cleanAccount(subscriptionRecord(old,fields,'pagecopy',observedAt)); bump(id);
      accounts=accounts.map(a=>a.id===id?record:a); await save();
    },
    async manual(input) {
      const old = find(input.id); const cleaned = cleanAccount({ ...input, providerId: old.providerId, visible: old.visible, source: 'manual', observedAt: new Date(now()).toISOString(), connection: { type: 'manual', status: 'ready' } });
      bump(old.id); configs.delete(old.id); accounts = accounts.map(a => a.id === old.id ? cleaned : a); await save();
    },
    async add(providerId, alias) {
      if (accounts.length >= 40 || !PROVIDERS.some(p => p.id === providerId)) throw new Error('无法添加该账户');
      const a = cleanAccount({ id: randomUUID(), providerId, alias, visible: true, plan: '', pools: [], coverage: {}, source: 'none' }); accounts.push(a); await save(); return a.id;
    },
    async pin(id, value) { find(id).pinned = value === true; await save(); },
    async remove(id) { find(id); bump(id); configs.delete(id); geminiBindings.delete(id); accounts = accounts.filter(a => a.id !== id); await save(); },
    async import(id, payload) { const old = find(id); const next = decodeCodexBar(old, payload); bump(id); configs.delete(id); accounts = accounts.map(a => a.id === id ? next : a); await save(); },
    async connect(id, type, config = {}) {
      const a = find(id);
      if (providerForConnector[type] !== a.providerId || !adapters[type]) throw new Error('该账户不支持此连接器');
      if ([...configs.entries()].some(([key, c]) => key !== id && c.type === type)) throw new Error('同一个本地客户端登录仅连接一个账户，避免重复计入');
      if (inflight.has(id)) throw new Error('该账户正在读取，请完成后再更换连接');
      bump(id); configs.set(id, { type, failures: 0 });
      a.connection = { type, status: 'connecting', message: '正在读取官方来源…' };
      await refresh(id, true);
    },
    async disconnect(id) { bump(id); configs.delete(id); geminiBindings.delete(id); const a = find(id); a.connection = { type: a.connection.type, status: 'disconnected', message: '已断开，保留最后一次读取值' }; await save(); },
    refresh,
    async refreshAll({localOnly=false}={}) {
      const localSources=new Set(['codex','minimax']);
      const selected = accounts.filter(a => a.visible !== false && (!localOnly || localSources.has(configs.get(a.id)?.type)));
      const ids = selected.filter(a => configs.has(a.id)).map(a => a.id);
      const results = await Promise.allSettled(ids.map(id => refresh(id)));
      const summary = {updated:0, failed:0, skipped:selected.length - ids.length};
      results.forEach((result,i) => {
        if (result.status === 'rejected') summary.skipped++;
        else if (find(ids[i]).connection.status === 'ready') summary.updated++;
        else summary.failed++;
      });
      return summary;
    },
    async tick({quietOnly=false}={}) {
      await Promise.allSettled([...configs.entries()].map(async ([id, config]) => {
        const account = find(id);
        if (inflight.has(id) || account.visible === false || !providerVisible(account.providerId)) return;
        if (account.connection?.status==='auth_required' || (quietOnly && tier(config.type)!=='A')) return;
        if (attempts.has(id) && now() - attempts.get(id) < (policy?interval(config.type):AUTO_REFRESH_MS)) return;
        await refresh(id,false,true);
      }));
    },
    close() { configs.clear(); for (const a of accounts) bump(a.id); if (adapters === liveAdapters) closeLocalClients(); }
  };
}
