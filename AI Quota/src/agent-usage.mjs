import {cursorLedgerInPage} from './reference-capacity.mjs';
import {readFile} from 'node:fs/promises';
import {writePrivateJson} from './capacity-cache.mjs';
import {cueUsage} from './cue-reader.mjs';
import {antigravityUsage} from './antigravity-usage.mjs';
import {kimiUsage} from './kimi-usage.mjs';
import {youmindUsage} from './youmind-usage.mjs';
import {devinLocalUsage} from './devin-local-usage.mjs';
import {createDevinReportReader} from './devin-report-cache.mjs';
import {colaUsage,splitBillReader,grokBillModel} from './additional-usage.mjs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {runQuotaBrowser} from './tabbit-quota.mjs';
import {singaporeDay} from './codex-usage.mjs';

const DAY = 86400000;
export function usageWindow(now, filter={}) {
  const today = singaporeDay(now);
  if(!filter.from&&!filter.to){
    const start=Date.parse(today+'T00:00:00+08:00')-29*DAY;
    return {start,end:now,first:singaporeDay(start),today};
  }
  const valid=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(Date.parse(s)).toISOString().slice(0,10)===s;
  if(!valid(filter.from)||!valid(filter.to)||filter.from>filter.to||filter.to>today)throw Error('无效日期范围');
  const start=Date.parse(filter.from+'T00:00:00+08:00'),end=Math.min(now,Date.parse(filter.to+'T00:00:00+08:00')+DAY-1);
  if(end-start>=366*DAY)throw Error('单次最多查询366天');
  return {start,end,first:filter.from,today:filter.to};
}

// Read just the usage ledger. No session text, identities or credentials leave the client.
export async function localUsage(agent, window, home = homedir()) {
  const zcode = agent === 'ZCode';
  const file = zcode ? '.zcode/cli/db/db.sqlite' : '.minimax/v2/sqlite/runtime-state.sqlite';
  const {DatabaseSync} = await import('node:sqlite');
  const db = new DatabaseSync(join(home,file), {readOnly:true});
  try {
    const query = zcode ? `
      SELECT date(completed_at/1000,'unixepoch','+8 hours') AS date, model_id AS model,
             sum(coalesce(provider_total_tokens,computed_total_tokens)) AS tokens, count(*) AS requests,
             sum(CASE WHEN first_token_at>=started_at AND completed_at>first_token_at AND output_tokens>1 THEN output_tokens-1 ELSE 0 END) AS timedTokens,
             sum(CASE WHEN first_token_at>=started_at AND completed_at>first_token_at AND output_tokens>1 THEN completed_at-first_token_at ELSE 0 END) AS timedMs
      FROM model_usage WHERE completed_at BETWEEN ? AND ? AND coalesce(provider_total_tokens,computed_total_tokens)>0
      GROUP BY date,model_id` : `
      SELECT date(ts/1000,'unixepoch','+8 hours') AS date, coalesce(model,'未知模型') AS model,
             sum(json_extract(raw,'$.totalTokens')) AS tokens, count(*) AS requests
      FROM local_runtime_token_usage WHERE ts BETWEEN ? AND ? AND json_extract(raw,'$.totalTokens')>0
      GROUP BY date,model`;
    const cols=zcode?db.prepare('pragma table_info(model_usage)').all().map(x=>x.name):[];
    if(zcode && !['input_tokens','cache_read_input_tokens','cache_creation_input_tokens'].every(k=>cols.includes(k)))
      return db.prepare(query).all(window.start,window.end);
    const [input,output,read,write]=zcode?['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens']:
      ['input','output','cacheRead','cacheWrite'].map(k=>"json_extract(raw,'$."+k+"')");
    const full=zcode?'coalesce(provider_total_tokens,computed_total_tokens)':"json_extract(raw,'$.totalTokens')";
    // ZCode reports cache reads as a subset of input. MiniMax can report
    // them separately. Reconcile each row, never subtract the cache twice.
    const valid=[input,output,read,write].map(k=>k+'>=0').join(' AND ');
    const plain=input+'+'+output, cache=read+'+'+write;
    const measure='CASE WHEN '+valid+' THEN CASE WHEN '+plain+'+'+cache+'='+full+' THEN '+plain+
      ' WHEN '+plain+'='+full+' AND '+cache+'<='+input+' THEN '+plain+'-('+cache+') END END';
    const net='CASE WHEN count('+measure+')=count(*) THEN sum('+measure+') END AS uncachedTokens'+
      (window.pricing?', sum('+output+') AS outputTokens':'');
    return db.prepare(query.replace('count(*) AS requests','count(*) AS requests, '+net)).all(window.start,window.end)
      .map(({uncachedTokens,...row})=>uncachedTokens==null?row:{...row,uncachedTokens});
  } finally { db.close(); }
}

