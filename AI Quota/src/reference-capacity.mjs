import {formatWanTokens} from './domain.js';
import {readdir, readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {colaUsage} from './additional-usage.mjs';
import {antigravityUsage} from './antigravity-usage.mjs';


const DAY=86400000, colaBudget=33000;
const opus='Opus 5.5 Medium', grok='Grok 4.7 High';
const nfmt=n=>Math.round(n).toLocaleString('en-US');
const medium=r=>/^(?:claude[- .])?opus[- .]5[- .]5[- .]medium$/i.test(r.model) ||
  (/^(?:claude[- .])?opus[- .]5[- .]5$/i.test(r.model)&&r.effort==='medium');
const dollars=cents=>'$'+(cents/100).toFixed(2);
const sum=(rows,field)=>rows.reduce((n,r)=>n+r[field],0);

// This runs inside the authenticated Cursor dashboard. Request IDs and identity fields
// stay in the tab. Return compact aggregates only after the complete fixed interval agrees.
export async function cursorLedgerInPage() {
  async function summary(){
    const r=await fetch('/api/usage-summary');
    if(!r.ok)throw Error('Cursor 额度读取失败');
    const json=await r.json(),p=json.individualUsage?.plan||{};
    return {plan:json.membershipType,start:Date.parse(json.billingCycleStart),reset:Date.parse(json.billingCycleEnd),
      auto:p.autoPercentUsed,api:p.apiPercentUsed,individual:p.enabled===true&&!Object.keys(json.teamUsage||{}).length};
  }
  const s=await summary(),end=Date.now(),pageSize=500;
  if(!s.individual||!(s.start<end&&end<s.reset))throw Error('缺少 Cursor 个人账期');
  async function pageAt(page){
    const result=await fetch('/api/dashboard/get-filtered-usage-events',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({startDate:String(s.start),endDate:String(end),page,pageSize})});
    if(!result.ok)throw Error('账单读取失败');
    return result.json();
  }
  const first=await pageAt(1),count=Number(first.totalUsageEventsCount),size=first.usageEventsDisplay?.length;
  if(!Number.isSafeInteger(count)||count<0||!Array.isArray(first.usageEventsDisplay)||
    (count>0&&!size)||count>50000)throw Error('账单页数无法核对');
  const seen=new Set(), aggregates=new Map();
  function consume(result) {
    if(Number(result.totalUsageEventsCount)!==count||!Array.isArray(result.usageEventsDisplay))throw Error('账单页数变化');
    for(const e of result.usageEventsDisplay){
      if(!e.usageEventId||seen.has(e.usageEventId))throw Error('账单无法去重');
      seen.add(e.usageEventId);
      if(e.kind!=='USAGE_EVENT_KIND_INCLUDED_IN_PRO'||/^grok-bot(?:-|$)/i.test(e.model))continue;
      const u=e.tokenUsage||{},cents=e.chargedCents;
      if(e.subscriptionProductId!=='pro-legacy'||typeof e.model!=='string'||!Number.isFinite(cents)||cents<0)
        throw Error('无法核对 Cursor 订阅类型或实扣');
      if(cents===0)continue;
      const parts=['inputTokens','cacheWriteTokens','cacheReadTokens','outputTokens'].map(k=>u[k]??0);
      if(!parts.every(x=>Number.isSafeInteger(x)&&x>=0)||!parts.some(x=>x>0))throw Error('账单 Token 不完整');
      const group=aggregates.get(e.model)||{model:e.model,tokens:0,requests:0,cents:0};
      if(['inputTokens','cacheWriteTokens','cacheReadTokens','outputTokens'].every(k=>u[k]!=null)&&(!group.requests||group.uncachedTokens!=null))
        group.uncachedTokens=(group.uncachedTokens||0)+parts[0]+parts[3];
      else delete group.uncachedTokens;
      group.tokens+=parts.reduce((n,x)=>n+x,0);group.requests++;group.cents+=cents;aggregates.set(e.model,group);
    }
  }
  consume(first);
  for(let i=2, pages=Math.ceil(count/(size||1));i<=pages;i+=4){
    const results=await Promise.all(Array.from({length:Math.min(4,pages-i+1)},(_,j)=>pageAt(i+j)));
    results.forEach(consume);
  }
  const last=await summary();
  if(seen.size!==count||JSON.stringify(s)!==JSON.stringify(last))throw Error('用量或账期在核对期间发生变化');
  return {...s,rows:[...aggregates.values()]};
}

