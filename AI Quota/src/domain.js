import { groupQuotaAccounts } from './catalog.js';

// Provider-independent accounting rules. No I/O, credentials or browser dependencies.
export const BUCKETS = ['h5', 'week', 'month'];
export function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
export function percentOf(pool) {
  const values = [];
  if (pool.remainingPercent != null) {
    if (!finite(pool.remainingPercent) || pool.remainingPercent < 0 || pool.remainingPercent > 100) return null;
    values.push(pool.remainingPercent);
  }
  for (const [key, scale] of [['usedPercent', 1], ['usedRatio', 100]]) {
    if (pool[key] != null) {
      if (!finite(pool[key]) || pool[key] < 0) return null;
      values.push(Math.max(0, 100 - pool[key] * scale));
    }
  }
  if (pool.limit != null && finite(pool.limit) && pool.limit > 0) {
    if (pool.remaining != null) {
      if (!finite(pool.remaining) || pool.remaining < 0 || pool.remaining > pool.limit) return null;
      values.push(100 * pool.remaining / pool.limit);
    }
    if (pool.used != null) {
      if (!finite(pool.used) || pool.used < 0) return null;
      values.push(Math.max(0, 100 * (1 - pool.used / pool.limit)));
    }
  }
  if (!values.length || values.some(n => Math.abs(n - values[0]) > 0.5)) return null;
  return values[0];
}
export function bucketOf(pool) {
  if (BUCKETS.includes(pool.bucket)) return pool.bucket;
  if (pool.windowMinutes === 300) return 'h5';
  if (pool.windowMinutes === 10080) return 'week';
  if (['calendar_month', 'billing_month', 'rolling_month'].includes(pool.period)) return 'month';
  return 'other';
}
// The quota comparison always uses ten thousand tokens as its unit.
export function wanTokenNumber(tokens) {
  const wan=tokens/10000;
  const digits=wan===0 || wan>=100 ? 0 : wan>=1 ? 2 : 4;
  return wan.toLocaleString('zh-CN',{maximumFractionDigits:digits});
}
export function formatWanTokens(tokens) {
  return wanTokenNumber(tokens)+' 万';
}

export function formatPercent(n) {
  if (!finite(n)) return '未知';
  if (n > 0 && n < 1) return '<1%';
  if (n < 100 && n > 99) return '>99%';
  return `${Math.round(n)}%`;
}
export function timeLabel(iso, now = Date.now()) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '时间未知';
  const mins = Math.ceil((Date.parse(iso) - now) / 60000);
  if (mins <= 0) return '待刷新';
  if (mins < 60) return `${mins} 分钟后`;
  if (mins < 1440) return `${Math.floor(mins / 60)}小时${mins % 60 ? `${mins % 60}分` : ''}后`;
  return `${Math.floor(mins / 1440)}天${Math.floor(mins % 1440 / 60) ? `${Math.floor(mins % 1440 / 60)}小时` : ''}后`;
}
export function ageLabel(iso, now = Date.now()) {
  if (!iso) return '尚未读取';
  const mins = Math.max(0, Math.floor((now - Date.parse(iso)) / 60000));
  if (!Number.isFinite(mins)) return '时间未知';
  if (!mins) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  if (mins < 1440) return `${Math.floor(mins / 60)} 小时前`;
  return `${Math.floor(mins / 1440)} 天前`;
}
export function beijingTime(iso, full = false) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '未提供';
  const d = new Date(Date.parse(iso) + 8 * 3600_000);
  const parts = d.toISOString();
  return `${full ? parts.slice(0, 10) : parts.slice(5, 10).replace('-', '/')} ${parts.slice(11, 16)}${full ? ' 新加坡时间' : ''}`;
}
export function beijingInput(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '';
  return new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 16);
}
export function fromBeijingInput(value) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('请填写有效的新加坡时间');
  const date = new Date(`${value}:00+08:00`);
  if (!Number.isFinite(date.getTime()) || beijingInput(date.toISOString()) !== value) throw new Error('请填写有效的新加坡时间');
  return date.toISOString();
}

export const CAPACITY_RANKS = {'capacity-return-desc':'return','capacity-utilization-asc':'utilization','capacity-utilization-desc':'utilization','capacity-equivalent-desc':'equivalent','capacity-week-desc':'week', 'capacity-month-desc':'month', 'capacity-dollar-desc':'dollar'};
export function poolCapacity(pool, items) {
  const value = items?.find(item => item.pool === pool.id)?.capacity;
  return Number.isFinite(value) && value >= 0 ? value : null;
}
export function monthlyUsd(purchase) {
  if (!purchase || !finite(purchase.amount) || purchase.amount < 0 ||
      !Number.isInteger(purchase.months) || purchase.months < 1) return null;
  const rate = purchase.currency === 'USD' ? 1 : purchase.unitsPerUsd;
  return finite(rate) && rate > 0 ? purchase.amount / rate / purchase.months : null;
}
function periodCapacity(row, items, period) {
  const values = row.cells[period].pools.map(pool => poolCapacity(pool, items)).filter(value => value !== null);
  return values.length ? Math.max(...values) : null;
}
export function equivalentMonthlyCapacity(row, items) {
  const month = periodCapacity(row, items, 'month');
  if (month !== null) return month;
  const week = periodCapacity(row, items, 'week');
  return week === null ? null : week * (365.2425 / 12 / 7);
}

