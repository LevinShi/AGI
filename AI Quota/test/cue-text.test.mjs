import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {readCueTextWindow,cueResetBounds} from '../src/cue-text.mjs';

test('Cue text counts final unique turns in (start,end] and rejects ambiguous attribution',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cue-text-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'sample.db'), db=new DatabaseSync(file);
 t.after(()=>db.close());
 db.exec('CREATE TABLE session_entity(account TEXT); CREATE TABLE session_view_event(account TEXT,payload TEXT)');
 const put=(id,sender,content,timestamp,extra={})=>db.prepare('INSERT INTO session_view_event VALUES(?,?)').run('one',JSON.stringify({id,type:'chat',messageType:'text',sender,content,timestamp,...extra}));
 put('before','user','earlier',1);
 put('a','user','测试',2,{messageEventId:'m1'});put('a-copy','user','测试',2,{messageEventId:'m1'});
 put('b','assistant','done',3);put('b-delta','assistant','partial',2,{type:'chatDelta'});
 put('b-hidden','assistant','invisible',2,{noRender:true});put('after','user','later',4);
 const result=await readCueTextWindow({start:1,end:3},file);
 assert.equal(result.messages,2);assert.equal(result.tokens,3);assert.equal(result.inputTokens,2);
 assert.equal(result.outputTokens,1);assert.equal(result.observedFrom,2);assert.equal(result.observedTo,3);
 assert.match(result.subject,/^[0-9a-f]{64}$/);
 put('b','assistant','different',3);await assert.rejects(readCueTextWindow({start:1,end:3},file),/副本/);
 db.exec("INSERT INTO session_entity VALUES('two')");await assert.rejects(readCueTextWindow({start:1,end:3},file),/唯一账号/);
});

test('Cue coarse reset labels keep both rounding bounds with separate capture times',()=>{
 const begin=Date.UTC(2026,10,20),end=begin+2000;
 const bounds=cueResetBounds('3 天后重置',begin,end);
 assert.equal(Date.parse(bounds.resetEarliestAt),begin+2*86400000);
 assert.equal(Date.parse(bounds.resetLatestAt),end+4*86400000);
 assert.equal(Date.parse(cueResetBounds('resets in 1 day',begin,end).resetEarliestAt),begin);
 assert.deepEqual(cueResetBounds('unknown',begin,end),{});
});