export async function colaReference(records,read,batches=[]) {
  let first,previous,targetTokens=0,chargedCredits=0,targetRequests=0,intervals=0,matchedBatches=0;
  let lastEvidence='';
  const sorted=[...records];
  for(const snapshot of batches){
    const start=records.find(r=>r.at===snapshot.baselineAt&&r.balance===snapshot.grants);
    if(!start||!Number.isFinite(snapshot.at)||!(snapshot.at>start.at)||snapshot.at-start.at>28*DAY||
      !(snapshot.generalUsed>0)||!(snapshot.autoUsed>=0)||!(snapshot.balance>=0)||
      Math.abs(snapshot.grants-snapshot.balance-snapshot.generalUsed-snapshot.autoUsed)>2)continue;
    sorted.push({...start,at:snapshot.at,balance:snapshot.balance,batch:snapshot});
  }
  sorted.sort((a,b)=>a.at-b.at);
  // Reconcile a witnessed category breakdown against its original full-wallet
  // reading before considering ordinary raw-wallet intervals.
  let net=0,output=0,write=0;
  function addNet(rows){
    for(const r of rows)write=write!=null&&r.composition?write+r.composition[1]:null;
    for(const r of rows)output=output!=null&&r.composition?output+r.composition[3]:null;
    for(const r of rows)net=net!=null&&r.composition?net+r.composition[0]+r.composition[3]:null;
  }
  const verified=sorted.filter(r=>r.batch);
  for(const r of [...verified].reverse()){
    const b=r.batch;
    const {rows,issues}=await read({start:b.baselineAt+1,end:b.at});
    const target=rows.filter(medium);
    if(issues.length||!target.length||rows.some(x=>!(x.cost>0)))continue;
    const apportioned=b.generalUsed*sum(target,'cost')/sum(rows,'cost');
    addNet(target);chargedCredits+=apportioned;targetTokens+=sum(target,'tokens');targetRequests+=sum(target,'requests');
    intervals++;matchedBatches++;
    lastEvidence=`通用分实扣 ${nfmt(b.generalUsed)}（其中会员 ${nfmt(b.memberUsed)}、奖励 ${nfmt(b.rewardUsed)}）；Auto 实扣 ${nfmt(b.autoUsed)}。`;
    break;
  }
  for(const r of matchedBatches ? [] : sorted){
    if(!Number.isFinite(r.balance)||r.balance<0)continue;
    if(!first||r.balance>previous.balance||r.at-first.at>28*DAY||(first.base&&r.base&&first.base!==r.base)||
      (!first.base&&r.base&&first.balance!==r.base)||(first.reset&&r.reset&&first.reset!==r.reset)||first.resetDay!==r.resetDay||
      (!first.resetDay&&(!first.reset||!r.reset)&&new Date(first.at+8*3600000).toISOString().slice(0,7)!==new Date(r.at+8*3600000).toISOString().slice(0,7))){
      previous=first=r;continue;
    }
    previous=r;
    const credits=first.balance-r.balance;
    if(credits<0.05*colaBudget||r.balance===0)continue;
    const start=first.at+1;first=r;
    const {rows,issues}=await read({start,end:r.at});
    if(issues.length||!rows.length||!rows.every(medium)||credits>colaBudget)continue;
    targetTokens+=sum(rows,'tokens');targetRequests+=sum(rows,'requests');
    addNet(rows);chargedCredits+=credits;intervals++;
  }
  if(!targetTokens||!chargedCredits)return {referenceModel:opus,reason:'等待同账号通用积分批次与模型日志对账，或取得只使用目标模型的余额变化区间。'};
  return {referenceModel:opus,capacity:Math.round(targetTokens*colaBudget/chargedCredits),tokens:targetTokens,uncachedTokens:net,outputTokens:output,cacheWriteTokens:write,fullBudget:colaBudget,sampleCharge:chargedCredits,budgetUnit:'credits',
    method:matchedBatches?'以月度通用积分实扣及已记录各模型的费用占比估算 Medium 扣分，再折算 33,000 分会员月预算。输入含缓存，假设本机覆盖同期计费。':'按本机只有 Opus 5.5 Medium 请求时的同周期余额差折算每月 33,000 分，假设没有其他设备或额外充值。',
    evidence:`${lastEvidence}${intervals} 段变化；${targetRequests} 次 Medium 请求，${formatWanTokens(targetTokens)} Token，估计分摊 ${nfmt(chargedCredits)} 分。`};
}
function cursorKind(model){
  if(/^(?:cursor-)?grok-4[.-][567](?:[- .]|$)|^composer-2[.-]5(?:[- .]|$)/i.test(model))return 'auto';
  if(/^(?:claude|anthropic|gemini|gpt|openai|o[134]|muse)[- /]/i.test(model))return 'api';
  return null;
}
export function cursorReference(ledger,pool,workload=[]) {
  const kind=pool==='autoPercentUsed'?'auto':'api',referenceModel=kind==='auto'?grok:opus;
  const pending=reason=>({referenceModel,reason});
  if(ledger.rows.some(x=>!cursorKind(x.model)))return pending('账单包含尚未归属额度池的付费模型。');
  const rows=ledger.rows.filter(r=>cursorKind(r.model)===kind),pct=ledger[kind];
  if(!(pct>=1&&pct<100)||!rows.length)return pending('等待本账期至少 1% 的额度变化及对应订阅内扣费。');
  const charged=sum(rows,'cents'),budget=charged*100/pct;
  const target=rows.filter(r=>kind==='auto'?/^(?:cursor-)?grok-4[.-]7-high$/i.test(r.model):medium(r));
  if(target.length){
    const tokens=sum(target,'tokens'),cost=sum(target,'cents');
    return {referenceModel,capacity:Math.round(budget*tokens/cost),tokens,uncachedTokens:target.every(r=>Number.isSafeInteger(r.uncachedTokens))?sum(target,'uncachedTokens'):null,fullBudget:budget,sampleCharge:cost,budgetUnit:'cents',method:'用本账期该池实扣金额和已用比例反推满池金额，再按目标模型实扣金额与 Token 折算。',
      evidence:`池内累计 ${dollars(charged)} / ${Number(pct.toFixed(2))}%；${referenceModel} 共 ${sum(target,'requests')} 次，${formatWanTokens(tokens)} Token，实扣 ${dollars(cost)}。`};
  }
  // Cursor publishes uniform standard per-token rates for all effort levels.
  // https://cursor.com/docs/models/claude-opus-5-5 (2026-11-23, global standard tier).
  const composition=workload.filter(medium);
  if(kind==='api'&&composition.length&&composition.every(x=>Array.isArray(x.composition))){
    const rates=[4,5,0.2,20]; // USD / million, input / cache write / cache read / output
    const cents=composition.reduce((n,row)=>n+row.composition.reduce((sub,x,i)=>sub+x*rates[i]/10000,0),0);
    const tokens=sum(composition,'tokens');
    if(cents>0)return {referenceModel,capacity:Math.round(budget*tokens/cents),tokens,uncachedTokens:composition.reduce((n,r)=>n+r.composition[0]+r.composition[3],0),fullBudget:budget,sampleCharge:cents,budgetUnit:'cents',
      method:'本账期 Other Models 实扣金额 ÷ 已用比例。Cursor 还没有 Medium 实扣样本，采用本机 Cola 的同模型 Medium 输入、缓存和输出组合，按 Cursor 公布的全球标准价模拟。',
      evidence:`Cursor 池内 ${dollars(charged)} / ${Number(pct.toFixed(2))}%；跨应用样本 ${sum(composition,'requests')} 次，${formatWanTokens(tokens)} Token。每万 Token 单价为 $0.04 / $0.05 / $0.002 / $0.20。`};
  }
  return pending('账单暂缺该目标模型的实际扣费和 Token 组合。');
}
// A full week can be spent in hours. The panel rounds multi-day resets to
// hours and omits the clock at 100% remaining. Require a matching midpoint.
async function exhaustedMediumWeek(records,read) {
  const hour=3600000;
  for(let i=records.length-1;i>1;i--){
    const end=records[i];
    if(end.used!==100 || records[i-1].used===100 || !(end.reset>end.at))continue;
    const start=records.findLastIndex((r,j)=>j<i && r.used===0);
    if(start<0 || start>=i-1 || end.at-records[start].at>7*DAY)continue;
    const cycle=records.slice(start,i+1);
    if(cycle.some((r,j)=>j && (!Number.isFinite(r.used)||r.used<cycle[j-1].used||r.used>100||
        !(r.reset>r.at)||Math.abs(r.reset-end.reset)>hour)))continue;
    const mid=cycle.find(r=>r.used>=10 && r.used<=90);
    if(!mid)continue;
    const parts=[], issues=new Set();
    for(const [a,b] of [[cycle[0],mid],[mid,end]]){
      const ledger=await read({start:a.at+1,end:b.at});
      for(const issue of ledger.issues)issues.add(issue);
      const rows=ledger.rows.filter(r=>!/gemini/i.test(r.model));
      if(!rows.length || !rows.every(medium))return null;
      parts.push({tokens:sum(rows,'tokens'),output:sum(rows,'outputTokens'),requests:sum(rows,'requests'),spent:b.used-a.used,
        uncached:rows.every(r=>Number.isSafeInteger(r.uncachedTokens))?sum(rows,'uncachedTokens'):null});
    }
    if([...issues].some(x=>!/^\d+ 条生成记录缺少可核实的请求、Token 或时间$/.test(x)))return null;
    const tokens=sum(parts,'tokens'), estimates=parts.map(p=>p.tokens*100/p.spent);
    if(!(tokens>0) || Math.max(...estimates)>1.3*Math.min(...estimates))return null;
    const uncachedTokens=parts.every(p=>p.uncached!=null)?sum(parts,'uncached'):null;
    return {referenceModel:opus,capacity:tokens,tokens,spent:100,uncachedTokens,
      ...(Number.isFinite(sum(parts,'output'))?{outputTokens:sum(parts,'output')}:{}),
      range:[Math.min(...estimates),Math.max(...estimates)],
      samples:[{start:cycle[0].at+1,end:end.at,tokens,spent:100,uncachedTokens}],
      method:'最近一次周额度从满额到耗尽，按本机 Opus 5.5 Medium 去重请求估算，含缓存。假设同一账号、无其他设备或额外积分消耗。',
      evidence:'已用 0% → '+mid.used+'% → 100%，两段分别 '+parts.map(p=>nfmt(p.tokens)).join(' / ')+' Token，共 '+sum(parts,'requests')+' 次请求。'+(issues.size?'全库有未计量记录，未计入。':'')};
  }
  return null;
}

