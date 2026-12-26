import { QUOTA_GROUPS, poolTitles, quotaViews } from '/catalog.js';
import {
  availableNow,
  beijingTime,
  capacityByPool, formatApiValue,
  resetDisplay,
  effectiveReset,
  formatPercent,
  recommendations, expiringSoon, progressGap,
  projectAccount,
  sortByRecovery,
  wanTokenNumber
} from '/domain.js';
import { groupUsageRows, usageModelSubtotals, modelTitle, agentTitle, usageWan } from '/usage-grouping.js';

const DB_NAME = 'quota-desk-mobile-db';
const STORE_NAME = 'snapshots';
const RECORD_KEY = 'latest';
const SYNC_TIMEOUT_MS = 10_000;
const FOREGROUND_COOLDOWN_MS = 5_000;
const DAY_MS = 86_400_000;

const el = id => document.getElementById(id);
const safe = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const numFmt = new Intl.NumberFormat('zh-CN');
const fmtNum = n => numFmt.format(Math.round(n));

const state = {
  tab: 'quota',
  snapshot: null,
  savedAt: null,
  syncStatus: 'idle', // idle | syncing | online | offline | timeout | error | locked
  syncMessage: '',
  groupFilter: '',
  quotaSort: 'priority',
  capacitySort: 'capacity-equivalent-desc',
  usageRange: '7',
  usageGrouping: 'agent',
  usageSelectedDay: '',
  expandedQuota: new Set(),
  expandedCapacity: new Set(),
  lastSyncAttemptAt: 0
};

let inflightSync = null;
let toastTimer = null;

function showToast(msg) {
  const node = el('toast');
  node.textContent = msg;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 3200);
}

// IndexedDB atomic latest-snapshot storage
function openDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('no-idb')); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('idb-open-failed'));
  });
}

async function readStoredSnapshot() {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function writeStoredSnapshot(snapshot, savedAt) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ snapshot, savedAt }, RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('idb-abort'));
    });
  } catch { /* Ignore storage quota errors gracefully. */ }
}

async function clearStoredSnapshot() {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* Ignore if unavailable. */ }
}

const HEALTH_MAP = {
  ok: { label: '正常', cls: '' },
  stale: { label: '旧值', cls: 'warn' },
  awaiting: { label: '到点待刷', cls: 'warn' },
  auth: { label: '登录待恢复', cls: 'danger' },
  error: { label: '读取异常', cls: 'danger' },
  never: { label: '尚未读取', cls: 'muted' }
};

function snapshotAgeMs() {
  const iso = state.snapshot?.meta?.syncedAt || state.savedAt;
  if (!iso) return Infinity;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? Math.max(0, Date.now() - ts) : Infinity;
}

function isOfflineOrStale() {
  return state.syncStatus === 'offline' || state.syncStatus === 'timeout' || state.syncStatus === 'error' || snapshotAgeMs() > DAY_MS;
}

function formatResetDisplay(row, next, now, offline) {
  const {text,at}=resetDisplay(row,next);
  const past=at<=now;
  return {text:text+(past?(offline?'（待同步）':'（待刷新）'):''),past};

}

function renderBannerAndHeader() {
  const syncBtn = el('syncBtn');
  syncBtn.classList.toggle('spinning', state.syncStatus === 'syncing');
  syncBtn.disabled = state.syncStatus === 'syncing';

  const subtitle = el('syncSubtitle');
  const banner = el('statusBanner');

  if (state.syncStatus === 'locked') {
    subtitle.textContent = '访问受限 · 已清空本地缓存';
    banner.hidden = true;
    return;
  }

  const syncedAt = state.snapshot?.meta?.syncedAt || state.savedAt;
  const quotaAt = state.snapshot?.meta?.lastQuotaSuccessAt;

  if (!state.snapshot) {
    subtitle.textContent = state.syncStatus === 'syncing' ? '正在同步…' : '本机暂无快照';
    banner.hidden = true;
    return;
  }

  const syncTimeStr = syncedAt ? beijingTime(syncedAt) : '未知';
  const offline = state.syncStatus === 'offline' || state.syncStatus === 'timeout' || state.syncStatus === 'error';
  const age = snapshotAgeMs();
  const isOld = age > DAY_MS;

  subtitle.textContent = offline
    ? `历史快照 ${syncTimeStr} 新加坡`
    : `同步 ${syncTimeStr} · 新加坡`;

  if (offline) {
    const title = state.syncStatus === 'timeout'
      ? `同步超时 · 显示 ${beijingTime(syncedAt, true)} 快照`
      : `离线快照 · 上次同步 ${beijingTime(syncedAt, true)}`;
    const sub = 'Mac 休眠、退出或私网断开时仅展示历史读数，离线不会自动推算额度已恢复。' + (quotaAt ? ` 最新额度采集：${beijingTime(quotaAt)}。` : '');
    banner.className = 'status-banner offline';
    banner.innerHTML = `<div><strong>${safe(title)}</strong><small>${safe(sub)}</small></div><button type="button" class="banner-retry" data-retry-sync>重试</button>`;
    banner.hidden = false;
  } else if (isOld) {
    banner.className = 'status-banner stale';
    banner.innerHTML = `<div><strong>快照已超过 24 小时</strong><small>上次同步 ${safe(beijingTime(syncedAt, true))}，请点击同步获取 Mac 最新读数。</small></div><button type="button" class="banner-retry" data-retry-sync>同步</button>`;
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }
}

