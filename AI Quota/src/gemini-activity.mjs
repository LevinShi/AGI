import {visibleTextTokens} from './visible-text.js';
import {geminiCapacitySubject} from './verified-capacity.mjs';

// Same normalization is used by the local Chrome archive reader. Only character
// counts and a salted, account-scoped fingerprint leave the Google page.
export function activityPrompt(label) {
  const s=String(label||'').trim();
  const quoted=/^提到「([\s\S]*)」$/.exec(s);
  if(quoted)return quoted[1].trim();
  return /^(?:Prompted\s+|收到以下提示[：:]\s*|提示(?:词|詞)[：:]\s*)([\s\S]+)$/i.exec(s)?.[1].trim() || null;
}

export async function readActivityCards(subjectFn, promptFn, countFn) {
  if(location.hostname!=='myactivity.google.com'||!/^\/(?:u\/\d+\/)?product\/gemini\/?$/.test(location.pathname))return null;
  const subject=await subjectFn();
  const items=[...document.querySelectorAll('.GqCJpe[role="listitem"]')];
  if(!subject || !items.length)return null;
  const rows=[];
  for(const item of items.slice(0,120)){
    const day=item.closest('[data-date]')?.getAttribute('data-date') || '';
    const clock=[...(item.querySelector('.H3Q9vf')?.childNodes||[])].filter(n=>n.nodeType===3).map(n=>n.textContent).join(' ').trim();
    const label=item.querySelector('.QTGV3c')?.textContent.trim() || '';
    const prompt=promptFn(label), tokens=countFn(prompt||'');
    const fp=tokens?await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([subject,day,clock,prompt]))):null;
    const id=fp?Array.from(new Uint8Array(fp),b=>b.toString(16).padStart(2,'0')).join(''):'';
    rows.push({day,clock:clock.slice(0,32),tokens,id,clipped:label.length>=127||/(?:…|\.\.\.)[」"]?$/.test(label)});
  }
  return {subject,rows,observedAt:Date.now(),zone:Intl.DateTimeFormat().resolvedOptions().timeZone};
}

// Google's detail dialog contains the reply to this one dated activity. Read
// only its rendered prompt and response, never the privacy text or attachments.
export async function readActivityDetail(subjectFn, promptFn, countFn, row, index) {
  if(location.hostname!=='myactivity.google.com')return null;
  const dialogs=[...document.querySelectorAll('[role=dialog],dialog,[aria-modal=true]')].filter(e=>e.getBoundingClientRect().width>0);
  const dialog=dialogs.find(e=>[...e.querySelectorAll('a[href]')].some(a=>
    a.origin==='https://gemini.google.com' && /^\/(?:u\/\d+\/)?app\/[a-zA-Z0-9_-]+\/?$/.test(a.pathname)));
  if(!dialog)return null;
  const prompt=promptFn(dialog.querySelector('.QTGV3c')?.innerText);
  const replies=[...dialog.querySelectorAll('.jiqmSb .w8Zere')];
  if(!prompt||replies.length!==1)return null;
  const inputTokens=countFn(prompt),outputTokens=countFn(replies[0].innerText);
  if(inputTokens<=0||outputTokens<=0)return null;
  const subject=await subjectFn();
  const item=document.querySelectorAll('.GqCJpe[role="listitem"]')[index];
  const preview=promptFn(item?.querySelector('.QTGV3c')?.textContent.trim());
  if(!preview)return null;
  const prefix=preview.replace(/\s+/g,'').replace(/(?:…|\.\.\.)+$/,'');
  const full=prompt.replace(/\s+/g,'');
  if(!prefix || !(prefix===full || (prefix.length>=12 && full.startsWith(prefix))))return null;
  const day=item.closest('[data-date]')?.getAttribute('data-date')||'';
  const clock=[...(item.querySelector('.H3Q9vf')?.childNodes||[])].filter(n=>n.nodeType===3).map(n=>n.textContent).join(' ').trim();
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([subject,day,clock,preview])));
  const id=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  return id===row.id?{subject,inputTokens,outputTokens,turns:1,observedAt:Date.now()}:null;
}

export function activityProgramFor(knownIds=[],misses=[]) {
  const known=knownIds.filter(id=>typeof id==='string'&&/^[a-f\d]{64}$/.test(id)).slice(-120);
  return `
  await page.goto('https://myactivity.google.com/product/gemini',{waitUntil:'domcontentloaded',timeout:16000});
  try{await page.locator('.GqCJpe .QTGV3c').first().waitFor({timeout:9000});}catch{return null;}
  const raw=await page.evaluate(async()=>await (${readActivityCards.toString()})(${geminiCapacitySubject.toString()},${activityPrompt.toString()},${visibleTextTokens.toString()}));
  const known=new Set(${JSON.stringify(known)});
  const failed=${JSON.stringify(misses.filter(id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id)).slice(-120))};
  const cutoff=new Date(Date.now()-8*86400000).toISOString().slice(0,10).replaceAll('-','');
  const candidates=(raw?.rows||[]).map((r,i)=>r.id&&r.day>=cutoff&&!known.has(r.id)?i:-1).filter(i=>i>=0).slice(0,9);
  if(!candidates.length)return raw;
  const index=candidates.sort((a,b)=>failed.indexOf(raw.rows[a].id)-failed.indexOf(raw.rows[b].id))[0];
  raw.attempted=raw.rows[index].id;
  try{
    const btn=page.locator('.GqCJpe[role=listitem]').nth(index).locator('.WFTFcf');
    await btn.click({timeout:3000});
    const answer=page.locator('[role=dialog] .w8Zere, dialog .w8Zere,[aria-modal=true] .w8Zere').first();
    await answer.waitFor({timeout:7500});
    const detail=await page.evaluate(async ({row,index})=>await (${readActivityDetail.toString()})(${geminiCapacitySubject.toString()},${activityPrompt.toString()},${visibleTextTokens.toString()},row,index),{row:raw.rows[index],index});
    if(detail?.subject===raw.subject){
      raw.rows[index].tokens=detail.inputTokens;
      raw.rows[index].clipped=false;
      raw.rows[index].outputTokens=detail.outputTokens;
      raw.detail={...detail,eventId:raw.rows[index].id};
    }
  }catch{}
  return raw;
`;
}

