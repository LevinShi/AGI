import {parseCueText} from './cue-panel.js';
import {parseHarkText} from './hark-panel.js';
// Parse only labelled member-screen values. Shared by native page readers and the preview-before-save paste workflow.
export function parseSubscriptionPage(provider, input, now = Date.now()) {
  if (typeof input !== 'string' || !input.trim() || input.length > 24000) throw new Error('请粘贴当前用量区域的文字（最多 24000 字）');
  const t=input.normalize('NFKC').replace(/\r/g,'').replace(/[^\S\n]+/g,' ').trim();
  const one = values => {const unique=[...new Set(values)]; if(unique.length>1)throw new Error('同一字段有多个不同值，请只选当前账户的用量区域');return unique[0];};
  if(provider==='cola'){
    const labels=/(?:^|\n)[ \t]*(?:总积分|积分余额|总余额)[ \t]*:?[ \t]*(?:\n[ \t]*)?([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)(?:[ \t]*(?:分|积分))?[ \t]*(?=\n|$)/g;
    const remaining=one(Array.from(t.matchAll(labels),m=>Number(m[1].replaceAll(',',''))));
    // Read only the monthly general allowance. Expiry, renewal and Auto dates are unrelated.
    const block=t.match(/月度(?:通用)?积分\s*([\s\S]{0,220}?)(?=月度\s*Auto|永久积分|奖励剩余|会员有效期|月度(?:通用)?积分|$)/i)?.[1]||'';
    const expires=block.match(/到期时间\s*:?\s*(\d{4}-\d{1,2}-\d{1,2})/);
    const timing=(expires ? expires[1]+' 刷新' : block).match(/(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?\s*(?:(\d{1,2}):(\d{2})\s*)?刷新/);
    let boundary={boundaryKind:'unknown'};
    if(timing){
      const [,year,m,d,h,min]=timing;
      const base=new Date(now);
      const date=new Date(Number(year)||base.getFullYear(),+m-1,+d,+(h||0),+(min||0));
      if(!year && date.getTime()<now-86400000)date.setFullYear(date.getFullYear()+1);
      if(date.getMonth()===+m-1 && date.getDate()===+d && date.getTime()>now-86400000 && date.getTime()<now+33*86400000 && +(h||0)<24 && +(min||0)<60){
        // Day-only labels use the client's calendar, never synthesize a midnight timestamp.
        const day=[date.getFullYear(),m.padStart(2,'0'),d.padStart(2,'0')].join('-');
        boundary=h ? {boundaryKind:'reset',resetsAt:date.toISOString()} :
          {boundaryKind:'reset',resetDay:day,resetLabel:day.slice(5).replace('-','/')+(expires?' 到期':'')};
      }
    }
    const meter=block.match(/通用可用\s*(\d+(?:\.\d+)?)/);
    const usage=block.replace(/(\d),(?=\d{3}\b)/g,'$1').match(/已用\s*([\d.]+)\s*\/\s*共\s*([\d.]+)/) || (meter && +meter[1]<=33000 ? [null,33000-Number(meter[1]),33000] : null);
    if(usage && +usage[2]>0 && +usage[1]<=+usage[2]){
      const limit=+usage[2];
      return {plan:t.match(/(?:基础|进阶|高级|专业|旗舰)会员卡/)?.[0]||'',renewalLabel:'',
        pools:[{id:'cola-general',label:'月度通用积分',scope:'通用积分',bucket:'month',unit:'分',
          limit,remaining:limit-Number(usage[1]),...boundary}],coverage:{h5:'not_applicable',week:'not_applicable'}};
    }
    if(!Number.isFinite(remaining))throw new Error('未找到明确的「总积分 / 积分余额」数值；请复制余额及用量页的总积分区');
    const plan=one(Array.from(t.matchAll(/(?:^|\n)\s*((?:基础|进阶|高级|专业|旗舰)会员卡)(?=\s|$)/g),m=>m[1]))||'';
    const renewalLabel=t.match(/会员续订时间\s*:\s*((?:\d{4}[-/])?\d{1,2}[-/]\d{1,2})(?!\d)/)?.[1]||'';
    return {plan,renewalLabel,pools:[{id:'cola-total',label:'总积分余额',scope:'月度总余额（自定义口径）',bucket:'month',unit:'分',remaining,...boundary}],coverage:{h5:'not_applicable',week:'not_applicable'}};
  }
  if(provider==='cue') return parseCueText(input,now);
  if(provider==='hark') return parseHarkText(input,now);
  if(provider==='antigravity')return parseAntigravityQuota(t,now);
  if(!['gemini','geminipro'].includes(provider))throw new Error('不支持的订阅项目');
  const pools=[];
  const windows=Array.from(t.matchAll(/(?:5[ -]?(?:hours?|hrs?|小时|小時)|目前(?:使用量|用量)|当前用量|當前用量|当前使用量|current usage|current session|five[ -]hours?|weekly|week limit|每周|每週|本周|本週|周限额|周用量|週用量|weekly limits?)/gi));
  const pending={}, resetTimes={}, tokenCounters={};
  for(let i=0;i<windows.length;i++){
    const hit=windows[i], bucket=/week|周|週/i.test(hit[0])?'week':'h5';
    const piece=t.slice(hit.index+hit[0].length,Math.min(windows[i+1]?.index??t.length,hit.index+145));
    const reset = geminiReset(piece, bucket, now);
    if (reset) (resetTimes[bucket] ??= []).push(reset);
    // Only a token counter explicitly labelled as used inside this same quota window.
    // Prompt length, token limits and account-wide lifetime totals are different metrics.
    const tokenValues = [...piece.matchAll(/^(?:Used tokens|Tokens used|已使用(?:的)?(?:詞元|词元|Token 數|Token 数)|已用 Token)\s*[:：]\s*((?:\d{1,3}(?:,\d{3})+|\d+))\s*$/gim)]
      .map(m => Number(m[1].replaceAll(',', ''))).filter(n => Number.isSafeInteger(n) && n >= 0);
    if (tokenValues.length) (tokenCounters[bucket] ??= []).push(...tokenValues);
    const vals=[];
    for(const m of piece.matchAll(/(剩余|剩餘|remaining|available|已用|已使用|使用了|used|consumed)\s*[:：]?\s*(\d{1,3}(?:\.\d+)?)\s*%|(\d{1,3}(?:\.\d+)?)\s*%\s*(?:of (?:your |the )?limit )?(remaining|left|available|used|consumed|已用|已使用|剩余|剩餘)/gi)){
      const n=Number(m[2]??m[3]);if(n>100)throw new Error('额度百分比超出范围');vals.push(/used|consumed|已用|已使用|使用了/i.test(m[1]||m[4])?100-n:n);
    }
    if(vals.length)(pending[bucket]??=[]).push(...vals);
  }
  for(const [bucket,values] of Object.entries(pending))pools.push({id:'gemini-'+bucket,bucket,label:bucket==='week'?'Gemini 周额度':'Gemini 5小时额度',remainingPercent:one(values),...(new Set(tokenCounters[bucket]).size===1 ? {capacityTokens:tokenCounters[bucket][0]} : {}),resetsAt:one(resetTimes[bucket] || []) || null,boundaryKind:resetTimes[bucket]?'reset':'unknown'});
  if(!pools.length)throw new Error('未识别带周期且明确标为已用或剩余的百分比；不会用套餐上限推算');
  const plan=one(Array.from(t.matchAll(/^(?:Google AI )?(Plus|Pro|Ultra)(?: [0-9]+x)?$/gim),m=>'Google AI '+m[1].toUpperCase()))||'';
  return {plan,renewalLabel:'',pools,coverage:{month:'not_applicable'}};
}

// Gemini renders wall-clock labels in the browser's local time zone on this Mac.
function geminiReset(text, bucket, now) {
  const match = /(?:將於|将于)\s*(?:(\d{1,2})月\s*(\d{1,2})日\s*)?(上午|下午|凌晨|中午|晚上)?\s*(\d{1,2}):(\d{2})\s*(?:重設|重置|重设)/.exec(text)
    || /(?:重設時間|重设时间|重置時間|重置时间)\s*[:：]\s*(?:(\d{1,2})月\s*(\d{1,2})日\s*)?(上午|下午|凌晨|中午|晚上)?\s*(\d{1,2}):(\d{2})/.exec(text);
  if (!match) return null;
  const [, month, day, period, hours, minutes] = match;
  let hour = Number(hours);
  const minute = Number(minutes);
  if (minute > 59 || hour > 23 || (period && (hour < 1 || hour > 12))) return null;
  if (period) hour = hour % 12 + (['下午','中午','晚上'].includes(period) ? 12 : 0);
  const base = new Date(now);
  if (bucket === 'week' && !month) return null;
  const date = new Date(base.getFullYear(), month ? Number(month)-1 : base.getMonth(),
                        day ? Number(day) : base.getDate(), hour, minute);
  if (month && (date.getMonth() !== Number(month)-1 || date.getDate() !== Number(day))) return null;
  if (date.getTime() < now - 60000) {
    if (month) date.setFullYear(date.getFullYear()+1);
    else date.setDate(date.getDate()+1);
  }
  const horizon = (bucket === 'week' ? 7*24 : 5)*3600000 + 60000;
  return date.getTime()-now <= horizon ? date.toISOString() : null;
}

export function parseAntigravityQuota(text, now, partial=false) {
  const groups = [...text.matchAll(/Gemini Models\b|Claude\s+(?:and|&|\/)\s+GPT models\b/gi)];
  const pools = [];
  const suppressed = new Set();
  for (const [index, group] of groups.entries()) {
    const modelGroup = /^gemini/i.test(group[0]) ? 'gemini' : 'claude-gpt';
    const label = modelGroup === 'gemini' ? 'Gemini 模型' : 'Claude 与 GPT';
    const section = text.slice(group.index + group[0].length, groups[index + 1]?.index);
    // Settings repeats “weekly limit” in the explanatory text. Only split on
    // headings there; older View Usage exports use the shorter labels.
    const headings = /Limit\s+Remaining/i.test(section)
      ? /(?:Weekly|Five[ -]Hour|5h)\s+Limit\s+Remaining/gi
      : /(?:Weekly|Five[ -]Hour|5h)\s+Limit\b/gi;
    const windows = [...section.matchAll(headings)];
    for (const [i, window] of windows.entries()) {
      const bucket = /^weekly/i.test(window[0]) ? 'week' : 'h5';
      const value = section.slice(window.index + window[0].length, windows[i + 1]?.index);
      if (bucket === 'h5' && /(?:5|five)[ -]hour\s+limit\s+does not currently apply/i.test(value)) {
        suppressed.add(modelGroup);
        continue;
      }
      const hit = /(?:^|\s)(\d{1,3}(?:\.\d+)?)\s*%/i.exec(value.trim());
      if (!hit || Number(hit[1]) > 100) continue;
      const clockText = bucket==='week' && /weekly\s+limit does not currently apply|(?:5|five)[ -]hour limit (?:will )?(?:refresh|reset)/i.test(value) ? '' : value;
      const countdown = /(?:resets?|refresh(?:es)?)\s+in\s+((?:\d+\s*(?:days?|hours?|hrs?|minutes?|mins?|[dhm])\b(?:[,\s]+(?:and\s+)?)?){1,3})/i.exec(clockText)?.[1];
      const units = {d:86400000,h:3600000,m:60000};
      const duration = countdown ? [...countdown.matchAll(/(\d+)\s*([dhm])/gi)]
        .reduce((total, [, n, unit]) => total + Number(n) * units[unit.toLowerCase()], 0) : 0;
      const resetsAt = duration > 0 && duration <= (bucket === 'week' ? 7 * units.d : 5 * units.h)
        ? new Date(now + duration).toISOString() : null;
      pools.push({id:modelGroup+'-'+bucket, bucket, label, remainingPercent:Number(hit[1]), resetsAt,
        ...(resetsAt ? {resetLabel:'约 · 来自面板倒计时'} : {}), boundaryKind:resetsAt ? 'reset' : 'unknown'});
    }
  }
  if(partial){
    const valid=pools.filter(p=>{
      const group=p.id.startsWith('gemini-')?'gemini':'claude-gpt';
      const week=pools.filter(x=>x.id===group+'-week');
      const short=pools.filter(x=>x.id===group+'-h5');
      return week.length===1 && (suppressed.has(group)?
        week[0].remainingPercent===0 && !short.length : short.length===1);
    });
    if(!valid.length)throw new Error('无有效额度池');
    return {plan:'Google AI Pro',pools:valid,coverage:{month:'not_applicable'}};
  }
  // Do not manufacture a percentage or carry a weekly clock into an inactive 5h window.
  const validSuppression = [...suppressed].every(group =>
    pools.some(p => p.id === group+'-week' && p.remainingPercent === 0) &&
    !pools.some(p => p.id === group+'-h5'));
  if (!validSuppression || pools.length + suppressed.size !== 4 || new Set(pools.map(pool => pool.id)).size !== pools.length) {
    throw new Error('请摘录 Gemini Models 和 Claude and GPT models 两组的周、5 小时余量。');
  }
  for (const p of pools) {
    if(!p.resetsAt && p.remainingPercent===100)p.resetLabel='满额';
  }
  return {plan:'Google AI Pro', pools, coverage:{month:'not_applicable'}};
}
