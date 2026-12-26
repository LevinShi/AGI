import { providerVisible, quotaViews, PROVIDERS } from './catalog.js';
import { availableNow, effectiveReset, monthlyUsd, poolPolicy, projectAccount, RESET_SORT_MODES, CAPACITY_RANKS } from './domain.js';
import { singaporeDay } from './codex-usage.mjs';

const DAY_MS = 86_400_000;
const ALLOWED_SOURCES = new Set([
  'none', 'manual', 'codex', 'kimi', 'cursor', 'grokbot', 'minimax', 'zcode',
  'youmind', 'muse', 'gemini', 'geminipro', 'antigravity', 'cola', 'devin',
  'hark', 'cue', 'pagecopy', 'codexbar', 'demo'
]);
const ALLOWED_STATUSES = new Set(['disconnected', 'connecting', 'ready', 'error', 'auth_required', 'paused']);
const ALLOWED_BUCKETS = new Set(['h5', 'week', 'month', 'other']);
const ALLOWED_BOUNDARIES = new Set(['reset', 'expiry', 'unknown']);
const ALLOWED_COVERAGE = new Set(['not_applicable', 'unknown']);
const ALLOWED_TIERS = new Set(['A', 'B', 'C']);
const ALLOWED_BASES = new Set(['用量配对', '账单', '跨应用模拟', '可见文本']);
const ALLOWED_UNITS = new Set(['ledger', 'text']);
const USAGE_AGENTS = [
  'Codex', 'ZCode', 'Cursor', 'MiniMax', 'Grok Bot', 'Cola', 'Devin',
  'Kimi', 'YouMind', 'Gemini Pro', 'Antigravity', 'Cue', 'Hark', 'Muse.ai'
];
const PERIOD_ONLY_AGENTS = new Set(['Gemini Pro', 'Hark', 'Muse.ai']);
const QUOTA_OBSERVATION_AGENTS = [
  ['Gemini Pro', 'geminipro'],
  ['Antigravity', 'antigravity'],
  ['Cue', 'cue'],
  ['Hark', 'hark']
];

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const SECRET_OR_PATH_RE = /(?:\/Users\/|\/Volumes\/|\/private\/|file:\/\/|https?:\/\/|dot_app_|sk-[A-Za-z0-9]{10,}|Bearer\s+)/i;

function safeLabel(value, max = 60) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
  if (!cleaned || EMAIL_RE.test(cleaned) || SECRET_OR_PATH_RE.test(cleaned)) return '';
  return cleaned;
}

function safeIso(value) {
  if (typeof value !== 'string' || !value) return null;
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? new Date(ts).toISOString() : null;
}

function safeFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sanitizePool(pool) {
  if (!pool || typeof pool !== 'object') return null;
  const id = safeLabel(pool.id, 60);
  if (!id) return null;
  const out = {
    id,
    label: safeLabel(pool.label, 48) || '额度',
    bucket: ALLOWED_BUCKETS.has(pool.bucket) ? pool.bucket : 'other',
    scope: safeLabel(pool.scope, 40),
    unit: safeLabel(pool.unit, 20),
    resetsAt: safeIso(pool.resetsAt),
    boundaryKind: ALLOWED_BOUNDARIES.has(pool.boundaryKind) ? pool.boundaryKind : 'unknown'
  };
  if (pool.observedAt) out.observedAt = safeIso(pool.observedAt);
  if (pool.refreshFailed === true) out.refreshFailed = true;
  if (typeof pool.resetDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(pool.resetDay)) out.resetDay = pool.resetDay;
  const resetLabel = safeLabel(pool.resetLabel, 48);
  if (resetLabel) out.resetLabel = resetLabel;
  if (pool.resetEarliestAt) out.resetEarliestAt = safeIso(pool.resetEarliestAt);
  if (pool.resetLatestAt) out.resetLatestAt = safeIso(pool.resetLatestAt);
  const period = safeLabel(pool.period, 24);
  if (period) out.period = period;
  for (const key of ['remainingPercent', 'usedPercent', 'usedRatio', 'remaining', 'used', 'limit', 'windowMinutes']) {
    const num = safeFinite(pool[key]);
    if (num !== null && num >= 0) out[key] = num;
  }
  return out;
}