function clockMinute(day,clock,format){
  if(!/^\d{8}$/.test(day))return null;
  const m=/^\s*(上午|早上|清晨|早晨|中午|下午|晚上|凌晨)?\s*(\d{1,2}):(\d{2})\s*(AM|PM)?(?:\s*[·•])*\s*$/i.exec(clock);
  if(!m)return null;
  let h=Number(m[2]);const min=Number(m[3]);
  const mer=m[1]||m[4]?.toUpperCase();
  if(min>59||h>23||(mer&&(h<1||h>12)))return null;
  if(mer){h%=12;if(['PM','中午','下午','晚上'].includes(mer))h+=12;}
  const parts=[Number(day.slice(0,4)),Number(day.slice(4,6)),Number(day.slice(6)),h,min];
  const utc=(p)=>Date.UTC(p[0],p[1]-1,p[2],p[3],p[4]);
  const wall=utc(parts);
  const read=t=>{const o=Object.fromEntries(format.formatToParts(t).map(x=>[x.type,x.value]));return [o.year,o.month,o.day,o.hour,o.minute].map(Number);};
  let t=wall;
  for(let i=0;i<3;i++)t+=wall-utc(read(t));
  if(!read(t).every((x,i)=>x===parts[i]))return null;
  if([t-3600000,t+3600000].some(v=>utc(read(v))===wall))return null;
  return t;
}

export function activityMeter(raw,expectedSubject) {
  if(!raw || !/^[a-f\d]{64}$/.test(expectedSubject||'')||raw.subject!==expectedSubject ||
    !Array.isArray(raw.rows)||!raw.rows.length||!Number.isSafeInteger(raw.observedAt))return null;
  let format;
  try{format=new Intl.DateTimeFormat('en-US',{timeZone:raw.zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});}catch{return null;}
  const events=[],seen=new Set();let skipped=0,clipped=0,cutoff=null,lastGap=null,ambiguous=false;
  for(const row of raw.rows){
    const at=clockMinute(row.day,row.clock,format);
    if(at===null||at>raw.observedAt){ambiguous=true;continue;}
    if(cutoff!==null && at>cutoff)ambiguous=true;
    cutoff=cutoff===null?at:Math.min(cutoff,at);
    if(!row.id||!Number.isSafeInteger(row.tokens)||row.tokens<=0){skipped++;lastGap=Math.max(lastGap??at,at);continue;}
    if(!/^[a-f\d]{64}$/.test(row.id)||seen.has(row.id)){ambiguous=true;continue;}
    seen.add(row.id);if(row.clipped){clipped++;lastGap=Math.max(lastGap??at,at);}
    const event={id:row.id,at,precisionMs:60000,tokens:row.tokens};
    if(!row.clipped && Number.isSafeInteger(row.outputTokens) && row.outputTokens>0)event.outputTokens=row.outputTokens;
    events.push(event);
  }
  if(cutoff===null)return null;
  // The first/last minute may straddle a refresh. Never claim the unseen part
  // of a truncated list or a clipped card as exact prompts.
  const coverage=ambiguous?'partial':'recent';
  return {version:1,kind:'prompt',unit:'visible-text',observedAt:raw.observedAt,
    subject:expectedSubject,coverage,from:cutoff,completeFrom:Math.min(raw.observedAt,Math.max(cutoff,lastGap??cutoff)+60000),to:raw.observedAt,events:events.sort((a,b)=>a.at-b.at),
    note:'Google Gemini 活动页可见的输入文字，精确到分钟。'+
      (clipped?'含 '+clipped+' 条可能截短的提示摘要。':'')+
      (skipped?'另有 '+skipped+' 条非提示或无法分类的活动。':'')+'输入按提示正文估算，已核实的回答另计。附件、思考和历史上下文未计入。'};
}

// Visible text is not the provider's billable context or a model-request count.
export function geminiTextDays(meter,subject,{start,end}){
  if(!subject||meter?.subject!==subject||meter.kind!=='prompt')return [];
  const days=new Map();
  for(const e of meter.events){
    if(!(e.at>=start&&e.at<=end))continue;
    const date=new Date(e.at+28800000).toISOString().slice(0,10);
    const day=days.get(date)??{date,input:0,output:0,prompts:0,replies:0};
    day.input+=e.tokens;day.prompts++;
    if(e.outputTokens>0){day.output+=e.outputTokens;day.replies++;}
    days.set(date,day);
  }
  return [...days.values()];
}
