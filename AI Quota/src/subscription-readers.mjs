import {recordRead} from './refresh-policy.mjs';
import {fileURLToPath} from 'node:url';
import {readNativePanel} from './native-panel.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {parseSubscriptionPage} from './subscription-page.js';
import {AdapterError} from './adapters.mjs';
import {activityMeter,activityProgramFor} from './gemini-activity.mjs';
import {geminiCapacitySubject} from './verified-capacity.mjs';
import {runQuotaBrowser} from './tabbit-quota.mjs';
import {readBackgroundQuota} from './background-quota-app.mjs';

export function subscriptionRecord(account, fields, source, now=Date.now()) {
  return {...account,...(['gemini','geminipro'].includes(account.providerId)?{capacitySubject:null}:{}),...fields,plan:fields.plan||account.plan,source,observedAt:new Date(now).toISOString(),connection:{type:source,status:'ready'}};
}
const panels = {
  gemini: ['--gemini-usage','Google Chrome → gemini.google.com/usage'],
  cola: ['--cola-balance','Cola → 设置 → 余额及用量'],
  zcode: ['--zcode-usage','ZCode → 设置 → 使用统计 → 个人套餐']
};
async function readPanel(id) {
  if(process.env.QUOTA_NATIVE_PANELS === '1')return readNativePanel(id);
  const exe = process.env.QUOTA_KEYCHAIN_HELPER;
  if (!exe) throw new AdapterError('此来源需要 Quota Desk 桌面版','missing');
  const [flag,location] = panels[id];
  try {
    const {stdout} = await promisify(execFile)(exe,[flag],{timeout:18000,maxBuffer:8192});
    return stdout;
  } catch(e) {
    if(e.code===13) throw new AdapterError('请在系统设置 → 隐私与安全性 → 辅助功能允许 Quota Desk，再刷新。','permission');
    if(e.code===3) throw new AdapterError('未找到用量面板，请打开 '+location+' 并保持可见。','unavailable');
    throw new AdapterError('读取用量面板未完成，请确认 '+location+' 已加载后重试。','unavailable');
  }
}
async function fetchVisibleSubscription(account,id) {
  const text = await readPanel(id);
  try { return subscriptionRecord(account,parseSubscriptionPage(id,text),id); }
  catch { throw new AdapterError('已找到页面，但无法识别额度。请核对 '+panels[id][1]+' 的额度标签。','schema'); }
}
async function attachGeminiActivity(account) {
  const clean={...account,webTextMeter:null,webConversationSample:null,webTextIssue:'暂未取得与额度账号一致的 Gemini 活动记录。'};
  if(!account.capacitySubject)return clean;
  try{
    const known=account.webTextMeter?.subject===account.capacitySubject
      ?account.webTextMeter.events.filter(e=>Number.isSafeInteger(e.outputTokens)&&e.outputTokens>0).map(e=>e.id):[];
    const misses=account.webTextMeter?.subject===account.capacitySubject?(account.webActivityMisses||[]):[];
    let raw;
    if(account.providerId==='gemini'){
      const path=fileURLToPath(new URL('./gemini-activity.py',import.meta.url));
      const {stdout}=await promisify(execFile)('/usr/bin/python3',['-I','-B',path,JSON.stringify(known.slice(-120)),JSON.stringify(misses)],{timeout:85000,maxBuffer:65536});
      raw=JSON.parse(stdout);
      raw.zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    }else raw=await runQuotaBrowser('geminiPro',activityProgramFor(known,misses));
    // Event ids bind the rendered preview, account and minute. A later list-only
    // refresh must retain the full prompt length verified in the earlier detail.
    const previous=new Map((account.webTextMeter?.subject===account.capacitySubject?account.webTextMeter.events:[]).filter(e=>e.outputTokens).map(e=>[e.id,e]));
    for(const row of raw?.rows||[]){
      const detail=previous.get(row.id);
      if(detail && !row.outputTokens)Object.assign(row,{tokens:detail.tokens,outputTokens:detail.outputTokens,clipped:false});
    }
    const meter=activityMeter(raw,account.capacitySubject);
    if(meter){
      const detail=raw.detail,event=meter.events.find(e=>e.id===detail?.eventId);
      const sample=detail?.subject===meter.subject && Number.isSafeInteger(detail.inputTokens) && detail.inputTokens>0 &&
        (!detail.eventId || (event && detail.inputTokens===event.tokens)) &&
        Number.isSafeInteger(detail.outputTokens) && detail.outputTokens>0 && detail.turns===1 &&
        Number.isSafeInteger(detail.observedAt) && detail.observedAt>=meter.observedAt-60000
        ? {...detail,...(event?{at:event.at,precisionMs:event.precisionMs}:{})} : null;
      const issue={permission:'Chrome 的活动列表已读取，打开回复详情的进程未获得辅助功能权限。',tab:'Chrome 的临时活动标签已变化，跳过回复详情。',document:'Chrome 未向辅助功能公开本次临时活动页。',control:'Chrome 的活动页未显示可识别的详情按钮。',click:'Chrome 未打开活动详情。',archive:'Chrome 当前的活动详情未能存为可读页面。',dialog:'Chrome 活动页面尚未展开详情。',link:'活动详情未提供可核实的 Gemini 对话链接。',prompt:'活动详情未识别到完整输入。',noanswer:'该活动的详情没有可见回答。',mismatch:'已读取一组问答，无法唯一确定对应的活动时间。',reader:'Chrome 的回复详情读取器未就绪。',timeout:'Chrome 的回复详情加载超时。'};
      const retries=misses.filter(id=>id!==raw.attempted);
      if(raw.attempted && !raw.rows.some(r=>r.id===raw.attempted && r.outputTokens>0))retries.push(raw.attempted);
      return {...clean,webActivityMisses:retries.slice(-120),webTextMeter:meter,webConversationSample:sample,webTextIssue:issue[raw.detailIssue]||''};
    }
  }catch{/* A missing activity page does not invalidate the signed-in quota meter. */}
  return clean;
}
export async function fetchGeminiSubscription(account) {
  recordRead('Chrome');
  try {
    const script=fileURLToPath(new URL('./gemini-export.py',import.meta.url));
    const {stdout}=await promisify(execFile)('/usr/bin/python3',['-I','-B',script],{timeout:56000,maxBuffer:12000});
    const fields=parseSubscriptionPage('gemini',stdout);
    fields.capacitySubject=/^capacity-subject ([0-9a-f]{64})$/m.exec(stdout)?.[1] || null;
    if(fields.pools.length!==2)throw new AdapterError('Chrome 的 Gemini 用量页只识别到一个周期。请确认 5 小时和周用量都已加载。','schema');
    if(!fields.capacitySubject)throw new AdapterError('Chrome 已读到 Gemini 额度，但无法确认 Jio 所用的 Google 账号。','auth');
    return attachGeminiActivity(subscriptionRecord(account,fields,'gemini'));
  } catch(e){
    if(e instanceof AdapterError)throw e;
    const diagnostic = {
      3:['请打开 Chrome 中已登录 Jio 的浏览器窗口，Quota Desk 会在后台读取。','unavailable'],
      5:['Chrome 有多个 Gemini 窗口或账号。请在 Jio 窗口打开一个用量页以指定账号。','unavailable'],
      8:['Chrome 已打开 Gemini 用量页，但未显示用量百分比。请在 Jio 账号的用量上限页确认套餐。','schema'],
      9:['Chrome 已读到 Gemini 额度，但无法从页面确认唯一的 Google 账号。请检查 Jio 的账号菜单。','auth'],
      10:['Chrome 的 Gemini 用量页缺少可识别的周用量，请确认 5 小时和周用量都已加载。','schema'],
      11:['Chrome 的 Gemini 用量页要求登录。请在 Chrome 登录 Jio 订阅的 Google 账号。','auth'],
      12:['Chrome 未能保存或读取临时用量页。请检查 Chrome 是否允许保存页面，再刷新。','unavailable'],
      13:['请在系统设置中允许 Quota Desk 自动化 Google Chrome。','permission'],
      14:['Chrome 从用量页跳转到了其他页面。请在 Jio 对应的 Chrome 账号中确认 Gemini 用量页可以打开。','unavailable'],
      15:['Chrome 未能创建后台用量标签，请打开 Jio 的 Chrome 窗口后刷新。','unavailable'],
      16:['Chrome 后台用量页读取超时。请确认 Chrome 能正常联网后刷新。','unavailable'],
      18:['Chrome 中的临时用量标签已关闭或不可访问，请再刷新一次。','unavailable']
    };
    const [message,code] = diagnostic[e.code] || (e.killed ? diagnostic[16] : ['Chrome 已读取 Gemini 页面，套餐或额度标签格式未能识别。','schema']);
    throw new AdapterError(message,code);
  }
}
export const fetchColaSubscription = account => {
  if (process.env.QUOTA_NATIVE_PANELS !== '1' && !process.env.QUOTA_KEYCHAIN_HELPER)
    throw new AdapterError('此来源需要 Quota Desk 桌面版','missing');
  return readBackgroundQuota('Cola', async () => {
    const script=fileURLToPath(new URL('./cola-quota.swift',import.meta.url));
    try {
      const {stdout}=await promisify(execFile)('/usr/bin/swift',[script],{timeout:26000,maxBuffer:4096});
      const data=parseSubscriptionPage('cola',stdout);
      return subscriptionRecord(account,data,'cola');
    } catch(e) {
      if(e.code===13)throw new AdapterError('请允许 Quota Desk 使用辅助功能后刷新 Cola。','permission');
      const step={30:'主窗口导航栏',37:'可操作的菜单按钮',31:'更多菜单',32:'设置按钮',33:'余额及用量入口',34:'余额页切换',35:'月度通用积分标题',36:'月度积分明细'}[e.code];
      if(step || !e.code || e.killed)
        throw new AdapterError('Cola 暂未读到'+(step || (e.killed?'面板（超时）':'可核对的积分数与日期'))+'，保留上次值。','unavailable');
      if(account.pools?.some(p=>p.id==='cola-general'))
        throw new AdapterError('未读到月度通用积分，已保留上次值。请检查 Cola 的余额及用量页。','unavailable');
      return fetchVisibleSubscription(account,'cola');
    }
  });
};

