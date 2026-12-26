import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {readBackgroundQuota} from './background-quota-app.mjs';
import {AdapterError} from './adapters.mjs';
import {parseAntigravityQuota} from './subscription-page.js';
import {subscriptionRecord} from './subscription-readers.mjs';

const messages={
  3:'Antigravity 没有已登录的主窗口。',
  13:'请允许应用程序中的 Quota Desk 使用辅助功能，随后刷新 Antigravity。',
  21:'未找到 Antigravity 的设置按钮。请确认已登录且主窗口可用。',
  22:'Antigravity 的设置未显示 Usage 用量面板。',
  23:'Usage 用量面板没有返回可配对的额度。',
  24:'Antigravity 正在输入或使用其他设置页，稍后自动重试。',
  25:'Antigravity 未打开设置页。',
  27:'读取期间 Antigravity 登录发生变化，请重新刷新。',
};
const script=fileURLToPath(new URL('./antigravity-quota.swift',import.meta.url));
const readPanel=()=>promisify(execFile)('/usr/bin/swift',[script],{timeout:35000,maxBuffer:4096});
export async function readAntigravityQuota(account,read=readPanel) {
  let stdout;
  try {({stdout}=await read());}
  catch(error){throw new AdapterError(messages[error.code] || 'Antigravity 用量面板读取超时或未就绪。',error.code===13?'permission':'unavailable');}
  const header=/^account ([a-f0-9]{64})\n/.exec(stdout);
  const login=header?.[1]??null;
  if(header)stdout=stdout.slice(header[0].length);
  let data;
  const now=Date.now();
  try{data=parseAntigravityQuota(stdout.normalize('NFKC'),now,true);}
  catch{throw new AdapterError('Usage 已返回面板，未能配对任何一组模型的有效额度读数。','schema');}
  data.agyLogin=login;
  for(const p of data.pools)p.observedAt=new Date(now).toISOString();
  if(account.agyLogin && account.agyLogin!==login)account={...account,pools:[]};
  // A short-window lockout may suppress the weekly countdown. Never copy a sibling clock.
  if(account.source==='antigravity' && account.plan===data.plan){
    for(const p of data.pools){
      const prior=account.pools?.find(old=>old.id===p.id);
      if(!p.resetsAt && p.remainingPercent<100 && prior?.remainingPercent>=p.remainingPercent &&
          Date.parse(prior.resetsAt)>now && prior.boundaryKind==='reset'){
        Object.assign(p,{resetsAt:prior.resetsAt,resetLabel:'沿用本周期倒计时',boundaryKind:'reset'});
      }
    }
  }
  for(const prefix of ['gemini','claude-gpt']){
    if(data.pools.some(p=>p.id===prefix+'-week'))continue;
    const old=account.source==='antigravity' && account.plan===data.plan?
      account.pools.filter(p=>p.id.startsWith(prefix+'-')):[];
    if(!old.length)old.push({id:prefix+'-week',bucket:'week',label:prefix==='gemini'?'Gemini 模型':'Claude 与 GPT'});
    for(const p of old)data.pools.push({...p,observedAt:p.observedAt??account.observedAt??null,refreshFailed:true});
  }
  return subscriptionRecord(account,data,'antigravity',now);
}
export const fetchAntigravity=account=>readBackgroundQuota('Antigravity',()=>readAntigravityQuota(account));