export async function antigravityClaudeReference(records,read) {
  if(records[0]?.pool==='claude-gpt-week'){
    const full=await exhaustedMediumWeek(records,read);
    if(full)return full;
  }
  const samples=[];
  const tolerance=3*60000; let first,previous,spent=0,tokens=0,requests=0,intervals=0;
  for(const r of records){
    if(!Number.isFinite(r.used)||r.used<0||r.used>100||!(r.reset>r.at)){
      first=previous=null;continue;
    }
    if(!first||Math.abs(first.reset-r.reset)>tolerance||r.at>=first.reset||r.used<previous.used){
      first=previous=r;continue;
    }
    previous=r;
    if(r.used-first.used<5 || r.used>=100)continue;
    const before=first;first=r;
    const ledger=await read({start:before.at+1,end:r.at});
    if(ledger.issues.length)continue;
    const rows=ledger.rows.filter(x=>!/gemini/i.test(x.model));
    if(!rows.length||!rows.every(medium))continue;
    samples.push({start:before.at+1,end:r.at,spent:r.used-before.used,tokens:sum(rows,'tokens'),
      uncachedTokens:rows.every(x=>Number.isSafeInteger(x.uncachedTokens))?sum(rows,'uncachedTokens'):null});
    spent+=r.used-before.used;tokens+=sum(rows,'tokens');requests+=sum(rows,'requests');intervals++;
  }
  if(!tokens||!spent)return {referenceModel:opus,reason:'等待同周期内 Claude/GPT 池下降至少 5 个百分点，且该区间的本机请求均能归属于 Opus 5.5 Medium。'};
  return {referenceModel:opus,capacity:Math.round(100*tokens/spent),tokens,spent,samples,
    method:'按同一重置周期内两次快照的变化反推。仅采用已记录到的第三方请求全部使用 Opus 5.5 Medium 的区间，假设本机始终使用该账号且无其他设备消耗。',
    evidence:`${intervals} 段快照共下降 ${Number(spent.toFixed(2))} 个百分点，${requests} 次本机请求，${formatWanTokens(tokens)} Token。`};
}

