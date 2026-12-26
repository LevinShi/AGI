import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AdapterError } from './adapters.mjs';
import { subscriptionRecord } from './subscription-readers.mjs';
import { readBackgroundQuota } from './background-quota-app.mjs';

import {cueCacheSubject,cueResetBounds} from './cue-text.mjs';
export {readCueTextWindow} from './cue-text.mjs';
import { parseCueText } from './cue-panel.js';
export const fetchCue = account => readBackgroundQuota('Cue', () => readCuePanel(account));

async function readCuePanel(account) {
  const script = fileURLToPath(new URL('./cue-quota.swift',import.meta.url));
  const startedAt=Date.now();
  const before=await cueCacheSubject().catch(()=>null);
  let stdout;
  try {
    ({stdout}=await promisify(execFile)('/usr/bin/swift',[script],{timeout:30000,maxBuffer:8192}));
  } catch (error) {
    if (error.code === 4) throw new AdapterError('请在 Cue 登录账号，完成后可回到 Quota Desk 刷新。','auth');
    const permission = error.code === 13;
    const stages={3:'Cue 主窗口未打开',21:'当前设置页未显示每周用量',22:'未找到个人菜单',23:'个人菜单无法打开',24:'菜单未显示每周用量',25:'用量面板未打开',26:'未找到使用情况页',27:'用量面板未返回周余量'};
    const shape=/^cue-panel:([周额度含百分比标题剩余重置其他、用量设已打开]{1,90})$/m.exec(error.stderr||'')?.[1]||'';
    const detail=stages[error.code] ? stages[error.code]+(shape?'（'+shape+'）':'') : (error.killed?'读取超时':'系统读取工具没有完成');
    const windows = /^cue-windows:(\d+),(\d+),(\d+)$/m.exec(error.stderr || '');
    if (windows) throw new AdapterError(`Cue 当前打开 ${windows[1]} 个窗口，${windows[2]} 个提供页面，${windows[3]} 个已最小化。未找到「个人菜单」，请打开 Cue 主窗口后刷新。`, 'unavailable');
    throw new AdapterError(permission?'macOS 未授予 Cue 读取器辅助功能访问。可在详情摘录 Cue → 个人菜单 → 每周用量。':
      detail+'。请在 Cue 的个人菜单打开「每周用量」再刷新。',permission?'permission':'unavailable');
  }
  const fields=parseCueText(stdout),finishedAt=Date.now();
  const after=await cueCacheSubject().catch(()=>null);
  fields.capacitySubject=before && before===after ? after : null;
  for(const pool of fields.pools)Object.assign(pool,cueResetBounds(pool.resetLabel,startedAt,finishedAt));
  return subscriptionRecord(account,fields,'cue',finishedAt);
}

export async function cueUsage(w, file = join(homedir(),'Library/Application Support/Cue/DbCache/cue-db-cache.sqlite')) {
  const {DatabaseSync} = await import('node:sqlite');
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    // The cache stores a lifetime sum per conversation, not dated debit events.
    // Only numeric metering fields are projected; messages never leave SQLite.
    const ids = db.prepare('SELECT count(DISTINCT account) AS count FROM session_entity').get();
    if (ids.count > 1) throw Error('Cue 有多个缓存账号，暂不能确认当前账号。');
    const record = db.prepare(`WITH sessions AS (
      SELECT json_extract(payload,'$.uid') AS uid,
        max(json_extract(payload,'$.costedCredits')) AS credits,
        json_extract(payload,'$.createdAt.seconds."$dbCacheBigInt"') AS seconds
      FROM session_entity
      WHERE json_type(payload,'$.costedCredits') IN ('integer','real') AND json_type(payload,'$.uid') = 'text'
      GROUP BY uid
    ) SELECT count(*) AS sessions,coalesce(sum(credits),0) AS points FROM sessions
      WHERE credits >= 0 AND seconds IS NOT NULL AND cast(seconds AS INTEGER) BETWEEN ? AND ?`)
      .get(Math.ceil(w.start/1000),Math.floor(w.end/1000));
    const sessionCredits = {sessions:record.sessions,points:record.points};
    return {rows:[],issues:[],usageAvailable:false,sessionCredits,
      coverageNote:`Cue · 区间内创建的 ${record.sessions} 个本机缓存会话累计消耗 ${record.points} 积分，含创建日以后的活动。缓存未提供这些请求的模型、Token 及逐日扣费。`};
  } finally { db.close(); }
}