// Also runs inside the official dashboard tab. Only daily numeric aggregates cross the bridge.
export function cursorCsvRows(text,start,end,includedOnly=false,pricing=false) {
  const lines = text.trim().split(/\r?\n/);
  function fields(line) {
    const cells = []; let cell='', quoted=false;
    for(let i=0;i<line.length;i++) {
      const c=line[i];
      if(c==='"') {
        if(quoted && line[i+1]==='"') { cell+='"'; i++; } else quoted=!quoted;
      } else if(c===',' && !quoted) { cells.push(cell); cell=''; } else cell+=c;
    }
    if(quoted) throw Error('CSV 格式不完整');
    cells.push(cell); return cells;
  }
  const headers=fields(lines.shift().replace(/^\uFEFF/,''));
  const [dateCol,modelCol,tokenCol]=['Date','Model','Total Tokens'].map(k=>headers.indexOf(k));
  if([dateCol,modelCol,tokenCol].includes(-1)) throw Error('账单缺少必要字段');
  const kind=headers.indexOf('Kind');
  if(includedOnly && kind<0)throw Error('账单缺少订阅内用量标记');
  const groups=new Map();
  for (const line of lines) {
    const cells=fields(line), time=Date.parse(cells[dateCol]), raw=cells[tokenCol];
    if(cells.length!==headers.length || !Number.isFinite(time) || (raw && !/^\d+$/.test(raw))) throw Error('无法识别账单行');
    if(includedOnly && !/^included$/i.test(cells[kind]?.trim()))continue;
    const tokens=Number(raw);
    if(!tokens || time<start || time>end) continue;
    const date=new Date(time+28800000).toISOString().slice(0,10),model=cells[modelCol]||'未知模型';
    const key=JSON.stringify([date,model]);
    const row=groups.get(key)||{date,model,tokens:0,requests:0};
    const parts=['Input (w/o Cache Write)','Cache Write','Cache Read','Output Tokens'].map(k=>cells[headers.indexOf(k)]);
    const combined=cells[headers.indexOf('Input (w/ Cache Write)')];
    if(parts[1]===undefined && /^\d+$/.test(combined) && /^\d+$/.test(parts[0]) ){
      // Some exports use disjoint write/no-write columns. Accept only
      // a convention that reconciles exactly to the billed total.
      parts[1]=+combined + Number(parts[0])+Number(parts[2])+Number(parts[3])===tokens ?
        combined : String(+combined-Number(parts[0]));
    }
    if(parts.every(s=>/^\d+$/.test(s)) && parts.reduce((n,s)=>n+Number(s),0)===tokens && (!row.requests||row.uncachedTokens!=null))
      row.uncachedTokens=(row.uncachedTokens||0)+Number(parts[0])+Number(parts[3]);
    else delete row.uncachedTokens;
    if(pricing && row.uncachedTokens!=null)row.outputTokens=(row.outputTokens||0)+Number(parts[3]);
    row.tokens+=tokens;row.requests++;groups.set(key,row);
  }
  return [...groups.values()];
}

