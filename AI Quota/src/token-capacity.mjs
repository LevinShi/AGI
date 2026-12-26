import {webTextCapacity,estimateTextCapacity} from './text-capacity.mjs';
import {readCueTextWindow} from './cue-text.mjs';
import {readFile} from 'node:fs/promises';
import {join, dirname, basename} from 'node:path';
import {percentOf, bucketOf, formatWanTokens} from './domain.js';
import {accountName} from './catalog.js';
import {localUsage} from './agent-usage.mjs';
import {grokBillModel} from './additional-usage.mjs';
import {createReferenceCapacityReader} from './reference-capacity.mjs';
import {verifiedCapacitySamples} from './verified-capacity.mjs';
import {readDevinWeeklyCalibration} from './devin-weekly-calibration.mjs';
import {antigravityUsage} from './antigravity-usage.mjs';


const DAY=86400000;
const lengths={h5:5*3600000,week:7*DAY};
const calibrated=new Set(['chatgpt','zcode','minimax','cola','grokbot','cursor','antigravity']);
const pageSources=new Set(['gemini','geminipro','cola','antigravity','cue','hark']);
const gaps={
  cue:'只有会话积分，缺少逐请求 Token。',
  hark:'只有日、月额度百分比，缺少模型 Token。',
  gemini:'Jio 网页只提供额度百分比，缺少该账号的 Token。',
  geminipro:'Gemini 网页只提供额度百分比，与 Antigravity 分开计量。',
  muse:'只有周期额度和充值余额，缺少请求 Token。',
  youmind:'积分报表缺少同口径的 Token。',
  kimi:'会员池包含网页和 Code，本机只计量 Kimi Code。',
  devin:'网页与本地共用订阅，云端会话缺少可对账的 Token。'
};
export function collectCapacityHistory(history, accounts, now) {
  const cutoff=now-90*DAY, records=new Map();
  function add(r) {
    if (Number.isFinite(r.at) && r.at>=cutoff && r.at<=now)
      records.set(JSON.stringify([r.id,r.pool,r.at,r.capacitySubject||'']),r);
  }
  for(const r of history) add(r);
  for(const a of accounts) {
    if(a.visible===false || a.connection?.status!=='ready')continue;
    if(a.source!==(a.providerId==='chatgpt'?'codex':a.providerId) && !(a.source==='pagecopy' && pageSources.has(a.providerId)))continue;
    for(const p of a.pools||[]) {
      const balance=a.providerId==='cola' && ['cola-total','cola-general'].includes(p.id) ? p.remaining : null;
      const pct=percentOf(p);
      if(p.refreshFailed || p.boundaryKind==='expiry' || (pct==null && !Number.isFinite(balance)))continue;
      add({id:a.id,provider:a.providerId,plan:a.plan,pool:p.id,at:Date.parse(p.observedAt||a.observedAt),
        reset:Date.parse(p.resetsAt)||null,...(p.resetEarliestAt?{resetEarliestAt:Date.parse(p.resetEarliestAt)}:{}),used:pct==null?null:100-pct,balance,base:p.id==='cola-general'?p.limit:a.monthlyBase||null,
        ...(p.id==='cola-general' && p.resetDay?{resetDay:p.resetDay}:{}),
        bucket:bucketOf(p), ...(a.capacitySubject?{capacitySubject:a.capacitySubject}:{}),
        ...(Number.isSafeInteger(p.capacityTokens)?{capacityTokens:p.capacityTokens}:{}),
        ...(p.capacityModel?{capacityModel:p.capacityModel}:{})});
    }
  }
  return [...records.values()].sort((a,b)=>a.at-b.at);
}
// Earlier releases retained a daily last-success record even when a later refresh failed.
// Restore only a pool corroborated by that original source, timestamp and percentage.
export function restoreLastObservedPools(history,accounts,daily,now){
  const restored=[];
  for(const account of accounts){
    if(account.visible===false || !['error','auth_required'].includes(account.connection?.status))continue;
    const pools=account.pools.filter(p=>daily.some(d=>d.id===account.id && d.agent===account.providerId &&
      d.pool===p.id && d.source===account.source && d.at===(p.observedAt||account.observedAt) &&
      percentOf(p)!==null && Math.abs(d.used-(100-percentOf(p)))<1e-6));
    if(pools.length)restored.push({...account,pools,connection:{status:'ready'}});
  }
  return collectCapacityHistory(history,restored,now);
}
export async function readCapacityBackups(path) {
  if(basename(path)!=='quotas-v10.json')return [];
  const records=[];
  for(const name of ['quotas-v09.json','quotas-v10.pre-0.17.3.json','quotas-v10.pre-0.17.4.json']){
    try{ const {accounts}=JSON.parse(await readFile(join(dirname(path),name),'utf8'));
      records.push(...collectCapacityHistory([],accounts,Date.now())); }catch{}
  }
  return records;
}
// One non-overlapping sample per reset. The same spending cannot become multiple samples
// merely because someone refreshes more often. A five-point minimum limits rounding noise.
export function spendWindows(records, pool, provider, base) {
  if(provider==='cola'){
    const windows=[]; let first,previous;
    for(const r of records){
      if(!Number.isFinite(r.balance) || r.balance<0 || !(base>0)) continue;
      if(!first || r.balance>previous.balance || r.at-first.at>28*DAY || (r.base && r.base!==base)){
        first=r;previous=r;continue;
      }
      const spent=100*(first.balance-r.balance)/base;
      if(spent>=5 && spent<=100 && r.balance>0 && (!first.base || first.base===base)){
        windows.push({start:first.at+1,end:r.at,spent});first=r;
      }
      previous=r;
    }
    return windows;
  }
  const cycles=new Map();
  for(const r of records){
    if(!r.reset || r.reset<=r.at || !Number.isFinite(r.used))continue;
    const series=cycles.get(r.reset)||[];series.push(r);cycles.set(r.reset,series);
  }
  const windows=[];
  for(const [reset,series] of cycles){
    // Rounded countdowns and monthly pools require two measured quota levels.
    const length=lengths[pool.bucket];
    const canAnchor=length && ['chatgpt','minimax','grokbot','zcode'].includes(provider);
    const start=canAnchor ? reset-length : series[0].at+1;
    const offset=canAnchor ? 0 : series[0].used;
    if(series.some((r,i)=>r.at<start-1 || (i>0 && r.used<series[i-1].used)))continue;
    const last=series.findLast(r=>r.used<100);
    if(last && last.at>start && last.used-offset>=5)windows.push({start,end:last.at,spent:last.used-offset});
  }
  return windows.sort((a,b)=>a.end-b.end).filter((s,i,all)=>!i||s.start>all[i-1].end);
}
// View Usage reports a rounded countdown. Two independent snapshots must agree
// on the five-hour boundary before it can anchor a local-model estimate.
export function corroboratedFiveHourWindow(records){
  const tolerance=3*60000;
  for(let i=records.length-1;i>0;i--){
    const last=records[i],start=last.reset-lengths.h5;
    if(!(last.used>=5 && last.used<100 && start+tolerance<last.at && last.at<last.reset))continue;
    const prior=records.slice(0,i).some(r=>r.at>=start-tolerance && last.at-r.at>=5*60000 &&
      r.reset>r.at && Math.abs(r.reset-last.reset)<=tolerance && r.used>0 && r.used<=last.used);
    if(prior)return {start,end:last.at,spent:last.used,tolerance};
  }
  return null;
}
// View Usage truncates weekly countdowns to whole hours. Anchor on the
// final reading and stop at the first reset, top-up or different window.
export async function agyWeek(records,read=antigravityUsage){
  const series=records.filter(r=>r.reset>r.at && r.reset-r.at<=7*DAY && Number.isFinite(r.used) &&
    r.used>=0 && r.used<=100).sort((a,b)=>a.at-b.at);
  while(series.length){
    const end=series.pop();
    let start=end;
    while(series.length){
      const p=series.at(-1);
      if(p.reset<=end.at || Math.abs(p.reset-end.reset)>3600000 || p.used>start.used)break;
      start=series.pop();
    }
    const spent=end.used-start.used;
    if(spent<5 || end.used===100)continue;
    const w={start:start.at+1,end:end.at,spent};
    const ledger=await read(w);
    if(ledger.issues.some(x=>!x.includes('条生成记录缺少')))continue;
    const rows=ledger.rows.filter(r=>/gemini/i.test(r.model));
    const sum=k=>rows.reduce((s,r)=>s+r[k],0);
    const tokens=sum('tokens');
    if(!(tokens>0))continue;
    const c=Math.round(tokens*100/spent);
    return {capacity:c,tokens,spent,uncachedTokens:sum('uncachedTokens'),outputTokens:sum('outputTokens'),
      samples:[{...w,tokens}],referenceModel:'Gemini 4 Neon',
      ...(ledger.issues.length?{range:[c*.75,c*1.25]}:{}),
      method:'同周两次实读，允许倒计时取整相差一小时。仅计本机 Gemini 模型，无法区分本机切换账号。',
      evidence:[new Date(start.at).toISOString()+' 至 '+new Date(end.at).toISOString()+'，已用 '+start.used+'% → '+end.used+'%。',...ledger.issues].join(' ')};
  }
  return null;
}

