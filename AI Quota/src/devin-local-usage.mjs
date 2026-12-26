import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';

const count=n=>Number.isSafeInteger(n)&&n>=0;
// Extract only metering metadata with SQLite JSON functions; chat text stays in the database.
export async function devinLocalUsage(window, home=homedir(), options={}) {
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(join(home,'.local/share/devin/cli/sessions.db'),{readOnly:true});
  try {
    const rows=db.prepare(`SELECT
      json_extract(chat_message,'$.message_id') AS messageId,
      json_extract(chat_message,'$.metadata.request_id') AS requestId,
      json_extract(chat_message,'$.metadata.generation_model') AS model,
      json_extract(chat_message,'$.metadata.created_at') AS completedAt,
      json_extract(chat_message,'$.metadata.metrics') AS metrics
      FROM message_nodes
      WHERE json_extract(chat_message,'$.role')='assistant'
      AND json_type(chat_message,'$.metadata.metrics.input_tokens') IN ('integer','real')`).all();
    return aggregateDevinRequests(rows.map(r=>({...r,metrics:JSON.parse(r.metrics)})),window,options);
  } finally {db.close();}
}

export function aggregateDevinRequests(records,{start,end},{fingerprintModels}={}) {
  const requests=new Map(), conflicted=new Set();let invalid=0,duplicates=0;
  const requestByMessage=new Map(records.filter(r=>r.messageId&&r.requestId).map(r=>[r.messageId,r.requestId]));
  for(const raw of records) {
    const time=Date.parse(raw.completedAt);
    // A node may have been copied much later than generation: never use node.created_at.
    if(!Number.isFinite(time)){invalid++;continue;}
    if(time<start||time>end)continue;
    const id=raw.requestId||requestByMessage.get(raw.messageId)||raw.messageId,m=raw.metrics||{};
    const parts=[m.input_tokens,m.cache_read_tokens??0,m.cache_creation_tokens??0];
    const computed=parts.reduce((a,b)=>a+b,0);
    const input=m.context_input_tokens??computed;
    if(!id || typeof id!=='string' || !count(input)||!count(m.output_tokens)||!parts.every(count)||input!==computed || !count(input+m.output_tokens)) {invalid++;continue;}
    const model=typeof raw.model==='string'&&raw.model?raw.model:'未标注模型';
    const event={time,model,inputUncached:parts[0],cacheRead:parts[1],cacheWrite:parts[2],inputTokens:input,outputTokens:m.output_tokens,tokens:input+m.output_tokens};
    // Deliberately ignore derived floating-point rate fields: they differ after JSON round trips.
    const fingerprint=JSON.stringify(event);
    if(requests.has(id)) {
      duplicates++;
      if(requests.get(id).fingerprint!==fingerprint)conflicted.add(id);
      continue;
    }
    const hasTiming=Number.isFinite(m.total_time_ms)&&Number.isFinite(m.ttft_ms)&&m.ttft_ms>=0&&m.total_time_ms>m.ttft_ms&&m.output_tokens>1;
    requests.set(id,{...event,fingerprint,timedTokens:hasTiming?m.output_tokens-1:0,timedMs:hasTiming?m.total_time_ms-m.ttft_ms:0});
  }
  const groups=new Map();
  const fingerprints = fingerprintModels ? [] : null;
  for(const [id,r] of requests) {
    if(conflicted.has(id))continue;
    if (fingerprints && fingerprintModels.includes(r.model)) fingerprints.push(JSON.stringify([id,r.fingerprint]));
    const date=new Date(r.time+28800000).toISOString().slice(0,10),key=JSON.stringify([date,r.model]);
    const g=groups.get(key)||{date,model:r.model,requests:0,tokens:0,inputTokens:0,inputUncached:0,cacheRead:0,cacheWrite:0,outputTokens:0,timedTokens:0,timedMs:0};
    g.requests++;
    g.uncachedTokens=(g.uncachedTokens||0)+r.inputUncached+r.outputTokens;
    for(const f of ['tokens','inputTokens','inputUncached','cacheRead','cacheWrite','outputTokens','timedTokens','timedMs'])g[f]+=r[f];
    groups.set(key,g);
  }
  const issues=[];
  if(invalid)issues.push(`${invalid} 条计量记录缺失时间或字段不一致，未计入`);
  if(conflicted.size)issues.push(`${conflicted.size} 个请求的 Token 副本冲突，未计入`);
  return {rows:[...groups.values()].sort((a,b)=>a.date.localeCompare(b.date)||a.model.localeCompare(b.model)),usageAvailable:true,issues,
    localMetering:{source:'Devin Desktop / CLI 共用会话库',uniqueRequests:requests.size-conflicted.size,duplicateCopies:duplicates,invalidRows:invalid,conflictingRequests:conflicted.size,includesCache:true,cloudCoverage:false,
      ...(fingerprints ? {requestFingerprint:createHash('sha256').update(JSON.stringify(fingerprints.sort())).digest('hex')} : {})}};
}
