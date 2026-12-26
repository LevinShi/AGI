import {devinLocalUsage} from './devin-local-usage.mjs';
import {formatWanTokens} from './domain.js';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';

export const devinWeekPath = join(homedir(),'Library','Application Support','Quota Desk','devin-week-calibration.json');
export const devinBenchmarkModels = ['claude-opus-5-5-medium','claude-opus-5-5-high'];
const bound = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;

export function makeDevinWeekRecord(account, period, usage) {
  if (account.source !== 'devin' || !bound(account.capacitySubject) || !account.plan ||
      !usage.usageAvailable || usage.issues.length || !bound(usage.localMetering.requestFingerprint) ||
      !Number.isSafeInteger(period.start) || !Number.isSafeInteger(period.end) || period.start >= period.end ||
      period.end - period.start > 7*86400000) throw Error('无法验证周样本的账号、时间或请求');
  const parts = {};
  let compactorTokens = 0;
  for (const row of usage.rows) {
    if (row.model === 'compactor') {compactorTokens += row.tokens;continue;}
    if (!devinBenchmarkModels.includes(row.model) || !positive(row.tokens) || !positive(row.requests))
      throw Error('该周期中存在其他模型或缺失计量');
    const key = row.model === devinBenchmarkModels[0] ? 'medium' : 'high';
    parts[key] ??= {tokens:0,requests:0};
    parts[key].tokens += row.tokens;
    parts[key].requests += row.requests;
  }
  if (!parts.medium || !parts.high) throw Error('周样本缺少指定模型计量');
  return {version:1, basis:'user-confirmed-full-week', id:account.id, provider:'devin', plan:account.plan,
    capacitySubject:account.capacitySubject, start:period.start, end:period.end,
    requestFingerprint:usage.localMetering.requestFingerprint, ...parts, compactorTokens};
}

export async function readDevinWeeklyCalibration(account, pool, file=devinWeekPath) {
  if (account.providerId !== 'devin' || account.source !== 'devin' || pool.id !== 'week' ||
      !bound(account.capacitySubject)) return null;
  let r;
  try {r = JSON.parse(await readFile(file,'utf8'));} catch {return null;}
  if (r?.version !== 1 || r.basis !== 'user-confirmed-full-week' || r.id !== account.id ||
      r.provider !== account.providerId || r.plan !== account.plan || r.capacitySubject !== account.capacitySubject ||
      !bound(r.requestFingerprint) || !positive(r.high?.tokens) || !positive(r.medium?.tokens) ||
      !positive(r.high?.requests) || !positive(r.medium?.requests) ||
      !Number.isSafeInteger(r.start) || !Number.isSafeInteger(r.end) || r.end <= r.start ||
      r.end - r.start > 7*86400000) return null;
  const tokens = r.medium.tokens + r.high.tokens;
  if (!positive(tokens)) return null;
  const n = v => v.toLocaleString('en-US');
  const method = '用户确认该周额度已用完。实测 Opus 5.5 Medium ' + formatWanTokens(r.medium.tokens) + ' Token（' + n(r.medium.requests) +
    ' 次），High ' + formatWanTokens(r.high.tokens) + ' Token（' + n(r.high.requests) +
    ' 次）。按两档每 Token 扣额相同估算。若 High 为 Medium 的 r 倍，每周可用 Medium Token 为 ' +
    formatWanTokens(r.medium.tokens) + ' + ' + formatWanTokens(r.high.tokens) + ' × r。' +
    (positive(r.compactorTokens) ? '另有 ' + formatWanTokens(r.compactorTokens) + ' 上下文压缩 Token，未计入两档。' : '');
  let split={};
  if(file===devinWeekPath){
    const usage=await devinLocalUsage({start:r.start,end:r.end},undefined,{fingerprintModels:devinBenchmarkModels}).catch(()=>null);
    if(usage?.localMetering?.requestFingerprint===r.requestFingerprint){
      const selected=usage.rows.filter(x=>devinBenchmarkModels.includes(x.model));
      const sum=k=>selected.reduce((n,x)=>n+x[k],0);
      if(sum('tokens')===tokens)split={uncachedTokens:sum('uncachedTokens'),outputTokens:sum('outputTokens'),cacheWriteTokens:sum('cacheWrite')};
    }
  }
  return {...split,capacity:tokens, tokens, spent:100, samples:[{start:r.start,end:r.end,tokens,spent:100}],method};
}
