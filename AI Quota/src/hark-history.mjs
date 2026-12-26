import {visibleTextTokens} from './visible-text.js';
import {formatWanTokens} from './domain.js';
import {harkPreviousMonthlyReset} from './hark-panel.js';

// The signed-in account page and Chat run in the same temporary Tabbit tab.
// Never return an email, message id, title or body from the browser.
async function settingsSubject() {
  if(location.origin!=='https://hark.com'||location.pathname.replace(/\/$/,'')!=='/settings')return null;
  const buttons=[...document.querySelectorAll('button')];
  const billing=buttons.find(el=>el.getAttribute('aria-label')==='Usage and plan' || el.innerText.trim()==='Usage and plan');
  const signout=buttons.find(el=>el.innerText.trim()==='Sign Out');
  if(!billing || !signout)return null;
  let scope=billing.parentElement;
  while(scope && !scope.contains(signout))scope=scope.parentElement;
  if(!scope || scope.querySelector('[data-testid="message-bubble"]'))return null;
  const emails=[...new Set((scope.innerText.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi)||[]).map(s=>s.toLowerCase()))];
  if(emails.length!==1)return null;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('quota-desk:hark:account:'+emails[0]));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}

async function renderedHarkMessages({from,to,count}) {
  const list=[...document.querySelectorAll('[data-testid="message-list"]')].find(el=>el.checkVisibility({opacityProperty:true,visibilityProperty:true}));
  if(!list || location.origin!=='https://hark.com'||!/^\/(?:chat|project)(?:\/|$)/.test(location.pathname))return [];
  const entries=[];
  for(const bubble of list.querySelectorAll('[data-testid="message-bubble"]')){
    const id=bubble.getAttribute('data-bubble-id');
    if(!id || bubble.closest('[data-message-id]')?.getAttribute('data-message-id')!==id)continue;
    const at=Date.parse(bubble.querySelector('time[datetime]')?.dateTime);
    if(!Number.isFinite(at)||at<=from||at>to)continue;
    const fiberKey=Object.keys(bubble).find(key=>key.startsWith('__reactFiber$'));
    let role;
    for(let fiber=bubble[fiberKey],i=0;fiber && i<12;fiber=fiber.return,i++){
      const message=fiber.memoizedProps?.message;
      if(message?.id===id && ['user','assistant'].includes(message.role)){role=message.role;break;}
    }
    if(!role)continue;
    const parts=[...bubble.querySelectorAll('[data-testid="message-text"]')].map(el=>el.innerText.trim()).filter(Boolean);
    const tokens=count(parts.join('\n'));
    if(!tokens)continue;
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('quota-desk:hark:message:'+id));
    entries.push({id:Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join(''),at,tokens,role});
  }
  return entries;
}