function renderGroupPills(containerId) {
  const container = el(containerId);
  const groups = [{ id: '', label: '全部' }, ...QUOTA_GROUPS.map(g => ({ id: g.id, label: g.label.replace('组', '').trim() }))];
  container.innerHTML = groups.map(g =>
    `<button type="button" class="group-pill" data-group-filter="${safe(g.id)}" data-group="${safe(g.id)}" aria-pressed="${state.groupFilter === g.id}">` +
    (g.id ? '<span class="group-dot" aria-hidden="true"></span>' : '') +
    `${safe(g.label)}</button>`
  ).join('');
}

function projectedPoolRows(now) {
  const accounts = state.snapshot?.accounts || [];
  return accounts.flatMap(quotaViews).map(a => projectAccount(a, now));
}

function renderQuotaTab() {
  const now = Date.now();
  const offline = isOfflineOrStale();
  const allRows = sortByRecovery(projectedPoolRows(now), state.quotaSort, now);
  const shown = allRows.filter(r => !state.groupFilter || r.displayGroup === state.groupFilter);

  renderGroupPills('quotaGroups');
  el('quotaSort').value = state.quotaSort;
  el('quotaCount').textContent = `${shown.length} 个额度池`;

  const best=offline?[]:recommendations(shown,now);
  const hero=el('heroSummary');
  const soon=offline?[]:expiringSoon(shown,now);
  hero.hidden=!best.length&&!soon.length;
  const line=(label,rows,value)=>rows.length?'<div class="hero-kicker">'+label+'</div><div class="sync-subtitle">'+rows.map(row=>
    safe(row.providerId==='antigravity'?'AGY '+row.poolName:poolTitles(row)[0])+' <b>'+safe(value(row))+'</b>').join('　')+'</div>':'';
  hero.innerHTML='<div class="hero-main">'+line('快到期 · 72 小时内',soon,row=>resetDisplay(row).text.replace(' --:--',''))+
    line('优先用 · 差值（百分点）',best,row=>{
      const gap=progressGap(row,now);
      return (gap>0?'+':'')+gap;
    })+'</div>';

  const list = el('quotaList');
  if (!shown.length) {
    list.innerHTML = '<div class="empty-card">当前筛选下没有可显示的额度池。</div>';
    return;
  }

  list.innerHTML = shown.map(row => {
    const key = `${row.id}::${row.displayKey || ''}`;
    const expanded = state.expandedQuota.has(key);
    const avail = availableNow(row);
    const limited = avail !== null && avail < 5;
    const low = avail !== null && avail >= 5 && avail < 20;
    const next = effectiveReset(row);
    const resetInfo = formatResetDisplay(row, next, now, offline);
    const health = HEALTH_MAP[row.health] || HEALTH_MAP.never;

    let kpiText = '未知';
    let kpiClass = 'unknown';
    let kpiSub = '';
    if (limited) {
      kpiText = '受限';
      kpiClass = 'blocked';
      kpiSub = `余 ${formatPercent(avail)}`;
    } else if (avail !== null) {
      kpiText = formatPercent(avail);
      kpiClass = low ? 'low' : 'ok';
      kpiSub = '当前可用';
    }

    // Compact window chips preserving exact 0 / unknown / not_applicable distinctions
    const chips = [];
    const h5Pools = row.cells.h5.pools;
    const weekPools = row.cells.week.pools;
    const monthPools = row.cells.month.pools;
    const dayPools = row.extraPools.filter(p => p.boundaryKind !== 'expiry' && /day|daily/i.test(p.id));

    for (const p of h5Pools) {
      chips.push(`<span class="chip${p.percent === 0 ? ' danger' : ''}">5h ${safe(formatPercent(p.percent))}</span>`);
    }
    if (!h5Pools.length && row.coverage?.h5 === 'not_applicable') {
      chips.push('<span class="chip muted">5h 不适用</span>');
    }
    for (const p of dayPools) {
      chips.push(`<span class="chip${p.percent === 0 ? ' danger' : ''}">日 ${safe(formatPercent(p.percent))}</span>`);
    }
    for (const p of weekPools) {
      chips.push(`<span class="chip${p.percent === 0 ? ' danger' : ''}">周 ${safe(formatPercent(p.percent))}</span>`);
    }
    for (const p of monthPools) {
      chips.push(`<span class="chip${p.percent === 0 ? ' danger' : ''}">月 ${safe(formatPercent(p.percent))}</span>`);
    }
    if (row.health !== 'ok') {
      chips.push(`<span class="chip ${safe(health.cls)}">${safe(health.label)}</span>`);
    }

    let detailHtml = '';
    if (expanded) {
      const windowRows = [];
      for (const [bucket, label] of [['h5', '5 小时'], ['week', '周'], ['month', '月']]) {
        const cell = row.cells[bucket];
        if (cell.pools.length) {
          for (const p of cell.pools) {
            const val = p.percent !== null ? formatPercent(p.percent) : p.remaining != null ? `${fmtNum(p.remaining)} ${p.unit || ''}`.trim() : '未知';
            let extra = '';
            if (p.id === 'cola-general' && p.remaining != null && p.limit != null) {
              extra = `通用积分 ${fmtNum(p.remaining)} / ${fmtNum(p.limit)}`;
            } else if (p.id === 'cola-total' && p.remaining != null) {
              extra = `余额 ${fmtNum(p.remaining)} 分`;
            } else if (p.limit != null && p.used != null) {
              extra = `已用 ${fmtNum(p.used)} / ${fmtNum(p.limit)} ${p.unit || ''}`.trim();
            }
            const rInfo = formatResetDisplay(row, p, now, offline);
            const boundaryLabel = p.resetDay && p.resetLabel?.endsWith('到期') ? '本批到期' : p.boundaryKind === 'expiry' ? '到期' : '重置';
            windowRows.push(
              `<div class="detail-row"><span class="detail-label">${safe(label)} · ${safe(p.label)}</span>` +
              `<span class="detail-val">${safe(val)}` +
              (extra ? `<span class="detail-sub">${safe(extra)}</span>` : '') +
              `<span class="detail-sub">${safe(boundaryLabel)}：${safe(rInfo.text)}</span></span></div>`
            );
          }
        } else {
          const stateLabel = cell.state === 'not_applicable' ? '不适用' : '未知';
          windowRows.push(`<div class="detail-row"><span class="detail-label">${safe(label)}</span><span class="detail-val">${safe(stateLabel)}</span></div>`);
        }
      }
      for (const p of row.extraPools) {
        const val = p.percent !== null ? formatPercent(p.percent) : p.remaining != null ? `${fmtNum(p.remaining)} ${p.unit || ''}`.trim() : '未知';
        const rInfo = formatResetDisplay(row, p, now, offline);
        windowRows.push(
          `<div class="detail-row"><span class="detail-label">${safe(p.label)}</span>` +
          `<span class="detail-val">${safe(val)}<span class="detail-sub">${safe(rInfo.text)}</span></span></div>`
        );
      }
      const observedText = row.observedAt ? beijingTime(row.observedAt, true) : '尚未读取';
      detailHtml = `<div class="pool-detail"><div class="detail-grid">${windowRows.join('')}</div>` +
        `<div class="detail-foot"><span>采集：${safe(observedText)}</span><span>状态：${safe(health.label)}${row.plan ? ' · ' + safe(row.plan) : ''}</span></div></div>`;
    }

    return `<article class="pool-card" data-group="${safe(row.displayGroup)}" data-pool-key="${safe(key)}">` +
      `<button type="button" class="pool-trigger" data-toggle-quota="${safe(key)}" aria-expanded="${expanded}">` +
      `<div class="pool-head"><div class="pool-titles"><div class="pool-name-line"><span class="pool-product">${safe(poolTitles(row)[0])}</span><span class="pool-sub">${safe(poolTitles(row)[1])}</span></div></div>` +
      `<div class="pool-kpi"><div class="kpi-value ${kpiClass}">${safe(kpiText)}</div>${kpiSub ? `<span class="kpi-sub">${safe(kpiSub)}</span>` : ''}</div></div>` +
      `<div class="pool-meta-row"><div class="window-chips">${chips.join('')}</div><span class="reset-pill${resetInfo.past ? ' past' : ''}">${safe(resetInfo.text)}</span></div>` +
      `</button>${detailHtml}</article>`;
  }).join('');
}

