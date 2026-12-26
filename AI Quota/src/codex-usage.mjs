import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import * as zlib from 'node:zlib';
import { createChatExportReader } from './chatgpt-export.mjs';

const DAY = 86_400_000;
const zoneOffset = 8 * 3_600_000;
export function singaporeDay(time) {
  return new Date(time + zoneOffset).toISOString().slice(0, 10);
}

async function listRollouts(dir, files, issues, optional = false) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (err) {
    if (err.code !== 'ENOENT' || !optional) issues.add('部分会话目录无法读取');
    return;
  }
  for (const item of entries) {
    const path = join(dir, item.name);
    if (item.isDirectory()) await listRollouts(path, files, issues);
    else if (item.isFile() && /^rollout-.*\.jsonl(?:\.zst)?$/.test(item.name)) files.push(path);
  }
}

async function readRollout(path) {
  const file = createReadStream(path, {highWaterMark: 256 * 1024});
  const input = path.endsWith('.zst') ? file.compose(zlib.createZstdDecompress({chunkSize: 256 * 1024})) : file;
  const reader = createInterface({ input, crlfDelay: Infinity });
  let ordinal = -1, boundary = 0, previousTotal, session, model = '未知模型', incomplete = false;
  const events = [],seenMessages=new Set();
  let timedMs=0,timedTokens=0;
  const clearTiming=()=>{timedMs=0;timedTokens=0;};
  let isWork = false;
  try {
    for await (const line of reader) {
      ordinal++;
      // Rollout rows start with timestamp and type. Skip message/tool bodies before parsing.
      const prefix = line.slice(0, 240);
      if (!/"type"\s*:\s*"(?:session_meta|turn_context|token_count|item_completed)"/.test(prefix)) continue;
      let row;
      try { row = JSON.parse(line); } catch { incomplete = true; continue; }
      const p = row.payload;
      if (!p) continue;
      if (row.type === 'session_meta' && !session) {
        session = typeof p.id === 'string' ? p.id : p.session_id;
        isWork = p.originator === 'codex_work_desktop';
        boundary = Number.isSafeInteger(p.subagent_history_start_ordinal) ? p.subagent_history_start_ordinal : 0;
      }
      if (row.type === 'turn_context' && ordinal >= boundary){model=p.model||'未知模型';clearTiming();}
      if(row.type==='event_msg' && p.type==='item_completed' && ordinal>=boundary && p.item?.type==='AgentMessage'){
        const {started_at_ms:start,completed_at_ms:end,content_token_count:n}=p;
        if(p.item.id && !seenMessages.has(p.item.id) && [start,end,n].every(Number.isSafeInteger) && end>start && n>1){
          seenMessages.add(p.item.id);
          timedTokens+=n-1;timedMs+=end-start;
        }
      }
      if (row.type !== 'event_msg' || p.type !== 'token_count' || !p.info) continue;
      const timing=timedMs>0 && timedTokens<p.info.last_token_usage?.output_tokens?{timedTokens,timedMs}:{};
      clearTiming();
      const cumulative = p.info.total_token_usage?.total_tokens;
      const last = p.info.last_token_usage;
      if (!Number.isSafeInteger(cumulative) || !last) { incomplete = true; continue; }
      const unchanged = previousTotal === cumulative;
      previousTotal = cumulative;
      if (unchanged || ordinal < boundary || last.total_tokens === 0) continue;
      const time = Date.parse(row.timestamp);
      if (!session || !Number.isFinite(time) || !Number.isSafeInteger(last.total_tokens) || last.total_tokens < 0) {
        incomplete = true; continue;
      }
      const limits=p.rate_limits;
      const weekly=limits?.limit_id==='codex' && [limits.primary,limits.secondary].find(v=>v?.window_minutes===10080);
      const quota=weekly && Number.isSafeInteger(weekly.resets_at) && Number.isFinite(weekly.used_percent)
        ? {reset:weekly.resets_at*1000, used:weekly.used_percent, plan:limits.plan_type} : undefined;
      const cached=last.cached_input_tokens;
      const split=Number.isSafeInteger(cached)&&cached>=0&&cached<=last.input_tokens&&last.input_tokens+last.output_tokens===last.total_tokens;
      events.push({...timing,time, model, tokens:last.total_tokens, cumulative, quota, ...(split?{uncachedTokens:last.total_tokens-cached,outputTokens:last.output_tokens}:{})});
    }
  } finally { reader.close(); input.destroy(); file.destroy(); }
  return { session, events, incomplete, isWork };
}