export async function cursorUsage({start,end},{includedOnly=false,pricing=false,context,run=runQuotaBrowser}={}) {
  const {bills,bot,cursor,windows=[]}=context||{};
  // Only reuse complete intervals. The CSV may include paid requests or a partial day.
  const spans=windows.filter(w=>w.start>=start && w.end<=end).map(({start,end})=>({start,end}));
  const cached=bills?.read(cursor);
  const needLedger=cursor && (!cached || cached.reset!==Date.parse(cursor.pools.find(p=>p.id==='autoPercentUsed')?.resetsAt));
  const program=`return await page.locator('body').evaluate(async()=>{
    const parse=${cursorCsvRows.toString()}, start=${start},end=${end},chunk=${10*DAY},spans=${JSON.stringify(spans)};
    const chunks=await Promise.all(Array.from({length:Math.ceil((end-start+1)/chunk)},async(_,i)=>{
      const lo=start+i*chunk, hi=Math.min(end,lo+chunk-1);
      const params=new URLSearchParams({startDate:String(lo),endDate:String(hi),strategy:'tokens'});
      const r=await fetch('/api/dashboard/export-usage-events-csv?'+params);
      if(!r.ok)throw Error('账单导出失败');
      const csv=await r.text();
      return {rows:parse(csv,lo,hi,${JSON.stringify(includedOnly)},${JSON.stringify(pricing)}),
        parts:spans.map(w=>{
          if(w.end<lo || w.start>hi)return [];
          try{return parse(csv,Math.max(lo,w.start),Math.min(hi,w.end),true,true)
            .filter(row=>(${grokBillModel.toString()})(row.model));}catch{return null;}
        })};
    }));
    const samples=spans.flatMap((w,i)=>chunks.some(c=>!c.parts[i])?[]:[{...w,rows:chunks.flatMap(c=>c.parts[i])}]);
    const ledger=${needLedger?'await ('+cursorLedgerInPage.toString()+')().catch(()=>null)':'null'};
    return {rows:chunks.flatMap(c=>c.rows),samples,ledger};
  });`;
  const {rows,samples,ledger}=await run('cursor',program);
  if(ledger && cursor && ledger.plan===cursor.plan)await bills.store(cursor,ledger).catch(()=>{});
  if(bot && samples?.length)await bills.store(bot,samples).catch(()=>{});
  return rows;
}

// Runs inside the official chart so the same account, unit and model scope apply.
export function zcodeCreditRows(d, first, today) {
  const dates=d?.xTime;
  if(!Array.isArray(dates)||dates.length!==(Date.parse(today)-Date.parse(first))/86400000+1||dates.at(-1)!==today||!dates.every((day,i)=>
    day===new Date(Date.parse(first+'T00:00:00Z')+i*86400000).toISOString().slice(0,10))||
    !Array.isArray(d.modelDataList))throw Error('积分图日期或模型不完整');
  return d.modelDataList.flatMap(m=>{
    if(!m.modelName || m.totalCreditsUsage?.length!==dates.length)throw Error('缺少模型积分');
    return dates.map((date,i)=>{
      const raw=m.totalCreditsUsage[i], points=Number(raw);
      if(raw==null || String(raw).trim()==='' || !Number.isFinite(points)||points<0)throw Error('无效积分');
      const t=m.totalTokensUsage?.[i], n=Number(t);
      return {date,model:m.modelName,points,accountTokens:t!=null&&String(t).trim()!==''&&Number.isSafeInteger(n)&&n>=0?n:null};
    });
  });
}
export async function zcodePoints({first,today}) {
  return runQuotaBrowser('zcode',`
    try {
      await page.waitForFunction(()=>{const c=document.querySelector('[_echarts_instance_]')?.__vue__?.$parent;
        return typeof c?.fetchUsageDetail==='function' && typeof c?.buildBaseParams==='function'},null,{timeout:18000});
    } catch {return {quotaError:await page.getByText(/^(登录|立即登录|登录注册)$/).first().isVisible()?'auth':'unavailable'};}
    return await page.locator('[_echarts_instance_]').first().evaluate(async e=>{
      const first=${JSON.stringify(first)},today=${JSON.stringify(today)},c=e.__vue__.$parent;
      const result=await c.fetchUsageDetail({...c.buildBaseParams(),startTime:first+' 00:00:00',endTime:today+' 23:59:59',usageType:'MODEL'});
      return (${zcodeCreditRows.toString()})(result?.data?.modelUsage,first,today);
    });`);
}