function sanitizeAccount(account, ordinal = 0) {
  if (!account || typeof account !== 'object') return null;
  if (account.visible === false || !providerVisible(account.providerId)) return null;
  if (!PROVIDERS.some(p => p.id === account.providerId)) return null;
  const id = typeof account.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(account.id) ? account.id : null;
  if (!id) return null;
  const views = quotaViews(account);
  const isTrial = views.length > 0 && views.every(v => poolPolicy(v).trial);
  const pools = Array.isArray(account.pools) ? account.pools.map(sanitizePool).filter(Boolean) : [];
  const coverage = {
    h5: ALLOWED_COVERAGE.has(account.coverage?.h5) ? account.coverage.h5 : 'unknown',
    week: ALLOWED_COVERAGE.has(account.coverage?.week) ? account.coverage.week : 'unknown',
    month: ALLOWED_COVERAGE.has(account.coverage?.month) ? account.coverage.month : 'unknown'
  };
  const status = ALLOWED_STATUSES.has(account.connection?.status) ? account.connection.status : 'disconnected';
  const source = ALLOWED_SOURCES.has(account.source) ? account.source : 'none';
  const out = {
    id,
    providerId: account.providerId,
    // Never leak custom user aliases or emails. Custom providers receive an opaque neutral label.
    ...(account.providerId === 'custom' ? { alias: ordinal > 1 ? `自定义项目 #${ordinal}` : '自定义项目' } : {}),
    plan: safeLabel(account.plan, 48),
    renewalLabel: safeLabel(account.renewalLabel, 36),
    ...(account.providerId === 'cola' && Number.isSafeInteger(account.monthlyBase) && account.monthlyBase > 0 ? { monthlyBase: account.monthlyBase } : {}),
    ...(monthlyUsd(account.purchase)>0?{monthlyFeeUsd:monthlyUsd(account.purchase)}:{}),
    visible: true,
    source,
    observedAt: safeIso(account.observedAt),
    coverage,
    pools,
    connection: { status },
    ...(isTrial ? { trial: true } : {})
  };
  return out;
}

function sanitizeCapacityItem(item) {
  if (!item || typeof item !== 'object') return null;
  const pool = safeLabel(item.pool, 60);
  if (!pool) return null;
  const capacity = safeFinite(item.capacity);
  const out = {
    pool,
    bucket: ALLOWED_BUCKETS.has(item.bucket) ? item.bucket : 'other',
    referenceModel: safeLabel(item.referenceModel, 48)
  };
  if (capacity !== null && capacity >= 0) out.capacity = capacity;
  const weeklyEquivalent = safeFinite(item.weeklyEquivalent);
  if (weeklyEquivalent !== null && weeklyEquivalent > 0) out.weeklyEquivalent = weeklyEquivalent;
  if (Array.isArray(item.range) && item.range.length === 2 && item.range.every(v => safeFinite(v) !== null && v >= 0)) {
    out.range = [Math.floor(item.range[0]), Math.ceil(item.range[1])];
  }
  if (ALLOWED_TIERS.has(item.tier)) out.tier = item.tier;
  if (ALLOWED_BASES.has(item.basis)) out.basis = item.basis;
  if (ALLOWED_UNITS.has(item.unit)) out.unit = item.unit;
  // Preserve exact gradeEstimate classification without exposing raw method/evidence strings.
  if (item.basis === '可见文本') out.method = '可见文本';
  else if (item.basis === '跨应用模拟') out.method = '跨应用模拟';
  else if (/High.*Medium/.test(item.method || '')) out.method = 'High/Medium 校准';
  if (item.capacityBasis === 'cursor-closed-month') out.capacityBasis = 'cursor-closed-month';
  if (item.stale === true) out.stale = true;
  if (item.derived === true) out.derived = true;
  const segments = safeFinite(item.segments);
  if (segments !== null && segments >= 0) out.segments = Math.round(segments);
  const spent = safeFinite(item.spent);
  if (spent !== null && spent >= 0) out.spent = Math.round(spent * 100) / 100;
  const tokens = safeFinite(item.tokens);
  if (tokens !== null && tokens >= 0) out.tokens = Math.round(tokens);
  if (Number.isSafeInteger(item.cacheWriteTokens) && item.cacheWriteTokens>=0 && item.cacheWriteTokens<=tokens) out.cacheWriteTokens=item.cacheWriteTokens;
  if (Number.isSafeInteger(item.outputTokens) && item.outputTokens>=0 && item.outputTokens<=tokens) out.outputTokens=item.outputTokens;
  const uncachedTokens = safeFinite(item.uncachedTokens);
  if (uncachedTokens !== null && uncachedTokens >= 0) out.uncachedTokens = Math.round(uncachedTokens);
  const cycleEnd = safeFinite(item.cycleEnd);
  if (cycleEnd !== null && cycleEnd > 0) out.cycleEnd = cycleEnd;
  const updatedAt = safeIso(item.updatedAt);
  if (updatedAt) out.updatedAt = updatedAt;
  if (Array.isArray(item.samples) && item.samples.length) {
    out.samples = item.samples
      .filter(s => s && safeFinite(s.start) !== null && safeFinite(s.end) !== null && s.end > s.start && safeFinite(s.spent) > 0 && safeFinite(s.tokens) > 0)
      .slice(0, 60)
      .map(s => ({
        start: s.start,
        end: s.end,
        spent: s.spent,
        tokens: Math.round(s.tokens),
        ...(Number.isSafeInteger(s.uncachedTokens) && s.uncachedTokens >= 0 ? { uncachedTokens: s.uncachedTokens } : {})
      }));
  }
  return out;
}