// Cache only usage metadata in memory. Re-read changed files, including long-running older sessions.
export function createCodexUsageReader(root = process.env.CODEX_HOME || join(homedir(), '.codex'), now = Date.now,
  readChat = createChatExportReader(root === (process.env.CODEX_HOME || join(homedir(), '.codex')) ? join(homedir(),'Downloads') : null)) {
  const cache = new Map();
  const pending=new Map();
  const pendingFiles = new Map();
  async function load(path) {
    const {size, mtimeMs} = await stat(path);
    const cached = cache.get(path);
    if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return cached;
    const revision = JSON.stringify([path, size, mtimeMs]);
    if (!pendingFiles.has(revision)) {
      const reading = readRollout(path).then(result => {
        const entry = {...result, size, mtimeMs};
        cache.set(path,entry);
        return entry;
      });
      pendingFiles.set(revision,reading.finally(() => pendingFiles.delete(revision)));
    }
    return pendingFiles.get(revision);
  }
  async function collect(window) {
    const files = [], issues = new Set();
    for (const dir of ['sessions', 'archived_sessions']) await listRollouts(join(root, dir), files, issues, true);
    const currentPaths = new Set(files);
    for (const path of cache.keys()) if (!currentPaths.has(path)) cache.delete(path);
    const today = now();
    const start=window?.start??Date.parse(singaporeDay(today)+'T00:00:00+08:00')-29*DAY,end=window?.end??today;
    const length=Math.floor((Date.parse(singaporeDay(end))-Date.parse(singaporeDay(start)))/DAY)+1;
    const days=new Map(Array.from({length},(_,i)=>[singaporeDay(start+i*DAY),new Map()]));
    const seen = new Set();
    const work = {tokens:0,requests:0};
    const quotaEvents=window?.measureQuota?[]:null;
    const chatResult = readChat({start,end});
    for (const path of files) {
      try {
        const entry = await load(path);
        if (entry.incomplete) issues.add('部分用量记录不完整');
        for (const event of entry.events) {
          const models = days.get(singaporeDay(event.time));
          if (!models||event.time<start||event.time>end) continue;
          const key = JSON.stringify([entry.session,event.time,event.cumulative,event.tokens]);
          if (seen.has(key)) continue;
          seen.add(key);
          if(quotaEvents)quotaEvents.push(event);
          if (entry.isWork) { work.tokens += event.tokens; work.requests++; }
          const row = models.get(event.model) || {model:event.model, tokens:0, requests:0};
          if(event.timedMs){
            row.timedTokens=(row.timedTokens||0)+event.timedTokens;
            row.timedMs=(row.timedMs||0)+event.timedMs;
          }
          row.tokens += event.tokens; row.requests++; models.set(event.model,row);
        }
      } catch { issues.add('部分会话文件无法读取'); }
    }
    if (!files.length) issues.add('未找到本机 Codex 会话日志');
    const chat = await chatResult;
    return {...(quotaEvents?{quotaEvents}:{}),zone:'Asia/Singapore', observedAt:new Date(today).toISOString(), issues:[...issues],
      openaiCoverage:{work,chat,cloudWork:{tokens:null,requests:null}},
      days:Array.from(days, ([date, models]) => ({date, models:[...models.values()].sort((a,b)=>b.tokens-a.tokens)}))};
  }
  return window => {const key=JSON.stringify(window||{});if(!pending.has(key))pending.set(key,collect(window).finally(()=>pending.delete(key)));return pending.get(key);};
}