// Bounds are a sensitivity test, not statistical confidence intervals.
export function gradeEstimate(item,provider){
  if(!finite(item.capacity)||item.capacity<0)return item;
  const c=item.capacity, samples=(item.samples||[]).filter(s=>finite(s.start)&&s.end>s.start&&s.spent>0&&s.tokens>0).sort((a,b)=>a.start-b.start);
  const independent=[];
  for(const s of samples)if(!independent.length || s.start>independent.at(-1).end)independent.push(s);
  const spent=item.spent??independent.reduce((n,s)=>n+s.spent,0);
  const text=['gemini','geminipro','cue','hark'].includes(provider)||/可见文本|可见问答/.test(item.method||'');
  const simulated=/模拟|代理估|跨应用/.test(item.method||'')||/跨应用/.test(item.evidence||'');
  const usable=s=>Number.isSafeInteger(s.uncachedTokens)&&s.uncachedTokens>=0&&s.uncachedTokens<=s.tokens;
  const uncachedTokens=usable(item)?item.uncachedTokens:samples.length && samples.every(usable) && samples.reduce((n,s)=>n+s.tokens,0)===item.tokens?samples.reduce((n,s)=>n+s.uncachedTokens,0):null;
  const strong=independent.length>=2 && independent.reduce((n,s)=>n+s.spent,0)>=15 && uncachedTokens!=null &&
    !(provider==='chatgpt'&&item.cycleEnd) && !item.stale && !simulated && !['cursor','grokbot'].includes(provider);
  const tier=text?'C':strong?'A':'B';
  const range=spent>1?[c*spent/(spent+1),c*spent/(spent-1)]:[c*.8,c*1.2];
  function widen(lo,hi){
    if(finite(lo)&&lo>=0)range[0]=Math.min(range[0],lo);
    if(finite(hi))range[1]=Math.max(range[1],hi);
  }
  if(text||simulated||/High.*Medium/.test(item.method||''))widen(c*.8,c*1.2);
  if(Array.isArray(item.range))widen(...item.range);
  if(independent.length>1)for(const s of independent)widen(s.tokens*100/s.spent,s.tokens*100/s.spent);
  const measuredOutput=samples.length && samples.every(s=>Number.isSafeInteger(s.outputTokens)&&s.outputTokens>=0) &&
    samples.reduce((n,s)=>n+s.tokens,0)===item.tokens ? {outputTokens:samples.reduce((n,s)=>n+s.outputTokens,0)}:{};
  return {...item,...measuredOutput,tier,range:[Math.floor(range[0]),Math.ceil(range[1])],uncachedTokens,
    basis:text?'可见文本':simulated?'跨应用模拟':['cursor','grokbot'].includes(provider)?'账单':'用量配对',
    segments:independent.length,unit:text?'text':'ledger'};
}
export function poolPolicy(row){
  const key=row.displayKey||'default',cfg=row.purchase||{};
  const mode=cfg.independence?.[row.id+'.'+key]??'independent';
  return {mode:['shared','unknown','independent'].includes(mode)?mode:'unknown',trial:cfg.trial?.[row.id+'.'+key]===true||row.trial===true||row.pools?.some(p=>p.boundaryKind==='expiry'&&/试用|trial/i.test(p.label))===true};
}
// Standard short-context text USD / million: input, cache read, output.
const apiModels={
  opus:['Opus 5.5 Medium',4,.2,20], grok:['Grok 4.7 High',2,.5,6],
  neon:['Gemini 4 Neon',3,.15,15], minimax:['MiniMax M3.1 Flash',.15,.015,.6],
  glm:['GLM 5.4',1.4,.26,4.4], glm53:['GLM 5.3',1.4,.26,4.4],
  astra:['GPT 6.2 Astra',8,.4,40], oldAstra:['GPT 6 Astra',10,1,50]
};
export function monthlyApiValue(row,item,range){
  if(!range || !item)return null;
  const ref=item.referenceModel||row.referenceModel||'';
  const key=({chatgpt:/6[.]2/.test(ref)?'astra':'oldAstra',zcode:/5[.]4/.test(ref)?'glm':'glm53',
    minimax:'minimax',devin:'opus',cola:'opus',grokbot:'grok',gemini:'neon',geminipro:'neon',
    antigravity:row.displayKey==='claude'?'opus':'neon',cursor:row.displayKey==='grok'?'grok':'opus'})[row.providerId];
  if(!key)return null;
  const [model,input,cache,output]=apiModels[key];
  const split=item.tokens>0 && finite(item.uncachedTokens) && item.uncachedTokens>=0 && item.uncachedTokens<=item.tokens;
  const net=split?item.uncachedTokens/item.tokens:1;
  const known=split && finite(item.outputTokens) && item.outputTokens>=0 && item.outputTokens<=item.uncachedTokens;
  const out=known?item.outputTokens/item.tokens:net*.1;
  const writes=key==='opus' && split && item.cacheWriteTokens>0 && item.cacheWriteTokens<=item.tokens-item.uncachedTokens?
    item.cacheWriteTokens/item.tokens:0;
  const rate=(net-out)*input+(1-net-writes)*cache+writes*5+out*output;
  const [lo,hi]=range.map(n=>n*rate/1e6);
  return {mean:(hi+lo)/2,half:(hi-lo)/2,model,
    note:model+(writes?' · 缓存写入按 5 分钟 $5/百万':'')+' · 每百万 Token 输入 $'+input+'、缓存读取 $'+cache+'、输出 $'+output+
      (split?' · 缓存占比 '+((1-net)*100).toFixed(1)+'%':' · 缺缓存拆分，按无缓存情景')+
      (known?' · 输出占比 '+(out*100).toFixed(1)+'%':' · 非缓存部分按输入 90%、输出 10% 模拟')};
}
export function formatApiValue(value){
  if(!value)return '—';
  const digits=value.mean<1?3:value.mean<10?2:value.mean<100||value.half<1?1:0;
  const show=n=>n.toLocaleString('en-US',{maximumFractionDigits:digits});
  return show(value.mean)+' ± '+show(value.half);
}