function formatBandWan(range) {
  if (!Array.isArray(range) || range.length !== 2) return '—';
  const fmt = v => (v > 0 && v < 1 ? '<1' : Math.round(v).toLocaleString('zh-CN'));
  const [lo, hi] = range.map(x => fmt(x / 10_000));
  return lo === hi ? `${lo} 万` : `${lo}–${hi} 万`;
}

function renderCapacityTab() {
  const now = Date.now();
  renderGroupPills('capacityGroups');
  el('capacitySort').value = state.capacitySort;

  const baseRows = projectedPoolRows(now).filter(r => !state.groupFilter || r.displayGroup === state.groupFilter);
  const ordered = state.capacitySort === 'manual' ? baseRows : sortByRecovery(baseRows, state.capacitySort, now);
  const estimates = new Map((state.snapshot?.capacities?.accounts || []).map(a => [a.id, a.items || []]));
  const updatedById = new Map((state.snapshot?.capacities?.accounts || []).map(a => [a.id, a.updatedAt]));
  const observations = new Map((state.snapshot?.capacities?.accounts || []).map(a => [a.id, a.utilization || []]));
  const views = capacityByPool(ordered.map(r=>r.monthlyFeeUsd?{...r,purchase:{currency:"USD",amount:r.monthlyFeeUsd,months:1}}:r), estimates, state.capacitySort, observations);

  const list = el('capacityList');
  if (!views.length) {
    list.innerHTML = '<div class="empty-card">当前筛选下没有可显示的额度池。</div>';
    return;
  }

  list.innerHTML = views.map(view => {
    const { row, key, items, windows, equivalent, tier } = view;
    const expanded = state.expandedCapacity.has(key);
    const shortWin = windows.h5 || windows.day;
    const weekWin = windows.week;
    const monthWin = windows.month;

    const fmtWanCell = win => {
      if (!win || !(win.capacity >= 0)) return '<div class="cap-cell-val muted">—</div>';
      const staleMark = win.stale ? '*' : '';
      return `<div class="cap-cell-val">${safe(wanTokenNumber(win.capacity))}${staleMark}</div>`;
    };

    const weekLabel = weekWin?.derived
      ? '周 <span class="derived-tag">折周</span>'
      : '周满额';
    const equivText = formatApiValue(view.monthlyWan);

    let detailHtml = '';
    if (expanded) {
      const refModel = items.find(i => i.referenceModel)?.referenceModel || row.referenceModel || '未指定';
      const updatedAt = updatedById.get(row.id);
      const itemLines = items.filter(i => i.capacity > 0 || i.tier).map(i => {
        const periodLabel = ({ h5: '5 小时', day: '日', week: '周', month: '月' })[i.bucket] || i.pool;
        const parts = [];
        if (i.basis) parts.push(i.basis);
        if (i.segments) parts.push(`${i.segments} 段`);
        if (i.spent) parts.push(`扣 ${Number(i.spent.toFixed(2))}%`);
        if (i.tokens > 0) {
          let tok = `样本 ${wanTokenNumber(i.tokens)} 万`;
          if (i.uncachedTokens != null) tok += `（非缓存 ${Math.round((100 * i.uncachedTokens) / i.tokens)}%）`;
          parts.push(tok);
        }
        if (i.stale) parts.push('旧值');
        return `<div class="detail-row"><span class="detail-label">${safe(periodLabel)} · ${safe(i.tier || '—')} 级</span>` +
          `<span class="detail-val">${safe(formatBandWan(i.range))}<span class="detail-sub">${safe(parts.join(' · ') || '已缓存估算')}</span></span></div>`;
      });
      if (weekWin?.derived) {
        itemLines.push('<div class="detail-row"><span class="detail-label">折周说明</span><span class="detail-val"><span class="detail-sub">按上个账期天数折算用于横向比较，非周重置，不另计一份周额度。</span></span></div>');
      }
      if (shortWin && !items.some(i => i === shortWin)) {
        itemLines.push(`<div class="detail-row"><span class="detail-label">${shortWin === windows.day ? '日满额' : '5 小时满额'}</span><span class="detail-val">${safe(wanTokenNumber(shortWin.capacity))} 万</span></div>`);
      }
      if (!itemLines.length) {
        itemLines.push('<div class="detail-row"><span class="detail-label">估算状态</span><span class="detail-val">暂无可匹配的用量与扣额样本</span></div>');
      }
      detailHtml = `<div class="pool-detail"><div class="detail-grid">` +
        `<div class="detail-row"><span class="detail-label">基准模型</span><span class="detail-val">${safe(refModel)}</span></div>` +
        `<div class="detail-row"><span class="detail-label">折合月</span><span class="detail-val">${safe(equivText)}</span></div>` +
        `${itemLines.join('')}</div>` +
        `<div class="detail-foot"><span>估算更新：${safe(updatedAt ? beijingTime(updatedAt, true) : '历史基准')}</span><span>${row.trial ? '试用池' : '独立额度池'}</span></div></div>`;
    }

    return `<article class="pool-card" data-group="${safe(row.displayGroup)}" data-capacity-key="${safe(key)}">` +
      `<button type="button" class="pool-trigger" data-toggle-capacity="${safe(key)}" aria-expanded="${expanded}">` +
      `<div class="pool-head"><div class="pool-titles"><div class="pool-name-line"><span class="pool-product">${safe(poolTitles(row)[0])}</span><span class="pool-sub">${safe(poolTitles(row)[1])}</span></div></div>` +
      `<div class="window-chips"><span class="chip">上期利用率 ${view.utilization ? safe(formatPercent(view.utilization.percent)) : '—'}</span>${shortWin ? `<span class="chip muted">${shortWin === windows.day ? '日' : '5h'} ${safe(wanTokenNumber(shortWin.capacity))}</span>` : ''}${tier ? `<span class="tier-badge tier-${safe(tier)}">${safe(tier)}</span>` : '<span class="tier-badge">—</span>'}</div></div>` +
      `<div class="cap-metrics">` +
      `<div class="cap-cell"><div class="cap-cell-label">${weekLabel}</div>${fmtWanCell(weekWin)}</div>` +
      `<div class="cap-cell"><div class="cap-cell-label">月满额</div>${fmtWanCell(monthWin)}</div>` +
      `<div class="cap-cell"><div class="cap-cell-label">折合月</div><div class="cap-cell-val${equivalent == null ? ' muted' : ''}">${safe(equivText)}</div></div>` +
      `</div><div class="detail-foot">API 月值 USD ${safe(formatApiValue(view.apiValue))}</div><div class="detail-foot">每美元 API 值 ${safe(formatApiValue(view.apiReturn))}</div></button>${detailHtml}</article>`;
  }).join('');
}

