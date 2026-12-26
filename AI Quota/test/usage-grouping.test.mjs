import test from 'node:test';
import assert from 'node:assert/strict';
import {groupUsageRows} from '../public/usage-grouping.js';

const days=[
  {date:'2026-11-20',models:[
    {agent:'Cursor',model:'shared',tokens:100,requests:2,timedTokens:10,timedMs:1000},
    {agent:'Grok Bot',model:'shared',tokens:50,requests:1},
    {agent:'Cursor',model:'other',tokens:200,requests:3,points:4,timedTokens:90,timedMs:3000}
  ]},
  {date:'2026-11-21',models:[{agent:'Cursor',model:'shared',tokens:40,requests:1}]}
];
test('agent and model views preserve totals without merging same model across agents',()=>{
  const models=groupUsageRows(days),agents=groupUsageRows(days,{grouping:'agent'});
  assert.equal(models.length,3);assert.equal(agents.length,2);
  for(const field of ['tokens','requests','points']){
    const sum=rows=>rows.reduce((s,r)=>s+(r[field]??0),0);
    assert.equal(sum(agents),sum(models));
  }
  assert.equal(agents[0].agent,'Cursor');assert.equal(agents[0].tokens,340);
  assert.equal(agents[0].requests,6);assert.equal(agents[0].timedTokens*1000/agents[0].timedMs,25);
  assert.equal(agents[1].points,null);assert.equal(agents[1].timedMs,0);
});
test('agent grouping respects selected day and preserves unknown versus measured zero',()=>{
  assert.equal(groupUsageRows(days,{selected:'2026-11-21',grouping:'agent'})[0].tokens,40);
  assert.deepEqual(groupUsageRows(days,{selected:'2026-11-19',grouping:'agent'}),[]);
  const grouped=groupUsageRows([{date:'2026-11-21',models:[
    {agent:'unknown',model:'x',tokens:null,points:10},
    {agent:'zero',model:'x',tokens:0,requests:0}
  ]}],{grouping:'agent'});
  assert.deepEqual(grouped.map(r=>[r.agent,r.tokens]),[['zero',0],['unknown',null]]);
});

test('pool detail reconciles metered tokens and keeps Grok Bot separate from Cursor',async()=>{
  const {usageModelSubtotals}=await import('../public/usage-grouping.js');
  const day={date:'2026-11-21',models:[
    {agent:'Cursor',model:'grok-4.7-high',tokens:20},{agent:'Cursor',model:'jev',tokens:7},
    {agent:'Grok Bot',model:'grok-bot-default',tokens:100},{agent:'Antigravity',model:'claude-opus',tokens:3}
  ]};
  const pools=usageModelSubtotals([day],day.date);
  assert.deepEqual([...pools.get('Cursor')],[['Grok',20],['未识别模型',7]]);
  assert.equal(pools.has('Grok Bot'),false);
  assert.deepEqual([...pools.get('Antigravity')],[['Claude / GPT',3]]);
});