// Purchase metadata supplies the fee. Pool identity is independent of billing
// identity, including when multiple rows read the same account's estimates.
export function capacityByPool(rows, estimates, mode, observations=new Map()) {
  const views=rows.map(row=>{
    const ids=new Set(row.pools.map(p=>p.id));
    const items=(estimates.get(row.id)||[]).filter(i=>ids.has(i.pool)).map(i=>{
      const pool=row.pools.find(p=>p.id===i.pool);
      return gradeEstimate({...i,bucket:i.bucket||pool.bucket},row.providerId);
    });
    const windows={};
    for(const i of items){
      if(!i.tier)continue;
      const period=i.bucket==='other' && /day|daily/i.test(i.pool)?'day':i.bucket;
      if(!windows[period]||windows[period].capacity<i.capacity)windows[period]=i;
    }
    // A monthly pool can expose a seven-day comparison, never an extra allowance.
    if(!windows.week && windows.month?.weeklyEquivalent>0)
      windows.week={capacity:windows.month.weeklyEquivalent,derived:true,tier:windows.month.tier};
    const item=windows.month||windows.week;
    const factor=windows.month?1:365.2425/84;
    const fee=monthlyUsd(row.purchase);
    const trial=poolPolicy(row).trial;
    const range=item?item.range.map(x=>x*factor):null;
    const apiValue=monthlyApiValue(row,item,range);
    const monthlyWan=range?{mean:(range[0]+range[1])/20000,half:(range[1]-range[0])/20000}:null;
    const apiReturn=apiValue && fee>0 && !trial ? {mean:apiValue.mean/fee,half:apiValue.half/fee}:null;
    const period=row.pools.some(p=>bucketOf(p)==='month')?'month':'week';
    const candidates=row.pools.filter(p=>bucketOf(p)===period);
    const utilization=candidates.length===1 ? observations.get(row.id)?.find(s=>s.pool===candidates[0].id && s.bucket===period) : undefined;
    return {row,utilization,key:JSON.stringify([row.id,row.displayKey||'']),items,windows,fee,trial,range,apiValue,apiReturn,monthlyWan,
      equivalent:item?item.capacity*factor:null,tier:item?.tier,unit:item?.unit};
  });
  const period=CAPACITY_RANKS[mode];
  if(period==='utilization'){
    const direction=mode.endsWith('-asc')?1:-1;
    views.sort((a,b)=>!a.utilization?Number(!!b.utilization):!b.utilization?-1:
      direction*(a.utilization.percent-b.utilization.percent));
  } else if(period==='dollar' || period==='return'){
    const field=period==='dollar'?'apiValue':'apiReturn';
    views.sort((a,b)=>(b[field]?.mean??-1)-(a[field]?.mean??-1));
  }
  else if(period){
    const value=v=>period==='equivalent'?v.equivalent:v.windows[period]?.capacity;
    views.sort((a,b)=>(value(b)??-1)-(value(a)??-1));
  }
  return views;
}