export function summarizeSamples(samples, minimum=5){
  const valid=samples.filter(s=>s.tokens>0 && Number.isSafeInteger(s.tokens) && s.spent>=minimum && s.spent<=100);
  if(!valid.length)return null;
  const tokens=valid.reduce((n,s)=>n+s.tokens,0), spent=valid.reduce((n,s)=>n+s.spent,0);
  return {capacity:Math.round(100*tokens/spent), samples:valid, tokens, spent};
}
export function creditCalibration(rows,limit){
  const active=rows.filter(r=>r.points>0 || r.accountTokens>0);
  if(!active.length || !(limit>0) || active.some(r=>!Number.isSafeInteger(r.accountTokens)||!(r.accountTokens>0)||!(r.points>0)))return null;
  const tokens=active.reduce((n,r)=>n+r.accountTokens,0),points=active.reduce((n,r)=>n+r.points,0);
  const days=[...new Set(active.map(r=>r.date))].sort();
  return {capacity:Math.round(tokens*limit/points),tokens,points,limit,days:days.length,first:days[0],last:days.at(-1)};
}
const referencePatterns={
  chatgpt:/^gpt-6-astra$/i,
  minimax:/^(?:minimax-)?m3\.1-flash$/i,
  zcode:/^glm-?5\.3(?:-|$)/i
};
export function matchesReference(provider, model) {
  const name=String(model||'').split('/').at(-1).trim().replace(/\s+/g,'-');
  return referencePatterns[provider]?.test(name)===true;
}
// Pair whole five-point movements with continuous request telemetry. The baseline
// is a measured percentage transition, so earlier requests never enter the numerator.
export function codexReferenceSamples(events, reset, plan, matches=model=>matchesReference('chatgpt',model)) {
  const samples=[];
  let net=0,output=0;
  let high=-1,previous=null,first=null,tokens=0,allTokens=0;
  for(const e of [...events].sort((a,b)=>a.time-b.time)){
    if(e.time<reset-lengths.week || e.time>=reset)continue;
    const q=e.quota;
    if(!q || q.plan!==plan || Math.abs(q.reset-reset)>2000 || !Number.isInteger(q.used) || q.used<0 || q.used>=100){
      first=previous=null;
      continue;
    }
    const reference=matches(e.model);
    const allowed=reference || e.model==='codex-auto-review';
    const adjacent=previous!==null && e.time-previous<=15*60000 && q.used>=high-1 && q.used<=high+1;
    if(!adjacent || !allowed)first=null;
    const step=q.used===high+1;
    high=Math.max(q.used,high);
    previous=allowed?e.time:null;
    if(first){
      allTokens+=e.tokens;
      if(reference){
        tokens+=e.tokens;
        output=output!=null&&Number.isSafeInteger(e.outputTokens)?output+e.outputTokens:null;
        net=net!=null&&Number.isSafeInteger(e.uncachedTokens)?net+e.uncachedTokens:null;
      }
      const spent=high-first.used;
      if(spent>=5){
        if(tokens>=0.95*allTokens && tokens>0)samples.push({start:first.time+1,end:e.time,tokens,spent,allTokens,...(output!=null?{outputTokens:output}:{}),...(net!=null?{uncachedTokens:net}:{})});
        first=null;
      }
    }
    if(!first && allowed && adjacent && step){
      first={time:e.time,used:high};
      output=net=tokens=allTokens=0;
    }
  }
  return samples;
}
async function codexWeeklyCapacity(records, plan, codex, now) {
  const resets=[...new Set(records.filter(r=>Number.isFinite(r.reset) && r.reset>r.at && r.reset-r.at<=lengths.week).map(r=>r.reset))];
  if(resets.length){
    const result=await codex({start:Math.min(...resets)-lengths.week,end:Math.min(now,Math.max(...resets)),measureQuota:true});
    if(result.issues.length)return {transient:true,reason:'本机请求日志读取不完整。'};
    const samples=[];
    for(const reset of resets.sort((a,b)=>b-a)){
      if(plan==='plus' && reset>now)continue;
      const cycle=(result.quotaEvents||[]).filter(e=>e.time>=reset-lengths.week && e.time<reset);
      // Match a local plan snapshot to an inline reading before accepting this billing cycle.
      const confirmed=records.some(r=>r.reset===reset && cycle.some(e=>e.quota?.plan===plan &&
        Math.abs(e.quota.reset-reset)<=2000 && Math.abs(e.time-r.at)<=3*3600000 && e.quota.used===r.used));
      if(!confirmed)continue;
      if(plan==='plus'){
        const parts=codexReferenceSamples(cycle,reset,plan,model=>/^gpt-6\.2-(?:astra|sol)$/i.test(model));
        const measured=summarizeSamples(parts);
        if(measured){
          const models=new Set(cycle.filter(e=>parts.some(w=>e.time>=w.start && e.time<=w.end) && e.model!=='codex-auto-review').map(e=>e.model.split('-').at(-1)));
          return {...measured,referenceModel:'GPT 6.2 '+[...models].map(s=>s[0].toUpperCase()+s.slice(1)).join('/'),
            cycleEnd:reset,capacityBasis:'estimated-full-week',method:'最近已结束的 Plus 周期，按本机连续扣额区间和实际模型组合折算。'};
        }
      } else samples.push(...codexReferenceSamples(cycle,reset,plan));
    }
    const distinct=[];
    for(const sample of samples.sort((a,b)=>a.start-b.start)){
      if(!distinct.length || sample.start>distinct.at(-1).end)distinct.push(sample);
    }
    const resultValue=summarizeSamples(distinct);
    if(distinct.length>=2 && resultValue)return {...resultValue,referenceModel:'GPT 6 Astra',capacityBasis:'estimated-full-week',
      method:'满周估算 = GPT 6 Astra 实测 Token ÷ 配对周扣额比例。每段至少 95% 的 Token 来自该模型，自动审核 Token 单独排除，扣额计入分母。'};
  }
  if(plan==='plus')return {reason:'缺少可与 Plus 已结束周扣额配对的连续本机使用记录。'};
  return {reason:'缺少同套餐、同周额度池的连续 GPT 6 Astra 请求和扣额样本。'};
}
export async function estimateCapacities(accounts, history, codex, now=Date.now(), {onlyAccountId,bills}={}){
  const reference=createReferenceCapacityReader({cursor:a=>bills?.read(a)});
  const memo=new Map();
  function once(key,fn){if(!memo.has(key))memo.set(key,Promise.resolve().then(fn));return memo.get(key);}
  const split=rows=>rows.length&&rows.every(r=>Number.isSafeInteger(r.uncachedTokens))?
    {uncachedTokens:rows.reduce((n,r)=>n+r.uncachedTokens,0),
      ...(rows.every(r=>Number.isSafeInteger(r.outputTokens))?{outputTokens:rows.reduce((n,r)=>n+r.outputTokens,0)}:{})}:{};
  async function tokenCount(provider,pool,w){
    const key=provider+w.start+'/'+w.end;
    const rows=await once(key,async()=>{
      if(provider==='minimax'||provider==='zcode')return localUsage(provider==='minimax'?'MiniMax':'ZCode',{...w,pricing:true});
      if(provider==='grokbot')return w.rows;
      if(provider==='antigravity'){
        const result=await antigravityUsage(w);
        if(result.issues.length)throw Error('Antigravity request ledger incomplete');
        return result.rows;
      }
      return [];
    });
    if(referencePatterns[provider] && rows.some(r=>(r.tokens>0 || r.requests>0) && !matchesReference(provider,r.model)))return null;
    const matched=rows.filter(r=>provider==='grokbot'?grokBillModel(r.model):
      provider==='antigravity'?(pool.id.startsWith('gemini-')?/gemini/i:/claude|gpt/i).test(r.model):true);
    return {...split(matched),tokens:matched.reduce((n,r)=>n+(r.tokens||0),0)};
  }
  const visible=accounts.filter(a=>a.visible!==false && (!onlyAccountId || a.id===onlyAccountId));
  return Promise.all(visible.map(async a=>{
    const pools=(a.pools||[]).filter(p=>p.boundaryKind!=='expiry' && !(a.providerId==='cursor' && p.id==='totalPercentUsed') && (['h5','week','month'].includes(bucketOf(p)) || /day|daily/i.test(p.id)));
    const items=await Promise.all(pools.map(async p=>{
      const bucket=bucketOf(p),item={pool:p.id,label:p.label,bucket:bucket==='other'?'day':bucket};
      const provider=a.providerId;
      if(accounts.filter(x=>x.providerId===provider).length>1)return {...item,reason:'存在多张同产品账户卡，无法归属请求。'};
      try{
        const referenceValue=await reference(a,p,history,now);
        if(referenceValue)return {...item,...referenceValue};
        if(!calibrated.has(provider)){
          const model=provider==='devin'?'claude-opus-5-5-medium':undefined;
          const target=model?{...item,referenceModel:'Opus 5.5 Medium'}:item;
          const samples=verifiedCapacitySamples(history,{id:a.id,provider,plan:a.plan,pool:p.id,capacitySubject:a.capacitySubject},{model});
          const measured=summarizeSamples(samples);
          if(measured)return {...target,...measured,method:'同账号、同一重置周期的累计 Token 增量与额度扣减配对'};
          if(provider==='muse' && p.visiblePair && p.usedPercent>=5 && p.usedPercent<100){
            const {tokens,output,count}=p.visiblePair;
            return {...item,capacity:Math.round(tokens*100/p.usedPercent),tokens,outputTokens:output,uncachedTokens:tokens,spent:p.usedPercent,
              method:'同次读取的可见问答和周用量。仅计可确认在本周的消息，未覆盖全部历史，可能低估。',
              evidence:count+' 条消息，已用 '+p.usedPercent+'%。不跨账号或跨次拼接。'};
          }
          if(['gemini','geminipro','muse'].includes(provider) || (provider==='hark' && (a.webTextMeter || a.webTextIssue || a.unboundTextObservation)))return {...target,...await webTextCapacity(a,p,history)};
          if(provider==='cue'){
            const from=now-7*DAY;
            const recent=await once('cue-week',()=>readCueTextWindow({start:from,end:now}));
            if(!recent?.subject || !recent.messages)return {...item,reason:'近 7 天未取得可归属账号的 Cue 可见消息。'};
            if(a.capacitySubject && recent.subject!==a.capacitySubject)return {...item,reason:'本机消息和上次额度快照的账号标识不同。'};
            const evidence='本机近 7 天 '+recent.messages+' 条可见消息，输入 '+formatWanTokens(recent.inputTokens)+'、输出 '+formatWanTokens(recent.outputTokens)+' 文本 Token。按 Cue 窗口与唯一本机缓存属于同一账号估计。';
            const estimated=await estimateTextCapacity({account:a,pool:p,history,subject:recent.subject,from:now-90*DAY,to:now,kind:'turn',evidence,
              read:async w=>{
                const v=await readCueTextWindow(w);
                return v?.subject===recent.subject && v.messages ? {tokens:v.tokens,count:v.messages}:null;
              }});
            return {...item,...estimated,observedText:true,observedTextTokens:recent.tokens,observedTextKind:'turn'};
          }
          if(provider==='devin' && bucket==='week'){
            const baseline=await readDevinWeeklyCalibration(a,p);
            if(baseline)return {...target,...baseline,capacityBasis:'confirmed-week'};
          }
          return {...target,reason:gaps[provider]||'缺少同一额度池的累计 Token 与额度扣减。'};
        }
        if(provider==='cursor' || provider==='cola' || (provider==='antigravity' && p.id.startsWith('claude-')))
          return {...item,reason:'缺少指定档位模型与额度扣减的配对记录。'};
        const records=history.filter(r=>r.id===a.id && r.provider===provider && r.pool===p.id && r.plan===a.plan && r.at<=now);
        if(provider==='antigravity' && p.id==='gemini-week'){
          const estimate=await agyWeek(records.filter(s=>(s.capacitySubject||'')===(a.capacitySubject||'')));
          if(estimate)return {...item,...estimate};
        }
        if(provider==='zcode' && ['coding-week','coding-h5'].includes(p.id)){
          const w=spendWindows(records,{bucket},provider).findLast(x=>x.start+lengths[bucket]<=now);
          if(w){
            const rows=(await localUsage('ZCode',{...w,pricing:true})).filter(r=>r.tokens>0);
            const family=rows.every(r=>/^glm-?5\.4(?:-|$)/i.test(r.model))?'GLM 5.4 系列':
              rows.every(r=>matchesReference(provider,r.model))?'GLM 5.3 系列':null;
            const measured=summarizeSamples([{...w,...split(rows),tokens:rows.reduce((n,r)=>n+r.tokens,0)}]);
            if(family && measured)return {...item,...measured,cycleEnd:w.start+lengths[bucket],referenceModel:family,
              method:'最近已结束周期内，本机单一模型系列 Token 与同期扣额配对。'};
          }
        }
        let billUnavailable=false;
        if(provider==='zcode' && ['coding-week','coding-h5'].includes(p.id) && p.limit>0){
          const bill=bills?.read(a) || [];
          billUnavailable=!bill.length;
          const credit=creditCalibration(bill.filter(r=>matchesReference(provider,r.model)),p.limit);
          if(credit)return {...item,...credit,method:'智谱账单中 GLM 5.3 系列的 Token 与该系列实扣积分'};
        }
        if(provider==='chatgpt' && (a.pools.some(other=>other.scope && other.scope!==p.scope) || !p.id.startsWith('codex-')))
          return {...item,reason:'该额度池的模型范围无法与本机请求唯一对应。'};
        if(provider==='chatgpt' && bucket==='week')return {...item,...await codexWeeklyCapacity(records,a.plan,codex,now)};
        let windows=spendWindows(records,{bucket},provider,a.monthlyBase);
        if(provider==='grokbot'){
          const cached=bills?.read(a)||[];
          windows=windows.flatMap(w=>{
            const sample=cached.find(x=>x.start===w.start && x.end===w.end);
            return sample?[{...w,rows:sample.rows}]:[];
          });
          if(!windows.length)return {...item,transient:true,reason:'缺少匹配周期的本地账单。可在使用统计选择近 30 天并刷新 Grokbot。'};
        }
        if(provider==='antigravity' && bucket==='h5' && !windows.length){
          const w=corroboratedFiveHourWindow(records);
          if(w){
            // Compare all three cycle boundaries against the very same deduplicated requests.
            const ledger=await antigravityUsage({start:w.start-w.tolerance,end:w.end,geminiBoundary:w});
            if(ledger.issues.length || !ledger.geminiBoundaryTokens){
              return {...item,transient:true,reason:'已有两次同周期快照；本次本机请求记录不完整。'+ledger.issues.join('。')};
            }
            const {center,early:high,late:low}=ledger.geminiBoundaryTokens;
            if(!center)return {...item,reason:'已有两次同周期快照，期间没有可归入 Gemini 池的本机 Token。'};
            if(low>0 && high-low<=0.1*center){
              const value=summarizeSamples([{...w,tokens:center}]);
              return {...item,...value,range:[Math.round(low*100/(w.spent+1)),Math.round(high*100/(w.spent-1))],
                method:'两次 5 小时倒计时互相核对，本机按模型池计量；假设本机请求均来自该账号。区间将周期起点前后移动 3 分钟，并将用量读数上下调整 1 个百分点。'};
            }
            return {...item,reason:'已有同周期快照，前后移动 3 分钟使 Token 差异超过可接受范围。'};
          }
        }
        const unavailable={...item,transient:true,reason:'本地缺少智谱账单，可在使用统计刷新 ZCode。'};
        if(!windows.length && billUnavailable)return unavailable;
        if(!windows.length)return {...item,reason:'尚无同周期、消耗至少 5% 的可对账区间。'};
        const samples=[];
        for(const w of windows){
          if(provider==='chatgpt'){
            const result=await once('codex'+w.start+'/'+w.end,()=>codex(w));
            if(result.issues.length)continue;
            const models=result.days.flatMap(d=>d.models);
            if(models.length && models.every(r=>matchesReference(provider,r.model))){
              samples.push({...w,tokens:models.reduce((n,r)=>n+r.tokens,0)});
            }
          }else{
            const counted=await tokenCount(provider,p,w);
            if(counted?.tokens>0)samples.push({start:w.start,end:w.end,spent:w.spent,...counted});
          }
        }
        const summary=summarizeSamples(samples);
        if(!summary && billUnavailable)return unavailable;
        const methods={chatgpt:'Codex 与本机 Work 的实测 Token；其他设备和云端用量可能使估算偏低',
          grokbot:'Cursor 账单中的 Grok Bot 请求',
          zcode:'本机 Coding Plan 请求与额度消耗',minimax:'本机 MiniMax Code 请求与额度消耗',antigravity:'本机生成记录，按模型池与两次额度读数匹配'};
        return summary?{...item,...summary,method:methods[provider]}:{...item,reason:'可对账区间内缺少对应的 Token。'};
      }catch{return {...item,transient:true,reason:'用量来源本次读取失败，可稍后重新估算。',
        ...(['cursor','cola','devin'].includes(provider)||p.id.startsWith('claude-gpt-')?{referenceModel:provider==='cursor'&&p.id==='autoPercentUsed'?'Grok 4.7 High':'Opus 5.5 Medium'}:{})};}
    }));
    return {id:a.id,providerId:a.providerId,name:accountName(a),alias:a.alias,items,reason:gaps[a.providerId]||'尚无周期额度读数。'};
  }));
}
