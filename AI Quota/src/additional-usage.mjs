import {readdir} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {percentOf} from './domain.js';
import {singaporeDay} from './codex-usage.mjs';

export async function colaUsage(root, window, {withPricing=false}={}) {
  const issues = new Set(), requests = new Map(), conflicts = new Set();
  async function entries(path, optional = false) {
    try { return await readdir(path, {withFileTypes:true}); }
    catch (error) {
      if (!optional || error.code !== 'ENOENT') issues.add('部分 Cola 会话目录无法读取');
      return null;
    }
  }
  // Current Cola releases keep one sessions directory per account. Migrated
  // installations can retain the same response in both this and the old layout.
  const accounts = await entries(join(root,'accounts'), true);
  const directories = (accounts || []).filter(item => item.isDirectory())
    .map(item => join(root,'accounts',item.name,'sessions'));
  directories.push(join(root,'sessions'));
  let readable = false;
  for (const directory of directories) {
    const sessions = await entries(directory, true);
    if (!sessions) continue;
    readable = true;
    for (const session of sessions.filter(item => item.isDirectory())) {
      const dir = join(directory,session.name);
      const files = await entries(dir);
      for (const file of files || []) {
        if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
        const input = createReadStream(join(dir,file.name),{encoding:'utf8'});
        const lines = createInterface({input,crlfDelay:Infinity});
        try {
          for await (const line of lines) {
            if (!line.includes('"usage"')) continue;
            let event;
            try { event = JSON.parse(line); }
            catch { issues.add('部分 Cola 用量记录不完整'); continue; }
            const msg = event?.message, time = Date.parse(event?.timestamp);
            if (msg?.role !== 'assistant' || !msg.usage || time < window.start || time > window.end) continue;
            const tokens = msg.usage.totalTokens;
            if (tokens === 0) continue;
            if (!Number.isFinite(time) || !Number.isSafeInteger(tokens) || tokens < 0 || !(msg.responseId || event.id)) {
              issues.add('部分 Cola 请求缺少可核对的计量字段'); continue;
            }
            const key = JSON.stringify([msg.provider, msg.responseId || [event.id,time]]);
            const date = singaporeDay(time), actual = msg.responseModel || null;
            const prior = requests.get(key);
            const composition=withPricing ? ['input','cacheWrite','cacheRead','output'].map(k=>msg.usage[k]) : null;
            const effort=String(msg.thinkingLevel||'').trim().toLowerCase();
            const charge=msg.usage?.cost?.total;
            const cost=Number.isFinite(charge)&&charge>=0 ? charge : null;
            if (prior && (prior.date !== date || prior.tokens !== tokens || (actual && prior.actual && prior.actual !== actual) || (withPricing && (prior.cost!==cost || prior.effort!==effort)))) {
              conflicts.add(key);
            } else if (!prior || (!prior.actual && actual)) {
              requests.set(key, {date,tokens,actual,effort,cost,composition,model:actual || msg.model || '未知模型'});
            }
          }
        } catch { issues.add('部分 Cola 会话文件无法读取'); }
        finally { lines.close(); input.destroy(); }
      }
    }
  }
  if (!readable) issues.add('未找到可读取的 Cola 本机会话目录');
  if (conflicts.size) issues.add('同一 Cola 响应存在计量冲突，已排除冲突记录');
  const totals = new Map();
  for (const [id,{date,model,tokens,cost,effort,composition}] of requests) {
    if (conflicts.has(id)) continue;
    const key = JSON.stringify(withPricing?[date,model,effort]:[date,model]);
    const row = totals.get(key) || {date,model,tokens:0,requests:0,...(withPricing?{effort,cost:0,composition:[0,0,0,0]}:{})};
    if(withPricing)row.cost=row.cost===null||cost===null?null:row.cost+cost;
    if(withPricing&&row.composition){
      if(composition.every(n=>Number.isSafeInteger(n)&&n>=0) && composition.reduce((sum,n)=>sum+n,0)===tokens)
        composition.forEach((n,i)=>row.composition[i]+=n);
      else row.composition=null;
    }
    row.tokens += tokens; row.requests++; totals.set(key,row);
  }
  return {rows:[...totals.values()],issues:[...issues],usageAvailable:totals.size>0 || (readable && !issues.size),
    coverageNote:'Cola · 后台读取这台 Mac 各账户的新旧会话日志，按响应去重。优先显示实际响应模型，旧记录仅有路由标识时保留原名。'};
}

export function quotaObservations(previous,accounts,now) {
  const first=singaporeDay(now-29*86400000), days=new Map();
  function add(record) {
    const key=JSON.stringify([record.id,record.date,record.pool]);
    if(record.date>=first && (!days.has(key)||record.at>days.get(key).at))days.set(key,record);
  }
  for(const record of previous) add(record);
  for(const a of accounts) {
    if(!['muse','gemini','geminipro','antigravity','cue','hark'].includes(a.providerId) || !['muse','gemini','geminipro','antigravity','cue','hark','pagecopy'].includes(a.source))continue;
    const time=Date.parse(a.observedAt);
    if(!Number.isFinite(time)||time>now)continue;
    for(const p of a.pools){
      if(p.refreshFailed)continue;
      const remaining=percentOf(p);
      if(!Number.isFinite(remaining))continue;
      add({id:a.id,agent:a.providerId,date:singaporeDay(time),at:a.observedAt,
        pool:p.id,label:p.label,used:100-remaining,source:a.source});
    }
  }
  return [...days.values()];
}

export function grokBillModel(model) {
  return /^grok-bot(?:$|[-/])/i.test(model);
}

export function splitBillReader(query,now) {
  const pending=new Map(),cache=new Map();
  return async(agent,w,refresh)=>{
    const key=JSON.stringify([w.first,w.today]),last=cache.get(key);
    if(!pending.has(key)&&(refresh||!last||now()-last.at>=300000)){
      pending.set(key,query(w).then(rows=>{cache.set(key,{rows,at:now()});return rows;}).finally(()=>pending.delete(key)));
    }
    const rows=pending.has(key)?await pending.get(key):last.rows;
    return {rows:rows.filter(row=>grokBillModel(row.model)===(agent==='Grok Bot')),issues:[]};
  };
}
