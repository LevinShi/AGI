import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createChatExportReader} from '../src/chatgpt-export.mjs';

test('personal export messages follow Singapore dates and stay separate from metered requests',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'qd-chat-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const day=Date.parse('2026-11-15T16:00:00Z');
  const msg=(id,seconds,role='user',metadata={})=>({message:{id,create_time:seconds,author:{role},metadata}});
  const a=msg('a',day/1000-1), b=msg('b',day/1000);
  const docs=[{mapping:{a,b,x:msg('hidden',day/1000,'user',{is_visually_hidden_from_conversation:true}),reply:msg('r',day/1000,'assistant')}},
    {mapping:{again:b}}];
  for(const date of ['2026-11-19','2026-11-21']){
    const path=join(dir,'0123456789abcdef-'+date+'-09-30-27-01234567890abcdef.zip');
    execFileSync('/usr/bin/python3',['-c','import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("conversations-000.json",sys.stdin.read()); z.close()',path],{input:JSON.stringify(docs)});
  }
  const read=createChatExportReader(dir);
  const result=await read({start:day,end:day+86399999});
  assert.equal(result.messages,1);
  assert.equal(result.requests,null);
  assert.equal(result.tokens,null);
  assert.equal(result.latestMessageDay,'2026-11-16');
  assert.equal(result.exportDate,'2026-11-21');
  assert.equal((await read({start:day+86400000,end:day+2*86400000})).messages,null);
});
