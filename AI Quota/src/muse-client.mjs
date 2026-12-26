import { AdapterError, baseSnapshot } from './adapters.mjs';
import {MUSE_HISTORY,museSampleNote,museObservation} from './muse-history.mjs';
import { runQuotaBrowser } from './tabbit-quota.mjs';

// Read the same Settings → General → Usage panel the member can inspect.
export function parseMusePanel(lines) {
  const rows = lines.map(v => v.trim()).filter(Boolean);
  const usage = rows.findIndex(v => /^(usage|用量|使用情况|使用情況)$/i.test(v));
  if (usage < 0) return {status:502};
  const heading = rows.findIndex((v,i) => i > usage && /^(weekly limit|monthly limit|每周限|每週限|每月限)/i.test(v));
  if (heading < 0) return {status:502};
  const used = value => {
    const match = /^(\d+(?:\.\d+)?)\s*%\s*used\b|^(?:已用|已使用)\s*(\d+(?:\.\d+)?)\s*%/i.exec(value || '');
    return match ? Number(match[1] ?? match[2]) : null;
  };
  const percentUsed = used(rows[heading+1]);
  if (percentUsed === null || percentUsed > 100) return {status:502};
  const cadence = rows[heading];
  const resetLabel = cadence.match(/\bresets? on\s+([a-z]{3,9}\s+\d{1,2}(?:,\s*\d{4})?)$/i)?.[1] || '';
  const extra = rows.findIndex((v,i) => i > heading && /^(additional tokens|额外 tokens|額外 tokens)$/i.test(v));
  const extraUsed = extra >= 0 ? rows.slice(extra+1,extra+4).map(used).find(v => v !== null) : null;
  return {status:200,observedAt:new Date().toISOString(),plan:heading > usage+1 ? rows[heading-1].slice(0,60) : '',
    usage:{percentUsed,state:'METERED'},cadence,resetLabel,extraUsed};
}
export const MUSE_QUERY = `
// Official read-only subscription action. If Muse rotates its deployment, use the visible panel.
try {
  const snapshot = await (async () => {
const response = await page.fetch("https://muse.ai/", {
  method: "POST", as: "text",
  headers: {"Next-Action":"40e0249eeae158685b6a8d0c3b203f53dd4f2c7d63", "Content-Type":"text/plain;charset=UTF-8", "Accept":"text/x-component"},
  body: JSON.stringify([{includeAgreement:false}])
});
if (!response.ok) return {status:response.status};
const records=(response.text||"").split("\\n").flatMap(line=>{try{return [JSON.parse(line.slice(line.indexOf(":")+1))];}catch{return [];}});
const record=records.find(x=>x?.subscription), s=record?.subscription;
if (!record?.success || !s) return {status:502};
return {status:200, observedAt:new Date().toISOString(),
  plan: typeof s.tier?.name === "string" ? s.tier.name.slice(0,60) : "",
  usage:s.usage?{percentUsed:s.usage.percentUsed,resetsAt:s.usage.resetsAt,state:s.usage.state}:null,
  cadence:typeof s.statusSubtitle === "string" ? s.statusSubtitle.slice(0,100) : "",
  topupBalance:s.topupBalance,topupTotal:s.topupTotal};
})();
  if (snapshot.status === 200 && snapshot.usage?.state === "METERED" &&
      Number.isFinite(snapshot.usage.percentUsed) && Number.isFinite(snapshot.usage.resetsAt) &&
      snapshot.usage.resetsAt > 0 && /weekly|monthly|每周|每週|每月/i.test(snapshot.cadence)) return snapshot;
  if (snapshot.status === 429) return snapshot;
} catch {}
const parse = ${parseMusePanel.toString()};
const login = page.getByRole("button",{name:/^(log in|sign in|登录|登入)$/i}).first();
const settings = page.getByRole("button",{name:/^(settings|设置|設定)$/i}).first();
try {
  await Promise.any([login,settings].map(el => el.waitFor({state:"visible",timeout:15000})));
  if (!(await settings.isVisible()) && await login.isVisible()) return {status:401};
  await settings.click({timeout:5000});
  await page.getByRole("menuitem",{name:/settings|设置|設定/i}).first().click({timeout:5000});
  const dialog = page.getByRole("dialog").last();
  const usage = dialog.getByText(/^(usage|用量|使用情况|使用情況)$/i).first();
  const period = dialog.getByText(/^(weekly limit|monthly limit|每周限|每週限|每月限)/i).first();
  await usage.waitFor({state:"visible",timeout:10000});
  if (!(await period.isVisible())) await usage.click();
  await period.waitFor({state:"visible",timeout:10000});
  return parse((await dialog.innerText()).split("\\n"));
} catch { return {status:503}; }
`;
export function decodeMuse(account, data) {
  if ([401, 403].includes(data?.status)) throw new AdapterError('请在 Tabbit 中登录 Muse 后重新刷新', 'auth');
  if (data?.status === 503) throw new AdapterError('请在 Tabbit 打开 Muse → Settings → General，确认 Usage 已加载，再刷新。', 'unavailable');
  if (data?.status === 429) throw new AdapterError('Muse 暂时限制查询频率，请稍后再试', 'rate_limit');
  const usage = data?.usage, used = usage?.percentUsed;
  if (data?.status !== 200 || usage?.state !== 'METERED' || typeof used !== 'number' || !Number.isFinite(used) || used < 0 || !Number.isFinite(Date.parse(data.observedAt))) {
    throw new AdapterError('Muse 未返回有效额度，请核对官网登录；若官网正常，可能是接口已更新', 'schema');
  }
  const bucket = /\bweekly\b|每周|周限额|週限額/i.test(data.cadence) ? 'week' : /\bmonthly\b|每月|月限额|月限額/i.test(data.cadence) ? 'month' : 'other';
  const resetsAt = typeof usage.resetsAt === 'number' && Number.isFinite(usage.resetsAt) && usage.resetsAt > 0
    ? new Date(usage.resetsAt * 1000).toISOString() : null;
  const pools = [{id:'subscription',bucket,label:'订阅额度',usedPercent:used,resetsAt,boundaryKind:'reset'}];
  if (typeof data.topupTotal === 'number' && data.topupTotal > 0 && typeof data.topupBalance === 'number' && data.topupBalance >= 0 && data.topupBalance <= data.topupTotal) {
    // Muse's internal top-up units are not tokens. Only their ratio is portable.
    pools.push({id:'extra-tokens',bucket:'other',label:'额外 tokens',remainingPercent:100*data.topupBalance/data.topupTotal,resetsAt:null,boundaryKind:'expiry'});
  }
  if (typeof data.extraUsed === 'number' && data.extraUsed >= 0 && data.extraUsed <= 100) {
    pools.push({id:'extra-tokens',bucket:'other',label:'额外 tokens',usedPercent:data.extraUsed,boundaryKind:'unknown'});
  }
  if (data.resetLabel) pools[0].resetLabel = data.resetLabel;
  const result = baseSnapshot(account, 'muse', pools, Date.parse(data.observedAt));
  if (bucket !== 'other') result.coverage = { h5: 'not_applicable', week: bucket === 'week' ? 'unknown' : 'not_applicable', month: bucket === 'month' ? 'unknown' : 'not_applicable' };
  result.plan = typeof data.plan === 'string' ? data.plan.slice(0,60) : account.plan;
  result.connection.message = '通过 Tabbit 的 Muse 登录读取。额外 tokens 单独展示，不并入周期额度。';
  return result;
}

