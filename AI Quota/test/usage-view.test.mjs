import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
import {setupUsageView} from '../public/usage-ui.js';

test('Antigravity shares the model and agent tables and quota percentages stay in details',async t=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const elements=new Map([...html.matchAll(/ id="([^"]+)"/g)].map(([,id])=>[id,{
    value:'',innerHTML:'',textContent:'',hidden:false,
    getAttribute(key){return this[key];},setAttribute(key,value){this[key]=String(value);},querySelectorAll(){return [];}
  }]));
  const el=id=>elements.get(id);
  const date=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  const agents=['Codex','Antigravity','Cue','全部'];
  el('usageAgent').options=agents.map(value=>({value}));
  t.mock.method(globalThis,'setInterval',()=>0);
  const read=async path=>{
    const agent=new URL(path,'http://localhost').searchParams.get('agent');
    const tokens={Codex:40,Antigravity:60}[agent];
    return {usageAvailable:tokens!=null,rows:tokens==null?[]:[{model:agent+' model',tokens,requests:1,date}],issues:[],
      openaiCoverage:agent==='Codex'?{work:{tokens:25,requests:1},chat:{messages:3,latestMessageDay:date}}:null,
      observations:agent==='Antigravity'?[{pool:'gemini-h5',label:'Gemini 模型',date,used:23}]:[]};
  };
  const open=setupUsageView({el,safe:String,api:read,localBackend:true,showDeskView:()=>{}});
  open();await settle();
  assert.match(el('usageModels').innerHTML,/Antigravity model<\/td><td>0.006</);
  assert.match(el('usageModels').innerHTML,/已读取合计<\/td><td>0.01</);
  assert.doesNotMatch(el('usageModels').innerHTML,/23%/);
  assert.match(el('openaiCoverage').innerHTML,/本机 Work<\/td><td>0.0025<\/td><td>1</);
  assert.match(el('openaiCoverage').innerHTML,/ChatGPT 导出[\s\S]*?<td>—<\/td><td>—<\/td><td>3</);
  assert.match(el('usageQuotaSnapshots').innerHTML,/23%/);
  assert.match(html,/<details id="usageDetails"[\s\S]*id="usageQuotaSnapshots"/);
  el('usageByAgent').onclick();
  assert.match(el('usageModels').innerHTML,/Antigravity<\/td><td>0.006</);
  assert.match(el('usageModels').innerHTML,/Cue<\/td><td>—</);
  el('usageAgent').value='Antigravity';el('usageAgent').onchange();await settle();
  assert.match(el('usageKpis').innerHTML,/<strong>0.006<\/strong>/);
  assert.ok(el('usageChart').innerHTML.includes(date));
  el('usageByModel').onclick();
  assert.match(el('usageModels').innerHTML,/Antigravity model<\/td><td>0.006</);
  assert.equal(el('usageMetered').hidden,false);
});