export function subscriptionValues(allRows, estimates) {
  const plans=new Map();
  for(const row of allRows){
    if(!row.purchaseId)continue;
    if(!plans.has(row.purchaseId))plans.set(row.purchaseId,{monthlyTotal:null,missing:0,count:0,fee:monthlyUsd(row.purchase),perDollar:null,parts:[],tier:null});
    const plan=plans.get(row.purchaseId),policy=poolPolicy(row);
    const items=(estimates.get(row.id)||[]).map(i=>gradeEstimate(i,row.providerId));
    const period=periodCapacity(row,items,'month')!==null?'month':'week';
    const item=items.filter(i=>row.cells[period].pools.some(p=>i.pool===p.id)&&i.tier).sort((a,b)=>b.capacity-a.capacity)[0];
    const scale=period==='month'?1:365.2425/84;
    plan.parts.push({row,...policy,item,items:items.filter(i=>row.pools?.some(p=>i.pool===p.id)),value:item?item.capacity*scale:null,range:item?.range.map(x=>x*scale)});
    if(policy.trial)continue;
    plan.count++;
    if(!item)plan.missing++;
    else if(!plan.tier||item.tier>plan.tier)plan.tier=item.tier;
  }
  for(const plan of plans.values()){
    const parts=plan.parts.filter(p=>!p.trial);
    plan.upper=parts.some(p=>p.mode==='unknown');
    plan.mixed=new Set(parts.map(p=>p.item?.unit).filter(Boolean)).size>1;
    if(!plan.count || plan.missing || plan.mixed)continue;
    function total(get){
      const shared=parts.filter(p=>p.mode==='shared').map(get);
      return Math.max(0,...shared)+parts.filter(p=>p.mode!=='shared').reduce((n,p)=>n+get(p),0);
    }
    plan.monthlyTotal=total(p=>p.value);
    plan.range=[0,1].map(i=>total(p=>p.range[i]));
    if(plan.fee>0){
      plan.perDollar=plan.monthlyTotal/plan.fee;
      plan.dollarRange=plan.range.map(x=>x/plan.fee);
    }
  }
  const ranked=[...plans.values()].filter(p=>p.dollarRange&&!p.upper);
  for(const p of ranked)p.overlap=ranked.some(q=>q!==p&&p.parts.find(s=>!s.trial).item.unit===q.parts.find(s=>!s.trial).item.unit &&
    q.dollarRange[0]<=p.dollarRange[1]&&p.dollarRange[0]<=q.dollarRange[1]);
  return plans;
}
export function comparePlans(a,b){
  const group=p=>!p?.dollarRange?3:p.upper?2:p.tier==='C'?1:0;
  return group(a)-group(b)||(group(a)<2?b.dollarRange[0]-a.dollarRange[0]:0);
}
export function rankPoolRows(rows, estimates, mode, plans) {
  if (!Object.hasOwn(CAPACITY_RANKS, mode)) return rows;
  const period = CAPACITY_RANKS[mode];
  if (period === 'dollar') plans ??= subscriptionValues(rows, estimates);
  const ranked = rows.map(row => {
    const value = period === 'dollar' ? plans.get(row.purchaseId)?.perDollar : period==='equivalent'?equivalentMonthlyCapacity(row,estimates.get(row.id)):periodCapacity(row, estimates.get(row.id), period);
    return {row, value: value ?? -1};
  });
  if(period==='dollar')return [...rows].sort((a,b)=>comparePlans(plans.get(a.purchaseId),plans.get(b.purchaseId)));
  return ranked.sort((a,b) => b.value-a.value).map(entry => entry.row);
}
export const RESET_SORT_MODES = ['priority','manual', 'group-reset', 'reset-asc', 'reset-desc'];
export function primaryRecovery(account, pools) {
  const resets = pools.filter(p => p.boundaryKind !== 'expiry');
  const earliest = items => [...items].sort((a, b) => (Date.parse(a.resetsAt) || Infinity) - (Date.parse(b.resetsAt) || Infinity))[0] || null;
  let pool, label;
  if (account.providerId === 'cola') {
    pool = pools.find(p => p.id === 'cola-total') || pools.find(p => p.bucket === 'month');
    label = pool?.id==='cola-general'?'月度通用积分':'月度总积分余额';
  } else if (account.providerId === 'hark') {
    pool = earliest(resets.filter(p => p.bucket === 'month'));
    label = '月重置';
  } else if (account.providerId === 'muse') {
    pool = resets.find(p => p.id === 'subscription');
    label = pool?.bucket === 'week' ? '周重置' : pool?.bucket === 'month' ? '月重置' : '订阅额度';
  } else if (['chatgpt','gemini','geminipro','antigravity','devin','cue'].includes(account.providerId)) {
    if(account.providerId==='antigravity' && account.displayKey){
      const short=resets.find(p=>p.bucket==='h5');
      if(short?.remainingPercent===0 && short.resetsAt && !resets.some(p=>p.bucket==='week' && p.resetsAt))
        return {pool:short,label:'5h 重置'};
    }
    // This dashboard prioritizes the user's weekly quota, including Pro.
    // Missing weekly data must not silently switch the displayed basis to 5h.
    pool = earliest(resets.filter(p => p.bucket === 'week'));
    label = '周重置';
  } else if (['zcode', 'minimax'].includes(account.providerId)) {
    const weekly = resets.filter(p => p.bucket === 'week');
    pool = earliest(account.providerId === 'zcode' && account.displayKey!=='mcp' ? weekly.filter(p => p.label !== 'MCP') : weekly);
    label = '周重置';
  } else if (account.providerId === 'kimi') {
    pool = earliest(resets.filter(p => p.bucket === 'month' && (['month-total', 'monthTotal'].includes(p.id) || /月度总量|整体/.test(p.label))));
    if (!pool && (account.source === 'manual' || account.displayKey==='code')) pool = earliest(resets.filter(p => p.bucket === 'month'));
    label = '月重置 · 综合总量';
  } else if (account.providerId === 'cursor') {
    const matches = account.displayKey === 'other'
      ? p => p.id === 'apiPercentUsed'
      : p => p.id === 'autoPercentUsed' || /Cursor\s*(模型|models)/i.test(p.label+' '+p.scope);
    pool = earliest(resets.filter(p => p.bucket === 'month' && matches(p)));
    label = account.displayKey === 'other' ? '月重置 · 其他模型' : '月重置 · Cursor 模型';
  } else {
    pool = earliest(resets.filter(p => p.resetsAt && Number.isFinite(Date.parse(p.resetsAt))));
    label = pool ? ({ h5: '5h 重置', week: '周重置', month: '月重置' }[pool.bucket] || pool.label) : '恢复口径未提供';
    if (pool?.scope) label += ` · ${pool.scope}`;
  }
  return { pool, label };
}

