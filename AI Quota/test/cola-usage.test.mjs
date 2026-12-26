import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {colaUsage} from '../src/additional-usage.mjs';

const midnight=Date.parse('2026-11-18T00:00:00+08:00');
const window={start:midnight,end:midnight+86399999};
const event=(responseId,time,tokens,responseModel)=>JSON.stringify({
  id:responseId,timestamp:new Date(time).toISOString(),
  message:{role:'assistant',provider:'cola',responseId,responseModel,model:'route',usage:{totalTokens:tokens}}
});
async function log(root,dir,lines) {
  await mkdir(join(root,dir),{recursive:true});
  await writeFile(join(root,dir,'history.jsonl'),lines.join('\n'));
}
test('Cola reads migrated, legacy and subagent ledgers, preferring the real model across copies',async t=>{
  const root=await mkdtemp(join(tmpdir(),'quota-cola-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await log(root,'accounts/a/sessions/main',[event('one',midnight,50),event('old',midnight-1,999)]);
  await log(root,'sessions/main',[event('one',midnight,50,'opus')]);
  await log(root,'accounts/b/sessions/sub',[event('two',midnight+2,7,'deepseek')]);
  const report=await colaUsage(root,window);
  assert.deepEqual(report.issues,[]);assert.equal(report.usageAvailable,true);
  assert.deepEqual(report.rows.sort((a,b)=>a.tokens-b.tokens),[
    {date:'2026-11-18',model:'deepseek',requests:1,tokens:7},
    {date:'2026-11-18',model:'opus',requests:1,tokens:50}
  ]);
});
test('Cola reports missing sources, malformed lines and conflicting copies without losing intact requests',async t=>{
  const root=await mkdtemp(join(tmpdir(),'quota-cola-'));t.after(()=>rm(root,{recursive:true,force:true}));
  assert.equal((await colaUsage(root,window)).usageAvailable,false);
  await log(root,'accounts/a/sessions/main',[event('one',midnight,1),event('one',midnight,7),event('two',midnight,3),'{"usage":']);
  const report=await colaUsage(root,window);
  assert.equal(report.issues.length,2);assert.equal(report.usageAvailable,true);
  assert.deepEqual(report.rows,[{date:'2026-11-18',model:'route',tokens:3,requests:1}]);
});