export async function fetchPaidGeminiSubscription(account) {
  const data = await runQuotaBrowser('geminiPro', String.raw`
    try {
      await page.getByText(/^(?:每[週周]上限|(?:weekly|week) limits?)$/i).first().waitFor({timeout:18000});
    } catch {
      return {quotaError:await page.getByText(/^(?:Sign in|登入|登录)$/i).first().isVisible()?'auth':'unavailable'};
    }
    if (!/^\/(?:u\/0\/)?usage\/?$/.test(new URL(page.url()).pathname)) return {quotaError:'unavailable'};
    const subject = await page.evaluate(${geminiCapacitySubject.toString()});
    const text = await page.evaluate(() => document.body.innerText.split('\n')
      .map(line => line.trim())
      .filter(line => /^(?:(?:Google AI )?PRO|目前(?:使用量|用量)|目前使用量|当前(?:使用量|用量)|當前(?:使用量|用量)|Current (?:usage|session)|每[週周]上限|(?:weekly|week) limits?)$/i.test(line)
        || /^(?:Used tokens|Tokens used|已使用(?:的)?(?:詞元|词元|Token 數|Token 数)|已用 Token)\s*[:：]\s*[\d,]+$/i.test(line)
        || /^(?:(?:已使用|已用|Used|剩余|剩餘|Remaining)\s*\d+(?:\.\d+)?\s*%|\d+(?:\.\d+)?\s*%\s*(?:used|remaining|left)|(?:重[設设置]時間|重置时间|將於|将于|Resets? at|Resets? on).{1,100})$/i.test(line))
      .slice(0,32).join('\n'));
    return {subject,text};
  `);
  try {
    const fields = parseSubscriptionPage('geminipro', data.text);
    fields.capacitySubject = data.subject;
    if (fields.plan !== 'Google AI PRO' || fields.pools.length !== 2) throw Error('Pro quota missing');
    return attachGeminiActivity(subscriptionRecord(account,fields,'geminipro'));
  } catch {
    throw new AdapterError('Tabbit 未返回付费账号的 PRO 两段额度。请确认 Gemini 的默认登录账号。', 'schema');
  }
}

