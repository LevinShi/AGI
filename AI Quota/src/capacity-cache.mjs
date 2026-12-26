import {readFile, writeFile, rename, mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';
import {randomUUID, createHash} from 'node:crypto';
import {gradeEstimate} from './domain.js';
import {accountName} from './catalog.js';

const basisVersion = 'reference-v1';
const modelSpecific = new Set(['chatgpt','minimax','zcode']);
const expiresMs = 24 * 3600000;
const transient = item => item.transient === true || /本次读取失败|读取超时|暂时不可用/.test(item.reason || '');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function writePrivateJson(file, text) {
  await mkdir(dirname(file), {recursive:true, mode:0o700});
  const temp = file + '.' + randomUUID() + '.tmp';
  await writeFile(temp, text, {mode:0o600, flag:'wx'});
  await rename(temp, file);
}

function context(account, accounts, samples) {
  const pools = (account.pools || []).map(p => [p.id, p.scope, p.bucket, p.limit, p.period]).sort();
  const siblings = accounts.filter(a => a.providerId === account.providerId).map(a=>a.id).sort();
  const modelBasis = account.providerId==='antigravity' ? 'gemini-week-v5' : ['gemini','geminipro','hark'].includes(account.providerId)?'paired-text-v2': account.providerId==='chatgpt' ? 'codex-full-week-v5' : account.providerId==='cola'?'general-33k-v3':account.providerId==='zcode'?'latest-period-v3': ['minimax','devin'].includes(account.providerId)?'pricing-split-v1': modelSpecific.has(account.providerId) ? 'model-specific-v2' : basisVersion;
  const basis = digest([modelBasis, account.id, account.providerId, siblings, account.plan,
    account.source, account.capacitySubject, account.monthlyBase, pools]);
  const times = [...new Set(samples.map(s => s.at).filter(Number.isFinite))].sort((a,b)=>a-b);
  return {basis,
    sampleCount:times.length, tokenSampleCount:new Set(samples.filter(s=>Number.isSafeInteger(s.capacityTokens)).map(s=>s.at)).size,
    firstSampleAt:times.length ? new Date(times[0]).toISOString() : null,
    lastSampleAt:times.length ? new Date(times.at(-1)).toISOString() : null};
}

function retainEstimates(row, previous, at) {
  const last = new Map((previous?.items || []).map(item => [item.pool,item]));
  return {...row, items:row.items.map(item => {
    if (item.capacity > 0) return {...item, updatedAt:at};
    const good = last.get(item.pool);
    if (good?.capacity > 0 && transient(item) && good.referenceModel === item.referenceModel) {
      return {...good, stale:true, reason:item.reason};
    }
    return item;
  })};
}

// Works on cached ledger samples too, without reopening Cursor or MiniMax.
export function latestWeeklyItem(item,now){
  const duration=7*86400000;
  if(item.bucket!=='week' || !Array.isArray(item.samples))return item;
  const valid=item.samples.filter(w=>w.start+duration<=now && w.end>w.start && w.end<=w.start+duration &&
    w.spent>=5 && w.spent<=100 && Number.isSafeInteger(w.tokens) && w.tokens>0)
    .sort((a,b)=>b.start-a.start);
  const samples=[];
  for(const w of valid)if(!samples.length||w.start+duration<=samples.at(-1).start)samples.push(w);
  if(!samples.length)return item;
  const tokens=samples.reduce((n,s)=>n+s.tokens,0),spent=samples.reduce((n,s)=>n+s.spent,0);
  // Recompute the cache split and bounds only for the retained cycles.
  const {range,uncachedTokens,outputTokens,...rest}=item;
  return {...rest,capacity:Math.round(tokens*100/spent),tokens,spent,samples,cycleEnd:samples[0].start+duration};
}

// Only the latest closed period can qualify. A sparse period must not
// silently fall back to a better sampled, older period.
export function closedUsage(samples, now) {
  const day=86400000, last=new Map();
  for(const s of samples){
    const span=s.bucket==='week'?7*day:s.bucket==='month'?31*day:0;
    if(!span || !Number.isFinite(s.reset) || !Number.isFinite(s.at) ||
       s.reset>now || now-s.reset>=span || s.at>=s.reset || s.reset-s.at>span ||
       !Number.isFinite(s.used) || s.used<0 || s.used>100) continue;
    if(!last.has(s.pool) || last.get(s.pool).at<s.at) last.set(s.pool,s);
  }
  return [...last.values()].filter(s=>s.used===100 || s.reset-s.at<=day)
    .map(({pool,bucket,reset,at,used})=>({pool,bucket,reset,at,percent:used}));
}

export async function createCapacityCache({path, snapshot, calculate, historical=()=>[], now=Date.now, concurrency=3}) {
  let entries = new Map(), writing = Promise.resolve(), closed = false;
  const scheduled = new Map();
  let running = 0, batch, finish;
  try {
    const data = JSON.parse(await readFile(path, 'utf8'));
    if (data.version === basisVersion && Array.isArray(data.entries)) entries = new Map(data.entries);
  } catch { /* Estimates can be rebuilt from the separate sample history. */ }
  function persist() {
    const text = JSON.stringify({version:basisVersion, entries:[...entries]});
    writing = writing.catch(()=>{}).then(()=>writePrivateJson(path,text));
    writing.catch(()=>{});
    return writing;
  }
  function queue() {
    const priority = job => ['devin','gemini','geminipro'].includes(job.account.providerId) ? 0 : 1;
    for (const job of [...scheduled.values()].sort((a,b)=>priority(a)-priority(b))) {
      if (running >= concurrency || closed) return;
      if (job.started) continue;
      job.started = true;
      running++;
      Promise.resolve().then(async () => {
        const {account, accounts, history, ctx} = job, id = account.id;
        const active = snapshot();
        const matching = active.accounts.find(a => a.id === id && a.visible !== false && usable(a));
        if (!matching || context(matching,active.accounts,[]).basis !== ctx.basis) return;
        const previous = entries.get(id)?.basis === ctx.basis ? entries.get(id).row : undefined;
        const at = new Date(now()).toISOString();
        let row;
        try {
          row = await calculate(accounts,history,now(),id,job.force);
          if (!row || row.id !== id || !Array.isArray(row.items)) throw Error('unavailable');
          row = retainEstimates(row,previous,at);
        } catch {
          const reason = '用量来源本次读取失败，可稍后重新估算。';
          row = {id, items:(previous?.items || []).map(item=>({...item, stale:item.capacity > 0, reason})), reason};
        }
        if (closed) return;
        const current = snapshot();
        const currentAccount = current.accounts.find(a => a.id === id && a.visible !== false && usable(a));
        if (!currentAccount || context(currentAccount,current.accounts,[]).basis !== ctx.basis) return;
        row={...row,items:row.items.map(i=>gradeEstimate(i,job.account.providerId))};
        entries.set(id,{basis:ctx.basis,at:now(),row,splitChecked:true});
        await persist();
      }).catch(()=>{}).finally(()=>{
        running--;
        scheduled.delete(job.account.id);
        if(!scheduled.size && finish)finish();
        queue();
      });
    }
  }
  function usable(a) {
    return a.pools?.length && a.capacityEnabled !== false && !['none','demo','manual'].includes(a.source) && (a.connection?.status === 'ready' || (['cue','cola'].includes(a.providerId) && a.source===a.providerId && a.connection?.status==='error'));
  }
  function project({force=false, schedule=true}={}) {
    const {accounts,history} = snapshot();
    const visible = accounts.filter(a => a.visible !== false);
    if (schedule) {
      let removed = false;
      for (const id of entries.keys()) {
        if (!accounts.some(a=>a.id===id)) { entries.delete(id); removed = true; }
      }
      if (removed) persist();
    }
    const rows = visible.map(account => {
      const samples = history.filter(s => s.id === account.id && s.plan === account.plan && s.provider === account.providerId && (s.capacitySubject || '') === (account.capacitySubject || ''));
      const ctx = context(account,accounts,samples);
      const entry = entries.get(account.id);
      const cached = entry?.basis === ctx.basis ? entry : null;
      const age = cached ? now()-cached.at : Infinity;
      const freshPair=account.providerId==='muse' && account.pools.some(p=>p.visiblePair) ||
        account.providerId==='antigravity' && account.connection.status==='ready';
      const due = !cached || (freshPair && Date.parse(account.observedAt)>cached.at) || force || age >= expiresMs || (account.providerId==='zcode' && !cached.splitChecked) || (cached.row.items||[]).some(i=>i.capacity>0 && !Object.hasOwn(i,'tier'));
      if (schedule && !closed && !scheduled.has(account.id) && usable(account) && due) {
        scheduled.set(account.id,{account,accounts,history,ctx,force,started:false});
      }
      const pending = scheduled.has(account.id);
      const offline = account.capacityEnabled === false || ['auth_required','error','disconnected','paused'].includes(account.connection?.status);
      let row = cached?.row;
      if(row && ['grokbot','minimax'].includes(account.providerId))
        row={...row,items:row.items.map(item=>latestWeeklyItem(item,now()))};
      if (offline && row) {
        const reason = '额度来源尚未恢复，此估算使用上次成功的额度读数。';
        row = {...row,items:row.items.map(item=>item.capacity>0?{...item,stale:true,reason}:item)};
      }
      const fallback=historical(account);
      if (fallback.length && accounts.filter(a=>a.providerId===account.providerId).length===1) {
        const items=new Map((row?.items||[]).map(item=>[item.pool,item]));
        for (const item of fallback) {
          const live=items.get(item.pool);
          const replacesSimulation=item.capacityBasis==='cursor-closed-month' && live?.basis==='跨应用模拟';
          if (account.pools.some(p=>p.id===item.pool) && (!(live?.capacity>0) || replacesSimulation)) items.set(item.pool,item);
        }
        row={...row,items:[...items.values()]};
      }
      if(row)row={...row,items:row.items.map(item=>gradeEstimate({...item,...(age>=expiresMs&&!pending&&item.capacityBasis!=='cursor-closed-month'?{stale:true}:{})},account.providerId))};
      return {...(row || {items:[],reason:pending?'正在核对历史用量和额度快照。':offline?'等待读取有效的订阅额度。':'等待读取周期额度。'}),
        id:account.id,name:accountName(account),alias:account.alias,pending,updatedAt:cached?new Date(cached.at).toISOString():null,
        utilization:closedUsage(samples,now()),sampleCount:ctx.sampleCount,tokenSampleCount:ctx.tokenSampleCount,firstSampleAt:ctx.firstSampleAt,lastSampleAt:ctx.lastSampleAt};
    });
    if (schedule) queue();
    const refreshing = rows.filter(a=>a.pending).map(a=>a.id);
    return {accounts:rows, refreshing, pending:refreshing.length>0, generatedAt:new Date(now()).toISOString()};
  }
  const report = (options={}) => project({...options, schedule:true});
  const peek = () => project({force:false, schedule:false});
  // A manual batch is shared across windows. The caller awaits one final report.
  function recalculate(){
    if(batch)return batch;
    const result=report({force:true});
    if(!result.pending)return Promise.resolve(result);
    batch=new Promise(resolve=>{finish=resolve;}).then(peek).finally(()=>{batch=null;finish=null;});
    return batch;
  }
  return {report, peek, recalculate, async close(){ closed=true;finish?.(); await writing.catch(()=>{}); }};
}
