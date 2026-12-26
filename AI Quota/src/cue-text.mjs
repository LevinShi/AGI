import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {visibleTextTokens} from './visible-text.js';

const defaultFile=join(homedir(),'Library/Application Support/Cue/DbCache/cue-db-cache.sqlite');

function singleCacheSubject(db) {
  const accounts=db.prepare('SELECT account FROM session_entity UNION SELECT account FROM session_view_event LIMIT 2').all();
  if(accounts.length!==1 || typeof accounts[0].account!=='string' || !accounts[0].account)
    throw Error('Cue 本机会话缓存没有唯一账号。');
  return createHash('sha256').update('quota-desk-cue-cache-v1:'+accounts[0].account).digest('hex');
}

export async function cueCacheSubject(file=defaultFile){
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(file,{readOnly:true});
  try {return singleCacheSubject(db);} finally {db.close();}
}

// (start,end], reported turns only. No conversation text, identifiers or titles leave this function.
export async function readCueTextWindow({start,end},file=defaultFile) {
  if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)throw Error('Cue 文本区间无效。');
  const {DatabaseSync}=await import('node:sqlite'),db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec('BEGIN');
    const subject=singleCacheSubject(db);
    const rows=db.prepare(`WITH visible AS (
      SELECT coalesce(nullif(json_extract(payload,'$.messageEventId'),''),json_extract(payload,'$.id')) AS uid,
        json_extract(payload,'$.timestamp') AS at,
        json_extract(payload,'$.sender') AS sender,json_extract(payload,'$.content') AS body
      FROM session_view_event
      WHERE json_extract(payload,'$.type')='chat' AND json_extract(payload,'$.messageType')='text'
        AND coalesce(json_extract(payload,'$.noRender'),0)=0 AND json_type(payload,'$.content')='text'
        AND json_type(payload,'$.timestamp')='integer'
    ) SELECT min(at) AS at,min(sender) AS sender,min(body) AS body,
      count(DISTINCT at) AS times,count(DISTINCT sender) AS roles,count(DISTINCT body) AS bodies,
      uid IS NOT NULL AND length(uid)>0 AS identified
      FROM visible WHERE sender IN ('user','assistant') AND trim(body)<>''
      GROUP BY uid HAVING max(at)>? AND min(at)<=?`);
    let inputTokens=0,outputTokens=0,messages=0,observedFrom=null,observedTo=null;
    for(const row of rows.iterate(start,end)){
      if(!row.identified||row.times!==1||row.roles!==1||row.bodies!==1)throw Error('Cue 有无法唯一归属的消息副本。');
      const tokens=visibleTextTokens(row.body);
      if(!tokens)continue;
      if(row.sender==='user')inputTokens+=tokens;else outputTokens+=tokens;
      messages++;observedFrom=observedFrom==null?row.at:Math.min(observedFrom,row.at);
      observedTo=observedTo==null?row.at:Math.max(observedTo,row.at);
    }
    return {subject,tokens:inputTokens+outputTokens,inputTokens,outputTokens,messages,observedFrom,observedTo};
  } finally {db.close();}
}

// A whole unit displayed by Cue can be rounded up or down. Use both extremes.
export function cueResetBounds(label,startedAt,finishedAt){
  const match=/^(?:resets? in )?(\d+)\s*(天|小[时時]|分[钟鐘]|days?|hours?|minutes?)/i.exec(label||'');
  if(!match)return {};
  const count=Number(match[1]),unit=/天|day/i.test(match[2])?86400000:/小|hour/i.test(match[2])?3600000:60000;
  if(count*unit>7*86400000 || !Number.isFinite(startedAt) || !Number.isFinite(finishedAt) || finishedAt<startedAt)return {};
  return {resetEarliestAt:new Date(startedAt+Math.max(0,count-1)*unit).toISOString(),
    resetLatestAt:new Date(finishedAt+(count+1)*unit).toISOString()};
}
