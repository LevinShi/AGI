import { setupUsageView } from './usage-ui.js';
import { parseSubscriptionPage } from './subscription-page.js';
import { APP_ICONS, THEMES, READING_METHODS, sourceGuide, accountName, PROVIDERS, WINDOWS, MARKS, providerVisible, initialAccounts, recommendedOrder, reorderAccounts, quotaViews, poolTitles, QUOTA_GROUPS } from './catalog.js';
import { availableNow, effectiveReset, recommendations, expiringSoon, progressGap, projectAccount, percentOf, formatPercent, wanTokenNumber, formatApiValue, capacityByPool, ageLabel, cleanAccount, bucketOf, beijingTime, beijingInput, fromBeijingInput, resetDisplay, sortByRecovery } from './domain.js';
import { demoAccounts } from './demo.js';
import { quote0Options, quote0Name, quote0Summary, quote0Canvas, quote0FillAccounts } from './quote0-view.js';

const el = id => document.getElementById(id);
const safe = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const localBackend = location.protocol === 'http:' && location.hostname === '127.0.0.1';
const nativeBridge = window.webkit?.messageHandlers?.quota;
const nativeAction = (action, extra = {}) => nativeBridge?.postMessage({ action, ...extra });
if (nativeBridge) document.body.classList.add('native');
const authToken = document.querySelector('meta[name="quota-token"]').content;
const storageKey = 'quota-desk-records-v1';
const ui = { accounts: initialAccounts(), demo: !localBackend, examples: demoAccounts(), appearance: 'large', theme: 'system', icon: 'terracotta', sortMode: 'manual', capacityRank:null, search: '', compact: false, refreshing: new Set(), pending: new Set() };
let returnFocus, toastTimer, pollTimer;
const provider = id => PROVIDERS.find(p => p.id === id) || { name: id, mark: '?', scope: '', url: '#' };
const sourceName = a => ({ none: '未接入', cue:'Cue 每周用量', hark:'Hark 用量页', manual: '手动记录', codex: '官方客户端', kimi: 'Kimi 实读', youmind: 'YouMind 实读', muse: 'Muse 实读', devin:'Devin 用量页', gemini:'Chrome 用量页', 'geminipro':'Tabbit 用量页', cola:'Cola 余额页', pagecopy:'用量页摘录', antigravity:'Antigravity 用量面板', cursor: 'Cursor 实读', grokbot: 'Grok Bot 实读', minimax: 'MiniMax 实读', zcode: 'ZCode 实读', codexbar: '导入快照', demo: '示例' }[a.source] || '未知来源');
const allAccounts = () => ui.demo ? ui.examples : ui.accounts;
const displayAccounts = () => allAccounts().filter(a => a.visible !== false && providerVisible(a.providerId));
const accountById = id => displayAccounts().find(a => a.id === id);
const fullTime = iso => beijingTime(iso, true);
function notify(message) { el('toast').textContent = message; el('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el('toast').classList.remove('show'), 4200); }
window.quotaAccessResult = allowed => notify(allowed ? '当前 Quota Desk 已获授权，可以刷新。' : '请在系统的辅助功能设置中允许当前 Quota Desk。');
function saveLocal() { try { localStorage.setItem(storageKey, JSON.stringify({ orderCustomized: true, appearance:ui.appearance, theme:ui.theme, icon:ui.icon, sortMode:ui.sortMode, capacityRank:ui.capacityRank, accounts: ui.accounts.map(cleanAccount) })); } catch { notify('浏览器未允许持久保存，当前修改只保留到本页关闭。'); } }
async function api(path, data) {
  const response = await fetch(path, { method: data === undefined ? 'GET' : 'POST', headers: { 'X-Quota-Token': authToken, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || '操作失败'); return result;
}
async function mutate(path, data, localAction) {
  let report;
  if (ui.demo) { if (!localAction) throw new Error('当前是示例模式，请先切换到“我的记录”再连接真实账号。'); ui.examples = localAction(ui.examples); }
  else if (localBackend) { const result = await api(path, data); report = result.refreshReport; ui.accounts = result.accounts; ui.theme = result.theme || 'system'; ui.appearance = result.appearance || 'large'; ui.sortMode = result.sortMode || 'manual'; ui.capacityRank = result.capacityRank || null; ui.refreshing = new Set(result.refreshing || []); }
  else { if (!localAction) throw new Error('此功能需要本地服务。请在项目目录运行 npm start，再打开 http://127.0.0.1:4318。'); ui.accounts = localAction(ui.accounts); saveLocal(); }
  render(); return report;
}
function statusText(a) {
  if(a.pools.some(p=>p.refreshFailed))return a.observedAt?'该池未读到 · 上次 '+ageLabel(a.observedAt):'该池未读到';
  if (a.connection.status === 'connecting') return '连接中';
  if (a.connection.status === 'auth_required') return '登录待恢复';
  if (a.connection.status === 'error' && !a.observedAt) return '读取失败';
  if (a.stale) return '上次值 · ' + ageLabel(a.observedAt);
  if (!a.observedAt) return sourceName(a);
  return sourceName(a) + ' · ' + ageLabel(a.observedAt);
}
const openPlans=new Set(),healthLabels={auth:'! 登录',stale:'* 旧值',awaiting:'◷ 到点',error:'× 失败',never:'○ 未读'};
let groupFilter='',issues=[],showSuggestion=true;
try{showSuggestion=localStorage.getItem('qd-suggest')!=='off';}catch{}
el('quotaTable').tHead.innerHTML='<tr><th>额度池 · 产品</th><th>短期</th><th>长期</th><th>可用</th><th>重置时间</th><th>状态</th></tr>';
el('capacityTable').tHead.innerHTML='<tr><th>额度池 · 产品</th><th>5h / 日</th><th>周</th><th>月</th><th>上期<br>利用率</th><th>折合月<br>万 Token</th><th>API 月值<br>USD</th><th>每美元<br>API 值</th></tr>';
el('capacitySort').innerHTML=el('resetSort').innerHTML+
  '<option value="capacity-equivalent-desc">折合月额度 ↓</option><option value="capacity-dollar-desc">API 月值 ↓</option><option value="capacity-return-desc">每美元 API 值 ↓</option>'+
  '<option value="capacity-utilization-asc">上期利用率 ↑</option><option value="capacity-utilization-desc">上期利用率 ↓</option>'+
  '<option value="capacity-week-desc">周额度 ↓</option><option value="capacity-month-desc">月额度 ↓</option>';
function sortedPoolRows(){
  const now=Date.now();
  return sortByRecovery(displayAccounts().flatMap(quotaViews).map(a=>projectAccount(a,now)),ui.sortMode,now);
}
const nameOf=a=>poolTitles(a)[0]+(a.alias && a.alias!=='主账户'&&a.providerId!=='custom'?' · '+a.alias:'');
const pct=p=>p==null?'—':safe(formatPercent(p));
const poolLabel=a=>poolTitles(a)[1];
function poolRow(a){
  const id=safe(a.id),n=availableNow(a),limited=n!=null&&n<5;
  const next=effectiveReset(a),reset=resetDisplay(a,next).text;
  const resetHint=next?.resetLabel?.endsWith('到期')?'本批积分到期日，未提供重置时刻':next?.label;
  const busy=ui.pending.has(a.id)||ui.refreshing.has(a.id);
  const canRefresh=!ui.demo && localBackend && provider(a.providerId).connector;
  const status=busy?'…':healthLabels[a.health]||'↻';
  const action=a.health!=='ok'?'data-trouble="'+id+'"':canRefresh?'data-row-refresh="'+id+'"':'data-detail="'+id+'"';
  const label={h5:'5h',week:'周',month:'月',other:'日'};
  const cell=short=>a.pools.filter(p=>p.boundaryKind!=='expiry'&&(p.bucket==='h5'||(p.bucket==='other'&&/day|daily/i.test(p.id)))===short&&(p.bucket!=='other'||/day|daily/i.test(p.id)))
    .map(p=>'<small>'+label[p.bucket]+'</small> '+pct(p.percent)).join(' / ')||'—';
  const ag=a.providerId==='antigravity'&&!a.verifiedSubject;
  return '<tr data-account-row="'+id+'" data-pool-key="'+safe(a.displayKey)+'" data-health="'+a.health+'"><td data-group="'+safe(a.displayGroup)+'"><button data-detail="'+id+'">'+safe(nameOf(a))+
    '<small>'+safe(poolLabel(a))+(ag?' · 账号未核验':'')+'</small></button></td><td>'+cell(true)+'</td><td>'+cell(false)+'</td>'+
    '<td><strong class="'+(limited?'blocked':'')+'">'+(limited?'受限':pct(n))+'</strong></td><td><button data-detail="'+id+'" title="'+safe(resetHint)+'">'+safe(reset||'—')+'</button></td>'+
    '<td><button class="health" '+action+' '+(busy?'disabled':'')+' title="'+safe(a.health==='ok'?'刷新 '+nameOf(a):statusText(a))+'">'+status+'</button></td></tr>';
}
function renderNow(rows){
  const shown=rows.filter(a=>!groupFilter||groupFilter===a.displayGroup);
  issues=shown.filter(a=>a.health!=='ok');
  el('accountCount').textContent=shown.length;
  el('issues').textContent=issues.length+' 项需处理 ›';
  el('issues').hidden=!issues.length;
  el('empty').hidden=!!shown.length;
  const now=Date.now(),best=recommendations(shown,now);
  const soon=expiringSoon(shown,now);
  const shortName=a=>a.providerId==='antigravity'?'AGY '+a.poolName:nameOf(a);
  el('soon').parentElement.hidden=!showSuggestion||!(best.length||soon.length);
  el('soon').hidden=!soon.length;
  el('soon').title='未来 72 小时内重置或到期的可用额度池，按时间先后排列';
  el('soon').innerHTML='<strong>快到期</strong>'+soon.map(a=>{
    const {at,text}=resetDisplay(a),minutes=Math.ceil((at-now)/60000);
    const label=text.endsWith('--:--')?text.slice(0,5):minutes<60?minutes+'分':minutes<1440?Math.floor(minutes/60)+'小时':text.slice(0,5);
    return '<span title="'+safe(poolLabel(a)+' · '+text+' · 可用 '+formatPercent(availableNow(a)))+'">'+'<span>'+safe(shortName(a))+'</span><b>'+label+'</b></span>';
  }).join(' ');
  el('suggest').hidden=!best.length;
  el('toggleSuggest').textContent=showSuggestion?'隐藏使用建议':'显示使用建议';
  el('suggest').title='时间进度减去已用额度进度（百分点），同分时先重置的排前面';
  el('suggest').innerHTML='<strong>优先用</strong>'+best.map(a=>{
    const gap=progressGap(a,now);
    const name=shortName(a);
    return '<span title="'+safe(nameOf(a)+' · '+poolLabel(a)+'，可用 '+formatPercent(availableNow(a))+'，时间进度减使用进度 '+gap+' 个百分点')+'">'+'<span>'+safe(name)+'</span><b>'+(gap>0?'+':'')+gap+'</b></span>';
  }).join(' ');
  el('quotaRows').innerHTML=shown.map(poolRow).join('');
}
el('capacityGroups').innerHTML=el('groups').innerHTML=[{id:'',label:'全部'},...QUOTA_GROUPS].map(g=>'<button data-filter="'+g.id+'" data-group="'+g.id+'" aria-pressed="'+(!g.id)+'">'+g.label.replace('组','').trim()+'</button>').join('');
el('capacityGroups').onclick=el('groups').onclick=e=>{
  if(e.target.dataset.filter==null)return;
  groupFilter=e.target.dataset.filter;
  for(const b of document.querySelectorAll('#groups button,#capacityGroups button'))b.setAttribute('aria-pressed',b.dataset.filter===groupFilter);
  render();
};
el('toggleSuggest').onclick=()=>{
  showSuggestion=!showSuggestion;
  try{localStorage.setItem('qd-suggest',showSuggestion?'on':'off');}catch{}
  render();
};
el('issues').onclick=()=>modal('需处理的额度池',issues.map(a=>'<button class="issue-link" data-trouble="'+safe(a.id)+'"><b>'+safe(nameOf(a)+' · '+poolLabel(a)+'　'+healthLabels[a.health])+
  ' ›</b><small>'+safe(a.connection?.message||statusText(a))+' · '+safe(sourceGuide(a.providerId)[2])+'</small></button>').join(''));
function band(r){
  if(!r)return '—';
  const fmt=v=>v>0&&v<1?'&lt;1':Math.round(v).toLocaleString('en-US');
  const [lo,hi]=r.map(x=>fmt(x/10000));
  return lo===hi?lo:lo+'–'+hi;
}
function planRow({row,utilization:u,key,items,windows,fee,trial,monthlyWan,apiValue,apiReturn}){
  const open=openPlans.has(key);
  const interval=i=>i?.derived?'<span class="period-amount" title="按上个账期天数折算，非周重置"><small>折</small> '+wanTokenNumber(i.capacity)+'</span>':i?'<span class="period-amount">'+wanTokenNumber(i.capacity)+'</span> <small title="'+safe(i.basis)+'">'+i.tier+(i.stale?'*':'')+'</small>':'—';
  const short=windows.h5||windows.day;
  const price=fee==null?'—':'$'+fee.toFixed(2);
  const pct=u?Math.round(u.percent):null;
  const label=u?safe(formatPercent(u.percent)):'—';
  const evidence=u?'上个'+(u.bucket==='month'?'月度':'周')+'周期 · 重置前最后观测 '+label+' · '+beijingTime(new Date(u.at).toISOString())+' 采样 · '+beijingTime(new Date(u.reset).toISOString())+' 重置':'上期利用率 — 缺少可核对的周期末读数';
  const metric=v=>{
    if(!v)return '—';
    const [mean,half]=formatApiValue(v).split(' ± ');
    return mean+'<span class="spread">± '+half+'</span>';
  };
  const top='<tr data-capacity-row="'+safe(row.id)+'" data-pool-key="'+safe(row.displayKey)+'">'+
    '<td data-group="'+safe(row.displayGroup)+'"><button data-plan="'+safe(key)+'" aria-expanded="'+open+'">'+(open?'▾ ':'▸ ')+safe(nameOf(row))+
    '<small>'+safe(poolLabel(row))+'</small></button></td>'+
    '<td>'+(short===windows.day&&short?'<small>日</small> ':'')+interval(short)+'</td><td>'+interval(windows.week)+'</td><td>'+interval(windows.month)+'</td>'+
    '<td class="utilization" title="'+evidence+'">'+(u?'<b>'+label+'</b><span><i style="width:'+pct+'%"></i></span>':'—')+'</td>'+
    '<td><strong>'+metric(monthlyWan)+'</strong></td><td>'+metric(apiValue)+'</td><td>'+metric(apiReturn)+'</td></tr>';
  if(!open)return top;
  const model=items.find(i=>i.referenceModel)?.referenceModel||row.referenceModel;
  const title=[row.purchase?.name||row.plan,model,trial?'试用':'订阅月费 '+price].filter(Boolean).join(' · ');
  const info=items.map(i=>{
    const data=i.tokens>0?' · 样本 '+wanTokenNumber(i.tokens)+' 万 · 非缓存 '+(i.uncachedTokens==null?'—':wanTokenNumber(i.uncachedTokens)+' 万（'+Math.round(100*i.uncachedTokens/i.tokens)+'%）'):'';
    const method=[i.method,i.evidence,i.reason].filter(Boolean).join(' ');
    return '<div>'+safe(({week:'周',month:'月',h5:'5h',day:'日'})[i.bucket]||i.pool)+'　'+(i.tier?'<b>'+band(i.range)+'　'+i.tier+'</b> · '+safe(i.basis)+(i.segments?' · '+i.segments+' 段':'')+(i.spent?' · 扣 '+Number(i.spent.toFixed(2))+'%':'')+data+(i.stale?' · 旧值':''):'—')+
      (method?'<details><summary>依据</summary>'+safe(method)+'</details>':'')+'</div>';
  }).join('');
  return top+'<tr class="plan-info"><td colspan="8"><b>'+safe(title)+'</b><div>'+evidence+'</div>'+(apiValue?'<div>'+safe(apiValue.note)+'</div>':'')+'<section>'+(info||'暂无可匹配的用量和扣额记录')+'</section></td></tr>';
}
function render() {
  if (ui.dragId) return;
  const projected = displayAccounts().map(a => projectAccount(a));
  const rows=sortedPoolRows();
  el('resetSort').value=ui.sortMode;
  el('capacitySort').value=ui.capacityRank||ui.sortMode;
  el('accountCount').textContent=rows.length;
  document.body.dataset.appearance = ui.appearance;
  document.body.dataset.theme = ui.theme;
  el('demoNotice').hidden = !ui.demo;
  el('modeLabel').textContent = ui.demo ? '示例数据' : localBackend ? '本机运行' : '离线记录';
  el('demoButton').hidden = ui.demo;
  el('app').classList.toggle('collapsed', ui.compact);
  el('expandedView').hidden = ui.compact;
  el('collapsedBar').hidden = !ui.compact;
  el('compactButton').textContent = ui.compact ? '+' : '−';
  el('compactButton').setAttribute('aria-label', ui.compact ? '展开悬浮窗' : '收缩悬浮窗');
  el('compactButton').title = ui.compact ? '展开面板' : '收缩为小条';
  el('collapsedBar').innerHTML = projected.slice(0, 3).map(a => {
    const pool = a.primaryReset || a.cells.h5.pools[0] || a.cells.week.pools[0] || a.cells.month.pools[0];
    return `<button class="mini-account" data-detail="${a.id}" title="${safe(accountName(a))} · ${safe(a.alias)}${ui.demo ? ' · 示例' : ''}" aria-label="查看 ${safe(accountName(a))} 详情"><span class="account-mark" data-provider="${a.providerId}">${safe(accountName(a))}</span><span class="mini-value ${pool?.freshness !== 'current' ? 'stale' : ''}">${pool ? formatPercent(pool.percent) : '未知'}<small>${ui.demo ? '示例 · ' : ''}${pool ? ({h5:'5h', week:'周', month:'月'}[pool.bucket]) : '未接入'}${pool && pool.freshness !== 'current' ? ' · 旧值' : ''}</small></span></button>`;
  }).join('') || '<span class="unknown">添加账户后显示额度</span>';
  renderNow(rows);
  el('empty').textContent = projected.length ? '没有符合此筛选的账户' : '未选择订阅，点击右上角「··· → 选择显示的订阅」';
  capacityView.draw(rows);
  el('refreshLocalButton').hidden = el('refreshAllButton').hidden = ui.demo || !localBackend;
  nativeAction('summary', { attention: projected.filter(a => a.needsAttention).length, example: ui.demo });
}
function setCompact(value, send = true) {
  ui.compact = value; render();
  if (send) nativeAction('collapse', { value });
}
window.quotaDesktopState = state => { setCompact(!!state.compact, false); };
async function applyOrder(ids) {
  ui.sortMode = 'manual'; ui.capacityRank=null;
  // Hidden products retain their stored slot while visible products are reordered.
  let index = 0;
  const completeIds = allAccounts().map(a => a.visible !== false && providerVisible(a.providerId) ? ids[index++] : a.id);
  await mutate('/api/reorder', { ids: completeIds }, accounts => reorderAccounts(accounts, completeIds));
}
function showSort() {
  const accounts = displayAccounts();
  const lists = `<ul class="sort-list">${accounts.map((a, i) => `<li class="sort-row" data-sort-id="${a.id}"><span class="drag-handle" draggable="true" data-drag-id="${a.id}" aria-label="拖动 ${safe(accountName(a))}">⠿</span><span class="account-mark" data-provider="${a.providerId}">${safe(accountName(a))}</span><span class="sort-name">${safe(accountName(a))}<small>${safe(a.alias)}</small></span><button data-sort-move="${a.id}" data-direction="-1" ${i === 0 ? 'disabled' : ''} aria-label="上移 ${safe(accountName(a))}">↑</button><button data-sort-move="${a.id}" data-direction="1" ${i === accounts.length - 1 ? 'disabled' : ''} aria-label="下移 ${safe(accountName(a))}">↓</button></li>`).join('')}</ul>`;
  modal('调整产品顺序', `<p>拖动或点击箭头，顺序立即保存。</p>${lists}<div class="sort-hint"><button class="text-button" data-default-order>恢复推荐顺序</button><button class="button" data-close>完成</button></div>`);
}
async function moveAccount(id, target) {
  const ids = displayAccounts().map(a => a.id);
  const from = ids.indexOf(id), to = ids.indexOf(target);
  if (from < 0 || to < 0 || from === to) return;
  ids.splice(from, 1);
  ids.splice(to, 0, id);
  const sorting = !!document.querySelector('.sort-list');
  await applyOrder(ids); if (sorting) showSort();
}
function modal(title, body) {
  closeMore();
  if (ui.compact) setCompact(false);
  returnFocus = document.activeElement;
  el('modalContent').innerHTML = `<div class="modal-head"><h2 id="modalTitle">${safe(title)}</h2><button class="close" data-close aria-label="关闭">×</button></div>${body}`;
  el('modalBackdrop').hidden = false; el('app').inert = true;
  const input = el('modalContent').querySelector('input,select'); (input || el('modalContent').querySelector('button')).focus();
}
function closeModal() { el('modalBackdrop').hidden = true; el('app').inert = false; el('modalContent').innerHTML = ''; if (returnFocus?.isConnected) returnFocus.focus(); }
function showDetail(id) {
  const a = projectAccount(accountById(id)), p = provider(a.providerId);
  const connected = p.connector && a.connection.type === p.connector && !['disconnected', 'auth_required'].includes(a.connection.status);
  const [source, prepare, troubleshoot] = sourceGuide(a.providerId);
  const excerpt = ['gemini','geminipro','cola','antigravity','cue','hark'].includes(a.providerId);
  const actions = [
    p.connector && `<button class="button" data-connect="${id}" data-type="${p.connector}">${connected ? '重新读取' : '连接并读取'}</button>`,
    a.providerId === 'gemini' && nativeBridge && '<button class="button secondary" data-open-gemini>在 Chrome 查看额度</button>',
    a.providerId === 'cola' && nativeBridge && '<button class="button secondary" data-check-access>检查辅助功能授权</button>',
    excerpt && `<button class="button secondary" data-page-copy="${id}">从官方页面摘录</button>`,
    `<button class="button secondary" data-manual="${id}">手动记录</button>`,
    !['custom','cola','geminipro','antigravity','cue','hark'].includes(a.providerId) && `<button class="button secondary" data-import="${id}">导入 CodexBar JSON</button>`,
    p.url && `<a class="button secondary" href="${p.url}" target="_blank" rel="noopener noreferrer">官方网站 ↗</a>`
  ].filter(Boolean).join('');
  const pools = a.pools.map(pool => {
    const value = pool.percent !== null ? formatPercent(pool.percent) : pool.remaining != null ? Math.round(pool.remaining)+' '+pool.unit : '未知';
    const amount = pool.id==='cola-general' ? '通用积分 '+Math.round(pool.remaining).toLocaleString()+' / '+pool.limit.toLocaleString() : pool.id === 'cola-total' ? `余额 ${Math.round(pool.remaining).toLocaleString()} 分 · 基准 ${a.monthlyBase?.toLocaleString() || '待设置'}` :
      pool.limit != null ? `已用 ${Math.round(pool.used ?? (pool.limit - (pool.remaining ?? pool.limit)))} / ${Math.round(pool.limit)} ${pool.unit}` : '';
    return `<div class="detail-pool"><div><strong>${safe(({h5:'5 小时',week:'周',month:'月'}[pool.bucket] || '其他')+' · '+pool.label)}</strong><small>${pool.resetDay && pool.resetLabel?.endsWith('到期') ? '本批积分' : pool.boundaryKind === 'expiry' ? '到期时间' : '重置时间'} · ${safe(pool.resetsAt ? (a.providerId === 'antigravity' && pool.resetLabel ? '约 ' : '') + fullTime(pool.resetsAt) : resetDisplay(a,pool).text)}</small></div><div><b>${safe(value)}</b><small>${safe(amount)}</small>${pool.freshness !== 'current' ? '<small>上次值</small>' : ''}</div></div>`;
  }).join('');
  const baseForm = a.providerId === 'cola' && !a.pools.some(p=>p.id==='cola-general') ? `<form id="baseForm" data-id="${id}"><label for="baseTotal">月度基准（分）</label><div class="inline-form"><input id="baseTotal" name="total" value="${a.monthlyBase || ''}" type="number" min="1" step="1" required><button class="button secondary">保存基准</button></div></form>` : '';
  modal(accountName(a)+(a.providerId === 'custom' ? '' : ' · '+a.alias), `<p>${safe(a.plan || p.scope)}${a.renewalLabel ? ' · 会员续订 '+safe(a.renewalLabel) : ''}</p>
    <div class="chips"><span class="chip">${safe(sourceName(a))}</span><span class="chip">${safe(statusText(a))}</span></div>
    <dl class="source-guide"><dt>数据来源</dt><dd>${safe(source)}</dd><dt>读取前</dt><dd>${safe(prepare)}</dd><dt>排查</dt><dd>${safe(troubleshoot)}</dd></dl>
    ${a.connection.message ? `<p role="status">${safe(a.connection.message)}</p>` : ''}
    ${a.providerId==='cursor'?'<p>月余额分别来自 Grok 和 Other Models。Grok 4.7 High 与 Opus 5.5 Medium 是折算用的参考模型。</p>':a.providerId==='antigravity'?'<p>'+(a.verifiedSubject?'采集时客户端用量面板账号与 Gemini Pro 绑定账号一致。':'尚未匹配 Gemini Pro 绑定账号。')+'Claude 和 GPT 共用额度。按你的使用方式，这一池按全部使用 Opus 5.5 Medium 折算。</p>':''}
    ${pools}${baseForm}<div class="detail-actions">${actions}</div><p>最近成功读取 · ${safe(fullTime(a.observedAt))}</p>
    <div class="detail-actions">${connected ? `<button class="text-button" data-disconnect="${id}">断开自动读取</button>` : ''}<button class="text-button" data-remove="${id}">移除本地账户卡</button></div>`);
}
const localDatetime = beijingInput;
function showManual(id) {
  const a = accountById(id);
  const balance = a.pools.find(p => bucketOf(p) === 'other' && p.remaining != null);
  modal('手动记录额度', `<p>统一录入剩余或已用百分比。保存会暂停这个账户的自动采集；无对应周期选“不适用”，暂时不知道选“未知”。</p><form id="manualForm" data-id="${id}"><div class="field-grid"><div><label for="planInput">订阅档位</label><input id="planInput" name="plan" maxlength="60" value="${safe(a.plan)}" placeholder="例如 Pro、Token Plan"></div><div><label for="aliasInput">账户别名</label><input id="aliasInput" name="alias" maxlength="40" value="${safe(a.alias)}" required></div></div>${WINDOWS.map(w => {
    const pools = a.pools.filter(p => bucketOf(p) === w.id); const state = pools.length ? 'known' : a.coverage[w.id] === 'not_applicable' ? 'not_applicable' : 'unknown';
    return `<fieldset class="window-edit"><div class="window-heading"><strong>${w.label}</strong><select name="state-${w.id}" data-window-select="${w.id}" aria-label="${w.label} 额度状态"><option value="known" ${state === 'known' ? 'selected' : ''}>填写额度</option><option value="not_applicable" ${state === 'not_applicable' ? 'selected' : ''}>不适用</option><option value="unknown" ${state === 'unknown' ? 'selected' : ''}>未知</option></select></div><div data-window-fields="${w.id}" ${state !== 'known' ? 'hidden' : ''}>${(pools.length ? pools : [{ id: `manual-${w.id}`, label: w.label }]).map((p, i) => `<div class="pool-edit" data-bucket="${w.id}" data-pool-index="${i}" data-pool-id="${safe(p.id)}"><span class="pool-label">${safe(p.scope || p.label || w.label)}</span><div><label>输入口径</label><select data-field="measure"><option value="remainingPercent">剩余 %</option><option value="usedPercent">已用 %</option><option value="amount">剩余额度 / 总额</option></select></div><div><label>数值</label><input data-field="number" type="number" min="0" step="any" value="${percentOf(p) == null ? '' : Math.round(percentOf(p))}" placeholder="0–100"></div><div><label>额度总额（数值口径时）</label><input data-field="limit" type="number" min="0" step="any" placeholder="仅数值口径填写"></div><div class="time-edit"><label>下次恢复（新加坡时间，可空）</label><input data-field="reset" type="datetime-local" value="${localDatetime(p.resetsAt)}"></div></div>`).join('')}</div></fieldset>`;
  }).join('')}<details class="window-edit"><summary>额外积分 / 余额（可选）</summary><div class="field-grid"><div><label>剩余额度</label><input name="extraRemaining" type="number" min="0" step="any" value="${balance?.remaining ?? ''}"></div><div><label>总额 / 分母（未知留空）</label><input name="extraLimit" type="number" min="0" step="any" value="${balance?.limit ?? ''}"></div><div><label>单位</label><input name="extraUnit" maxlength="20" value="${safe(balance?.unit || '积分')}"></div><div><label>到期时间（新加坡时间，可空）</label><input name="extraExpiry" type="datetime-local" value="${localDatetime(balance?.resetsAt)}"></div></div></details><div class="muted-note">额外积分不折算成 5 小时、周或月额度。多个同周期额度池仍分别保存。</div><div class="form-actions"><button type="button" class="button secondary" data-close>取消</button><button class="button" type="submit">保存记录</button></div></form>`);
}
function showConnect(id, type) {
  if (ui.demo) { notify('请先退出示例模式，再连接你的账户。'); return; }
  if (!localBackend) { modal('启动本地服务', '<p>连接官方来源需要运行本地服务。项目目录执行 <code>npm start</code>，然后打开下面的地址。</p><div class="detail-actions"><a class="button" href="http://127.0.0.1:4318" target="_blank" rel="noopener">打开本地服务 ↗</a></div><p>离线文件仍可用于手动记录；两个存储空间不会自动合并。</p>'); return; }
  modal('读取 ' + provider(accountById(id).providerId).name + ' 额度', `<p>${safe(sourceGuide(accountById(id).providerId)[1])}</p><p>刷新频率见「读取方式」，也可随时手动刷新。凭据不进入页面或额度记录。</p><form id="connectForm" data-id="${id}" data-type="${type}"><div class="form-actions"><button type="button" class="button secondary" data-close>取消</button><button class="button" type="submit">读取额度</button></div></form>`);
}
function setupCapacityView() {
  const view=el('capacityView'),body=el('capacityRows'),status=el('capacityStatus'),button=el('recalculateCapacity');
  let estimates=new Map(),observations=new Map(),loading=false,lastMarkup='';
  function draw(rows=sortedPoolRows()){
    if(view.hidden)return;
    const values=ui.demo?new Map():estimates;
    const mode=ui.capacityRank||ui.sortMode;
    const visible=rows.filter(a=>!groupFilter||groupFilter===a.displayGroup);
    const order=mode==='manual'?displayAccounts().flatMap(quotaViews).map(a=>projectAccount(a)).filter(a=>!groupFilter||groupFilter===a.displayGroup):sortByRecovery(visible,mode);
    const html=capacityByPool(order,values,mode,ui.demo?undefined:observations).map(planRow).join('')||'<tr><td colspan="8">没有符合筛选的额度池</td></tr>';
    if(lastMarkup!==html){body.innerHTML=html;lastMarkup=html;}
  }
  async function update(force=false){
    if(view.hidden || loading || ui.demo || !localBackend)return;
    loading=true;button.disabled=true;
    if(force){button.textContent='计算中…';status.hidden=false;status.textContent='正在用本机快照和账单计算…';}
    try{
      const result=await api('/api/token-capacities'+(force?'?refresh=1':''));
      observations=new Map(result.accounts.map(a=>[a.id,a.utilization||[]]));
      estimates=new Map(result.accounts.map(a=>[a.id,a.items||[]]));
      draw();
      const latest=result.accounts.map(a=>a.updatedAt).filter(Boolean).sort().at(-1);
      status.hidden=false;
      status.textContent=(latest?'最近计算 '+beijingTime(latest):'暂无计算记录')+' · 手动重算，仅用本机数据';
      if(force){
        const retained=result.accounts.flatMap(a=>a.items||[]).filter(i=>i.stale && i.capacity>0).length;
        notify(retained?'重算完成 · '+retained+' 个估算沿用旧值，可在使用统计刷新账单':'本机重算完成');
      }
    }catch{status.hidden=false;status.textContent='读取失败，请重新计算。';}
    finally{loading=false;button.disabled=false;button.textContent='↻ 重新计算';}
  }
  button.onclick=()=>update(true);
  return {
    draw,
    open(){button.hidden=ui.demo || !localBackend;draw();void update();},
    close(){button.hidden=true;}
  };
}
const capacityView=setupCapacityView();
function showReadingMethods() {
  const rows = READING_METHODS.map(fields => '<tr>' + fields.map((field, i) =>
    i === 0 ? '<th scope="row">' + safe(field) + '</th>' : '<td>' + safe(field) + '</td>').join('') + '</tr>');
  modal('读取方式', '<p>Quota Desk 运行时，Codex、MiniMax 每 30 分钟刷新。网页额度需 Tabbit 已运行，间隔 12 小时（Devin 每天）。Cola、Cue、Antigravity 和 Chrome 每天空闲时串行读取。启动前 10 分钟仅自动读取无打扰来源。手动刷新会重新计时。Tabbit 会为查询临时打开后台页，读完自动关闭。本机用量日志在对应 App 退出后仍可读取。</p><table class="reading-methods"><thead><tr><th>项目</th><th>剩余额度</th><th>使用统计</th></tr></thead><tbody>' + rows.join('') + '</tbody></table>');
}
function showHelp() {
  modal('读表说明', '<p>可用取各窗口最低余量。低于 5% 视为受限，优先显示限制窗口的恢复时间。快到期按时间列出未来 72 小时内可用的前三个池。优先用最多列出三个池。数字为主周期时间进度减去已用进度（百分点），正数越大，额度用得越慢。同分时先重置的靠前。跳过受限、异常或时间未知的池。</p><p>灰色额度可在详情中核对采集时间。— 表示暂无可展示的结果。重置时间按新加坡时间（UTC+8）显示。--:-- 表示只知道日期，排序按当日末估算。Cue 用来源倒计时估算，Cola 显示本批积分到期日。</p>');
}
async function runAction(fn, button) { if (button) button.disabled = true; try { await fn(); } catch (e) { notify(e.message || '操作失败'); } finally { if (button?.isConnected) button.disabled = false; } }
function showPageCopy(id, onSaved = () => showDetail(id)) {
    const a=accountById(id);
    if (!a) { notify("请先在「选择显示的订阅」启用 Antigravity。"); return; }
    modal('从官方页面摘录',`<p>${a.providerId==='cola'?'复制余额及用量页中的「总积分」及数值；可含会员卡和续订时间。':a.providerId==='cue'?'复制 Cue 个人菜单 → 每周用量中的剩余百分比和重置说明。':a.providerId==='hark'?'复制 Hark 的 Usage and plan 页面中 Daily 和 Monthly 两组百分比及重置时间。':a.providerId==='antigravity'?'复制 View Usage 的 Gemini Models、Claude and GPT models 两组余量，每组保留周和 5 小时。':'复制用量限制面板的周期、已用或剩余百分比。'} 原文只用于解析，保存前可核对。已有自动连接会继续按计划读取。</p><textarea id="pageText" maxlength="24000" aria-label="官方用量区域文字" rows="6"></textarea><p id="parsedPreview" role="status"></p><button class="button secondary" id="parsePage">预览</button> <button class="button" disabled id="savePage">确认记录</button>`);
    const input=el('pageText'),save=el('savePage'); input.oninput=()=>{save.disabled=true;el('parsedPreview').textContent='';};
    el('parsePage').onclick=()=>{try{const f=parseSubscriptionPage(a.providerId,input.value);el('parsedPreview').textContent=[f.plan,f.renewalLabel,...f.pools.map(p=>p.label+'：'+(p.remaining!=null?Math.round(p.remaining)+' 分':formatPercent(p.remainingPercent)+' 剩余'))].filter(Boolean).join(' · ');save.disabled=false;}catch(e){el('parsedPreview').textContent=e.message;save.disabled=true;}};
    save.onclick=()=>runAction(async()=>{const f=parseSubscriptionPage(a.providerId,input.value);await mutate('/api/page-copy',{id,text:input.value},arr=>arr.map(v=>v.id===id?{...v,...f,plan:f.plan||v.plan,observedAt:new Date().toISOString(),source:'pagecopy',connection:{type:'pagecopy',status:'ready'}}:v));onSaved();},save);
}
document.addEventListener('click', e => {
  const target = e.target.closest('button');
  if (e.target === el('modalBackdrop') || target?.hasAttribute('data-close')) { closeModal(); return; }
  if (target?.hasAttribute('data-reading-methods')) { showReadingMethods(); return; }
  if(target?.dataset.plan){
    const key=target.dataset.plan;
    if(!openPlans.delete(key))openPlans.add(key);
    capacityView.draw();return;
  }
  if(target?.dataset.trouble){
    showDetail(target.dataset.trouble);
    document.querySelector('.source-guide')?.scrollIntoView({block:'center'});return;
  }
  if (target?.dataset.detail) { showDetail(target.dataset.detail); return; }
  if(target?.hasAttribute('data-check-access')){nativeAction('check-access');return;}
  if(target?.hasAttribute('data-open-gemini')){nativeAction('gemini-usage');return;}
  if (target?.dataset.pageCopy) { showPageCopy(target.dataset.pageCopy); return; }
  if (target?.dataset.manual) { showManual(target.dataset.manual); return; }
  if (target?.dataset.connect) { showConnect(target.dataset.connect, target.dataset.type); return; }
  if (target?.dataset.rowRefresh) { const id = target.dataset.rowRefresh; runAction(async () => { ui.pending.add(id); render(); try { const a = accountById(id); await mutate(a.connection.type === provider(a.providerId).connector && a.connection.status !== 'disconnected' ? '/api/refresh' : '/api/connect', { id, type: provider(a.providerId).connector }); const result = accountById(id); const partial=result.providerId==='antigravity' && result.connection.status==='ready' && result.pools.some(p=>p.refreshFailed);
    notify(partial?quotaViews(result).map(v=>v.poolName+(v.pools.some(p=>p.refreshFailed)?' 未读到':' 已更新')).join(' · '):result.connection.status === 'ready' ? provider(result.providerId).name + ' 已更新' : result.connection.message || '读取失败'); } finally { ui.pending.delete(id); render(); } }); return; }
  if (target?.dataset.refresh) { const id = target.dataset.refresh; runAction(async () => { await mutate('/api/refresh', { id }); showDetail(id); notify('读取已结束，请查看最新状态。'); }, target); return; }
  if (target?.dataset.disconnect) { const id = target.dataset.disconnect; runAction(async () => { await mutate('/api/disconnect', { id }); showDetail(id); notify('已停止自动读取。'); }, target); return; }
  if (target?.dataset.remove) { const id = target.dataset.remove; modal('移除这张账户卡？', `<p>只删除本机记录，不影响原产品的账户或订阅。</p><div class="form-actions"><button class="button secondary" data-close>取消</button><button class="button danger" data-confirm-remove="${id}">移除记录</button></div>`); return; }
  if (target?.dataset.confirmRemove) { const id = target.dataset.confirmRemove; runAction(async () => { await mutate('/api/remove', { id }, accounts => accounts.filter(a => a.id !== id)); closeModal(); }, target); return; }
  if (target?.dataset.import) {
    const id = target.dataset.import;
    if (ui.demo || !localBackend) { notify('请在本地服务的“我的记录”模式导入。'); return; }
    const input = document.createElement('input'); input.type = 'file'; input.accept = '.json,application/json';
    input.addEventListener('change', () => runAction(async () => { const file = input.files[0]; if (!file) return; if (file.size > 240 * 1024) throw new Error('导入文件需小于 240 KB'); await mutate('/api/import', { id, payload: JSON.parse(await file.text()) }); showDetail(id); notify('已导入快照，保留原采集时间。'); })); input.click(); return;
  }
});
document.addEventListener('change', e => { if (e.target.dataset.windowSelect) document.querySelector(`[data-window-fields="${e.target.dataset.windowSelect}"]`).hidden = e.target.value !== 'known'; });
document.addEventListener('submit', e => {
  if (!['manualForm', 'connectForm', 'addForm'].includes(e.target.id)) return;
  e.preventDefault(); const form = e.target, button = form.querySelector('[type=submit]');
  runAction(async () => {
    if (form.id === 'manualForm') {
      const old = accountById(form.dataset.id), fields = new FormData(form), pools = old.pools.filter(p => bucketOf(p) === 'other').map(p => ({ ...p })), coverage = {};
      for (const w of WINDOWS) {
        const state = fields.get(`state-${w.id}`); coverage[w.id] = state === 'not_applicable' ? 'not_applicable' : 'unknown';
        if (state !== 'known') continue;
        for (const row of form.querySelectorAll(`[data-bucket="${w.id}"]`)) {
          const read = key => row.querySelector(`[data-field="${key}"]`).value;
          if (read('number').trim() === '') throw new Error(`${w.label}的数值尚未填写；不知道时请选择“未知”。`);
          const number = Number(read('number')), measure = read('measure');
          if (!Number.isFinite(number) || number < 0 || (measure !== 'amount' && number > 100)) throw new Error('百分比应在 0–100 之间');
          const existing = old.pools.find(p => p.id === row.dataset.poolId);
          const pool = { id: row.dataset.poolId, bucket: w.id, label: existing?.label || w.label, scope: existing?.scope || '', boundaryKind: 'reset', resetsAt: fromBeijingInput(read('reset')) };
          if (measure === 'amount') { const limit = Number(read('limit')); if (!(limit > 0) || number > limit) throw new Error('总额须大于零，剩余额度不能超过总额'); pool.remaining = number; pool.limit = limit; }
          else pool[measure] = number;
          pools.push(pool);
        }
      }
      const extraText = String(fields.get('extraRemaining') || '').trim();
      if (extraText) {
        const remaining = Number(extraText), limitText = String(fields.get('extraLimit') || '').trim(), limit = limitText ? Number(limitText) : null;
        if (!Number.isFinite(remaining) || remaining < 0 || (limit !== null && (!(limit > 0) || remaining > limit))) throw new Error('请核对积分余额与总额');
        const existing = pools.find(p => bucketOf(p) === 'other' && p.remaining != null), extra = { id: existing?.id || 'manual-extra', bucket: 'other', label: '额外余额', remaining, ...(limit !== null ? { limit } : {}), unit: fields.get('extraUnit'), boundaryKind: 'expiry', resetsAt: fromBeijingInput(fields.get('extraExpiry')) };
        if (existing) pools[pools.indexOf(existing)] = extra; else pools.push(extra);
      }
      const account = cleanAccount({ ...old, alias: fields.get('alias'), plan: fields.get('plan'), pools, coverage, source: 'manual', observedAt: new Date().toISOString(), connection: { type: 'manual', status: 'ready' } });
      await mutate('/api/manual', { account }, accounts => accounts.map(a => a.id === old.id ? account : a)); closeModal(); notify(ui.demo ? '示例已修改，不影响真实记录。' : '额度已保存为手动记录。');
    } else if (form.id === 'connectForm') {
      const id = form.dataset.id, type = form.dataset.type;

      button.textContent = '正在读取…';
      await mutate('/api/connect', { id, type }); showDetail(id);
    } else {
      const fields = new FormData(form), providerId = fields.get('provider'), alias = fields.get('alias').trim();
      if (!alias) throw new Error('请填写项目名称或账户别名');
      const before = new Set(allAccounts().map(a => a.id));
      await mutate('/api/add', { providerId, alias }, accounts => [...accounts, cleanAccount({ id: crypto.randomUUID(), providerId, alias, plan: '', pools: [], source: 'none' })]);
      const added = allAccounts().find(a => !before.has(a.id) && a.providerId === providerId && a.alias === alias);
      if (added) { if (providerId === 'custom') showManual(added.id); else showDetail(added.id); } else closeModal();
    }
  }, button);
});
function closeMore() { el('moreMenu').hidden = true; el('moreButton').setAttribute('aria-expanded','false'); }
el('moreButton').onclick = () => { const open=el('moreMenu').hidden; el('moreMenu').hidden=!open; el('moreButton').setAttribute('aria-expanded',String(open)); if(open) el('moreMenu').querySelector('button:not([hidden])')?.focus(); };
document.addEventListener('click', e => { if(!e.target.closest('#moreButton')) closeMore(); });
document.addEventListener('keydown', e => { if(e.key==='Escape' && !el('moreMenu').hidden){closeMore();el('moreButton').focus();} });
el('compactButton').onclick = () => setCompact(!ui.compact);
el('sortButton').onclick = showSort;
el('subscriptionsButton').onclick = () => modal('选择显示的订阅', '<p>取消勾选会隐藏账户、暂停后台读取，并从墨水屏额度中排除。历史记录保留，可随时重新勾选。</p><form id="subscriptionsForm">'+allAccounts().map(a => '<label class="subscription-option"><input type="checkbox" name="selected" value="'+safe(a.id)+'" '+(a.visible !== false?'checked':'')+'>'+safe(accountName(a))+(a.providerId==='custom'?'':' · '+safe(a.alias))+'</label>').join('')+'<div class="form-actions"><button type="button" class="button secondary" data-close>取消</button><button class="button">保存显示项目</button></div></form>');
document.addEventListener('submit', e => {
  if (e.target.id !== 'subscriptionsForm') return; e.preventDefault();
  const ids=new FormData(e.target).getAll('selected');
  runAction(async()=>{await mutate('/api/visibility',{ids},arr=>arr.map(a=>({...a,visible:ids.includes(a.id)})));closeModal();notify('已保存显示项目');},e.submitter);
});
el('resetSort').onchange = el('capacitySort').onchange = e => { const mode=e.target.value, panel=e.target.id==='capacitySort'?'capacity':'quota';
  runAction(async () => {
    if (ui.demo || !localBackend) {
      ui.capacityRank=panel==='capacity'?mode:null;
      if(!ui.capacityRank)ui.sortMode=mode;
      if(!ui.demo)saveLocal();
      render();
    } else await mutate('/api/sort',{mode,panel});
  },e.target); };
el('topButton').onclick = () => nativeBridge ? nativeAction('pin') : notify('实际置顶由桌面 App 提供；当前为交互预览。');
el('hideButton').onclick = () => { if (nativeBridge) nativeAction('hide'); else { el('app').hidden = true; el('previewTray').hidden = false; } };
el('restoreButton').onclick = () => { el('app').hidden = false; el('previewTray').hidden = true; };
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.sortMove) {
    const list = b.closest('li');
    const target = b.dataset.direction === '-1' ? list.previousElementSibling : list.nextElementSibling;
    if (target) runAction(() => moveAccount(b.dataset.sortMove, target.dataset.sortId), b);
  }
  if (b.hasAttribute('data-default-order')) runAction(async () => { await applyOrder(recommendedOrder(displayAccounts()).map(a => a.id)); showSort(); }, b);
});
document.addEventListener('dragstart', e => { const handle = e.target.closest('[data-drag-id]'); if (!handle) return; ui.dragId = handle.dataset.dragId; e.dataTransfer.setData('text/plain', ui.dragId); e.dataTransfer.effectAllowed = 'move'; });
document.addEventListener('dragover', e => {
  if (!ui.dragId) return;
  const row = e.target.closest('[data-account-row],[data-sort-id]');
  document.querySelectorAll('.drop-target').forEach(n => n.classList.remove('drop-target'));
  if (!row) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move'; row.classList.add('drop-target');
});
document.addEventListener('drop', e => { const row = e.target.closest('[data-account-row],[data-sort-id]'), id = ui.dragId; if (!id || !row) return; e.preventDefault(); ui.dragId = null; document.querySelectorAll('.drop-target').forEach(n => n.classList.remove('drop-target')); runAction(() => moveAccount(id, row.dataset.accountRow || row.dataset.sortId)); });
document.addEventListener('dragend', () => { ui.dragId = null; document.querySelectorAll('.drop-target').forEach(n => n.classList.remove('drop-target')); });
el('refreshLocalButton').onclick = () => runAction(async () => {
  closeMore();
  const r=await mutate('/api/refresh-all',{localOnly:true});
  notify(`本机来源已更新 ${r.updated} 项，失败 ${r.failed} 项。网页来源保留上次读数。`);
},el('refreshLocalButton'));
el('refreshAllButton').onclick = () => runAction(async () => { el('refreshAllButton').textContent='读取中…'; try { const r = await mutate('/api/refresh-all', {}); notify(`已更新 ${r.updated} 项，失败 ${r.failed} 项，跳过 ${r.skipped} 项（手动来源或刚刷新）。`); } finally { el('refreshAllButton').textContent='↻ 全部刷新'; } }, el('refreshAllButton'));
el('helpButton').onclick = showHelp;
el('demoButton').onclick = () => { ui.demo = true; ui.examples = demoAccounts(Date.now(), el('scenarioSelect').value); render(); };
el('exitDemo').onclick = () => { ui.demo = false; render(); };
el('scenarioSelect').onchange = e => { ui.examples = demoAccounts(Date.now(), e.target.value); render(); };
el('addButton').onclick = () => {
  modal('添加订阅项目', `<form id="addForm"><label for="providerSelect">产品</label><select id="providerSelect" name="provider"><option value="custom">自定义项目（如 opendisin）</option>${PROVIDERS.filter(p => p.id !== 'custom' && !p.hidden).map(p => `<option value="${p.id}">${p.name}</option>`).join('')}</select>
    <label id="aliasLabel" for="newAlias">项目名称</label><input id="newAlias" name="alias" maxlength="40" required placeholder="例如 opendisin"><p id="addGuide"></p><div class="form-actions"><button class="button secondary" type="button" data-close>取消</button><button class="button" type="submit">添加并继续</button></div></form>`);
  const update = () => {
    const id = el('providerSelect').value;
    el('aliasLabel').textContent = id === 'custom' ? '项目名称' : '账户别名';
    el('newAlias').placeholder = id === 'custom' ? '例如 opendisin' : '例如 工作账户';
    el('addGuide').textContent = provider(id).connector ? '可自动读取。'+sourceGuide(id)[1]+' 添加后点「连接并读取」。' : '手动记录项目。添加后填写 5 小时、周或月额度及重置时间。后续从产品详情更新。自动查询需要该产品专用的连接器。';
  };
  el('providerSelect').onchange = update; update();
};
const validIcon = name => APP_ICONS.some(i=>i.id===name);
let iconWrites = Promise.resolve(), iconRevision = 0, iconPending = false;
function setDockIcon(icon) {
  ui.icon = icon;
  nativeAction('set-icon',{icon});
}
function iconOption({id,name,bg,fg,dim,tail,border}) {
  const rim=border ? `<rect x="72" y="72" width="880" height="880" rx="186" fill="none" stroke="${border}" stroke-width="16"/>` : '';
  const ticks=Array.from({length:12},(_,i)=>`<path transform="rotate(${-30*i} 512 512)" d="M674 512H${i===11?898:840}" stroke="${i<3?dim:i===11?tail:fg}"/>`).join('');
  return `<label><input type="radio" name="icon" value="${id}" ${ui.icon===id?'checked':''}>
    <svg width="36" height="36" viewBox="0 0 1024 1024" aria-hidden="true">
      <rect x="62" y="62" width="900" height="900" rx="196" fill="${bg}"/>${rim}
      <g stroke-linecap="round" stroke-width="56">${ticks}</g>
    </svg>${name}</label>`;
}
function chooseIcon(event) {
  const icon=event.target.value;
  if(!validIcon(icon))return;
  const revision=++iconRevision;
  setDockIcon(icon);
  if(!localBackend){ saveLocal(); return; }
  // Serialize rapid selections without saving pending theme or density changes.
  iconPending=true;
  iconWrites=iconWrites.then(()=>api('/api/appearance',{icon})).then(()=>{
    if(revision===iconRevision){ iconPending=false; iconRevision++; }
  }).catch(async error=>{
    if(revision!==iconRevision)return;
    iconPending=false; iconRevision++;
    await refreshView();
    const radio=el('appearanceForm')?.elements.icon;
    if(radio)radio.value=ui.icon;
    notify('图标未保存 · '+error.message);
  });
}
el('appearanceButton').onclick = () => {
  const options = THEMES.map(t=>`<label class="theme-choice" data-sample="${t.id}"><input type="radio" name="theme" value="${t.id}" ${t.id===ui.theme?'checked':''}><span class="theme-sample">Aa <b>72</b></span><strong>${t.name}</strong><small>${t.description}</small></label>`).join('');
  modal('显示样式', `<form id="appearanceForm"><fieldset class="theme-field"><legend>颜色与字体</legend><div class="theme-grid">${options}</div></fieldset><fieldset class="theme-field"><legend>信息密度</legend><div class="density-choices">${[['large','标准大字'],['compact','紧凑矩阵']].map(([v,n])=>`<label><input type="radio" name="style" value="${v}" ${ui.appearance===v?'checked':''}>${n}</label>`).join('')}</div></fieldset><div class="form-actions"><button type="button" class="button secondary" data-close>取消</button><button class="button">应用样式</button></div></form>`);
  const field=el('iconField').content.cloneNode(true);
  field.querySelector('.icon-grid').innerHTML=APP_ICONS.map(iconOption).join('');
  field.querySelector('.icon-field').onchange=chooseIcon;
  el('appearanceForm').querySelector('.form-actions').before(field);
};
async function showMobileAccess(notice = '', actionUrl = '') {
  if (!localBackend || ui.demo) {
    modal('手机访问', '<p>请在 Quota Desk 桌面版的「我的账户」模式中管理手机访问。</p><div class="form-actions"><button type="button" class="button" data-close>关闭</button></div>');
    return;
  }
  modal('手机访问', '<p role="status">正在检查本机监听与 Tailscale 状态…</p>');
  let s;
  try { s = await api('/api/mobile/status'); }
  catch (error) {
    modal('手机访问', `<p role="alert">${safe(error.message || '无法读取手机访问状态')}</p><div class="form-actions"><button type="button" class="button" data-close>关闭</button></div>`);
    return;
  }
  const stateLabels = {
    disabled: '未开启（默认关闭）',
    ready: '已开启 · 私有 HTTPS 就绪',
    port_conflict: '本地端口冲突',
    tailscale_offline: 'Tailscale 未连接',
    route_missing: 'Tailscale Serve 路由未激活'
  };
  const ts = s.tailscale || {};
  const statusLine = stateLabels[s.state] || s.state;
  const qrBlock = s.url && s.qrSvg
    ? `<div class="mobile-qr-box"><div class="mobile-qr">${s.qrSvg}</div><div class="mobile-link-row"><code>${safe(s.url)}</code><button type="button" class="button secondary" id="mobileCopyLink">复制链接</button></div><p>手机需安装并登录同一账号的 Tailscale。Safari / Chrome 打开后可「添加到主屏幕」以 Q 图标启动。</p></div>`
    : '';
  const conflictAction = s.state === 'port_conflict'
    ? '<button type="button" class="button secondary" id="mobileResetPort">更换空闲端口</button>'
    : '';
  const toggleBtn = s.enabled
    ? '<button type="button" class="button danger" id="mobileDisableBtn">关闭手机访问</button>'
    : `<button type="button" class="button" id="mobileEnableBtn" ${!ts.running || !ts.magicDnsEnabled || !ts.selfLogin ? 'disabled' : ''}>开启手机访问</button>`;
  const adminLink = actionUrl
    ? `<p><a href="${safe(actionUrl)}" target="_blank" rel="noopener noreferrer">前往 Tailscale 管理台开启 HTTPS 证书 ↗</a></p>`
    : '';
  modal('手机访问', `
    <div class="chips">
      <span class="chip${s.state === 'ready' ? '' : ' warn'}">${safe(statusLine)}</span>
      <span class="chip">本机回环 ${s.localPort ? `127.0.0.1:${s.localPort}` : '启用时分配'}</span>
      ${s.allowedLogin ? `<span class="chip">仅限 ${safe(s.allowedLogin)}</span>` : ''}
    </div>
    ${notice ? `<p role="status">${safe(notice)}</p>` : ''}
    ${s.error ? `<p role="alert">${safe(s.error)}</p>` : ''}
    ${adminLink}
    ${qrBlock}
    <dl class="source-guide">
      <dt>私网状态</dt><dd>${safe(ts.message || '未知')}${ts.mobilePeers ? `（当前在线手机节点 ${ts.mobilePeers.online}/${ts.mobilePeers.total}）` : ''}</dd>
      <dt>安全边界</dt><dd>仅监听 127.0.0.1 独立只读端口，通过 Tailscale Serve 发布私有 HTTPS，不开启 Funnel 或公网暴露，不转发桌面 API 或令牌。</dd>
      <dt>离线说明</dt><dd>${safe(s.offlineWarning || '')}</dd>
    </dl>
    <div class="detail-actions">
      ${toggleBtn}
      ${conflictAction}
      <button type="button" class="button secondary" id="mobileRefreshStatus">刷新状态</button>
      <button type="button" class="button secondary" data-close>关闭</button>
    </div>
  `);
  const copyBtn = el('mobileCopyLink');
  if (copyBtn && s.url) {
    copyBtn.onclick = async () => {
      try { await navigator.clipboard.writeText(s.url); notify('已复制手机访问链接'); }
      catch { notify('请手动复制上方链接'); }
    };
  }
  const enableBtn = el('mobileEnableBtn');
  if (enableBtn) {
    enableBtn.onclick = () => runAction(async () => {
      enableBtn.textContent = '正在开启…';
      const res = await fetch('/api/mobile/enable', {
        method: 'POST',
        headers: { 'X-Quota-Token': authToken, 'Content-Type': 'application/json' },
        body: '{}'
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        await showMobileAccess('手机访问已开启，仅限当前 Tailscale 账号只读访问。');
      } else {
        await showMobileAccess(body.error || '启用手机访问失败', body.actionUrl || '');
      }
    }, enableBtn);
  }
  const disableBtn = el('mobileDisableBtn');
  if (disableBtn) {
    disableBtn.onclick = () => runAction(async () => {
      disableBtn.textContent = '正在关闭…';
      const result = await api('/api/mobile/disable', {});
      await showMobileAccess(result.notice || '已关闭手机访问。');
    }, disableBtn);
  }
  const resetBtn = el('mobileResetPort');
  if (resetBtn) {
    resetBtn.onclick = () => runAction(async () => {
      await api('/api/mobile/reset-port', {});
      await showMobileAccess('已分配新的本地空闲端口，可重新点击开启。');
    }, resetBtn);
  }
  const refreshBtn = el('mobileRefreshStatus');
  if (refreshBtn) refreshBtn.onclick = () => void showMobileAccess();
}
el('mobileAccessButton').onclick = () => void showMobileAccess();
document.addEventListener('submit', e => {
  const form = e.target;
  if (!['appearanceForm','baseForm'].includes(form.id)) return;
  e.preventDefault();
  runAction(async () => {
    if (form.id === 'baseForm') {
      const total = Number(form.elements.total.value), id = form.dataset.id;
      if (!Number.isSafeInteger(total) || total <= 0) throw new Error('月度基准须为正整数');
      await mutate('/api/monthly-base',{id,total},accounts=>accounts.map(a=>a.id===id?{...a,monthlyBase:total}:a));
      showDetail(id);
    } else {
      const fields = new FormData(form), value = fields.get('style'), theme = fields.get('theme');
      await iconWrites;
      if (localBackend && !ui.demo) await mutate('/api/appearance',{value,theme,icon:ui.icon});
      else { ui.theme = theme; ui.appearance = value; saveLocal(); render(); }
      setDockIcon(ui.icon);
      closeModal();
    }
  }, e.submitter);
});
el('exportButton').onclick = () => { const data = { version: 1, example: ui.demo, exportedAt: new Date().toISOString(), accounts: displayAccounts().map(cleanAccount) }; if (nativeBridge) { nativeAction('export', { json: JSON.stringify(data, null, 2) }); return; } const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = ui.demo ? 'quota-example.json' : 'quota-records.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
document.addEventListener('keydown', e => {
  if (el('modalBackdrop').hidden) return;
  if (e.key === 'Escape') closeModal();
  if (e.key === 'Tab') { const nodes = [...el('modal').querySelectorAll('button,input,select,a[href]')].filter(n => !n.disabled && n.offsetParent !== null), first = nodes[0], last = nodes.at(-1); if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } }
});
async function refreshView() {
  const revision=iconRevision;
  try { const result = await api('/api/snapshot');
    if(!iconPending && revision===iconRevision && validIcon(result.icon) && (ui.icon!==result.icon || !revision)) {
      setDockIcon(result.icon);
      iconRevision++;
    }
    ui.accounts = result.accounts; ui.theme = result.theme || 'system'; ui.appearance = result.appearance || 'large'; ui.sortMode = result.sortMode || 'manual'; ui.capacityRank = result.capacityRank || null; ui.refreshing = new Set(result.refreshing || []); el('backendError').hidden = true; render(); }
  catch { el('backendError').hidden = false; el('backendError').textContent = '本地服务暂时不可用。当前为上次记录，请恢复服务后刷新页面。'; ui.accounts = ui.accounts.map(a => ({ ...a, connection: { ...a.connection, status: 'disconnected' } })); render(); }
}
let quote0State;
function quote0Preview() {
  const form = el('quote0Form'); if (!form) return;
  const ids = [...form.querySelectorAll('[data-quote-account]')].map(node => node.value).filter(Boolean);
  const rowCount = Number(form.elements.rowCount.value);
  const summary = quote0Summary(ui.accounts, ids, Date.now(), rowCount);
  const nodeFrom = element => {
    const node = document.createElement(element.type);
    const unitless = new Set(['fontWeight', 'flexShrink', 'flexGrow', 'opacity', 'order', 'lineHeight']);
    for (const [key, value] of Object.entries(element.props.style || {})) node.style[key] = typeof value === 'number' && !unitless.has(key) ? `${value}px` : value;
    const children = element.props.children;
    if (typeof children === 'string') node.textContent = children;
    else for (const child of Array.isArray(children) ? children : [children]) if (child) node.appendChild(nodeFrom(child));
    return node;
  };
  const container = el('quote0Preview'); container.replaceChildren(nodeFrom(quote0Canvas(summary, { rowCount }).windowData.default[0]));
}
function quote0AccountFields(ids) {
  const count = Number(el('quote0Form').elements.rowCount.value);
  const accounts = quote0Options(ui.accounts);
  el('quote0AccountsLabel').textContent = `显示额度池（最多 ${count} 个，按下面的顺序）`;
  el('quote0Accounts').innerHTML = Array.from({ length: count }, (_, i) => `<div><label for="quote0Account${i}">第 ${i + 1} 行</label><select id="quote0Account${i}" data-quote-account><option value="">不显示</option>${accounts.map(a => `<option value="${safe(a.id)}" ${ids[i] === a.id ? 'selected' : ''}>${safe(quote0Name(a))}${a.providerId !== 'custom' && a.alias !== '主账户' ? ' · ' + safe(a.alias) : ''}</option>`).join('')}</select></div>`).join('');
}
function quote0FormData() {
  const form = el('quote0Form');
  return { deviceId: form.elements.deviceId.value, apiKey: form.elements.apiKey.value, taskKey: form.elements.taskKey.value,
    accountIds: [...form.querySelectorAll('[data-quote-account]')].map(node => node.value).filter(Boolean), rowCount: Number(form.elements.rowCount.value), autoSync: form.elements.autoSync.checked };
}
async function saveQuote0Form() {
  const input = quote0FormData();
  quote0State = await api('/api/quote0/config', input);
  const form = el('quote0Form'); if (!form) return;
  form.elements.apiKey.value = ''; form.elements.apiKey.placeholder = quote0State.keyConfigured ? '已保存在本机；留空保留现有密钥' : 'dot_app_…';
  form.elements.apiKey.required = !quote0State.keyConfigured;
  form.elements.deviceId.value = quote0State.deviceId;
  el('quote0Status').textContent = quote0State.lastMessage;
}
async function showQuote0() {
  const content = el('quote0Content');
  if (!localBackend) {
    content.innerHTML = '<p class="muted-note">请在 Quota Desk 桌面版配置和同步墨水屏。</p>';
    return;
  }
  if (ui.demo) {
    content.innerHTML = '<p class="muted-note">示例模式。<button type="button" class="text-button" id="quote0ExitDemo">回到我的账户</button></p>';
    el('quote0ExitDemo').onclick = () => { el('exitDemo').click(); void showQuote0(); };
    return;
  }
  content.innerHTML = '<p class="muted-note" role="status">正在读取墨水屏设置…</p>';
  try { quote0State = await api('/api/quote0'); }
  catch (error) {
    content.innerHTML = '<p class="muted-note" role="alert">'+safe(error.message)+'</p><button type="button" class="button secondary" id="quote0Retry">重试</button>';
    el('quote0Retry').onclick = showQuote0;
    return;
  }
  const state = quote0State, accounts = quote0Options(ui.accounts);
  const defaults = state.accountIds.filter(id => accounts.some(a => a.id === id));
  content.innerHTML = `<form id="quote0Form" autocomplete="off">
    <div class="quote0-settings"><h2>设备与布局</h2>
      <label for="quote0Device">设备序列号</label><input id="quote0Device" name="deviceId" value="${safe(state.deviceId)}" placeholder="从 Dot App 复制，支持 MAC 地址格式" maxlength="80" required>
      <label for="quote0Key">API Key</label><input id="quote0Key" name="apiKey" type="password" autocomplete="new-password" spellcheck="false" placeholder="${state.keyConfigured ? '已保存在本机；留空保留现有密钥' : 'dot_app_…'}" maxlength="520" ${state.keyConfigured ? '' : 'required'}>
      <label for="quote0Task">Canvas 内容</label><select id="quote0Task" name="taskKey"><option value="">检查连接后自动识别</option>${state.taskKey ? `<option value="${safe(state.taskKey)}" selected>已选择的 Quota Desk 内容</option>` : ''}</select>
      <label for="quote0Layout">屏幕布局</label><select id="quote0Layout" name="rowCount"><option value="5" ${state.rowCount === 5 ? 'selected' : ''}>5 行大字 · 推荐</option><option value="7" ${state.rowCount === 7 ? 'selected' : ''}>7 行紧凑</option><option value="8" ${state.rowCount === 8 ? 'selected' : ''}>8 行紧凑</option></select>
      <label id="quote0AccountsLabel"></label><div class="field-grid" id="quote0Accounts"></div>
      <label class="quote0-toggle"><input type="checkbox" name="autoSync" ${state.autoSync ? 'checked' : ''}> 自动同步：应用运行时，摘要变化后发送</label>
    </div><div class="quote0-output"><h2>预览与同步</h2>
      <div class="quote0-preview" id="quote0Preview" aria-label="墨水屏本地排版预览"></div>
      <div id="quote0Status" class="quote0-status" role="status">${safe(state.lastMessage || '先保存设置，再检查连接和发送测试卡')}</div>
      <div class="detail-actions"><button type="submit" class="button secondary">保存设置</button><button type="button" class="button secondary" data-quote-action="check">检查连接</button><button type="button" class="button secondary" data-quote-action="test">发送测试卡</button><button type="button" class="button" data-quote-action="send">发送额度</button></div>
      ${state.keyConfigured ? '<div class="detail-actions"><button type="button" class="text-button" data-quote-action="forget">删除保存的密钥并停止同步</button></div>' : ''}
      <details class="usage-notes">
        <summary>设备设置说明</summary>
        <p>在 Dot App 的设备循环列表添加 Canvas API，设备接电联网后可发送测试卡。</p>
        <p>* 旧值，! 到点待刷新，? 未知，空白表示不适用。多池明细请在 Mac 查看。</p>
        <p>自动同步在应用运行且 Mac 未休眠时工作。API Key 保存在本机，所选额度摘要发送至 Dot 云服务。</p>
      </details>
    </div></form>`;
  quote0AccountFields(defaults); quote0Preview();
}
function showDeskView(view) {
  for (const name of ['quota','usage','capacity','quote0']) {
    el(name+'View').hidden = name !== view;
    el(name+'Tab').setAttribute('aria-pressed', name === view);
  }
  if(view==='capacity')capacityView.open();else capacityView.close();
  document.body.dataset.deskView = view;
  document.querySelector('.ledger-actions').hidden=false;
  document.querySelector('.page-footer').hidden = view !== 'quota';
  closeMore();
}
el('quotaTab').onclick = () => showDeskView('quota');
el('capacityTab').onclick = () => showDeskView('capacity');
el('quote0Tab').onclick = () => {
  const entering = el('quote0View').hidden;
  showDeskView('quote0');
  if (entering && (ui.demo || !el('quote0Form'))) void showQuote0();
  else quote0Preview();
};
document.addEventListener('change', e => {
  if (e.target.id === 'quote0Layout') {
    const ids = [...el('quote0Form').querySelectorAll('[data-quote-account]')].map(node => node.value).filter(Boolean);
    quote0AccountFields(quote0FillAccounts(ui.accounts, ids, Number(e.target.value)));
    quote0Preview();
  } else if (e.target.hasAttribute('data-quote-account')) quote0Preview();
});
document.addEventListener('submit', e => {
  if (e.target.id !== 'quote0Form') return;
  e.preventDefault();
  const form = e.target;
  runAction(async () => { try { await saveQuote0Form(); } catch (error) { if (el('quote0Status')) el('quote0Status').textContent = error.message; throw error; } }, form.querySelector('[type=submit]'));
});
document.addEventListener('click', e => {
  const button = e.target.closest('[data-quote-action]'); if (!button) return;
  const form = el('quote0Form'); if (!form || (button.dataset.quoteAction !== 'forget' && !form.reportValidity())) return;
  const buttons = [...form.querySelectorAll('button')];
  runAction(async () => {
    buttons.forEach(node => { node.disabled = true; });
    try {
      const action = button.dataset.quoteAction;
      if (action === 'forget') { await api('/api/quote0/forget', {}); await showQuote0(); return; }
      await saveQuote0Form();
      el('quote0Status').textContent = action === 'check' ? '检查设备内容…' : '正在发送…';
      const result = await api(action === 'check' ? '/api/quote0/check' : '/api/quote0/send', action === 'check' ? {} : { test: action === 'test' });
      if (!el('quote0Form')) return;
      quote0State = result;
      if (result.tasks) {
        el('quote0Task').innerHTML = '<option value="">自动识别单个 Canvas 内容</option>' + result.tasks.map((task, i) => `<option value="${safe(task.key)}" ${result.taskKey === task.key ? 'selected' : ''}>${safe(task.name)} · ${i + 1}</option>`).join('');
      }
      el('quote0Status').textContent = result.lastMessage;
    } catch (error) { if (el('quote0Status')) el('quote0Status').textContent = error.message; throw error; }
    finally { buttons.forEach(node => { if (node.isConnected) node.disabled = false; }); }
  });
});
if (localBackend) { pollTimer = setInterval(() => { if (!document.hidden) refreshView(); }, 5000); }
else { try { const saved = JSON.parse(localStorage.getItem(storageKey)); ui.sortMode=saved?.sortMode||'manual'; ui.capacityRank=saved?.capacityRank||null; if(validIcon(saved?.icon))ui.icon=saved.icon; ui.theme = saved?.theme || 'system'; ui.appearance = saved?.appearance || 'large'; const accounts = Array.isArray(saved) ? saved : saved?.accounts; if (Array.isArray(accounts) && accounts.length <= 40) ui.accounts = saved.orderCustomized ? accounts.map(cleanAccount) : recommendedOrder(accounts.map(cleanAccount)); } catch {} el('designLink').href = './mvp-design.md'; }
setInterval(() => { if (!document.hidden) render(); }, 60_000);
render();

setupUsageView({
  el, safe, api, localBackend, showDeskView,
  recordAntigravity: onSaved => {
    const account = displayAccounts().find(a => a.providerId === 'antigravity');
    showPageCopy(account?.id, () => { closeModal(); onSaved(); });
  }
});
window.quotaOpenAllUsage = () => {
  if (!el('modalBackdrop').hidden) closeModal();
  if (ui.compact) setCompact(false);
  if(el('usageFilterDialog').open)el('usageFilterDialog').close();
  showDeskView('quota');
};
el('gradeKey').onclick=()=>modal('套餐额度口径', '<p>每行一个额度池。5 小时、日、周、月列显示该周期满额估算，点击池名查看区间和样本。折合月额度优先取月额度，否则按周额度乘 4.348。短期额度不叠加。</p><p>上期利用率取同账号、同套餐、同额度池上个已结束周期的最后观测。优先看月，其次看周。仅采用重置前 24 小时内的读数或已用满的记录，可能漏掉最后几小时的用量。— 表示缺少可靠读数。判断是否保留订阅时，请一并查看同一套餐的其他池。</p><p>折合月、API 月值、每美元 API 值均显示上下界均值 ± 半幅，按均值排序。API 月值按代表模型标准短上下文文本价折算满池月额度。每美元 API 值为该池 API 月值除以整份订阅的月费，免费、试用或缺月费不计算。只反映额度波动，不含价格或用量结构的不确定性。未拆分的缓存按读取价，工具和存储另计。展开查看模型和假设。</p><p>A 至少两段不重叠、累计扣额达 15 点且能拆缓存。B 含低样本、旧值、未拆缓存、账单或模拟。C 仅计可见文本。* 为旧值。</p><p>区间按扣额上下 1 个百分点及样本间差异计算。模拟、文本或无百分比时至少上下浮动 20%，仅作敏感性分析。</p>');
window.addEventListener('focus',()=>{if(localBackend&&!ui.demo)api('/api/focus',{}).catch(()=>{});});
nativeAction('dashboard-ready');
if(localBackend) refreshView(); else setDockIcon(ui.icon);
