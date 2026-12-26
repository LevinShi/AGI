import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDevinReportReader} from '../src/devin-report-cache.mjs';

test('opening, polling, changing dates and restarting use only saved Devin reports',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'qd-devin-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let account='first',calls=0,fail=false;
  const options={path:join(dir,'reports.json'),account:()=>account,
    models:async()=>{calls++;return {modelMix:{messages:3}};},
    sessions:async()=>{calls++;if(fail)throw Error('offline');return {sessions:2};}};
  const w={first:'2026-11-01',today:'2026-11-07'};
  let read=createDevinReportReader(options);
  assert.equal((await read(w,false)).webUsage,undefined);
  assert.equal(calls,0);
  assert.equal((await read(w,true)).webUsage.sessions,2);
  read=createDevinReportReader(options);
  assert.equal((await read(w,false)).webUsage.sessions,2);
  assert.equal((await read({...w,first:'2026-10-01'},false)).webUsage,undefined);
  assert.equal(calls,2);
  fail=true;
  const partial=await read(w,true);
  assert.equal(partial.webUsage.sessions,2);
  assert.equal(partial.issues.length,1);
  assert.equal(calls,4);
  account='second';
  assert.equal((await read(w,false)).modelMix,undefined);
  assert.equal(calls,4);
});
