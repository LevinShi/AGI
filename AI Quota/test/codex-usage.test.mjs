import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, appendFile, copyFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCodexUsageReader} from '../src/codex-usage.mjs';

test('Singapore days, fork boundaries, snapshots, archived copies and late additions', async t => {
  const root = await mkdtemp(join(tmpdir(),'quota-usage-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const read = createCodexUsageReader(root,()=>Date.parse('2026-11-13T09:00:00Z'));
  assert.match((await read()).issues.join(),/未找到/);
  for (const dir of ['sessions','archived_sessions']) await mkdir(join(root,dir));
  const file=join(root,'sessions/rollout-active.jsonl');
  const before='2026-11-12T15:59:59.000Z', after='2026-11-12T16:00:00.000Z';
  const row=(type,payload,timestamp=before)=>JSON.stringify({timestamp,type,payload})+'\n';
  const usage=(time,last,total)=>row('event_msg',{type:'token_count',info:{
    last_token_usage:{total_tokens:last,cached_input_tokens:3},total_token_usage:{total_tokens:total}
  }},time);
  await writeFile(file,row('session_meta',{id:'original'})+row('turn_context',{model:'first'})+
    usage(before,15,15)+usage(after,15,15)+row('turn_context',{model:'second'},after)+usage(after,15,30));
  await copyFile(file,join(root,'archived_sessions/rollout-copy.jsonl'));
  await writeFile(join(root,'sessions/rollout-fork.jsonl'),row('session_meta',{id:'fork',subagent_history_start_ordinal:3})+
    row('turn_context',{model:'parent'})+usage(after,15,15)+row('turn_context',{model:'reviewer'})+
    usage(after,4,19));
  const byDay=(result,date)=>result.days.find(d=>d.date===date).models;
  const first=await read();
  assert.deepEqual(first.issues,[]);
  assert.deepEqual(byDay(first,'2026-11-12'),[{model:'first',tokens:15,requests:1}]);
  assert.deepEqual(byDay(first,'2026-11-13'),[{model:'second',tokens:15,requests:1},{model:'reviewer',tokens:4,requests:1}]);
  await appendFile(file,usage(after,10,40));
  const [updated,concurrent]=await Promise.all([read(),read()]);
  assert.deepEqual(updated,concurrent);
  assert.deepEqual(byDay(updated,'2026-11-13')[0],{model:'second',tokens:25,requests:2});
});

test('compressed Work records are included exactly once across active and archive copies', async t => {
  const {zstdCompressSync} = await import('node:zlib');
  const root = await mkdtemp(join(tmpdir(),'quota-work-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for (const dir of ['sessions','archived_sessions']) await mkdir(join(root,dir));
  const timestamp='2026-11-12T16:00:00.000Z';
  const rows=[
    {type:'session_meta',payload:{id:'work',originator:'codex_work_desktop'}},
    {type:'turn_context',payload:{model:'work-model'}},
    {type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{total_tokens:101},total_token_usage:{total_tokens:101}}}}
  ];
  const body=rows.map(row=>JSON.stringify({timestamp,...row})).join('\n');
  await writeFile(join(root,'archived_sessions/rollout-work.jsonl.zst'),zstdCompressSync(body));
  const read=createCodexUsageReader(root,()=>Date.parse(timestamp));
  assert.deepEqual((await read()).openaiCoverage.work,{tokens:101,requests:1});
  await writeFile(join(root,'sessions/rollout-work.jsonl'),body);
  const s=await read();
  assert.deepEqual(s.openaiCoverage.work,{tokens:101,requests:1});
  assert.deepEqual(s.days.at(-1).models,[{model:'work-model',tokens:101,requests:1}]);
});

test('正文速度只取同次回复计时，去重且不增加账单 Token',async t=>{
  const root=await mkdtemp(join(tmpdir(),'quota-speed-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const now=Date.parse('2026-12-20T02:00:00Z');
  await mkdir(join(root,'sessions'));
  const msg={type:'item_completed',item:{id:'one',type:'AgentMessage'},content_token_count:61,started_at_ms:now-1000,completed_at_ms:now};
  const data=[['session_meta',{id:'s'}],['turn_context',{model:'gpt'}],['event_msg',msg],['event_msg',msg],
    ['event_msg',{...msg,item:{type:'Reasoning'}}],['event_msg',{type:'token_count',info:{last_token_usage:{total_tokens:500,output_tokens:80},total_token_usage:{total_tokens:500}}}]];
  await writeFile(join(root,'sessions/rollout-speed.jsonl'),data.map(([type,payload])=>JSON.stringify({timestamp:new Date(now).toISOString(),type,payload})).join('\n'));
  const res=await createCodexUsageReader(root,()=>now)();
  assert.deepEqual(res.days.at(-1).models,[{model:'gpt',tokens:500,requests:1,timedTokens:60,timedMs:1000}]);
});
