import { AdapterError } from './adapters.mjs';
import { runQuotaBrowser } from './tabbit-quota.mjs';

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parseHarkPanel } from './hark-panel.js';
import {HARK_HISTORY,harkTextObservation} from './hark-history.mjs';
export { parseHarkPanel } from './hark-panel.js';
const usageProgram = String.raw`
  const usageLine = /^\d+(?:\.\d+)?% of (?:daily|monthly) limit used$/i;
  try {
    await page.getByText(usageLine).first().waitFor({timeout:12000});
  } catch {
    const path = new URL(page.url()).pathname;
    const login = /\/(?:sign-?in|login|onboarding|auth)(?:\/|$)/i.test(path) ||
      await page.getByText(/^(?:log in|sign in|continue with google|enter your email)$/i).first().isVisible();
    return {quotaError:login?'auth':'unavailable'};
  }
  if (!/^\/settings\/billing\/?$/.test(new URL(page.url()).pathname)) return {quotaError:'unavailable'};
  return await page.evaluate(() => {
    const text=document.body.innerText.replace(/\s+/g,' ');
    const lines=[
      ...(text.match(/\b\d+(?:\.\d+)?% of (?:daily|monthly) limit used\b/gi)||[]),
      ...(text.match(/\b(?:Daily|Monthly) resets[: ]+(?:Today|Tomorrow|[A-Za-z]{3,9} \d{1,2},? \d{4}) (?:at )?\d{1,2}:\d{2} ?(?:AM|PM)\b/gi)||[])
    ];
    const labels = Array.from(document.images,i=>i.alt).filter(v=>/^hark pro[²³23]?$/i.test(v));
    return {lines, plan:labels.length===1?labels[0]:'', zone:Intl.DateTimeFormat().resolvedOptions().timeZone, captured:Date.now()};
  });
`;


const execute = promisify(execFile);

async function harkIsRunning() {
  try {
    await execute('/usr/bin/pgrep', ['-x', 'hark-desktop'], {timeout:1500});
    return true;
  } catch (error) {
    // pgrep's status 1 means no match. Let the bundle-aware native reader
    // decide when the process list itself is unavailable.
    return error.code !== 1 || Boolean(error.stderr?.trim());
  }
}

async function readHarkApp() {
  const script = fileURLToPath(new URL('./hark-panel.swift', import.meta.url));
  const { stdout } = await execute('/usr/bin/swift',[script],{timeout:40000,maxBuffer:8192});
  const lines=stdout.trim().split('\n');
  const captured=Date.now();
  return {lines,captured,zone:Intl.DateTimeFormat().resolvedOptions().timeZone,plan:lines.find(line=>/^hark pro[²³23]?$/i.test(line))||''};
}

export async function readHarkQuota({
  appIsRunning = harkIsRunning,
  readApp = readHarkApp,
  readWeb = () => runQuotaBrowser('hark', `
    const quota=await (async()=>{${usageProgram}})();
    if(quota.quotaError)return quota;
    try {quota.history=await (async()=>{${HARK_HISTORY}})();}catch{}
    return quota;`)
} = {}) {
  let webError;
  try {
    const result=await readWeb();
    return {result,fields:parseHarkPanel(result),source:'web'};
  } catch(error) {webError=error;}
  if (await appIsRunning()) {
    try {
      const result = await readApp();
      return {result, fields:parseHarkPanel(result),source:'app'};
    } catch (error) {
      if(error?.code===13)throw new AdapterError('请在 Tabbit 登录 Hark，或允许 Quota Desk 通过辅助功能读取 Hark。','permission');
    }
  }
  if (webError?.code === 'auth')
    throw new AdapterError('请在 Tabbit 登录 Hark。登录后可关闭 Hark.app 和用量网页，再点刷新。','auth');
  if (webError instanceof AdapterError) throw webError;
  throw new AdapterError('未读到 Hark 每日和每月额度。请在 Tabbit 检查 Hark 的 Usage and plan。','unavailable');
}

export async function fetchHark(account) {
  const {result, fields,source} = await readHarkQuota();
  const shape=result.lines.map(s=>/^hark-history:(home|thread),(\d+),(\d+)$/.exec(s)).find(Boolean);
  const webTextIssue=shape
    ? `Hark 客户端${shape[1]==='home'?'主界面':'当前会话'}可识别 ${shape[2]} 个会话链接和 ${shape[3]} 个时间标签；尚缺可与额度配对的带时间消息记录。`
    : 'Hark 账单页提供每日、每月百分比；尚缺可与额度配对的带时间消息记录。';
  return {...account,capacitySubject:null,webTextMeter:null,unboundTextObservation:null,...fields,
    ...(source==='web'?{webTextIssue:'',...harkTextObservation(result.history,fields.pools.find(p=>p.bucket==='month'),result.zone)}:{webTextIssue}),
    plan:fields.plan||account.plan,source:'hark',observedAt:new Date(result.captured).toISOString(),connection:{type:'hark',status:'ready'}};
}