function renderUsageTab() {
  for (const btn of document.querySelectorAll('[data-usage-range]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.usageRange === state.usageRange));
  }
  for (const btn of document.querySelectorAll('[data-usage-group]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.usageGroup === state.usageGrouping));
  }

  const rangeData = state.snapshot?.usage?.ranges?.[state.usageRange];
  const banner = el('usageCoverageBanner');
  const body = el('usageBody');

  if (!rangeData) {
    banner.hidden = true;
    body.innerHTML = '<div class="empty-card">本区间尚未同步统计缓存。请在 Mac 端打开「使用统计」后再次同步手机端。</div>';
    return;
  }

  const { days, from, to, hasAnyMetered, complete, uncachedAgents = [], staleAgents = [], periodOnlyAgents = [], agentStates = [], credits = {}, quotaSnapshots = [], openaiCoverage } = rangeData;

  if (state.usageSelectedDay && !days.some(d => d.date === state.usageSelectedDay)) {
    state.usageSelectedDay = '';
  }

  if (!hasAnyMetered && !credits.youmind && !credits.cue) {
    banner.hidden = true;
    body.innerHTML = `<div class="empty-card"><strong>近 ${safe(state.usageRange)} 天（${safe(from)} 至 ${safe(to)}）尚未同步</strong><br>手机端为只读看板，不会自动拉取网页或扫描本机日志。请先在 Mac 的「使用统计」查看该区间，再回手机点击同步。</div>`;
    return;
  }

  const noticeParts = [];
  if (uncachedAgents.length) noticeParts.push(`尚未同步：${uncachedAgents.join('、')}`);
  if (staleAgents.length) noticeParts.push(`缓存超过 24 小时：${staleAgents.join('、')}`);
  if (!complete && hasAnyMetered) noticeParts.push('当前合计仅代表已同步来源，非全量');
  if (noticeParts.length) {
    banner.textContent = noticeParts.join(' · ');
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }

  const sumField = (rows, f) => rows.reduce((acc, r) => acc + (Number.isFinite(r[f]) ? r[f] : 0), 0);
  const dailyTotals = days.map(d => sumField(d.models, 'tokens'));
  const allRows = days.flatMap(d => d.models);
  const totalTokens = sumField(allRows, 'tokens');
  const totalReqs = sumField(allRows, 'requests');
  const activeDays = days.filter(d => sumField(d.models, 'requests') > 0 || sumField(d.models, 'tokens') > 0).length;
  const maxDaily = Math.max(1, ...dailyTotals);

  const grouped = groupUsageRows(days, { selected: state.usageSelectedDay, grouping: state.usageGrouping });
  const byAgent = state.usageGrouping === 'agent';
  const subtotals = byAgent ? usageModelSubtotals(days, state.usageSelectedDay) : null;

  // Keep measured-zero and uncached agents distinguishable in Agent view.
  const represented = new Set(grouped.map(r => r.agent));
  const extraRows = [];
  if (byAgent) {
    for (const info of agentStates) {
      if (represented.has(info.agent)) continue;
      if (info.state === 'cached' && info.usageAvailable) {
        extraRows.push({ agent: info.agent, tokens: 0, requests: 0, points: null, timedTokens: 0, timedMs: 0, tag: '已同步 · 0 用量' });
      } else if (info.state === 'uncached') {
        extraRows.push({ agent: info.agent, tokens: null, requests: null, points: null, timedTokens: 0, timedMs: 0, tag: '尚未同步' });
      }
    }
  }

  const listRows = [...grouped, ...extraRows];

  const kpiHtml = `<div class="kpi-grid">` +
    `<div class="kpi-box"><small>${complete ? '总量（万 Token）' : '已读取（万 Token）'}</small><strong>${hasAnyMetered ? usageWan(totalTokens) : '—'}</strong></div>` +
    `<div class="kpi-box"><small>模型请求</small><strong>${hasAnyMetered ? fmtNum(totalReqs) : '—'}</strong></div>` +
    `<div class="kpi-box"><small>活跃日</small><strong>${hasAnyMetered ? `${activeDays} / ${days.length}` : `— / ${days.length}`}</strong></div>` +
    `</div>`;

  const dayOptions = `<option value="">区间合计（${safe(from.slice(5))} – ${safe(to.slice(5))}）</option>` +
    days.slice().reverse().map(d => `<option value="${safe(d.date)}"${state.usageSelectedDay === d.date ? ' selected' : ''}>${safe(d.date)}</option>`).join('');

  const barsHtml = days.map((d, idx) => {
    const val = dailyTotals[idx];
    const heightPx = val > 0 ? Math.max(6, Math.round((64 * val) / maxDaily)) : 3;
    const y = 68 - heightPx;
    const pressed = state.usageSelectedDay === d.date;
    return `<button type="button" class="bar-btn${!complete ? ' incomplete' : ''}${val === 0 ? ' zero' : ''}" data-usage-day="${safe(d.date)}" aria-pressed="${pressed}" aria-label="${safe(d.date)} ${usageWan(val)} 万 Token">` +
      `<svg class="bar-svg" viewBox="0 0 24 68" preserveAspectRatio="none" aria-hidden="true"><rect x="2" y="${y}" width="20" height="${heightPx}" rx="3"/></svg></button>`;
  }).join('');

  const chartHtml = `<div class="chart-card"><div class="chart-head"><h2>每日 Token（万）${!complete ? ' <small>部分</small>' : ''}</h2>` +
    `<select id="usageDaySelect" aria-label="按日期查看明细">${dayOptions}</select></div>` +
    `<div class="bar-chart">${barsHtml}</div>` +
    `<div class="chart-axis"><span>${safe(from)}</span><span>${state.usageSelectedDay ? `已选 ${safe(state.usageSelectedDay)}` : '点柱体看单日'}</span><span>${safe(to)}</span></div></div>`;

  const rowsHtml = listRows.length
    ? `<div class="card-list">${listRows.map(row => {
      const speed = row.timedMs > 0 && row.timedTokens > 0 ? `${fmtNum((row.timedTokens * 1000) / row.timedMs)} tok/s` : '—';
      const tokenText = row.tokens == null ? (row.tag || '—') : `${usageWan(row.tokens)} 万 Token`;
      const reqText = row.requests == null ? '—' : `${fmtNum(row.requests)} 次请求`;
      const pointsHtml = row.points != null ? `<span>积分 ${fmtNum(row.points)}</span>` : '';
      const breakdown = byAgent && row.agent==='Cursor' ? subtotals?.get(row.agent) : null;
      const subHtml = breakdown?.size && !(breakdown.size === 1 && breakdown.has('未识别模型'))
        ? `<div class="usage-subtotals">${[...breakdown].map(([name, t]) => `<span class="chip">${safe(name)} ${usageWan(t)} 万</span>`).join('')}</div>`
        : '';
      const titleHtml = byAgent
        ? safe(agentTitle(row.agent))
        : `<span class="usage-agent-tag">${safe(agentTitle(row.agent))}</span>${safe(modelTitle(row.agent,row.model) || '未识别模型')}`;
      return `<article class="usage-item"><div class="usage-item-head"><div class="usage-item-name">${titleHtml}</div><div class="usage-item-tokens">${safe(tokenText)}</div></div>` +
        `<div class="usage-item-meta"><span>${safe(reqText)}</span>${pointsHtml}<span>速度 ${safe(speed)}</span></div>${subHtml}</article>`;
    }).join('')}</div>`
    : '<div class="empty-card">所选日期暂无已记录的模型 Token 请求。</div>';

  // Separate credits & missing-coverage details inside collapsible <details>
  const detailBlocks = [];
  if (credits.youmind) {
    const ym = credits.youmind;
    detailBlocks.push(
      `<h3>YouMind 积分（与 Token 分列 · 官方日期口径${ym.complete ? '' : ' · 区间不完整'}）</h3>` +
      `<div class="mini-kv"><span>合计积分</span><strong>${fmtNum(ym.complete ? ym.total : ym.knownTotal)}</strong></div>` +
      ym.categories.map(c => `<div class="mini-kv"><span>${safe(c.label)}</span><span>${fmtNum(c.points)}</span></div>`).join('')
    );
  }
  if (credits.cue) {
    detailBlocks.push(
      `<h3>Cue 会话积分（与 Token 分列）</h3>` +
      `<div class="mini-kv"><span>${fmtNum(credits.cue.sessions)} 个会话累计</span><strong>${fmtNum(credits.cue.points)} 积分</strong></div>`
    );
  }
  if (openaiCoverage) {
    detailBlocks.push(
      `<h3>ChatGPT 覆盖范围</h3>` +
      `<div class="mini-kv"><span>本机 Work</span><span>${openaiCoverage.work?.tokens != null ? usageWan(openaiCoverage.work.tokens) + ' 万 Token' : '—'}</span></div>` +
      `<div class="mini-kv"><span>ChatGPT 导出用户消息</span><span>${openaiCoverage.chat?.messages != null ? fmtNum(openaiCoverage.chat.messages) + ' 条' : '—'}</span></div>`
    );
  }
  if (quotaSnapshots.length) {
    detailBlocks.push(
      `<h3>周期额度读数（不换算为 Token）</h3>` +
      quotaSnapshots.map(q => q.pools.map(p => `<div class="mini-kv"><span>${safe(q.agent)} · ${safe(p.label)}</span><span>已用 ${p.used}% / 余 ${p.remaining}%（${safe(p.date)}）</span></div>`).join('')).join('')
    );
  }
  if (uncachedAgents.length) {
    detailBlocks.push(`<h3>尚未同步的来源</h3><p>${safe(uncachedAgents.join('、'))}。本区间尚未在 Mac 缓存，手机端不会后台拉取。</p>`);
  }
  if (periodOnlyAgents.length) {
    detailBlocks.push(`<h3>仅周期额度来源（无逐请求 Token）</h3><p>${safe(periodOnlyAgents.map(agentTitle).join('、'))}。此类订阅仅提供周期百分比，不换算为 Token。</p>`);
  }
  detailBlocks.push('<h3>口径说明</h3><p>按新加坡日（UTC+8）汇总已缓存的去重模型请求。积分、会话数与周期百分比均与 Token 分开展示，速度缺失显示「—」。</p>');

  const detailsHtml = `<details class="usage-details"><summary>数据详情与缺项说明${uncachedAgents.length ? `（${uncachedAgents.length} 项未同步）` : ''}</summary><div class="usage-details-content">${detailBlocks.join('')}</div></details>`;

  body.innerHTML = kpiHtml + chartHtml + rowsHtml + detailsHtml;

  const daySelect = el('usageDaySelect');
  if (daySelect) {
    daySelect.onchange = e => {
      state.usageSelectedDay = e.target.value;
      renderUsageTab();
    };
  }
}

function renderSheet() {
  const snap = state.snapshot;
  const meta = snap?.meta;
  const syncedAt = meta?.syncedAt || state.savedAt;
  const quotaAt = meta?.lastQuotaSuccessAt;
  const cov = meta?.coverage;

  el('sheetBody').innerHTML =
    `<div class="sheet-section">` +
    `<div class="mini-kv"><span>上次同步时间</span><strong>${safe(syncedAt ? beijingTime(syncedAt, true) : '尚未同步')}</strong></div>` +
    `<div class="mini-kv"><span>最新额度采集</span><span>${safe(quotaAt ? beijingTime(quotaAt, true) : '—')}</span></div>` +
    `<div class="mini-kv"><span>可见额度池</span><span>${cov ? `${cov.quotas.totalPools} 个（正常 ${cov.quotas.readyPools} / 受限 ${cov.quotas.limitedPools}）` : '—'}</span></div>` +
    `<div class="mini-kv"><span>套餐估算项</span><span>${cov ? `${cov.capacity.estimatedItems} 项` : '—'}</span></div>` +
    `<div class="mini-kv"><span>统计缓存</span><span>${cov ? `7天 ${cov.usage7d.hasAnyMetered ? '已同步' : '未同步'} · 30天 ${cov.usage30d.hasAnyMetered ? '已同步' : '未同步'}` : '—'}</span></div>` +
    `<div class="mini-kv"><span>访问权限</span><span>只读（Tailscale 私网）</span></div>` +
    `</div>` +
    `<p class="sheet-note">本页仅展示 Mac 上 Quota Desk 已采集并脱敏的只读快照，不会在手机端登录任何 AI 产品或触发后台采集。Mac 关闭分享后，无法远程擦除离线手机中已保存的旧快照；如需立即移除，请点击下方按钮。</p>` +
    `<button type="button" id="clearDeviceDataBtn" class="btn danger">清除此设备数据</button>`;

  el('clearDeviceDataBtn').onclick = async () => {
    await clearStoredSnapshot();
    state.snapshot = null;
    state.savedAt = null;
    state.expandedQuota.clear();
    state.expandedCapacity.clear();
    closeSheet();
    render();
    showToast('已清除此设备上的本地快照');
  };
}

function openSheet() {
  renderSheet();
  el('sheetBackdrop').hidden = false;
  el('sheetCloseBtn').focus();
}

function closeSheet() {
  el('sheetBackdrop').hidden = true;
}

function wipeRenderedData() {
  el('heroSummary').innerHTML = '';
  el('quotaList').innerHTML = '';
  el('capacityList').innerHTML = '';
  el('usageBody').innerHTML = '';
}

function render() {
  renderBannerAndHeader();

  for (const btn of document.querySelectorAll('.tab-item')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.tab === state.tab));
  }

  if (state.syncStatus === 'locked') {
    wipeRenderedData();
    el('lockedView').hidden = false;
    el('emptyView').hidden = true;
    el('content').hidden = true;
    return;
  }

  el('lockedView').hidden = true;
  if (!state.snapshot) {
    wipeRenderedData();
    el('emptyView').hidden = false;
    el('content').hidden = true;
    el('emptyTitle').textContent = state.syncStatus === 'timeout' ? '连接 Mac 超时' : state.syncStatus === 'offline' ? '当前无法连接 Mac' : '尚未同步快照';
    el('emptyBody').textContent = state.syncStatus === 'offline' || state.syncStatus === 'timeout'
      ? '请确认手机已开启 Tailscale、Mac 已唤醒且 Quota Desk 处于开启手机访问状态，然后重试。'
      : '连接 Mac 所在的 Tailscale 私网并点击下方按钮，获取只读快照。';
    return;
  }

  el('emptyView').hidden = true;
  el('content').hidden = false;
  el('quotaTabView').hidden = state.tab !== 'quota';
  el('capacityTabView').hidden = state.tab !== 'capacity';
  el('usageTabView').hidden = state.tab !== 'usage';

  if (state.tab === 'quota') renderQuotaTab();
  else if (state.tab === 'capacity') renderCapacityTab();
  else renderUsageTab();
}

