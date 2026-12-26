import {formatWanTokens} from './domain.js';
import {visibleTextTokens} from './visible-text.js';

// Inspect only messages rendered in the member's own temporary Muse tab. Match their
// metadata to the DOM's message id before counting. No text or titles leave the page.
async function visibleMuseEvents({from,to,countSource}) {
  const cryptoHash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
  const result=[];
  for(const el of document.querySelectorAll('[data-message-id]')){
    const id=el.getAttribute('data-message-id'),role=el.getAttribute('data-message-role');
    if(!id || !['user','assistant'].includes(role))continue;
    const key=Object.keys(el).find(k=>k.startsWith('__reactFiber$'));
    let message;
    for(let fiber=el[key],i=0;fiber && i<6 && !message;fiber=fiber.return,i++){
      for(let hook=fiber.memoizedState,j=0;hook && j<25;hook=hook.next,j++){
        const raw=hook.memoizedState,v=Array.isArray(raw)?raw[0]:raw;
        if(v && (v.id===id||v.messageId===id) && String(v.role).toLowerCase()===role &&
           typeof v.content==='string' && typeof v.createdAt==='string'){message=v;break;}
      }
    }
    const at=Date.parse(message?.createdAt);
    if(!Number.isFinite(at)||at<=from||at>to||message.isTextStreaming===true)continue;
    const tokens=countSource(message.content);
    if(tokens>0)result.push({id:await cryptoHash('muse-message-v1:'+id),at,tokens,precisionMs:1,role});
  }
  return result;
}

export const MUSE_HISTORY = `
// The visible-panel fallback leaves a modal over the history sidebar.
if(await page.getByRole('dialog').last().isVisible())await page.keyboard.press('Escape');
const to=Date.now(),from=to-30*86400000,rows=page.locator('[data-testid=hatch-thread-row]');
await rows.first().waitFor({timeout:4500});
const n=await rows.count(),unique=new Map();let scanned=0;
for(let i=0;i<Math.min(n,6);i++){
  try{
    const row=rows.nth(i);
    await row.click({timeout:1800});
    await page.waitForTimeout(450);
    const sample=await page.evaluate(async({from,to})=>await (${visibleMuseEvents.toString()})({from,to,countSource:${visibleTextTokens.toString()}}),{from,to});
    for(const event of sample){
      const prev=unique.get(event.id);
      if(prev&&(prev.at!==event.at||prev.tokens!==event.tokens))return {issue:'Muse 可见消息的时间或文本在采集期间发生变化。'};
      unique.set(event.id,event);
    }
    scanned++;
  }catch{}
}
const events=[...unique.values()],recent=events.filter(e=>e.at>to-7*86400000);
const reset=Number(quota.usage?.resetsAt)*1000,start=reset-7*86400000;
const aligned=Number.isFinite(reset) && start<=to && to<reset && /weekly|每周|每週/i.test(quota.cadence||'');
const cycle=aligned?events.filter(e=>e.at>start&&e.at<=to):null;
const buckets=events.map(e=>({at:e.at,tokens:e.tokens,output:e.role==='assistant'}));
return {buckets,scanned,threads:n,at:to,cycleTokens:cycle?.reduce((s,e)=>s+e.tokens,0),cycleMessages:cycle?.length,cyclePct:quota.usage?.percentUsed,sevenMessages:recent.length,sevenTokens:recent.reduce((s,e)=>s+e.tokens,0),
sevenInput:recent.filter(e=>e.role==='user').reduce((s,e)=>s+e.tokens,0),sevenOutput:recent.filter(e=>e.role==='assistant').reduce((s,e)=>s+e.tokens,0),
messages:events.length,tokens:events.reduce((s,e)=>s+e.tokens,0)};
`;

export function museSampleNote(sample) {
  if(!sample || sample.issue || !Number.isSafeInteger(sample.sevenTokens) || !sample.scanned)
    return sample?.issue || 'Muse 本次没有读到可核实的可见会话。';
  return '近 7 天可见文本估计 '+formatWanTokens(sample.sevenTokens)+' Token，'+sample.sevenMessages+
    ' 条消息（输入 '+formatWanTokens(sample.sevenInput)+'，输出 '+formatWanTokens(sample.sevenOutput)+
    '）。'+(Number.isSafeInteger(sample.cycleTokens) && Number.isFinite(sample.cyclePct)?'本周重置后观察到 '+formatWanTokens(sample.cycleTokens)+'，同次额度已用 '+sample.cyclePct+'%。':'')+'列表加载不完整，尚缺可绑定的会员身份。';
}

export function museObservation(sample) {
  if (!sample || sample.issue || !(sample.scanned > 0) || !(sample.sevenMessages > 0) || !Number.isFinite(sample.at))
    return null;
  if (![sample.sevenTokens,sample.sevenInput,sample.sevenOutput,sample.sevenMessages].every(
    value=>Number.isSafeInteger(value) && value>=0) || sample.sevenTokens!==sample.sevenInput+sample.sevenOutput)
    return null;
  return {observedAt:sample.at,tokens:sample.sevenTokens,inputTokens:sample.sevenInput,
    outputTokens:sample.sevenOutput,messages:sample.sevenMessages,days:7};
}
