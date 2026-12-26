import {readdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {Worker, parentPort, workerData} from 'node:worker_threads';
import {singaporeDay} from './codex-usage.mjs';

// Field numbers below are from the installed client's CortexStepGeneratorMetadata,
// ChatModelMetadata, ModelUsageStats and CortexStepMetadata protobuf descriptors.
// Decode only the requested fields; skip prompt bodies, tool arguments and headers.
function varint(bytes, cursor) {
  let value=0;
  for(let shift=0;shift<70 && cursor.i<bytes.length;shift+=7){
    const byte=bytes[cursor.i++];
    value+=(byte&127)*2**shift;
    if(byte<128)return value;
  }
  throw Error('无效计量字段');
}
function fields(bytes, wanted) {
  const cursor={i:0}, data={};
  while(bytes && cursor.i<bytes.length){
    const tag=varint(bytes,cursor), n=Math.floor(tag/8), wire=tag%8;
    if(!n)throw Error('无效计量字段');
    if(wire===0){
      const value=varint(bytes,cursor);
      if(wanted.includes(n))data[n]=value;
    } else if(wire===2){
      const length=varint(bytes,cursor),end=cursor.i+length;
      if(end>bytes.length)throw Error('计量记录不完整');
      if(wanted.includes(n))data[n]=bytes.subarray(cursor.i,end);
      cursor.i=end;
    } else if(wire===1||wire===5){cursor.i+=wire===1?8:4;}
    else throw Error('不支持的计量格式');
    if(cursor.i>bytes.length)throw Error('计量记录不完整');
  }
  return data;
}
const count=n=>Number.isSafeInteger(n)&&n>=0;
function milliseconds(bytes) {
  const parts=fields(bytes,[1,2]);
  if(!bytes || !count(parts[1]??0) || !count(parts[2]??0) || parts[2]>=1e9)return null;
  return (parts[1]??0)*1000+(parts[2]??0)/1e6;
}
const str=bytes=>bytes instanceof Uint8Array?Buffer.from(bytes).toString('utf8'):'';

function readGeneration(bytes, stepMetadata) {
  const generator=fields(bytes,[1,2,7]);
  if(generator[7])return null; // Injected responses have no model request.
  const chat=fields(generator[1],[4,9,12,19,21]);
  const usage=fields(chat[4],[2,3,4,5,7,11,12]);
  const id=str(usage[11]) || str(usage[12]) || str(usage[7]);
  const model=str(chat[19]) || str(chat[21]) || '未标注模型';
  const parts=[usage[2]??0,usage[3]??0,usage[4]??0,usage[5]??0];
  if(!id || !parts.every(count) || !parts.some(n=>n>0))throw Error('缺少逐请求计量');
  const [input,output,cacheWrite,cacheRead]=parts;
  const tokens=input+cacheWrite+cacheRead+output;
  if(!count(tokens))throw Error('无效 Token');
  const started=fields(chat[9],[4]);
  let time=milliseconds(started[4]);
  if(!time && generator[2]?.length){
    // Generated steps share a response. Use the first linked step's creation time.
    const first=varint(generator[2],{i:0});
    time=milliseconds(fields(stepMetadata.get(first)?.metadata,[1])[1]);
  }
  if(!time || !Number.isFinite(new Date(time).getTime()))throw Error('缺少生成时间');
  const duration=milliseconds(chat[12]);
  return {id,model,time,tokens,output,duration,uncachedTokens:input+output};
}

async function readLocalUsage({start,end,geminiBoundary},directory) {
  const {DatabaseSync}=await import('node:sqlite');
  const requests=new Map(),conflicts=new Set(),rows=new Map(),issues=[];
  let databases=0,unreadable=0,skipped=0;
  const coverageNote='Antigravity · 按本机会话生成时间归入新加坡日，输入含缓存读写，输出含思考。记录按响应去重，无法区分本机曾登录的账号。';
  let entries;
  try{entries=await readdir(directory,{withFileTypes:true});}catch{
    return {rows:[],usageAvailable:false,issues:['未找到可读取的 Antigravity 本机会话目录。'],coverageNote};
  }
  for(const entry of entries){
    if(!entry.isFile()||!entry.name.endsWith('.db'))continue;
    let db;
    try{
      db=new DatabaseSync(join(directory,entry.name),{readOnly:true});
      db.exec('PRAGMA busy_timeout=2000; BEGIN');
      const step=db.prepare('SELECT metadata FROM steps WHERE idx=?');
      const generations=db.prepare('SELECT data FROM gen_metadata ORDER BY idx');
      for(const row of generations.iterate()){
        let record;
        try{record=readGeneration(row.data,step);}catch{skipped++;continue;}
        if(!record || record.time<start || record.time>end)continue;
        const prior=requests.get(record.id);
        if(!prior)requests.set(record.id,record);
        else if(prior.tokens!==record.tokens || prior.model!==record.model || singaporeDay(prior.time)!==singaporeDay(record.time))conflicts.add(record.id);
      }
      databases++;
    }catch{unreadable++;}
    finally{db?.close();}
  }
  const counts = {early:0,center:0,late:0};
  for(const record of requests.values()){
    if(conflicts.has(record.id))continue;
    if (geminiBoundary && /gemini/i.test(record.model)) {
      counts.early += record.tokens;
      if (record.time >= geminiBoundary.start) counts.center += record.tokens;
      if (record.time >= geminiBoundary.start + geminiBoundary.tolerance) counts.late += record.tokens;
    }
    const date=singaporeDay(record.time),key=JSON.stringify([date,record.model]);
    const group=rows.get(key)??{date,model:record.model,tokens:0,requests:0,timedMs:0,timedTokens:0};
    if(Number.isSafeInteger(record.uncachedTokens)&&(!group.requests||group.uncachedTokens!=null))
      group.uncachedTokens=(group.uncachedTokens||0)+record.uncachedTokens;
    else delete group.uncachedTokens;
    group.outputTokens=(group.outputTokens||0)+record.output;
    group.tokens+=record.tokens;group.requests++;
    if(record.duration>0 && record.output>1){
      group.timedMs+=record.duration;group.timedTokens+=record.output-1;
    }
    rows.set(key,group);
  }
  if(unreadable)issues.push(unreadable+' 个本机会话库无法读取或缺少计量表');
  if(skipped)issues.push(skipped+' 条生成记录缺少可核实的请求、Token 或时间');
  if(conflicts.size)issues.push(conflicts.size+' 个响应的计量副本冲突，已排除');
  if(!databases && !unreadable)issues.push('尚无本机 Antigravity 会话库');
  return {rows:[...rows.values()],usageAvailable:rows.size>0 || (databases>0&&!issues.length),issues,coverageNote,
    ...(geminiBoundary ? {geminiBoundaryTokens:counts} : {})};
}

// SQLite and protobuf decoding are synchronous. A long history must not block the desk's UI server.
export function antigravityUsage(window,directory=join(homedir(),'.gemini','antigravity','conversations')) {
  const worker=new Worker(new URL(import.meta.url),{
    workerData:{task:'antigravity-usage',window,directory},execArgv:[]
  });
  return new Promise((resolve,reject)=>{
    worker.once('message',resolve);
    worker.once('error',reject);
    worker.once('exit',()=>reject(Error('Antigravity 计量读取中断')));
  });
}
if(workerData?.task==='antigravity-usage'){
  parentPort.postMessage(await readLocalUsage(workerData.window,workerData.directory));
}