export const HARK_HISTORY= `
const from=quota.captured-30*86400000,to=quota.captured;
const back=page.getByRole('button',{name:'Back',exact:true}), close=page.getByRole('button',{name:'Close settings',exact:true});
await back.click({timeout:2500});
const subjectOnSettings=async()=>{await page.getByRole('button',{name:'Sign Out',exact:true}).waitFor({timeout:4000});return await page.evaluate(${settingsSubject.toString()});};
const before=await subjectOnSettings();
await close.click({timeout:2000});
await page.getByRole('button',{name:'Chat',exact:true}).click({timeout:3000});
const observed=new Map(),ambiguous=new Set(),deadline=Date.now()+32000;
async function readTimeline(){
  const lists=page.locator('[data-testid="message-list"]');
  await lists.first().waitFor({state:'attached',timeout:4000});
  let position=-1;
  for(let i=0;i<10 && position<0;i++){
    position=await page.evaluate(()=>[...document.querySelectorAll('[data-testid="message-list"]')].findIndex(el=>el.checkVisibility({opacityProperty:true,visibilityProperty:true})));
    if(position<0)await page.waitForTimeout(120);
  }
  if(position<0)return false;
  const list=lists.nth(position);let stationary=0;
  await list.locator('[data-testid="message-bubble"]').first().waitFor({state:'attached',timeout:1600}).catch(()=>{});
  for(let n=0;n<25 && Date.now()<deadline;n++){
    const events=await page.evaluate(async({from,to})=>await (${renderedHarkMessages.toString()})({from,to,count:${visibleTextTokens.toString()}}),{from,to});
    for(const e of events){
      const prev=observed.get(e.id);
      if(prev&&(prev.at!==e.at||prev.tokens!==e.tokens||prev.role!==e.role)){ambiguous.add(e.id);observed.delete(e.id);}
      if(!ambiguous.has(e.id))observed.set(e.id,e);
    }
    const p=await list.evaluate(el=>{const top=el.scrollTop,height=el.scrollHeight;el.scrollTop=Math.max(0,top-Math.max(200,el.clientHeight*0.8));return [top,height];});
    await page.waitForTimeout(300);
    const q=await list.evaluate(el=>[el.scrollTop,el.scrollHeight]);
    if(p[0]===0 && q[0]===0 && p[1]===q[1])stationary++;else stationary=0;
    if(stationary>=3)break;
  }
  return true;
}
await readTimeline();
const projectButton=page.getByRole('button',{name:'Projects',exact:true});
let projectCount=0,projectReads=0,listed=false;
try{
  await projectButton.click({timeout:2000});await page.waitForTimeout(450);
  const keys=await page.evaluate(()=>[...new Set([...document.querySelectorAll('[data-testid="projects-panel"] [data-project-id]')].map(el=>el.getAttribute('data-project-id')).filter(id=>/^[-a-zA-Z0-9_]{1,160}$/.test(id)))]);
  listed=true;projectCount=keys.length;
  for(const key of keys.slice(0,6)){
    if(Date.now()>=deadline)break;
    if(decodeURIComponent(new URL(page.url()).pathname)!=='/project/'+key){
      await page.locator('[data-testid="projects-panel"] [data-project-id="'+key+'"]').first().click({timeout:1500});
      await page.waitForTimeout(350);
    }
    if(decodeURIComponent(new URL(page.url()).pathname)!=='/project/'+key)continue;
    if(await readTimeline())projectReads++;
  }
}catch{}
await page.getByRole('button',{name:'Settings',exact:true}).click({timeout:2500});
const after=await subjectOnSettings();
if(before!==after)return {note:'采样期间 Hark 登录账号发生变化，等候下次刷新。'};
return {from,to,subject:before,events:[...observed.values()],note:'Chat 主时间线'+(listed?'与 '+projectReads+'/'+projectCount+' 个已列出项目':'（项目列表本次未取得）')+'的可见问答，按消息去重。已归档项目、非文字任务与隐藏内容的覆盖未核实。'};
`;

export function harkTextObservation(history,month,zone){
  if(!history?.events?.length)return {webTextIssue:history?.note||'网页账单已读取，暂无可核实的带时间 Chat 消息。'};
  const {subject,from,to,events,note}=history;
  const sum=(list,role)=>list.reduce((s,e)=>s+(e.role===role?e.tokens:0),0);
  const recent=events.filter(e=>e.at>to-7*86400000 && e.at<=to),input=sum(recent,'user'),output=sum(recent,'assistant');
  const detail='近 7 天 '+recent.length+' 条可见消息，文本估算输入 '+formatWanTokens(input)+'、输出 '+formatWanTokens(output)+' Token。';
  if(!/^[a-f0-9]{64}$/.test(subject||'')){
    return {webTextIssue:detail+'账户页尚未提供可核对的唯一会员标识。',...(recent.length?{unboundTextObservation:{observedAt:to,tokens:input+output,inputTokens:input,outputTokens:output,messages:recent.length,days:7}}:{})};
  }
  let monthly='';
  const start=Date.parse(harkPreviousMonthlyReset(month?.resetsAt,zone));
  if(Number.isFinite(start) && start>=from && start<=to && to<Date.parse(month.resetsAt) &&
     Number.isFinite(month.remainingPercent)) {
    const tokens=events.filter(e=>e.at>=start && e.at<=to).reduce((sum,e)=>sum+e.tokens,0);
    monthly='按月重置日推算，本周期可见文本 '+formatWanTokens(tokens)+' Token，月额度已用 '+(100-month.remainingPercent)+'%。';
  }
  return {capacitySubject:subject,webTextMeter:{version:1,unit:'visible-text',subject,observedAt:to,from,to,
    coverage:'partial',kind:'turn',events:events.map(({id,at,tokens})=>({id,at,tokens,precisionMs:1})),note:detail+monthly+note}};
}