// A relative Cue label is rounded by its source. Keep the observed label and
// use its approximate instant only for ordering and a day-precision display.
export function cueResetEstimate(account) {
  const pool=account.primaryReset;
  if(account.providerId!=='cue' || pool?.resetsAt || !pool?.resetLabel)return null;
  const match=/(\d+)\s*(天|小时|小時|分钟|分鐘|days?|hours?|minutes?)/i.exec(pool.resetLabel);
  const observed=Date.parse(account.observedAt);
  if(!match || !Number.isFinite(observed))return null;
  const unit=/^(天|day)/i.test(match[2])?86400000:/^(小|hour)/i.test(match[2])?3600000:60000;
  const instant=observed+Number(match[1])*unit;
  return Number.isFinite(new Date(instant).getTime())?instant:null;
}
// Only future timestamps can answer "which resets next". Past/unknown values
// stay at the bottom in both directions, preserving their original order.
export function availableNow(row){
  const values=row.pools.filter(p=>p.boundaryKind!=='expiry'&&finite(p.percent)).map(p=>p.percent);
  return values.length?Math.min(...values):null;
}
export function effectiveReset(row){
  const blocked=row.pools.filter(p=>p.boundaryKind!=='expiry'&&finite(p.percent)&&p.percent<5);
  if(!blocked.length)return row.primaryReset;
  // If two windows block use, the later reset is the earliest full recovery.
  return blocked.find(p=>!p.resetsAt)||blocked.sort((a,b)=>Date.parse(b.resetsAt)-Date.parse(a.resetsAt))[0];
}
function museDay(label,observedAt){
  const match=/^([a-z]{3,9})\s+(\d{1,2})(?:,?\s+(\d{4}))?$/i.exec(label||'');
  const observed=Date.parse(observedAt);
  if(!match||!finite(observed))return;
  const month='jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(match[1].slice(0,3).toLowerCase());
  if(month<0)return;
  const year=+match[3]||new Date(observed+8*3600000).getUTCFullYear();
  // Pick the nearest calendar occurrence, so yesterday never becomes next year.
  return (match[3]?[year]:[year-1,year,year+1]).map(y=>new Date(Date.UTC(y,month,+match[2])))
    .filter(d=>d.getUTCMonth()===month)
    .sort((a,b)=>Math.abs(+a-observed)-Math.abs(+b-observed))[0]?.toISOString().slice(0,10);
}

export function resetDisplay(row,pool=row.primaryReset){
  const exact=Date.parse(pool?.resetsAt);
  if(finite(exact))return {at:exact,text:beijingTime(pool.resetsAt)};
  const estimate=pool===row.primaryReset?cueResetEstimate(row):null;
  const day=pool?.resetDay || (row.providerId==='muse'?museDay(pool?.resetLabel,pool?.observedAt??row.observedAt):
    estimate!=null?beijingInput(new Date(estimate).toISOString()).slice(0,10):null);
  if(!day)return {at:NaN,text:'—'};
  return {at:estimate??Date.parse(day+'T23:59:59+08:00'),text:day.slice(5).replace('-','/')+' --:--'};
}

function cycleStart(pool,end){
  if(pool.windowMinutes>0)return end-pool.windowMinutes*60000;
  if(pool.bucket==='week')return end-7*86400000;
  if(pool.bucket==='h5')return end-5*3600000;
  if(pool.bucket==='other' && /day|daily/i.test(pool.id))return end-86400000;
  if(pool.bucket!=='month')return NaN;
  const local=new Date(end+8*3600000),day=local.getUTCDate();
  local.setUTCDate(0);
  local.setUTCDate(Math.min(day,local.getUTCDate()));
  return local.getTime()-8*3600000;
}