async function syncSnapshot({ manual = false } = {}) {
  if (inflightSync) return inflightSync;
  state.lastSyncAttemptAt = Date.now();
  const prevStatus = state.syncStatus;
  state.syncStatus = 'syncing';
  renderBannerAndHeader();

  inflightSync = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), SYNC_TIMEOUT_MS);
    try {
      const res = await fetch('/mobile/v1/snapshot', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal
      });
      clearTimeout(timer);

      if (res.status === 401 || res.status === 403) {
        await clearStoredSnapshot();
        state.snapshot = null;
        state.savedAt = null;
        state.syncStatus = 'locked';
        state.syncMessage = '访问被拒绝，已清空此设备缓存。';
        render();
        return;
      }

      if (!res.ok) {
        state.syncStatus = 'error';
        state.syncMessage = `服务返回 ${res.status}`;
        render();
        if (manual) showToast('同步失败，保留上次快照');
        return;
      }

      const data = await res.json();
      if (!data || data.schemaVersion !== 1 || !Array.isArray(data.accounts)) {
        state.syncStatus = 'error';
        render();
        return;
      }

      const savedAt = new Date().toISOString();
      await writeStoredSnapshot(data, savedAt);
      const firstLoad = !state.snapshot;
      state.snapshot = data;
      state.savedAt = savedAt;
      state.syncStatus = 'online';
      if (firstLoad && data.meta?.defaultSortMode) {
        state.quotaSort = data.meta.defaultSortMode;
      }
      render();
      if (manual) showToast('已同步最新快照');
    } catch (error) {
      clearTimeout(timer);
      const isTimeout = error?.name === 'AbortError' || controller.signal.reason === 'timeout';
      state.syncStatus = isTimeout ? 'timeout' : 'offline';
      render();
      if (manual) showToast(isTimeout ? '同步超时，已显示本地快照' : '无法连接 Mac，已显示本地快照');
    } finally {
      inflightSync = null;
      if (state.syncStatus === 'syncing') state.syncStatus = prevStatus;
      renderBannerAndHeader();
    }
  })();

  return inflightSync;
}

