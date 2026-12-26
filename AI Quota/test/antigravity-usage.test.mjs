import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,rm} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {antigravityUsage} from '../src/antigravity-usage.mjs';

function integer(n){
  const bytes=[];
  while(n>=128){bytes.push((n%128)|128);n=Math.floor(n/128);}
  return Buffer.from([...bytes,n]);
}
const number=(field,n)=>Buffer.concat([integer(field*8),integer(n)]);
function data(field,value){
  const bytes=Buffer.from(value);
  return Buffer.concat([integer(field*8+2),integer(bytes.length),bytes]);
}
function generation(id,tokens=100,step=1){
  const usage=Buffer.concat([number(2,tokens),number(3,21),number(4,10),number(5,50),number(9,5),number(10,16),data(11,id)]);
  const chat=Buffer.concat([data(4,usage),data(12,number(1,2)),data(17,data(2,usage)),data(19,'gemini-test')]);
  return Buffer.concat([data(1,chat),data(2,integer(step))]);
}
function createDb(directory,name,records){
  const db=new DatabaseSync(join(directory,name));
  try{
    db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY,metadata BLOB); CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB)');
    const instant=Date.parse('2026-11-24T00:00:00+08:00')/1000;
    for(const [idx,sec] of [[1,instant],[2,instant-1]]){
      db.prepare('INSERT INTO steps VALUES (?,?)').run(idx,data(1,number(1,sec)));
    }
    records.forEach((b,i)=>db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(i,b));
  }finally{db.close();}
}
const start=Date.parse('2026-11-24T00:00:00+08:00'),window={start,end:start+86399999};
test('Antigravity aggregates Singapore-day response IDs once, including cache and total output',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'antigravity-usage-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  createDb(dir,'primary.db',[generation('same'),generation('today'),generation('yesterday',9999,2),data(7,Buffer.alloc(0))]);
  createDb(dir,'fork.db',[generation('same')]);
  const result=await antigravityUsage(window,dir);
  assert.deepEqual(result.issues,[]);
  assert.equal(result.usageAvailable,true);
  const tolerance=1000;
  const compare=await antigravityUsage({start:start-tolerance,end:window.end,geminiBoundary:{start,tolerance}},dir);
  assert.deepEqual(compare.geminiBoundaryTokens,{early:10442,center:362,late:0});
  assert.deepEqual(result.rows,[{date:'2026-11-24',model:'gemini-test',requests:2,tokens:362,outputTokens:42,uncachedTokens:242,timedMs:4000,timedTokens:40}]);
});
test('Antigravity excludes conflicting copies, unreadable databases, and missing metering',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'antigravity-unavailable-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  createDb(dir,'primary.db',[generation('same'),generation('same',7),Buffer.from([255]),data(1,data(19,'gemini-only'))]);
  new DatabaseSync(join(dir,'old.db')).close();
  const result=await antigravityUsage(window,dir);
  assert.deepEqual(result.rows,[]);
  assert.equal(result.usageAvailable,false);
  assert.equal(result.issues.length,3);
});