export function createReferenceCapacityReader(deps={}){
  const root=join(homedir(),'.cola');
  const localCola=deps.cola||((w)=>colaUsage(root,w,{withPricing:true}));
  const countAccounts=deps.colaAccountCount||(()=>readdir(join(root,'accounts'),{withFileTypes:true}).then(list=>list.filter(x=>x.isDirectory()).length));
  const memo=new Map();
  function once(key,fn){if(!memo.has(key))memo.set(key,Promise.resolve().then(fn));return memo.get(key);}
  return async(account,pool,history,now=Date.now())=>{
    const provider=account.providerId;
    const target=(provider==='cola'&&['cola-general','cola-total'].includes(pool.id))||(provider==='cursor'&&['apiPercentUsed','autoPercentUsed'].includes(pool.id))||
      (provider==='antigravity'&&['claude-gpt-h5','claude-gpt-week'].includes(pool.id));
    if(!target)return null;
    const referenceModel=pool.id==='autoPercentUsed'?grok:opus;
    const rows=history.filter(r=>r.id===account.id&&r.provider===provider&&r.plan===account.plan&&(r.pool===pool.id || (provider==='cola' && r.pool==='cola-total'))&&r.at<=now)
      .sort((a,b)=>a.at-b.at);
    try{
      if(provider==='cola'){
        if(await once('cola-account',countAccounts)!==1)return {referenceModel,reason:'本机 Cola 账户目录无法唯一对应余额快照。'};
        const batches=await once('cola-batches',async()=>{
          try{
            const dirs=(await readdir(join(root,'accounts'),{withFileTypes:true})).filter(x=>x.isDirectory());
            if(dirs.length!==1)return [];
            const key=createHash('sha256').update(dirs[0].name).digest('hex');
            const store=JSON.parse(await readFile(join(homedir(),'Library/Application Support/Quota Desk/cola-credit-evidence.json'),'utf8'));
            return store.filter(x=>x.accountKey===key&&x.accountId===account.id&&x.plan===account.plan&&x.at<=now&&
              x.generalUsed===x.memberUsed+x.rewardUsed&&x.memberUsed>=0&&x.memberUsed<=colaBudget&&x.rewardUsed>=0);
          }catch{return [];}
        });
        const generalRows=rows.filter(r=>r.pool==='cola-general' && r.base===colaBudget);
        const latestClosed=generalRows.filter(r=>Date.parse(r.resetDay+'T23:59:59')<now).at(-1)?.resetDay;
        const general=generalRows.filter(r=>r.resetDay===(latestClosed||generalRows.at(-1)?.resetDay));
        if(general.length>1){
          const latest=await colaReference(general,localCola);
          if(latest.capacity)return latest;
        }
        const old=rows.filter(r=>r.pool==='cola-total');
        // Mixed wallet deltas alone cannot establish general-credit consumption.
        return await colaReference(old.filter(r=>batches.some(b=>b.baselineAt===r.at)),localCola,batches);
      }
      if(provider==='antigravity')return await antigravityClaudeReference(rows.filter(r=>(r.capacitySubject||null)===(account.capacitySubject||null)),deps.antigravity||antigravityUsage);
      const ledger=await once('cursor-ledger',()=>deps.cursor?.(account));
      if(!ledger)return {referenceModel,transient:true,reason:'暂无本地账单，沿用上次估算。可在使用统计刷新 Grokbuild。'};
      if(ledger.plan!==account.plan||ledger.reset!==Date.parse(pool.resetsAt))
        return {referenceModel,reason:'当前 Cursor 账期或套餐与额度快照不同，请刷新该订阅。',transient:true};
      let usage=[];
      if(pool.id==='apiPercentUsed'&&!ledger.rows.some(medium)){
        const workload=await once('opus-profile',()=>localCola({start:now-30*DAY,end:now})).catch(()=>null);
        if(workload&&!workload.issues.length)usage=workload.rows;
      }
      return cursorReference(ledger,pool.id,usage);
    }catch{
      return {referenceModel,reason:'本次未能完整核对额度与模型账单，下一次刷新时重试。',transient:true};
    }
  };
}

