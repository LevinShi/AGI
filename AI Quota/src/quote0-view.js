import { projectAccount, beijingTime } from './domain.js';
import { poolTitles, providerVisible, quotaViews } from './catalog.js';

export const QUOTE0_DEFAULT_ACCOUNTS = ['chatgpt', 'cursor:grok', 'geminipro', 'minimax', 'zcode'];
export function quote0RowCount(value) { return [7,8].includes(value) ? value : 5; }
export function quote0FillAccounts(accounts, ids, rowCount = 5) {
  const available = quote0Options(accounts);
  const order = [...ids, ...QUOTE0_DEFAULT_ACCOUNTS, ...available.map(a => a.id)];
  return [...new Set(order)].filter(id => available.some(a => a.id === id)).slice(0, quote0RowCount(rowCount));
}
// Keep the subscription id for single rows. Split Grokbuild by stable pool keys.
export function quote0Options(accounts) {
  return accounts.filter(a=>a.visible!==false && providerVisible(a.providerId)).flatMap(account=>{
    const views=quotaViews(account);
    if(account.providerId==='cursor') return views.map(v=>({...v,id:account.id+':'+v.displayKey}));
    const primary=account.providerId==='antigravity'?views.find(v=>v.displayKey==='gemini')
      :account.providerId==='chatgpt'?views.find(v=>v.poolName==='Codex')
      :views.find(v=>!v.displayKey);
    return [primary || views[0]];
  });
}
export function quote0Name(view) {
  return poolTitles(view)[0];
}
const bucketNames = { day: '日', h5: '5h', week: '周', month: '月' };
export function quote0Summary(accounts, accountIds = QUOTE0_DEFAULT_ACCOUNTS, now = Date.now(), rowCount = 5) {
  const options=quote0Options(accounts);
  const selected = accountIds.map(id => options.find(a => a.id === id)).filter(Boolean).slice(0, quote0RowCount(rowCount));
  const timestamps = [], resetCandidates = [];
  let awaiting = false;
  const rows = selected.map(account => {
    const a = projectAccount(account, now);
    const name = quote0Name(a);
    function value(pool, bucket) {
      if (!pool) return { text: '?', low: false };
      const timestamp = pool.observedAt ?? a.observedAt;
      if (timestamp && Number.isFinite(Date.parse(timestamp))) timestamps.push(Date.parse(timestamp));
      if (pool.freshness === 'awaiting_refresh') awaiting = true;
      if (pool.percent === null) return { text: '?', low: false };
      const percent = pool.percent > 0 && pool.percent < 1 ? '<1' : pool.percent < 100 && pool.percent > 99 ? '>99' : String(Math.round(pool.percent));
      const suffix = pool.freshness === 'awaiting_refresh' ? '!' : pool.freshness !== 'current' ? '*' : '';
      if (pool.resetsAt && Date.parse(pool.resetsAt) > now && pool.boundaryKind !== 'expiry') resetCandidates.push({ name, bucket, pool });
      return { text: `${percent}%${suffix}`, low: pool.low };
    }
    const cells = ['h5', 'week', 'month'].map(bucket => {
      const cell = a.cells[bucket];
      if (bucket === 'h5' && a.providerId === 'hark') {
        const day = a.extraPools.find(p=>p.id==='hark-day');
        if(day) {
          const daily=value(day,'day');
          return {...daily,text:'日'+daily.text};
        }
      }
      if (cell.state === 'not_applicable') return { text: '—', low: false };
      if (cell.pools.length > 1) return { text: '多池', low: false };
      return value(cell.pools[0],bucket);
    });
    return { name, cells };
  });
  const earliest = resetCandidates.sort((a, b) => Date.parse(a.pool.resetsAt) - Date.parse(b.pool.resetsAt))[0];
  const reset = awaiting ? '到点待刷新 · 请在 Mac 更新额度' : earliest ? `${earliest.pool.freshness !== 'current' ? '旧记录' : '恢复'} ${earliest.name} ${bucketNames[earliest.bucket]} ${beijingTime(earliest.pool.resetsAt)}` : '恢复时间未提供';
  const dataTime = timestamps.length ? `数据 ${beijingTime(new Date(Math.min(...timestamps)).toISOString())} 新加坡` : '数据尚未读取';
  return { rows, reset, dataTime, legend: '*旧值 !待刷新 ?未知 —无' };
}

// One template shared by the local preview and the official Canvas API payload.
export function quote0Canvas(summary, { test = false, rowCount = 5 } = {}) {
  const count = quote0RowCount(rowCount), large = count === 5;
  const rowHeight = large ? 18 : 14, fontSize = large ? 15 : 12;
  const span = (value, style = {}) => ({ type: 'span', props: { style: { whiteSpace: 'nowrap', overflow: 'hidden', ...style }, children: value } });
  const line = (children, style = {}) => ({ type: 'div', props: { style: { display: 'flex', flexDirection: 'row', flexShrink: 0, alignItems: 'center', ...style }, children } });
  const column = (text,width,style={}) => span(text,{width,flexShrink:0,...style});
  const number = (cell,width=48) => column(cell.text==='—'?'':cell.text,width,{textAlign:'right',
    ...(cell.text.length>=5 ? {fontSize:12} : {}),
    ...(cell.low ? {backgroundColor:'#000',color:'#fff',fontWeight:700} : {})});
  function tableRow(name,cells,header=false) {
    return line([
      column(name,140,name.length>15?{fontSize:large?13:12}:{}),
      ...cells.map(cell=>number(cell))
    ],{...(header?{borderBottom:'1px solid #000',fontWeight:700}:{}),height:header?(large?16:14):rowHeight,fontSize:header?(large?13:11):fontSize});
  }
  const children = [
    tableRow(test?'测试卡':'剩余额度', [summary.rows.some(r=>r.cells[0]?.text.startsWith('日'))?'5h/日':'5小时', '周', '月'].map(text => ({ text })), true),
    ...summary.rows.slice(0, count).map(row => tableRow(row.name, row.cells)),
    line([span(summary.dataTime||'数据尚未读取',{fontSize:10})],{height:13,borderTop:'1px solid #000'})
  ];
  return { windowData: { default: [{ type: 'div', props: { tw: 'text-12-chillduansans', style: { display: 'flex', flexDirection: 'column', width: 284, height: 140, lineHeight: large ? '18px' : '14px', backgroundColor: '#fff', color: '#000', overflow: 'hidden' }, children } }] }, layoutFull: { style: { padding: 6, backgroundColor: '#fff' } }, border: 0 };
}
export function quote0TestSummary() {
  return { rows: [{ name: '连接成功', cells: [{ text: '5h' }, { text: '周' }, { text: '月' }] }, { name: '测试数据', cells: [{ text: '12%', low: true }, { text: '68%' }, { text: '—' }] }, { name: '旧值标记', cells: [{ text: '55%*' }, { text: '40%!' }, { text: '?' }] }], reset: '测试卡 · 这些数值不代表真实额度', dataTime: 'Quota Desk → Dot → Quote/0', legend: '*旧值 !待刷新 ?未知 —无' };
}