export function decodeZCodePanel(account,text) {
  const updated = /最近刷新时间[：:]\s*(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(text);
  if (!updated) throw new AdapterError('ZCode 用量面板未提供最近刷新时间','schema');
  const [,y,m,d,h,min] = updated.map(Number);
  // Both labels come from the same Mac application's local clock.
  const observed = new Date(y,m-1,d,h,min);
  const pools=[];
  for (const [bucket,pattern] of [['h5',/5\s*小时剩余\s*(\d+(?:\.\d+)?)\s*%\s*(?:(\d+)月(\d+)日\s*(\d+):(\d+))?/],['week',/每周剩余\s*(\d+(?:\.\d+)?)\s*%\s*(?:(\d+)月(\d+)日\s*(\d+):(\d+))?/]]) {
    const hit = pattern.exec(text);
    if (!hit || Number(hit[1])>100) throw new AdapterError('未识别完整的 ZCode 5 小时和周额度','schema');
    let resetsAt = null;
    if (hit[2]) {
      const [, , month,day,hour,minute] = hit.map(Number);
      const reset = new Date(y,month-1,day,hour,minute);
      if (m===12 && month===1) reset.setFullYear(y+1);
      resetsAt=reset.toISOString();
    }
    pools.push({id:'coding-'+bucket,bucket,label:'Coding Plan',remainingPercent:Number(hit[1]),resetsAt,boundaryKind:'reset'});
  }
  return subscriptionRecord(account,{pools,coverage:{month:'not_applicable'}},'zcode',observed.getTime());
}
export async function fetchZCodeSubscription(account) {
  return decodeZCodePanel(account,await readPanel('zcode'));
}