function sanitizeUsageRow(row, agent) {
  if (!row || typeof row !== 'object') return null;
  if (typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) return null;
  const model = safeLabel(row.model, 80) || '未识别模型';
  const out = { date: row.date, agent, model };
  for (const field of ['tokens', 'requests', 'points', 'timedTokens', 'timedMs']) {
    const val = safeFinite(row[field]);
    if (val !== null && val >= 0) out[field] = field === 'points' ? Math.round(val * 10000) / 10000 : Math.round(val);
  }
  return out;
}

function sanitizeCreditSummary(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const total = safeFinite(summary.total);
  const knownTotal = safeFinite(summary.knownTotal);
  if (total === null && knownTotal === null) return null;
  const categories = Array.isArray(summary.categories)
    ? summary.categories
      .map(c => ({ label: safeLabel(c.label, 32), points: safeFinite(c.points) }))
      .filter(c => c.label && c.points !== null)
    : [];
  const periods = Array.isArray(summary.periods)
    ? summary.periods
      .map(p => ({
        from: typeof p.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.from) ? p.from : null,
        to: typeof p.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.to) ? p.to : null,
        points: safeFinite(p.points)
      }))
      .filter(p => p.from && p.to && p.points !== null)
    : [];
  return {
    complete: summary.complete === true,
    total: total ?? knownTotal,
    knownTotal: knownTotal ?? total,
    categories,
    periods
  };
}

function sanitizeOpenAICoverage(cov) {
  if (!cov || typeof cov !== 'object') return null;
  return {
    work: {
      tokens: safeFinite(cov.work?.tokens),
      requests: safeFinite(cov.work?.requests)
    },
    chat: {
      messages: Number.isSafeInteger(cov.chat?.messages) ? cov.chat.messages : null,
      latestMessageDay: typeof cov.chat?.latestMessageDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cov.chat.latestMessageDay) ? cov.chat.latestMessageDay : null
    }
  };
}

function sanitizeObservations(list, from, to) {
  const latest = new Map();
  for (const row of list || []) {
    if (!row || typeof row.date !== 'string' || row.date < from || row.date > to) continue;
    const pool = safeLabel(row.pool, 40);
    const label = safeLabel(row.label, 40);
    const used = safeFinite(row.used);
    const at = safeFinite(row.at) ?? 0;
    if (!pool || used === null) continue;
    const prior = latest.get(pool);
    if (!prior || at > prior.at) {
      latest.set(pool, { pool, label: label || pool, used: Math.round(used), remaining: Math.max(0, Math.round(100 - used)), date: row.date, at });
    }
  }
  return [...latest.values()].map(({ at, ...rest }) => rest);
}

