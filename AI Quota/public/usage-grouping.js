// Input rows have already been attributed and deduplicated by their source reader.
export function groupUsageRows(days, {selected='', grouping='model'}={}) {
  const groups=new Map();
  for(const d of days){
    if(selected&&d.date!==selected)continue;
    for(const r of d.models){
      const key=JSON.stringify(grouping==='agent'?[r.agent]:[r.agent,r.model]);
      const item=groups.get(key)||{agent:r.agent,model:grouping==='agent'?null:r.model,tokens:null,requests:null,points:null,accountTokens:null,timedTokens:0,timedMs:0};
      for(const f of ['tokens','requests','points','accountTokens','timedTokens','timedMs']){
        if(Number.isFinite(r[f]))item[f]=(item[f]??0)+r[f];
      }
      groups.set(key,item);
    }
  }
  return [...groups.values()].sort((a,b)=>(b.tokens??-1)-(a.tokens??-1)||a.agent.localeCompare(b.agent)||(a.model||'').localeCompare(b.model||''));
}

// These are subtotals of metered requests, independent of subscription capacity estimates.
export function usageModelSubtotals(days, selected) {
  const totals=new Map();
  for(const row of groupUsageRows(days,{selected})){
    if(!['Cursor','Antigravity'].includes(row.agent) || row.tokens==null)continue;
    const model=row.model||'';
    let label='未识别模型';
    if(row.agent==='Cursor'){
      if(/grok/i.test(model))label='Grok';
      else if(/claude|opus|sonnet|gemini|gpt|composer|deepseek/i.test(model))label='其他已识别模型';
    } else if(/gemini/i.test(model))label='Gemini';
    else if(/claude|opus|sonnet|haiku|gpt/i.test(model))label='Claude / GPT';
    if(!totals.has(row.agent))totals.set(row.agent,new Map());
    const groups=totals.get(row.agent);
    groups.set(label,(groups.get(label)||0)+row.tokens);
  }
  return totals;
}

export const agentTitle=agent=>agent==='Cursor'?'Grokbuild':agent==='Grok Bot'?'Grokbot':agent==='Muse.ai'?'Muse':agent;
export function modelTitle(agent,model){
  if(!['Antigravity','Gemini Pro'].includes(agent)||!/^gemini-4-(neon|hydrogen|helium|carbon|argon)(-|$)/i.test(model))return model;
  const parts=model.toLowerCase().split('-').map(s=>s[0].toUpperCase()+s.slice(1));
  return parts.slice(0,3).join(' ')+(parts.length>3?' · '+parts.slice(3).join(' '):'');
}
export function usageWan(tokens){
  if(!Number.isFinite(tokens))return '—';
  return (tokens/10000).toLocaleString('zh-CN',{maximumFractionDigits:tokens<100?4:tokens<10000?2:tokens<1000000?1:0});
}
