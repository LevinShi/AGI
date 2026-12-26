import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {parseCueText} from '../src/cue-panel.js';
import {cueUsage} from '../src/cue-reader.mjs';

test('Cue reads the weekly percentage and retains only original countdown precision',()=>{
  const fields = parseCueText('使用情况\nPlus\n每周用量 剩余 50% 1 天后重置 · 剩余 0 次重置');
  const [pool]=fields.pools;
  assert.equal(pool.remainingPercent,50);
  assert.equal(pool.resetLabel,'1 天后重置');
  assert.equal(pool.resetsAt,undefined);
  for (const text of ['剩余 0 次重置','每周用量 剩余 101%','每周用量 剩余 40%\n每周用量 剩余 38%']) {
    assert.throws(()=>parseCueText(text));
  }
});

test('Cue groups only the lifetime spend of sessions created within the selected window',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'quota-cue-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const file=join(folder,'cue-test.sqlite');
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE session_entity (account TEXT,payload TEXT)');
  const insert=db.prepare('INSERT INTO session_entity VALUES (?,?)');
  const make=(uid,seconds,costedCredits)=>JSON.stringify({uid,costedCredits,createdAt:{seconds:{$dbCacheBigInt:String(seconds)}}});
  const start=Date.parse('2026-11-24T00:00:00+08:00'),end=start+86400000-1;
  for (const [id,s,cost] of [['older',-1,40],['first',0,2],['first',0,2],['last',86399,8],['later',86400,3]]) {
    insert.run('one',make(id,start/1000+s,cost));
  }
  db.close();
  const result=await cueUsage({start,end},file);
  assert.deepEqual(result.sessionCredits,{sessions:2,points:10});
  assert.deepEqual(result.rows,[]);
  assert.equal(result.usageAvailable,false);
});