function buildUsageRange(usagePeek, daysCount, now) {
  const today = singaporeDay(now);
  const from = singaporeDay(Date.parse(today + 'T00:00:00+08:00') - (daysCount - 1) * DAY_MS);
  const to = today;
  const dateList = Array.from({ length: daysCount }, (_, i) =>
    new Date(Date.parse(from + 'T00:00:00Z') + i * DAY_MS).toISOString().slice(0, 10)
  );
  const dayMap = new Map(dateList.map(date => [date, []]));
  const entries = Array.isArray(usagePeek?.entries) ? usagePeek.entries : [];
  const observed = usagePeek?.observed || {};

  const agentStates = [];
  const uncachedAgents = [];
  const periodOnlyAgents = [];
  const staleAgents = [];
  const credits = {};
  let openaiCoverage = null;
  let latestSyncedMs = 0;

  for (const agent of USAGE_AGENTS) {
    if (PERIOD_ONLY_AGENTS.has(agent)) {
      periodOnlyAgents.push(agent);
      agentStates.push({ agent, state: 'period_only', observedAt: null, hasRows: false });
      continue;
    }
    // Prefer an exact window match; otherwise allow slicing a newer superset cache covering [from, to].
    const exact = entries
      .filter(e => e?.data?.agent === agent && e.first === from && e.today === to)
      .sort((a, b) => (b.time || 0) - (a.time || 0))[0];
    const superset = !exact
      ? entries
        .filter(e => e?.data?.agent === agent && e.first && e.today && e.first <= from && e.today >= to && e.data.usageAvailable)
        .sort((a, b) => (b.time || 0) - (a.time || 0))[0]
      : null;
    const chosen = exact || superset;
    if (!chosen || (!chosen.data?.usageAvailable && !chosen.data?.creditSummary && !chosen.data?.sessionCredits)) {
      uncachedAgents.push(agent);
      agentStates.push({ agent, state: 'uncached', observedAt: null, hasRows: false });
      continue;
    }
    const observedAt = safeIso(chosen.data.observedAt) || (Number.isFinite(chosen.time) ? new Date(chosen.time).toISOString() : null);
    const observedMs = observedAt ? Date.parse(observedAt) : 0;
    if (observedMs > latestSyncedMs) latestSyncedMs = observedMs;
    const stale = Number.isFinite(chosen.time) && now - chosen.time > DAY_MS;
    if (stale) staleAgents.push(agent);

    let rowCount = 0;
    for (const raw of chosen.data.rows || []) {
      const clean = sanitizeUsageRow(raw, agent);
      if (clean && dayMap.has(clean.date)) {
        dayMap.get(clean.date).push(clean);
        rowCount++;
      }
    }

    if (exact && agent === 'YouMind' && chosen.data.creditSummary) {
      const cleanCredits = sanitizeCreditSummary(chosen.data.creditSummary);
      if (cleanCredits) credits.youmind = cleanCredits;
    }
    if (exact && agent === 'Cue' && chosen.data.sessionCredits && safeFinite(chosen.data.sessionCredits.points) !== null) {
      credits.cue = {
        sessions: Math.max(0, Math.round(safeFinite(chosen.data.sessionCredits.sessions) ?? 0)),
        points: Math.round(chosen.data.sessionCredits.points)
      };
    }
    if (exact && agent === 'Codex' && chosen.data.openaiCoverage) {
      openaiCoverage = sanitizeOpenAICoverage(chosen.data.openaiCoverage);
    }

    const creditsOnly = agent === 'YouMind' || (agent === 'Cue' && !chosen.data.usageAvailable);
    agentStates.push({
      agent,
      state: creditsOnly ? 'credits_only' : stale ? 'stale' : 'cached',
      usageAvailable: chosen.data.usageAvailable === true,
      observedAt,
      hasRows: rowCount > 0,
      ...(agent === 'Devin' ? { localOnly: true } : {}),
      ...(agent === 'Kimi' ? { localOnly: true } : {})
    });
  }

  const quotaSnapshots = QUOTA_OBSERVATION_AGENTS
    .map(([agent, provider]) => ({ agent, pools: sanitizeObservations(observed[provider], from, to) }))
    .filter(item => item.pools.length > 0);

  const hasAnyMetered = agentStates.some(a => a.usageAvailable);
  const complete = uncachedAgents.length === 0 && staleAgents.length === 0 && periodOnlyAgents.length === 0;

  return {
    daysCount,
    from,
    to,
    syncedAt: latestSyncedMs ? new Date(latestSyncedMs).toISOString() : null,
    hasAnyMetered,
    complete,
    uncachedAgents,
    staleAgents,
    periodOnlyAgents,
    agentStates,
    days: dateList.map(date => ({ date, models: dayMap.get(date) })),
    credits,
    quotaSnapshots,
    ...(openaiCoverage ? { openaiCoverage } : {})
  };
}

