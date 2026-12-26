import test from 'node:test';
import assert from 'node:assert/strict';
import {groupDevinMessages,decodeDevin} from '../src/devin-client.mjs';
import {initialAccounts} from '../src/catalog.js';
import {projectAccount,beijingTime} from '../src/domain.js';

test('Devin subscription uses weekly quota for sorting and keeps the renewal date separate',()=>{
  const a=initialAccounts().find(a=>a.providerId==='devin');
  const result=decodeDevin(a,{status:200,plan:'Pro',price:'$20/month',renewal:'December 16, 2026',
    day:{used:10,reset:'2026-11-17T08:00:00Z'},week:{used:25,reset:'2026-11-22T08:00:00Z'}});
  assert.equal(result.plan,'Pro · $20/month');
  assert.equal(result.renewalLabel,'2026-12-16');
  const view=projectAccount(result);
  assert.equal(beijingTime(view.primaryReset.resetsAt),'11/22 16:00');
  assert.equal(view.primaryReset.percent,75);
  assert.throws(()=>decodeDevin(a,{status:401}),{code:'auth'});
});
test('Devin groups messages, counts unknown models and does not infer requests or tokens',()=>{
  assert.deepEqual(groupDevinMessages([{model:'m',messagesSent:2n},{model:'m',messagesSent:'1'},{model:'Unknown',messagesSent:1}]),
    {messages:4,models:[{model:'m',count:3,percent:75},{model:'未标注模型',count:1,percent:25}]});
  assert.deepEqual(groupDevinMessages([]),{messages:0,models:[]});
  assert.equal(groupDevinMessages(null),null);
  assert.equal(groupDevinMessages([{model:'m',messagesSent:null}]),null);
});

import {summarizeWebSessions} from '../src/devin-web-usage.mjs';
test('web sessions are attributed once to their Singapore creation day, with only matching cloud charges',()=>{
  const row=(id,origin,time)=>({devin_id:id,session_origin:origin,created_at:time});
  const t='2026-11-16T16:00:01Z', first=row('one','webapp',t), second=row('two','webapp','2026-11-16T15:59:50Z');
  const rows=[first,first,second,row('three','desktop',t),row('four','slack',t),{...first,devin_id:'demo',is_example_session:true}];
  const bill={session_id:'one',overage_dollars:.25,acu_used:-2};
  const result=summarizeWebSessions(rows,[bill,bill,{session_id:'two',overage_dollars:0,acu_used:1},{session_id:'three',overage_dollars:25}],0,Date.parse(t));
  assert.deepEqual(result,{sessions:2,billed:2,dollars:.25,acus:3,days:[{date:'2026-11-16',count:1},{date:'2026-11-17',count:1}]});
  assert.equal(summarizeWebSessions(rows,[bill],0,Date.parse(t)).dollars,null);
  assert.equal(summarizeWebSessions([first],[{session_id:'one',acu_used:3}],0,Date.parse(t)).dollars,null);
});

import {parseDevinActivity} from '../src/devin-client.mjs';
import {renderDevinUsage} from '../public/devin-usage-view.js';
test('Devin activity preserves zero and never treats missing or changed counters as zero',()=>{
 assert.deepEqual(parseDevinActivity({'Agent lines written':'Agent lines written\n\n2,493','Total web searches':'Total web searches\n0','Total MCP invocations':'Total MCP invocations\n0'}),{linesWritten:2493,webSearches:0,mcpInvocations:0});
 assert.deepEqual(parseDevinActivity(),{linesWritten:null,webSearches:null,mcpInvocations:null});
 assert.equal(parseDevinActivity({'Agent lines written':'Agent lines written\n2.4k'}).linesWritten,null);
});
test('Devin supplementary details preserve known counts and unknown ACU without duplicate KPI cards',()=>{
 const html=renderDevinUsage({modelMix:{messages:9,models:[{model:'model',count:9,percent:100}]},activity:{linesWritten:2493,webSearches:0,mcpInvocations:0},webUsage:{sessions:1,billed:1,dollars:0,acus:null,days:[]}},{safe:s=>String(s),num:n=>String(n)});
 assert.doesNotMatch(html,/usage-kpis/);assert.match(html,/网页 Token 尚不可用/);
 assert.match(html,/<dt>代码行<\/dt><dd>2493/);
 assert.match(html,/<dt>网页搜索<\/dt><dd>0/);
 assert.match(html,/<td>model<\/td><td>9/);
 assert.match(html,/<dt>ACU<\/dt><dd>—/);
 const missing=renderDevinUsage(undefined,{safe:String,num:String});
 assert.match(missing,/数据读取中/);assert.doesNotMatch(missing,/<strong>0<\/strong>/);
});