export function createAgentUsageReaders(codex, now=Date.now, observedUsage=()=>[], devinReports=createDevinReportReader(),cacheFile,geminiDays=()=>[],billingContext) {
  const bill=splitBillReader(w=>cursorUsage(w,{context:billingContext?.()}),now);
  const observations=provider=>({scope:"period",observations:observedUsage(provider),rows:[],issues:[],usageAvailable:false,coverageNote:provider==='gemini'?'Gemini 用量页仅提供周期额度，未提供逐请求 Token；见「剩余额度」':'Muse 仅提供周期额度，未取得逐请求 Token；见「剩余额度」'});
  const readers = {
    Codex:async w=>{
      const s=await codex(w);
      return {rows:s.days.flatMap(d=>d.models.map(m=>({...m,date:d.date}))),issues:s.issues,
        openaiCoverage:s.openaiCoverage,usageAvailable:s.issues.length===0||s.days.some(d=>d.models.length)};
    },
    Cursor:(w,refresh)=>bill('Cursor',w,refresh),
    'Grok Bot':(w,refresh)=>bill('Grok Bot',w,refresh),
    Devin:async (w,refresh)=>{
      const [report,metered]=await Promise.allSettled([devinReports(w,refresh),devinLocalUsage(w)]);
      const supplement=report.status==='fulfilled'?report.value:{issues:['Devin 网页统计不可用']};
      const local=metered.status==='fulfilled'?metered.value:null;
      return {...supplement,scope:'model-mix',usageAvailable:!!local,rows:local?.rows||[],
        localMetering:local?.localMetering,issues:[...supplement.issues,...(local?.issues||['本机 Devin Token 台账读取失败'])]};
    },
    Kimi:w=>kimiUsage(w),
    YouMind:youmindUsage,
    Cola:w=>colaUsage(join(homedir(),'.cola'),w),
    'Gemini Pro':w=>({...observations('geminipro'),visibleDays:geminiDays(w),coverageNote:'Gemini Pro 网页仅统计活动记录中的可见文本，无法核实逐条模型、请求和生成时间，不并入实测总量。'}),
    Antigravity:async w=>({...await antigravityUsage(w),observations:observedUsage('antigravity')}),
    Cue:async w=>({...await cueUsage(w),observations:observedUsage('cue')}),
    Hark:()=>({...observations('hark'),coverageNote:'Hark Usage and plan 提供日、月用量百分比，尚未取得逐请求模型和 Token。'}),
    'Muse.ai':()=>observations('muse'),
    MiniMax:async w=>({rows:await localUsage('MiniMax',w),issues:[]}),
    ZCode:async (w,refresh)=>{
      const context=refresh && billingContext?.();
      const [metrics,credits]=await Promise.allSettled([localUsage('ZCode',w),refresh?zcodePoints(w):Promise.reject(Error('offline'))]);
      const rows=metrics.status==='fulfilled'?metrics.value:[], issues=[];
      if(metrics.status==='rejected')issues.push('本机 ZCode 请求表读取失败');
      if(credits.status==='rejected')issues.push(credits.reason?.code==='auth'?'请在 Tabbit 登录智谱个人用量页':'未取得智谱模型积分，可刷新重试');
      else {
        if(context?.zcode)await context.bills.store(context.zcode,credits.value).catch(()=>{});
        const indexed=new Map(rows.map(row=>[JSON.stringify([row.date,row.model.toLowerCase()]),row]));
        for(const c of credits.value){
          const row=indexed.get(JSON.stringify([c.date,c.model.toLowerCase()]));
          if(row){row.points=c.points;row.accountTokens=c.accountTokens;}
          else if(c.points || c.accountTokens) {
            const localCount=metrics.status==='fulfilled'?0:null;
            rows.push({...c,tokens:localCount,requests:localCount});
          }
        }
      }
      return {rows,issues,usageAvailable:metrics.status==='fulfilled',pointsAvailable:credits.status==='fulfilled'};
    }
  };
  const cache=new Map(),mobileCache=new Map(),pending=new Map();
  let writing=Promise.resolve();
  const webAgents=['Cursor','Grok Bot','YouMind','ZCode'];
  const ready=cacheFile?readFile(cacheFile,'utf8').then(JSON.parse).then(entries=>{
    for(const [k,v] of entries){
      if(!v?.data?.agent)continue;
      if(webAgents.includes(v.data.agent))cache.set(k,v);
      mobileCache.set(k,v);
    }
  }).catch(()=>{}):Promise.resolve();
  function saveCache(){
    if(!cacheFile)return;
    const merged=new Map([...mobileCache,...cache]);
    const entries=[...merged].filter(([,v])=>v?.data && (v.data.usageAvailable || v.data.creditSummary || v.data.sessionCredits))
      .sort((a,b)=>b[1].time-a[1].time).slice(0,96);
    const text=JSON.stringify(entries);
    writing=writing.then(()=>writePrivateJson(cacheFile,text)).catch(()=>{});
    return writing;
  }
  const readUsage = async (agent, refresh=false, filter={})=>{
    await ready;
    if(!Object.hasOwn(readers,agent)) throw Error('未知来源');
    const w=usageWindow(now(),filter),key=JSON.stringify([agent,w.first,w.today]),cached=cache.get(key);
    const webStats=webAgents.includes(agent);
    if(!refresh && webStats && agent!=='ZCode'){
      if(!cached)return {agent,rows:[],usageAvailable:false,issues:['本区间无缓存，点刷新统计读取网页']};
      return now()-cached.time<DAY?cached.data:{...cached.data,issues:[...cached.data.issues,'网页缓存已超过 24 小时']};
    }
    if(!refresh && agent!=='Devin' && cached?.today===w.today && now()-cached.time<(webStats && agent!=='ZCode'?DAY:300000)){
      if(agent==='Antigravity' || agent==='Cue')return {...cached.data,observations:observedUsage(agent.toLowerCase())};
      return cached.data;
    }
    if(pending.has(key))return pending.get(key);
    const read=(async()=>{
      try {
        const result=await readers[agent](w,refresh);
        const data={agent,observedAt:new Date(now()).toISOString(),window:{from:w.first,to:w.today,zone:'Asia/Singapore'},usageAvailable:true,...result};
        // Retain previous readings for a failed component and keep the failure visible.
        if (cached && data.issues.length && agent==='ZCode') {
          if(!data.pointsAvailable && cached.data.pointsAvailable) {
            const stale=cached.data.rows.filter(r=>r.date>=w.first && r.points!=null);
            for(const r of stale){let row=data.rows.find(x=>x.date===r.date && x.model===r.model);
              if(row)row.points=r.points;else data.rows.push({date:r.date,model:r.model,points:r.points,tokens:null,requests:null});}
            data.pointsAvailable=true;data.issues.push('部分积分沿用上次读取');
          }
        }
        if(data.scope!=='period' && agent!=='Devin' && (webStats || !data.issues.length))cache.set(key,{time:now(),today:w.today,data});
        if(data.scope!=='period' && (data.usageAvailable || data.creditSummary || data.sessionCredits)) {
          mobileCache.set(key,{time:now(),today:w.today,first:w.first,data});
          if(webStats ? refresh : true) await saveCache();
        }
        return data;
      } catch {
        const issue=agent==='YouMind'?'YouMind 积分读取失败，请确认 Tabbit 已登录 YouMind。':agent==='Kimi'?'Kimi Code 本机用量日志不可用，请确认安装并使用过 Kimi Code。':agent==='Devin'?'未读到 Devin My Analytics，请确认 Tabbit 已登录。':['Cursor','Grok Bot'].includes(agent)?'读取账单失败，请确认 Tabbit 已登录 Cursor Dashboard。':'本机用量记录读取失败。';
        const data=(cached?.data?.usageAvailable || cached?.data?.creditSummary) ? {...cached.data,issues:[issue+' 显示上次成功记录。']} : {agent,rows:[],usageAvailable:false,issues:[issue]};
        if(webStats)cache.set(key,{time:now(),today:w.today,data});
        return data;
      }
    })().finally(()=>pending.delete(key));
    pending.set(key,read); return read;
  };
  readUsage.ready = ready;
  // Strictly side-effect-free cache reader for mobile snapshots: never triggers browsers, apps, or DB queries.
  readUsage.peek = () => ({
    entries: [...mobileCache.entries()].map(([key, value]) => ({
      key,
      time: value.time,
      first: value.first || value.data?.window?.from || null,
      today: value.today || value.data?.window?.to || null,
      data: value.data
    })),
    observed: {
      geminipro: observedUsage('geminipro'),
      antigravity: observedUsage('antigravity'),
      cue: observedUsage('cue'),
      hark: observedUsage('hark'),
      muse: observedUsage('muse')
    }
  });
  return readUsage;
}