// Completed individual Cursor cycle. A final request can go over the limit,
// so use the uncapped checkpoint, not the sum billed at 100%.
export function cursorCompletedMonth(account,record) {
  const pool=account.pools?.find(p=>p.id==='apiPercentUsed');
  if(!pool || account.providerId!=='cursor' || account.source!=='cursor' ||
     record?.version!==1 || record.id!==account.id || record.plan!==account.plan ||
     (account.capacitySubject??null)!==record.subject || record.nextReset!==Date.parse(pool.resetsAt))return [];
  const {start,end,beforeAt,beforeUsed,beforeCents,finalAt,finalUsed,totalCents,composition,rates,requests}=record;
  const days=(end-start)/DAY;
  if(!(days>=28 && days<=31 && start<=beforeAt && beforeAt<finalAt && finalAt<end &&
       end<record.nextReset && beforeUsed>=5 && beforeUsed<100 && finalUsed===100 &&
       Number.isSafeInteger(beforeCents) && beforeCents>0 && Number.isSafeInteger(requests) && requests>0))return [];
  const budget=Math.round(beforeCents*100/beforeUsed);
  if(!(totalCents>=budget) || !Array.isArray(composition) || composition.length!==4 ||
     !composition.every(n=>Number.isSafeInteger(n)&&n>=0) || !Array.isArray(rates) ||
     rates.length!==4 || !rates.every(n=>Number.isFinite(n)&&n>0))return [];
  const cost=composition.reduce((n,v,i)=>n+v*rates[i]/10000,0);
  const tokens=composition.reduce((a,b)=>a+b,0);
  if(!(cost>0))return [];
  const capacity=Math.round(budget*tokens/cost);
  const weeklyEquivalent=Math.round(capacity*7/days);
  return [{pool:pool.id,bucket:'month',referenceModel:opus,capacity,weeklyEquivalent,
    fullBudget:budget,budgetUnit:'cents',tokens,uncachedTokens:composition[0]+composition[3],outputTokens:composition[3],cacheWriteTokens:composition[1],
    cycleEnd:end,capacityBasis:'cursor-closed-month',
    method:'上个账期 Other Models 已用满。按封顶前扣费比例反推满池金额。Cursor 无 Medium 实扣，按同账期 Antigravity 的 Opus 5.5 Medium 输入、缓存和输出构成跨应用模拟，含缓存。',
    evidence:'月池 '+dollars(beforeCents)+' ÷ '+beforeUsed.toFixed(2)+'% = '+dollars(budget)+'。不计封顶溢出。按 '+requests+' 次请求、每百万 Token 输入 / 写缓存 / 读缓存 / 输出分别 $'+rates.join(' / $')+' 估算。按上期 '+days+' 天折算每周 '+formatWanTokens(weeklyEquivalent)+' Token，不单独重置。'}];
}