export async function fetchMuse(account) {
  const joined=await runQuotaBrowser('muse',`
    const quota=await (async()=>{ ${MUSE_QUERY} })();
    if(quota?.status!==200)return {quota};
    let sample;
    try{sample=await (async()=>{ ${MUSE_HISTORY} })();}catch{}
    return {quota,sample};`);
  const record=decodeMuse(account,joined.quota);
  record.webTextIssue=museSampleNote(joined.sample);
  const weekly=record.pools[0];
  // The date-only reset provides no hour. Use only messages after the
  // latest plausible start of this week, in the same scratch tab as quota.
  const sample=joined.sample;
  if(sample && !sample.issue && weekly.bucket==='week' && weekly.usedPercent>=5 && weekly.usedPercent<100){
    const end=Date.parse(weekly.resetsAt);
    let start=end-7*86400000;
    if(!Number.isFinite(start) && /^[a-z]{3,9} [0-9]{1,2}$/i.test(weekly.resetLabel||'')){
      const now=new Date(sample.at);
      let day=Date.parse(weekly.resetLabel+' '+now.getUTCFullYear()+' 00:00:00 GMT');
      if(day+36*3600000<sample.at)day=Date.parse(weekly.resetLabel+' '+(now.getUTCFullYear()+1)+' 00:00:00 GMT');
      start=day+36*3600000-7*86400000;
    }
    const paired=(sample.buckets||[]).filter(r=>r.at>start && r.at<=sample.at);
    if(paired.length>=2 && paired.some(r=>r.output) && paired.some(r=>!r.output) && start>sample.at-7*86400000){
      weekly.visiblePair={tokens:paired.reduce((s,e)=>s+e.tokens,0),output:paired.reduce((s,e)=>s+(e.output?e.tokens:0),0),count:paired.length};
    }
  }
  const observation=museObservation(joined.sample);
  if(observation) record.unboundTextObservation=observation;
  else delete record.unboundTextObservation;
  return record;
}
