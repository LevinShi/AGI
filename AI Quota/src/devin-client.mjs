import {AdapterError,baseSnapshot} from './adapters.mjs';
import {runQuotaBrowser} from './tabbit-quota.mjs';

// Run on the visible label of a Devin chart. Only inspect the props for that
// displayed metric. No browser storage, account identifiers or messages.
function quotaWidget(el) {
  const parent = el.parentElement;
  const percent = parent?.innerText.match(/(\d+(?:\.\d+)?)%\s*used/i);
  const key = Object.keys(el).find(k=>k.startsWith('__reactFiber$'));
  for(let f=el[key]; f; f=f.return) {
    const p=f.memoizedProps;
    if(p?.label===el.textContent.trim() && Number.isFinite(p.percentage)) {
      const time=Date.parse(p.resetAt);
      return {used:p.percentage,reset:Number.isFinite(time)?new Date(time).toISOString():null};
    }
  }
  return percent ? {used:Number(percent[1]),reset:null} : null;
}

// Bind the two displayed quota widgets to the signed-in user and the org
// that actually supplied the active quota query. Only the digest leaves Devin.
export function devinNativeCounters(data) {
  const result = {};
  for (const [pool, prefix] of [['week','weekly'],['day','daily']]) {
    const tokens = data?.[prefix + '_tokens_used'];
    const used = data?.[prefix + '_percentage'];
    if (!Number.isSafeInteger(tokens) || tokens < 0 || !Number.isFinite(used) || used < 0 || used > 100) continue;
    const byModel = data[prefix + '_tokens_by_model'];
    const medium = 'claude-opus-5-5-medium';
    const onlyMedium = tokens > 0 && byModel?.[medium] === tokens && Object.entries(byModel)
      .every(([model, n]) => model === medium || n === 0);
    result[pool] = {used,capacityTokens:tokens,...(onlyMedium ? {capacityModel:medium} : {})};
  }
  return result;
}

async function devinCapacityEvidence(el, counters) {
  const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
  for (let f = el[key]; f; f = f.return) {
    const cache = f.memoizedProps?.value?.getQueryCache?.();
    if (!cache) continue;
    const [usage, ...otherPools] = cache.findAll({queryKey:['billing','quota','usage'],type:'active'});
    const [profile, ...otherUsers] = cache.findAll({queryKey:['userInfo'],type:'active'});
    const org = usage?.queryKey[3], user = profile?.queryKey[1];
    if (otherPools.length || otherUsers.length || usage?.state?.status !== 'success' ||
        profile?.state?.status !== 'success' || !/^org-[\da-z-]+$/i.test(org || '') ||
        !/^user-[\da-z-]+$/i.test(user || '')) return null;
    const keyBytes = new TextEncoder().encode('Quota Desk:devin-quota:v1:' + org + '/' + user);
    const digest = await crypto.subtle.digest('SHA-256', keyBytes);
    const subject = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
    return {subject, counters:counters(usage.state.data)};
  }
  return null;
}

const quotaQuery = `
const weekly=page.getByText('Weekly quota',{exact:true}).first();
try {await weekly.waitFor({timeout:16000});}catch{return {status: /login|sign-in|auth/.test(page.url())?401:502};}
const daily=page.getByText('Daily quota',{exact:true}).first();
const meter=await weekly.evaluate(el=>(${devinCapacityEvidence.toString()})(el,(${devinNativeCounters.toString()})));
const week=await weekly.evaluate(${quotaWidget.toString()});
const day=await daily.isVisible()?await daily.evaluate(${quotaWidget.toString()}):null;
await page.getByText(/^Renews on |^Expires on |^Free$/).first().waitFor({timeout:6000}).catch(()=>{});
const text=await page.locator('body').innerText();
const lines=text.split('\\n').map(v=>v.trim()).filter(Boolean);
const index=lines.indexOf('Current plan');
if(index<0)return {status:502};
const section=lines.slice(index+1,index+7);
return {status:200,subject:meter?.subject,counters:meter?.counters,plan:section[0],price:section.find(v=>/^\\$[\\d.,]+\\/(?:month|year)$/i.test(v)),renewal:section.find(v=>/^Renews on /.test(v))?.slice(10),week,day};
`;