// Reprice the observed Grok mix at 4.7 rates, then express that budget in
// tokens with the observed High prompt/cache/output mix. Never count Grok Bot.
export function cursorGrokMonth(account,record){
  const current=account.pools?.find(p=>p.id==='autoPercentUsed');
  if(!current || account.providerId!=='cursor'||account.source!=='cursor'||!record ||
     account.id!==record.id || account.plan!==record.plan || (account.capacitySubject??null)!==record.subject ||
     Date.parse(current.resetsAt)!==record.nextReset || !(record.start<record.end && record.end<record.reset &&
     record.reset<record.nextReset && record.reset-record.start<=31*DAY && record.spent>=5 && record.spent<100))return [];
  const rows=record.rows?.filter(r=>/^(cursor-)?grok-4[.-]7[- .]/i.test(r.model))||[];
  const high=rows.filter(r=>/^(cursor-)?grok-4[.-]7-high$/i.test(r.model));
  if(!high.length||!rows.every(r=>[r.tokens,r.uncachedTokens,r.outputTokens].every(x=>Number.isSafeInteger(x)&&x>=0)
    && r.tokens>0 && r.tokens>=r.uncachedTokens && r.uncachedTokens>=r.outputTokens))return [];
  const cost=r=>(r.tokens-r.uncachedTokens)*.5+(r.uncachedTokens-r.outputTokens)*2+r.outputTokens*6;
  const total=rs=>rs.reduce((n,r)=>n+cost(r),0);
  const tokens=sum(high,'tokens');
  return [{pool:current.id,bucket:'month',capacity:Math.round(100*total(rows)/record.spent*tokens/total(high)),
    referenceModel:grok,tokens,uncachedTokens:sum(high,'uncachedTokens'),outputTokens:sum(high,'outputTokens'),
    spent:record.spent,method:'上个账期 Grok 4.7 混合档位按 API 价模拟，按 High 实测输入、缓存及输出比例换算。排除 Grok Bot、Auto 和未归属项，可能偏低。',
    evidence:sum(rows,'tokens').toLocaleString('en-US')+' Token，Cursor Models 同期扣额 '+record.spent.toFixed(2)+' 个百分点。'}];
}