// Event delegation
document.addEventListener('click', e => {
  const tabBtn = e.target.closest('.tab-item');
  if (tabBtn) {
    state.tab = tabBtn.dataset.tab;
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }

  const groupBtn = e.target.closest('[data-group-filter]');
  if (groupBtn) {
    state.groupFilter = groupBtn.dataset.groupFilter;
    render();
    return;
  }

  const quotaToggle = e.target.closest('[data-toggle-quota]');
  if (quotaToggle) {
    const key = quotaToggle.dataset.toggleQuota;
    if (!state.expandedQuota.delete(key)) state.expandedQuota.add(key);
    renderQuotaTab();
    return;
  }

  const capToggle = e.target.closest('[data-toggle-capacity]');
  if (capToggle) {
    const key = capToggle.dataset.toggleCapacity;
    if (!state.expandedCapacity.delete(key)) state.expandedCapacity.add(key);
    renderCapacityTab();
    return;
  }

  const rangeBtn = e.target.closest('[data-usage-range]');
  if (rangeBtn) {
    state.usageRange = rangeBtn.dataset.usageRange;
    state.usageSelectedDay = '';
    renderUsageTab();
    return;
  }

  const groupModeBtn = e.target.closest('[data-usage-group]');
  if (groupModeBtn) {
    state.usageGrouping = groupModeBtn.dataset.usageGroup;
    renderUsageTab();
    return;
  }

  const dayBtn = e.target.closest('[data-usage-day]');
  if (dayBtn) {
    const day = dayBtn.dataset.usageDay;
    state.usageSelectedDay = state.usageSelectedDay === day ? '' : day;
    renderUsageTab();
    return;
  }

  if (e.target.closest('[data-retry-sync]')) {
    void syncSnapshot({ manual: true });
    return;
  }

  if (e.target === el('sheetBackdrop')) {
    closeSheet();
  }
});