export function progressGap(row,now=Date.now()){
  const p=row.primaryReset,available=availableNow(row);
  if(row.health!=='ok'||available==null||available<5||!finite(p?.percent)||p.boundaryKind==='expiry')return null;
  const end=resetDisplay(row).at;
  if(!(end>now))return null;
  const start=cycleStart(p,end);
  if(!(start<=now))return null;
  return Math.round(p.percent-100*(end-now)/(end-start))||0;
}
export function expiringSoon(rows,now=Date.now()){
  return sortByRecovery(rows.filter(row=>{
    const end=resetDisplay(row).at;
    return row.health==='ok' && availableNow(row)>=5 && end>now && end-now<=72*3600000;
  }),'reset-asc',now).slice(0,3);
}
export function recommendations(rows,now=Date.now()){
  return sortByRecovery(rows,'priority',now).filter(a=>progressGap(a,now)!=null).slice(0,3);
}
export function sortByRecovery(accounts, mode, now = Date.now()) {
  if(mode==='priority'){
    // Stable sort preserves the earlier reset within a rounded percentage point.
    return sortByRecovery(accounts,'reset-asc',now).map(row=>{
      const gap=progressGap(row,now),pct=availableNow(row);
      const group=gap!=null?0:row.health!=='ok'||pct==null?3:pct<5?2:1;
      return {row,group,gap};
    }).sort((a,b)=>a.group-b.group||(b.gap??0)-(a.gap??0)).map(entry=>entry.row);
  }
  if (mode === 'group-reset') {
    return groupQuotaAccounts(accounts).flatMap(group => sortByRecovery(group.accounts, 'reset-asc', now));
  }
  if (!['reset-asc', 'reset-desc'].includes(mode)) return [...accounts];
  const time = a => resetDisplay(a).at;
  return [...accounts].sort((a, b) => {
    const x = time(a), y = time(b), validX = Number.isFinite(x) && x > now, validY = Number.isFinite(y) && y > now;
    if (validX !== validY) return validX ? -1 : 1;
    if (!validX) return 0;
    return (mode === 'reset-asc' ? 1 : -1) * (x - y);
  });
}
export function projectAccount(account, now = Date.now()) {
  const observed = Date.parse(account.observedAt);
  // Daily snapshots remain valid for one day; crossing a quota reset still marks that pool due.
  const ttl = 24 * 3600_000;
  const stale = !!account.observedAt && (!Number.isFinite(observed) || now - observed > ttl || observed > now + 60_000 || ['error', 'auth_required', 'disconnected', 'connecting'].includes(account.connection?.status));
  const pools = (account.pools || []).map(p => {
    const isColaBalance = account.providerId === 'cola' && p.id === 'cola-total' && finite(p.remaining);
    const percent = isColaBalance ? (account.monthlyBase > 0 ? 100 * p.remaining / account.monthlyBase : null) : percentOf(p);
    const boundaryPassed = resetDisplay(account,p).at<=now;
    const poolObserved = Date.parse(p.observedAt ?? account.observedAt);
    const poolStale = stale || p.refreshFailed === true || !Number.isFinite(poolObserved) || now - poolObserved > ttl || poolObserved > now + 60_000;
    const freshness = boundaryPassed ? 'awaiting_refresh' : poolStale ? 'stale' : 'current';
    return { ...p, bucket: bucketOf(p), percent, freshness, low: percent !== null && percent < 20 && freshness === 'current' };
  });
  const cells = Object.fromEntries(BUCKETS.map(bucket => {
    const items = pools.filter(p => p.bucket === bucket);
    return [bucket, { state: items.length ? 'reported' : account.coverage?.[bucket] === 'not_applicable' ? 'not_applicable' : 'unknown', pools: items }];
  }));
  // Earliest reset concerns one quota pool, never full-account restoration.
  const resets = pools.filter(p => p.boundaryKind !== 'expiry' && p.resetsAt && Number.isFinite(Date.parse(p.resetsAt))).sort((a, b) => Date.parse(a.resetsAt) - Date.parse(b.resetsAt));
  const primary = primaryRecovery(account, pools);
  const status=account.connection?.status;
  const health=status==='auth_required'?'auth':status==='error'||pools.some(p=>p.refreshFailed)?'error':
    !account.observedAt||!pools.some(p=>finite(p.percent))?'never':
    pools.some(p=>p.freshness==='awaiting_refresh')?'awaiting':stale||pools.some(p=>p.freshness==='stale')?'stale':'ok';
  return { ...account, health, cells, pools, primaryReset: primary.pool, primaryResetLabel: primary.label, extraPools: pools.filter(p => p.bucket === 'other'), stale, low: pools.some(p => p.low), nextReset: resets[0] || null, hasUnknown: BUCKETS.some(b => cells[b].state === 'unknown' || cells[b].pools.some(p => p.percent === null)), needsAttention: stale || pools.some(p => p.low || p.freshness !== 'current') || ['error', 'auth_required'].includes(account.connection?.status) };
}