export function decodeDevin(account,data) {
  if(data?.status===401)throw new AdapterError('请在 Tabbit 登录 Devin 后刷新。','auth');
  if(data?.status!==200 || !data.plan || !data.week)throw new AdapterError('未找到 Devin 的套餐或周额度，请在 Tabbit 确认 Usage & Limits 页面已加载。','schema');
  const pools=[];
  for(const [id,q] of [['week',data.week],['day',data.day]]) {
    if(!q)continue;
    if(!Number.isFinite(q.used)||q.used<0||q.used>100)throw new AdapterError('Devin 额度百分比无效。','schema');
    const native = data.counters?.[id];
    const counted = native?.used === q.used && Number.isSafeInteger(native?.capacityTokens) && native.capacityTokens >= 0
      ? {capacityTokens:native.capacityTokens,capacityModel:native.capacityModel} : {};
    pools.push({id,...counted,bucket:id==='week'?'week':'other',label:id==='week'?'周额度':'日额度',usedPercent:q.used,resetsAt:q.reset,boundaryKind:'reset'});
  }
  const result=baseSnapshot({...account,capacitySubject:data.subject},'devin',pools);
  result.plan=[data.plan,data.price].filter(Boolean).join(' · ');
  const renewal = data.renewal && /^[A-Za-z]+ \d{1,2}, \d{4}$/.test(data.renewal) ? Date.parse(data.renewal+' 00:00 GMT') : NaN;
  result.renewalLabel=Number.isFinite(renewal)?new Date(renewal).toISOString().slice(0,10):'';
  result.coverage={h5:'not_applicable',month:'not_applicable',week:'unknown'};
  return result;
}

export async function fetchDevin(account) {
  return decodeDevin(account,await runQuotaBrowser('devin',quotaQuery));
}

// The personal chart groups the official cascadeRuns by model and counts sent
// messages. Read that chart's active 30-day result without copying session IDs.
export function groupDevinMessages(runs) {
  if(!Array.isArray(runs))return null;
  const byModel=new Map();
  let messages=0;
  for(const run of runs) {
    const raw=run.messagesSent;
    if(!['number','bigint','string'].includes(typeof raw)||!/^\d+$/.test(String(raw)))return null;
    const n=Number(raw);
    if(!Number.isSafeInteger(n)||!Number.isSafeInteger(messages+n))return null;
    if(!n)continue;
    const model=run.model && run.model!=='Unknown' ? String(run.model).slice(0,100) : '未标注模型';
    byModel.set(model,(byModel.get(model)||0)+n);
    messages+=n;
  }
  const models=[...byModel].sort((a,b)=>b[1]-a[1]).map(([model,count])=>({model,count,percent:100*count/messages}));
  return {messages,models};
}

function modelWidget(el, group) {
  const key=Object.keys(el).find(k=>k.startsWith('__reactFiber$'));
  for(let f=el[key];f;f=f.return) {
    const client=f.memoizedProps?.value;
    if(typeof client?.getQueryCache!=='function')continue;
    const [report,...others]=client.getQueryCache().findAll({queryKey:['windsurf-user-metrics'],type:'active'});
    if(others.length||report?.state.status!=='success'||report.state.fetchStatus!=='idle')return null;
    const runs=report.state.data?.queryResults?.find(r=>r.resultType?.case==='cascadeRuns');
    return group(runs?.resultType?.value?.cascadeRuns);
  }
  return null;
}

export async function devinModelUsage() {
  const data=await runQuotaBrowser('devinAnalytics',`
    const chart=page.getByText('Local model usage',{exact:true}).first();
    await chart.waitFor({timeout:16000});
    const collect=el=>(${modelWidget.toString()})(el,(${groupDevinMessages.toString()}));
    for(let i=0;i<15;i++){
      const report=await chart.evaluate(collect);
      if(report){
        const cards={};
        for(const label of ['Agent lines written','Total web searches','Total MCP invocations']) {
          const node=page.getByText(label,{exact:true}).first();
          cards[label]=await node.isVisible()?await node.evaluate(e=>e.parentElement?.parentElement?.innerText??''):null;
        }
        return {...report,cards};
      }
      await page.waitForTimeout(300);
    }
    return null;`);
  if(!data||!Number.isSafeInteger(data.messages)||!Array.isArray(data.models)||
    data.models.some(m=>!m.model||!Number.isFinite(m.percent)||m.percent<0||m.percent>100))throw new Error('Invalid model usage');
  return {scope:'model-mix',modelMix:{messages:data.messages,models:data.models},activity:parseDevinActivity(data.cards),usageAvailable:false,rows:[],issues:[]};
}

// These are official 30-day activity counters, not model tokens or requests.
export function parseDevinActivity(cards={}) {
  const output={};
  for(const [field,label] of [['linesWritten','Agent lines written'],['webSearches','Total web searches'],['mcpInvocations','Total MCP invocations']]) {
    const lines=typeof cards?.[label]==='string'?cards[label].split('\n').map(s=>s.trim()).filter(Boolean):[];
    const index=lines.indexOf(label),raw=lines[index+1];
    const n=index>=0 && /^\d{1,3}(?:,\d{3})*$|^\d+$/.test(raw??'')?Number(raw.replaceAll(',','')):NaN;
    output[field]=Number.isSafeInteger(n)&&n>=0?n:null;
  }
  return output;
}