export function buildMobileSnapshot({ quotaSnapshot, capacityReport, usagePeek, appVersion = '0.21.2', now = Date.now() }) {
  const rawAccounts = Array.isArray(quotaSnapshot?.accounts) ? quotaSnapshot.accounts : [];
  let customIndex = 0;
  const accounts = [];
  for (const raw of rawAccounts) {
    if (raw?.providerId === 'custom') customIndex++;
    const clean = sanitizeAccount(raw, customIndex);
    if (clean) accounts.push(clean);
  }
  const visibleIds = new Set(accounts.map(a => a.id));
  const projectedPools = accounts.flatMap(quotaViews).map(a => projectAccount(a, now));

  let latestQuotaMs = 0;
  const sourceFreshness = [];
  for (const a of accounts) {
    const ts = a.observedAt ? Date.parse(a.observedAt) : 0;
    if (Number.isFinite(ts) && ts > latestQuotaMs) latestQuotaMs = ts;
    sourceFreshness.push({
      id: a.id,
      providerId: a.providerId,
      observedAt: a.observedAt,
      status: a.connection.status
    });
  }

  const rawCapacityAccounts = Array.isArray(capacityReport?.accounts) ? capacityReport.accounts : [];
  const capacityAccounts = rawCapacityAccounts
    .filter(row => row && visibleIds.has(row.id))
    .map(row => ({
      id: row.id,
      updatedAt: safeIso(row.updatedAt),
      utilization: (Array.isArray(row.utilization)?row.utilization:[])
        .filter(s=>s && Number.isFinite(s.percent) && s.percent>=0 && s.percent<=100 &&
          accounts.find(a=>a.id===row.id)?.pools.some(p=>p.id===s.pool && p.bucket===s.bucket))
        .map(({pool,bucket,percent})=>({pool,bucket,percent})),
      items: Array.isArray(row.items) ? row.items.map(sanitizeCapacityItem).filter(Boolean) : []
    }));

  const usage7 = buildUsageRange(usagePeek, 7, now);
  const usage30 = buildUsageRange(usagePeek, 30, now);

  const sortMode = RESET_SORT_MODES.includes(quotaSnapshot?.sortMode) ? quotaSnapshot.sortMode : 'priority';
  const capacityRank = (Object.hasOwn(CAPACITY_RANKS, quotaSnapshot?.capacityRank) || RESET_SORT_MODES.includes(quotaSnapshot?.capacityRank))
    ? quotaSnapshot.capacityRank
    : null;

  const readyPools = projectedPools.filter(p => p.health === 'ok').length;
  const limitedPools = projectedPools.filter(p => {
    const avail = availableNow(p);
    return avail !== null && avail < 5;
  }).length;
  const estimatedPools = capacityAccounts.reduce((n, a) => n + a.items.filter(i => i.capacity > 0).length, 0);

  return {
    schemaVersion: 1,
    meta: {
      appVersion: safeLabel(appVersion, 24) || '0.21.2',
      syncedAt: new Date(now).toISOString(),
      lastQuotaSuccessAt: latestQuotaMs ? new Date(latestQuotaMs).toISOString() : null,
      timezone: 'Asia/Singapore',
      readOnly: true,
      defaultSortMode: sortMode,
      defaultCapacitySort: capacityRank,
      visibleAccountCount: accounts.length,
      visiblePoolCount: projectedPools.length,
      coverage: {
        quotas: { totalPools: projectedPools.length, readyPools, limitedPools },
        capacity: { estimatedItems: estimatedPools, generatedAt: safeIso(capacityReport?.generatedAt) },
        usage7d: { hasAnyMetered: usage7.hasAnyMetered, complete: usage7.complete, uncachedCount: usage7.uncachedAgents.length, syncedAt: usage7.syncedAt },
        usage30d: { hasAnyMetered: usage30.hasAnyMetered, complete: usage30.complete, uncachedCount: usage30.uncachedAgents.length, syncedAt: usage30.syncedAt }
      },
      sourceFreshness
    },
    accounts,
    capacities: {
      generatedAt: safeIso(capacityReport?.generatedAt) || new Date(now).toISOString(),
      accounts: capacityAccounts
    },
    usage: {
      zone: 'Asia/Singapore',
      today: singaporeDay(now),
      ranges: {
        '7': usage7,
        '30': usage30
      }
    }
  };
}