function shortText(value, max = 100) { return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, '').slice(0, max) : ''; }
function isoTime(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('时间格式无效');
  return new Date(value).toISOString();
}
function cleanWebTextMeter(m,subject) {
  if(!m || m.version!==1 || m.unit!=='visible-text' || m.subject!==subject ||
    !['recent','complete','partial'].includes(m.coverage) || !['prompt','turn'].includes(m.kind) ||
    !Array.isArray(m.events) || m.events.length>10000 ||
    ![m.observedAt,m.from,m.to].every(v=>Number.isSafeInteger(v) && v>=0 && v<=8640000000000000) ||
    m.from>m.to || m.to>m.observedAt+60000 ||
    (m.completeFrom!=null && (!Number.isSafeInteger(m.completeFrom) || m.completeFrom<m.from || m.completeFrom>m.to)))return null;
  const events=new Map(),conflicts=new Set();
  let coverage=m.coverage;
  for(const e of m.events){
    if(!e || !/^[a-f0-9]{16,64}$/.test(e.id||'') || !Number.isSafeInteger(e.at) || e.at<0 || e.at>m.observedAt+60000 ||
      !Number.isSafeInteger(e.precisionMs) || e.precisionMs<1 || e.precisionMs>86400000 ||
      !Number.isSafeInteger(e.tokens) || e.tokens<0 || e.tokens>10000000){coverage='partial';continue;}
    if(conflicts.has(e.id))continue;
    const old=events.get(e.id);
    if(old && (old.at!==e.at || old.tokens!==e.tokens || old.precisionMs!==e.precisionMs)){
      events.delete(e.id);conflicts.add(e.id);coverage='partial';continue;
    }
    const outputTokens=Number.isSafeInteger(e.outputTokens) && e.outputTokens>0 && e.outputTokens<=10000000 ? e.outputTokens : old?.outputTokens;
    events.set(e.id,{id:e.id,at:e.at,precisionMs:e.precisionMs,tokens:e.tokens,...(m.kind==='prompt' && outputTokens?{outputTokens}:{})});
  }
  return {version:1,unit:'visible-text',subject,from:m.from,to:m.to,observedAt:m.observedAt,...(m.completeFrom!=null?{completeFrom:m.completeFrom}:{}),
    coverage,kind:m.kind,note:shortText(m.note,220),events:[...events.values()].sort((a,b)=>a.at-b.at)};
}
export function cleanAccount(input) {
  if (!input || typeof input !== 'object' || !/^[a-zA-Z0-9_-]{1,80}$/.test(input.id || '') || !/^[a-z]{1,30}$/.test(input.providerId || '')) throw new Error('账户标识无效');
  if (!Array.isArray(input.pools) || input.pools.length > 32) throw new Error('额度池数量无效');
  const hasCapacitySubject = ['gemini', 'geminipro', 'devin','cue','muse','hark'].includes(input.source) && input.source === input.providerId && /^[a-f0-9]{64}$/.test(input.capacitySubject ?? '');
  const officialWebSource=input.source===input.providerId && ['gemini','geminipro','muse','hark'].includes(input.providerId);
  const webSource=hasCapacitySubject && officialWebSource;
  const o=input.unboundTextObservation;
  const unboundTextObservation=officialWebSource && o && Number.isSafeInteger(o.observedAt) && o.observedAt>0 &&
    o.days===7 && ['tokens','inputTokens','outputTokens','messages'].every(k=>Number.isSafeInteger(o[k]) && o[k]>=0) &&
    o.tokens===o.inputTokens+o.outputTokens ? {observedAt:o.observedAt,tokens:o.tokens,inputTokens:o.inputTokens,
      outputTokens:o.outputTokens,messages:o.messages,days:o.days}:null;
  const c=input.webConversationSample;
  const webConversationSample=webSource && ['gemini','geminipro'].includes(input.providerId) && c?.subject===input.capacitySubject &&
    ['observedAt','turns','inputTokens','outputTokens'].every(k=>Number.isSafeInteger(c[k]) && c[k]>0) ?
    {subject:c.subject,observedAt:c.observedAt,turns:c.turns,inputTokens:c.inputTokens,outputTokens:c.outputTokens,
      ...(Number.isSafeInteger(c.at) && c.at>0 && c.at<=c.observedAt ? {at:c.at} : {})}:null;
  const webTextMeter=webSource?cleanWebTextMeter(input.webTextMeter,input.capacitySubject):null;
  const seen = new Set();
  const pools = input.pools.map((p, i) => {
    if (!p || typeof p !== 'object') throw new Error('额度格式无效');
    const id = shortText(p.id || `pool-${i}`);
    if (seen.has(id)) throw new Error('额度池标识重复');
    seen.add(id);
    const out = { id, label: shortText(p.label || '额度'), bucket: bucketOf(p), scope: shortText(p.scope), unit: shortText(p.unit, 20), resetsAt: isoTime(p.resetsAt), boundaryKind: ['reset', 'expiry', 'unknown'].includes(p.boundaryKind) ? p.boundaryKind : 'unknown' };
    if (Object.hasOwn(p, 'observedAt')) out.observedAt = isoTime(p.observedAt);
    if(input.providerId==='cue' && input.source==='cue' && p.resetEarliestAt){
      out.resetEarliestAt=isoTime(p.resetEarliestAt);
      if(p.resetLatestAt)out.resetLatestAt=isoTime(p.resetLatestAt);
    }
    if(input.providerId==='muse' && input.source==='muse' && p.id==='subscription' &&
       ['tokens','output','count'].every(k=>Number.isSafeInteger(p.visiblePair?.[k]) && p.visiblePair[k]>0) &&
       p.visiblePair.output<p.visiblePair.tokens){
      const {tokens,output,count}=p.visiblePair;
      out.visiblePair={tokens,output,count};
    }
    if (p.refreshFailed === true) out.refreshFailed = true;
    if(input.providerId==='cola' && /^\d{4}-\d\d-\d\d$/.test(p.resetDay) && Number.isFinite(Date.parse(p.resetDay)))out.resetDay=p.resetDay;
    if (p.resetLabel) out.resetLabel = shortText(p.resetLabel,50);
    if (p.period) out.period = shortText(p.period, 30);
    if (hasCapacitySubject && Number.isSafeInteger(p.capacityTokens) && p.capacityTokens >= 0) {
      out.capacityTokens = p.capacityTokens;
      if (p.capacityModel === 'claude-opus-5-5-medium') out.capacityModel = p.capacityModel;
    }
    for (const key of ['remainingPercent', 'usedPercent', 'usedRatio', 'remaining', 'used', 'limit', 'windowMinutes']) {
      if (p[key] == null) continue;
      if (!finite(p[key]) || p[key] < 0 || (key === 'remainingPercent' && p[key] > 100)) throw new Error('额度数值应是有效的非负数字，余量百分比须在 0–100 之间');
      out[key] = p[key];
    }
    return out;
  });
  const coverage = Object.fromEntries(BUCKETS.map(b => [b, input.coverage?.[b] === 'not_applicable' ? 'not_applicable' : 'unknown']));
  const conn = input.connection || {};
  const webActivityMisses=webTextMeter && ['gemini','geminipro'].includes(input.providerId) && Array.isArray(input.webActivityMisses)
    ? input.webActivityMisses.filter(id=>typeof id==='string' && /^[0-9a-f]{64}$/.test(id)).slice(-120) : [];
  return { ...(input.providerId==='antigravity' && input.source==='antigravity' && /^[a-f0-9]{64}$/.test(input.agyLogin??'')?{agyLogin:input.agyLogin}:{}), ...(webActivityMisses.length?{webActivityMisses}:{}), ...(webTextMeter?{webTextMeter}:{}), ...(webConversationSample?{webConversationSample}:{}), ...(unboundTextObservation?{unboundTextObservation}:{}), ...(officialWebSource && input.webTextIssue?{webTextIssue:shortText(input.webTextIssue,180)}:{}), ...(hasCapacitySubject ? {capacitySubject:input.capacitySubject} : {}), ...(input.providerId === 'cola' && Number.isSafeInteger(input.monthlyBase) && input.monthlyBase > 0 ? {monthlyBase:input.monthlyBase} : {}), id: input.id, providerId: input.providerId, alias: shortText(input.alias || '主账户', 40), plan: shortText(input.plan, 60), renewalLabel: shortText(input.renewalLabel,40), visible: typeof input.visible === 'boolean' ? input.visible : !['kimi','youmind'].includes(input.providerId), pinned: input.pinned === true, source: ['none', 'manual', 'codex', 'kimi', 'cursor', 'grokbot', 'minimax', 'zcode', 'youmind', 'muse', 'gemini', 'geminipro', 'antigravity', 'cola', 'devin', 'hark', 'cue', 'pagecopy', 'codexbar', 'demo'].includes(input.source) ? input.source : 'none', observedAt: isoTime(input.observedAt), pools, coverage, connection: { type: ['none', 'manual', 'codex', 'kimi', 'cursor', 'grokbot', 'minimax', 'zcode', 'youmind', 'muse', 'gemini', 'geminipro', 'antigravity', 'cola', 'devin', 'hark', 'cue', 'pagecopy', 'codexbar'].includes(conn.type) ? conn.type : 'none', status: ['disconnected', 'connecting', 'ready', 'error', 'auth_required', 'paused'].includes(conn.status) ? conn.status : 'disconnected', message: shortText(conn.message, 160) } };
}

// Stable positions, including when a provider returns just one of the model pools.
export function cursorMonthPair(account) {
  if (account.providerId !== 'cursor') return null;
  const pools = account.cells.month.pools;
  const cursor = pools.find(p=>p.id==='autoPercentUsed' || /Cursor\s*(模型|models)/i.test(p.label));
  const other = pools.find(p=>p.id==='apiPercentUsed' || /第三方模型|其他模型|other models/i.test(p.label));
  if (!cursor && !other) return null;
  return [cursor, other].map(p=>p?.percent == null ? '?' : formatPercent(p.percent).replace('%',''));
}
