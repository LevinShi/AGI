import {createReadStream} from 'node:fs';
import {readdir} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {singaporeDay} from './codex-usage.mjs';

// Only wire step.end records are billable model responses. usage.record and
// turn totals repeat these counts and must not be added a second time.
export function aggregateKimiRequests(records,{start,end}) {
  const seen=new Map(),conflicts=new Set(),groups=new Map();let invalid=0,duplicates=0;
  for(const r of records){
    if(!Number.isFinite(r.time)||r.time<start||r.time>end)continue;
    const u=r.usage||{},parts=['inputOther','inputCacheRead','inputCacheCreation','output'].map(k=>u[k]);
    if(!r.id||!parts.every(n=>Number.isSafeInteger(n)&&n>=0)){invalid++;continue;}
    const fingerprint=JSON.stringify([r.time,r.model,parts]);
    if(seen.has(r.id)){duplicates++;if(seen.get(r.id).fingerprint!==fingerprint)conflicts.add(r.id);continue;}
    seen.set(r.id,{...r,fingerprint,tokens:parts.reduce((a,b)=>a+b,0)});
  }
  for(const [id,r] of seen){
    if(conflicts.has(id))continue;
    const date=singaporeDay(r.time),model=r.model||'未标注模型',key=JSON.stringify([date,model]);
    const row=groups.get(key)||{date,model,tokens:0,requests:0,timedTokens:0,timedMs:0};
    row.uncachedTokens=(row.uncachedTokens||0)+r.usage.inputOther+r.usage.output;
    row.tokens+=r.tokens;row.requests++;
    if(r.duration>0&&r.usage.output>1){row.timedTokens+=r.usage.output-1;row.timedMs+=r.duration;}
    groups.set(key,row);
  }
  return {rows:[...groups.values()],usageAvailable:true,issues:[...(invalid?[`${invalid} 条 Kimi 计量不完整，未计入`]:[]),...(conflicts.size?[`${conflicts.size} 个 Kimi 请求副本冲突，未计入`]:[])],
    coverageNote:'Kimi Code 本机逐请求日志；未覆盖 Kimi 网页聊天及其他设备',localMetering:{duplicateCopies:duplicates,conflictingRequests:conflicts.size}};
}
export async function kimiUsage(window,root=join(homedir(),'.kimi-code','sessions')) {
  const files=[];
  async function walk(dir){for(const f of await readdir(dir,{withFileTypes:true})){if(f.isDirectory())await walk(join(dir,f.name));else if(f.name==='wire.jsonl')files.push(join(dir,f.name));}}
  await walk(root);const records=[];
  for(const file of files){
    const input=createReadStream(file,{encoding:'utf8'}),lines=createInterface({input,crlfDelay:Infinity});let model='未标注模型';
    try{for await(const line of lines){
      if(!/"type"\s*:\s*"(?:profile.bind|usage.record|context.append_loop_event)"/.test(line.slice(0,200)))continue;
      const r=JSON.parse(line);
      if(r.type==='profile.bind')model=r.modelAlias||model;
      if(r.type==='usage.record')model=r.model||model;
      const e=r.event;
      if(r.type==='context.append_loop_event'&&e?.type==='step.end'&&e.usage)
        records.push({id:e.messageId,time:r.time,model,usage:e.usage,duration:e.llmServerDecodeMs??e.llmStreamDurationMs});
    }}finally{lines.close();input.destroy();}
  }
  if(!files.length)throw Error('No Kimi usage log');
  return aggregateKimiRequests(records,window);
}