el('quotaSort').onchange = e => {
  state.quotaSort = e.target.value;
  renderQuotaTab();
};

el('capacitySort').onchange = e => {
  state.capacitySort = e.target.value;
  renderCapacityTab();
};

el('syncBtn').onclick = () => void syncSnapshot({ manual: true });
el('infoBtn').onclick = openSheet;
el('sheetCloseBtn').onclick = closeSheet;
el('lockedRetryBtn').onclick = () => void syncSnapshot({ manual: true });
el('emptyRetryBtn').onclick = () => void syncSnapshot({ manual: true });

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !el('sheetBackdrop').hidden) closeSheet();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() - state.lastSyncAttemptAt >= FOREGROUND_COOLDOWN_MS) {
    void syncSnapshot({ manual: false });
  }
});

window.addEventListener('online', () => {
  if (Date.now() - state.lastSyncAttemptAt >= FOREGROUND_COOLDOWN_MS) {
    void syncSnapshot({ manual: false });
  }
});

// Register Service Worker (caches only static assets, never /mobile/v1/snapshot)
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}

// Boot: load IndexedDB snapshot immediately for <3s startup, then sync in background.
(async () => {
  const stored = await readStoredSnapshot();
  if (stored?.snapshot) {
    state.snapshot = stored.snapshot;
    state.savedAt = stored.savedAt;
    if (stored.snapshot.meta?.defaultSortMode) {
      state.quotaSort = stored.snapshot.meta.defaultSortMode;
    }
    render();
  }
  await syncSnapshot({ manual: false });
})();
