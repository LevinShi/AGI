import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {aggregateDevinRequests,devinLocalUsage} from '../src/devin-local-usage.mjs';
const window={start:Date.parse('2026-11-17T00:00:00+08:00'),end:Date.parse('2026-11-21T23:59:59+08:00')};
const fixture=(id,time='2026-11-18T15:59:59Z')=>({requestId:id,messageId:'msg-'+id,model:'m',completedAt:time,metrics:{input_tokens:2,cache_read_tokens:30,cache_creation_tokens:8,context_input_tokens:40,output_tokens:10,total_time_ms:2000,ttft_ms:1000,tokens_per_sec:10}});
test('Devin deduplicates restored copies across sessions and timestamps generation in Singapore',()=>{
 const a=fixture('a'),copy={...a,metrics:{...a.metrics,tokens_per_sec:10.0000000001}},missingId={...a,requestId:null};
 const out=aggregateDevinRequests([a,copy,missingId,fixture('b','2026-11-18T16:00:00Z')],window);
 assert.deepEqual(out.rows.map(r=>[r.date,r.tokens,r.requests]),[['2026-11-18',50,1],['2026-11-19',50,1]]);
 assert.equal(out.localMetering.duplicateCopies,2);assert.equal(out.rows[0].inputTokens,40);assert.equal(out.rows[0].timedTokens,9);assert.equal(out.rows[0].timedMs,1000);
});
test('Devin does not silently count conflicting meters, missing dates, or double-added caches',()=>{
 const a=fixture('a'),conflict={...a,metrics:{...a.metrics,output_tokens:11}};
 const bad=fixture('bad');bad.metrics.context_input_tokens=32;
 const noDate={...fixture('date'),completedAt:null};
 const out=aggregateDevinRequests([a,conflict,bad,noDate],window);
 assert.equal(out.rows.length,0);assert.equal(out.localMetering.conflictingRequests,1);assert.equal(out.localMetering.invalidRows,2);assert.equal(out.issues.length,2);
});
test('Devin accepts known zero cache counters and keeps missing speed unknown',()=>{
 const a=fixture('c');a.model='compactor';a.metrics={input_tokens:100,output_tokens:20,cache_read_tokens:null,cache_creation_tokens:null,context_input_tokens:100};
 const out=aggregateDevinRequests([a],window);assert.equal(out.rows[0].tokens,120);assert.equal(out.rows[0].timedMs,0);assert.equal(out.rows[0].model,'compactor');
});
test('SQLite adapter reads request metadata without using session current model or copy creation date',async t=>{
 const home=await mkdtemp(join(tmpdir(),'devin-meter-test-'));t.after(()=>rm(home,{recursive:true,force:true}));
 const folder=join(home,'.local/share/devin/cli');await mkdir(folder,{recursive:true});
 const {DatabaseSync}=await import('node:sqlite');const db=new DatabaseSync(join(folder,'sessions.db'));
 db.exec('CREATE TABLE message_nodes(created_at INTEGER,chat_message TEXT)');
 const r=fixture('one');const msg={message_id:r.messageId,role:'assistant',content:'private content not returned',metadata:{request_id:r.requestId,generation_model:r.model,created_at:r.completedAt,metrics:r.metrics}};
 db.prepare('INSERT INTO message_nodes VALUES(?,?)').run(0,JSON.stringify(msg));db.prepare('INSERT INTO message_nodes VALUES(?,?)').run(9999999999,JSON.stringify(msg));db.close();
 const result=await devinLocalUsage(window,home);assert.equal(result.rows[0].requests,1);assert.equal(result.rows[0].tokens,50);assert.equal(result.rows[0].date,'2026-11-18');assert.doesNotMatch(JSON.stringify(result),/private content|msg-one/);
});
