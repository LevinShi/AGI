import { renderDevinUsage } from './devin-usage-view.js';
import { groupUsageRows, usageModelSubtotals, agentTitle, modelTitle, usageWan } from './usage-grouping.js';
export function setupUsageView({el, safe, api, localBackend, showDeskView, recordAntigravity}) {
  const format=new Intl.NumberFormat('zh-CN'),num=n=>format.format(Math.round(n));
  const agents=[...el('usageAgent').options].map(o=>o.value).filter(a=>a!=='全部');
  const sources=new Map(),reads=new Map(),manualReads=new Set();
  const quotaSources=['Gemini Pro','Antigravity','Cue','Hark'];
  const day=t=>new Date(t+28800000).toISOString().slice(0,10);
  let range=7,selected='',from=day(Date.now()-6*86400000),to=day(Date.now()),chosen=null,records;
  const choice=()=>el('usageAgent').value;
  const wanted=()=>choice()==='全部'?(chosen||agents):[choice()];
  const key=a=>JSON.stringify([a,from,to]);
  const source=a=>sources.get(key(a));
  const sum=(rows,f)=>rows.reduce((n,r)=>n+(Number.isFinite(r[f])?r[f]:0),0);
  function combine(){
    const count=(Date.parse(to)-Date.parse(from))/86400000+1;
    const days=new Map(Array.from({length:count},(_,i)=>[new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10),[]]));
    const issues=[],missing=[],busy=[],failed=[];
    for(const a of wanted()){
      const s=source(a);if(reads.has(key(a)))busy.push(a);if(!s?.usageAvailable)missing.push(a);if(!s)continue;
      issues.push(...(s.issues||[]).map(msg=>agentTitle(a)+' · '+msg));if(s.issues?.length)failed.push(a);
      if(s.coverageNote)issues.push(s.coverageNote);
      for(const r of s.rows||[])days.get(r.date)?.push({...r,agent:a});
    }
    if(busy.length)issues.unshift('读取中 · '+busy.map(agentTitle).join('、'));
    if(wanted().includes('Devin')&&source('Devin')?.usageAvailable)issues.push('Devin Token 来自本机记录，未覆盖纯网页会话');
    if(missing.length&&wanted().length>1)issues.push('Token 合计未覆盖：'+missing.map(agentTitle).join('、'));
    records={issues,missing,busy,failed,days:[...days].map(([date,models])=>({date,models}))};renderUsage();
  }
  function latestPools(agent,date='') {
    const latest=new Map();
    for(const row of source(agent)?.observations || []){
      if(row.date<from || row.date>to || (date && row.date!==date))continue;
      const prior=latest.get(row.pool);
      if(!prior || row.at>prior.at)latest.set(row.pool,row);
    }
    return latest;
  }
  function renderQuotaSnapshots() {
    const included=quotaSources.filter(agent=>wanted().includes(agent));
    const poolOrder=['gemini-h5','gemini-week','claude-gpt-h5','claude-gpt-week','cue-week','hark-day','hark-month'];
    const sections=included.map(agent=>{
      const latest=latestPools(agent);
      const rows=poolOrder.flatMap(pool=>latest.has(pool)?[latest.get(pool)]:[]);
      const record=agent==='Antigravity'&&choice()===agent?'<button type="button" class="text-button" id="usageRecordAntigravity">记录面板读数</button>':'';
      return '<div class="usage-heading"><h3 class="usage-detail-title">'+safe(agent)+' · 周期额度</h3>'+record+'</div>'+
        (rows.length ? '<table class="usage-models"><thead><tr><th>额度池</th><th>已用</th><th>剩余</th><th>采集日（新加坡）</th></tr></thead><tbody>'+
          rows.map(row=>{
            const period=row.pool.endsWith('-week')?'周':'5 小时';
            const label=row.label==='Gemini 模型'||row.label==='Claude 与 GPT' ? row.label+' · '+period : row.label;
            return '<tr><td>'+safe(label)+'</td><td>'+num(row.used)+'%</td><td>'+num(100-row.used)+'%</td><td>'+safe(row.date)+'</td></tr>';
          }).join('')+'</tbody></table><p class="usage-empty-note">各额度池显示区间内最后读数，百分比随周期重置。</p>'
          : '<p class="usage-empty-note">所选期间暂无额度读数。</p>');
    });
    el('usageQuotaSnapshots').hidden=!sections.length;
    el('usageQuotaSnapshots').innerHTML=sections.join('');
  }
  function renderCredits(){
    const s=wanted().includes('YouMind')?source('YouMind'):null,c=s?.creditSummary;
    const html=c?'<div class="usage-inline-total"><span>YouMind 积分 <small>官方日期口径'+(c.complete?'':' · 区间不完整')+'</small></span><strong>'+num(c.complete?c.total:c.knownTotal)+'</strong></div>'+
      (c.categories.length?'<table class="usage-models credit-models"><thead><tr><th>用途</th><th>积分</th></tr></thead><tbody>'+c.categories.map(r=>'<tr><td>'+safe(r.label)+'</td><td>'+num(r.points)+'</td></tr>').join('')+'</tbody></table>':'<small class="usage-empty-note">所选期间无积分消耗</small>')+
      '<details class="usage-notes"><summary>期间明细</summary><table class="usage-models"><tbody>'+c.periods.map(r=>'<tr><td>'+safe(r.from===r.to?r.from:r.from+' 至 '+r.to)+'</td><td>'+num(r.points)+'</td></tr>').join('')+'</tbody></table></details>':'';
    const cue=wanted().includes('Cue') ? source('Cue')?.sessionCredits : null;
    const cueHtml=cue && Number.isFinite(cue.points)
      ? '<div class="usage-inline-total"><span>Cue 会话积分 <small>按会话创建日归属 · '+num(cue.sessions)+' 个会话</small></span><strong>'+num(cue.points)+'</strong></div>'
      : '';
    el('usageCredits').hidden=!html && !cueHtml;
    const single=choice()==='YouMind'||choice()==='Cue';
    el('creditTop').innerHTML=single?html+cueHtml:'';
    el('usageCredits').hidden=single||(!html&&!cueHtml);
    el('usageCredits').innerHTML=single?'':html+cueHtml;
  }
  function renderOpenAICoverage() {
    const coverage = wanted().includes('Codex') && source('Codex')?.openaiCoverage;
    const panel = el('openaiCoverage');
    panel.hidden = !coverage;
    if (!coverage) { panel.innerHTML = ''; return; }
    const {work, chat} = coverage;
    const hasSnapshot = Number.isSafeInteger(chat?.messages);
    const number = value => Number.isFinite(value) ? num(value) : '—';
    const chatCount = hasSnapshot ? number(chat.messages) : '—';
    const exportLabel = chat?.latestMessageDay ? '最近记录 ' + safe(chat.latestMessageDay) : '待取得历史导出';
    panel.innerHTML = '<h3 class="usage-detail-title">ChatGPT 覆盖范围</h3><table class="usage-models"><thead><tr><th>来源</th><th>万 Token</th><th>模型请求</th><th>用户消息</th></tr></thead><tbody>' +
      '<tr><td>本机 Work</td><td>' + usageWan(work?.tokens) + '</td><td>' + number(work?.requests) + '</td><td>—</td></tr>' +
      '<tr><td>ChatGPT 导出 <small>' + exportLabel + '</small></td><td>—</td><td>—</td><td>' + chatCount + '</td></tr></tbody></table>' +
      '<p class="usage-empty-note">区间汇总已包含本机 Work。ChatGPT 导出按新加坡日统计用户消息。普通聊天和仅在云端执行的 Work 暂无可核对的 Token。更新消息数时，在 ChatGPT「设置 → 数据控制」导出，原始 ZIP 放入「下载」后刷新。</p>';
  }
  function renderUsage(){
    if(!records)return;
    el('usageStatus').textContent=records.busy.length?'读取中 · '+records.busy.length+' 项':records.failed.length?records.failed.length+' 项更新异常 ›':records.missing.length?'部分来源无 Token ›':'';
    el('usageCoverage').innerHTML=records.issues.filter(x=>!x.startsWith('读取中')).map(x=>'<p>'+safe(x)+'</p>').join('');
    el('usageDetailsLabel').textContent='数据详情'+(choice()==='Codex'?' · ChatGPT 覆盖范围':'')+(wanted().includes('YouMind')&&source('YouMind')?.creditSummary?' · YouMind 积分':'')+(wanted().includes('Devin')?' · Devin 补充':'')+(quotaSources.some(a=>wanted().includes(a))?' · 周期额度':'');
    el('usageFilterButton').textContent=chosen&&choice()==='全部'?'筛选 · '+chosen.length:'筛选';
    el('usageFilterSummary').textContent=from.slice(5).replace('-','/')+' – '+to.slice(5).replace('-','/')+(chosen&&choice()==='全部'?' · '+chosen.map(agentTitle).join('、'):'');
    renderOpenAICoverage();
    renderCredits();
    renderQuotaSnapshots();
    const mix=el('devinMix');mix.hidden=!wanted().includes('Devin');
    if(!mix.hidden)mix.innerHTML=renderDevinUsage(source('Devin'),{safe,num,range:records.days.length,selected,from,to});
    const web=choice()==='Gemini Pro';
    const visible=source('Gemini Pro')?.visibleDays||[];
    const textDays=new Map(visible.map(r=>[r.date,r]));
    const days=web?records.days.map(d=>{
      const entry=textDays.get(d.date);
      return {date:d.date,models:entry?[{agent:'Gemini Pro',model:'网页可见文本（估算）',tokens:entry.input+entry.output}]:[]};
    }):records.days,values=days.map(d=>sum(d.models,'tokens')),rows=days.flatMap(d=>d.models);
    if(!days.some(d=>d.date===selected))selected='';
    const max=Math.max(1,...values),complete=records.missing.length===0 && !records.failed.length;
    const hasTokenData=web?visible.length>0:wanted().some(a=>source(a)?.usageAvailable);
    const metric=v=>!hasTokenData && !v?'—':num(v);
    el('usageKpis').innerHTML=[[web?'可见文本（万 Token）':'已读取（万 Token）',hasTokenData?usageWan(sum(rows,'tokens')):'—'],['模型请求',metric(sum(rows,'requests'))],['活跃日',metric(days.filter(d=>sum(d.models,'requests')>0).length)+' / '+days.length]].map(([n,v])=>'<div><small>'+n+'</small><strong>'+v+'</strong></div>').join('');
    if(web){
      const entries=selected?visible.filter(d=>d.date===selected):visible;
      const kpis=[['可见输入（万 Token）',entries.length?usageWan(sum(entries,'input')):'—'],['可见输出（万 Token）',sum(entries,'replies')?usageWan(sum(entries,'output')):'—'],['已读回复 / 提问',entries.length?sum(entries,'replies')+' / '+sum(entries,'prompts'):'—']];
      el('usageKpis').innerHTML=kpis.map(([n,v])=>'<div><small>'+n+'</small><strong>'+v+'</strong></div>').join('');
      el('usageStatus').textContent='网页文本估算 · 逐条模型未提供 ›';
    }
    const creditsOnly=choice()==='YouMind'||(choice()==='Cue'&&!hasTokenData);
    el('usageMetered').hidden=creditsOnly;
    const partial=!complete||records.busy.length>0;
    el('usageSeptember').setAttribute('aria-pressed',from===september()&&to===day(Date.now()));
    el('usageChart').innerHTML=days.map(({date},i)=>{
      const label=date+' · '+(web&&!textDays.has(date)||!hasTokenData?'—':usageWan(values[i]))+' 万 Token'+(partial?' · 来源不全':'');return '<button class="'+(partial?'incomplete':'')+'" aria-pressed="'+(selected===date)+'" aria-label="'+label+'" title="'+label+'" data-day="'+date+'"><i style="height:'+Math.round(100*values[i]/max)+'%"></i></button>';
    }).join('');
    el('usageAxis').innerHTML='<span>'+from+'</span><span>'+to+'</span>';
    el('usageDate').innerHTML='<option value="">区间合计</option>'+days.slice().reverse().map(d=>'<option>'+d.date+'</option>').join('');el('usageDate').value=selected;
    const grouping=el('usageByAgent').getAttribute('aria-pressed')==='true'?'agent':'model';
    const byAgent=grouping==='agent',sorted=groupUsageRows(days,{selected,grouping}),number=v=>v==null?'—':num(v);
    el('usageNameHeading').textContent=byAgent?'Agent':'模型';
    el('usageChartHint').textContent=partial&&hasTokenData?'• 来源不全，柱高仅计已读取部分':!hasTokenData && !records.busy.length?'来源未提供 Token':byAgent?'点选一天查看 Agent':'点选一天查看模型';
    // Keep unavailable agents identifiable without assigning them a model or a zero.
    const represented=new Set(sorted.map(row=>row.agent));
    for(const agent of wanted()){
      const data=source(agent);
      if(!data || represented.has(agent)) continue;
      if(byAgent || (choice()!=='全部' && !data.usageAvailable)){
        const count=data.usageAvailable && !data.issues?.length ? 0 : null;
        sorted.push({agent,model:'模型未提供',tokens:count,requests:count});
      }
    }
    sorted.sort((a,b)=>(b.tokens??-1)-(a.tokens??-1));
    const cells=(name,tokens,...values)=>'<tr><td>'+name+'</td><td>'+usageWan(tokens)+'</td>'+values.map(v=>'<td>'+number(v)+'</td>').join('')+'</tr>';
    const total=f=>sorted.some(r=>r[f]!=null)?sum(sorted,f):null;
    const subtotals=byAgent?usageModelSubtotals(days,selected):null;
    const renderRow=m=>{
      let name=byAgent?safe(agentTitle(m.agent)):safe(modelTitle(m.agent,m.model));
      const breakdown=m.agent==='Cursor'?subtotals?.get(m.agent):null;
      if(breakdown?.size && !(breakdown.size===1 && breakdown.has('未识别模型')))name='<details><summary>'+name+'</summary>'+[...breakdown].map(([group,tokens])=>'<small>'+safe(group)+' · '+usageWan(tokens)+' 万 Token</small>').join('')+'</details>';
      if(!byAgent && choice()==='全部')name='<small class="usage-agent-name">'+safe(agentTitle(m.agent))+'</small> '+name;
      if(m.accountTokens!=null && choice()==='ZCode')name+='<small>官网账户 '+usageWan(m.accountTokens)+' 万 Token</small>';
      return cells(name,m.tokens,m.requests,m.points,m.timedMs?m.timedTokens*1000/m.timedMs:null);
    };
    if(web){
      el('usageChartHint').textContent='按活动记录估算，不含缓存和隐藏上下文';
      el('usageNameHeading').textContent='Gemini Pro 网页';
    }
    const totalRow=cells(complete?'合计':'已读取合计',total('tokens'),total('requests'),total('points'),null);
    el('usageModels').innerHTML=sorted.length?sorted.map(renderRow).join('')+(web?'':totalRow):'<tr><td colspan="5">'+(complete?'没有可统计的请求':'暂无可用 Token 数据')+'</td></tr>';
    el('usageDisplay').hidden=false;
    for(const b of el('usageView').querySelectorAll('[data-range]'))b.setAttribute('aria-pressed',Number(b.dataset.range)===range);
  }
  async function load(refresh=false,agentsToRead=wanted()){
    if(!localBackend){el('usageStatus').textContent='请在 Quota Desk 桌面版查看真实用量。';return;}
    for(const a of agentsToRead){
      const k=key(a),previous=reads.get(k);
      if(previous && (!refresh || manualReads.has(k)))continue;
      if(refresh)manualReads.add(k);
      const params=new URLSearchParams({agent:a,from,to,...(refresh?{refresh:'1'}:{})});
      const request=Promise.resolve(previous).then(()=>api('/api/agent-usage?'+params)).then(data=>sources.set(k,data)).catch(()=>{
        const old=sources.get(k);sources.set(k,{rows:[],usageAvailable:false,...old,issues:['读取失败'+(old?'，显示上次记录':'，请重试')]});
      }).finally(()=>{if(reads.get(k)===request){reads.delete(k);manualReads.delete(k);}if(key(a)===k&&wanted().includes(a))combine();});
      reads.set(k,request);
    }combine();
  }
  function filterOpen(open){const dialog=el('usageFilterDialog');if(open&&!dialog.open)dialog.showModal();else if(!open&&dialog.open)dialog.close();el('usageFilterButton').setAttribute('aria-expanded',open);}
  el('usageStatus').onclick=()=>{el('usageDetails').open=true;el('usageDetails').scrollIntoView({block:'nearest'});};
  el('usageFilterClose').onclick=()=>filterOpen(false);
  el('usageFilterDialog').onclose=()=>el('usageFilterButton').setAttribute('aria-expanded','false');
  el('usageFilterDialog').onclick=e=>{if(e.target===el('usageFilterDialog'))filterOpen(false);};
  el('usageSelectAll').onclick=()=>el('usageFilterAgents').querySelectorAll('input').forEach(i=>i.checked=true);
  el('usageSelectNone').onclick=()=>el('usageFilterAgents').querySelectorAll('input').forEach(i=>i.checked=false);
  el('usageFilterButton').onclick=()=>{
    const open=!el('usageFilterDialog').open;filterOpen(open);if(!open)return;
    el('usageFrom').value=from;el('usageTo').value=to;el('usageTo').max=day(Date.now());el('usageFrom').max=day(Date.now());
    el('usageFilterAgents').innerHTML=agents.map(a=>'<label><input type="checkbox" name="agent" value="'+safe(a)+'" '+(wanted().includes(a)?'checked':'')+'>'+safe(agentTitle(a))+'</label>').join('');el('usageFilterError').textContent='';
  };
  el('usageFilterCancel').onclick=()=>filterOpen(false);
  function september(){const today=day(Date.now());return (Number(today.slice(0,4))-(today.slice(5)<'09-01'?1:0))+'-09-01';}
  el('usageSeptember').onclick=()=>{from=september();to=day(Date.now());range=0;selected='';load(choice()==='YouMind');};
  el('usageSinceSeptember').onclick=()=>{el('usageFrom').value=september();el('usageTo').value=day(Date.now());};
  el('usageFilters').onsubmit=event=>{
    event.preventDefault();const lo=el('usageFrom').value,hi=el('usageTo').value,checked=[...el('usageFilterAgents').querySelectorAll('input:checked')].map(e=>e.value),count=(Date.parse(hi)-Date.parse(lo))/86400000+1;
    if(!checked.length||!Number.isInteger(count)||count<1||count>366||hi>day(Date.now())){el('usageFilterError').textContent='请选择至少一个来源，以及不超过 366 天的有效日期范围。';return;}
    from=lo;to=hi;range=0;selected='';chosen=checked.length===agents.length?null:checked;el('usageAgent').value=checked.length===1?checked[0]:'全部';filterOpen(false);load();
  };
  el('usageTab').onclick=()=>{showDeskView('usage');load();};
  el('usageQuotaSnapshots').onclick=event=>{
    if(event.target.closest('#usageRecordAntigravity')) recordAntigravity(()=>load(true,['Antigravity']));
  };
  setInterval(()=>{if(localBackend&&!document.hidden&&!el('usageView').hidden)load();},300000);
  el('usageRefresh').onclick=()=>load(true);el('usageAgent').onchange=()=>{
    chosen=null;selected='';
    const all=choice()==='全部';
    el('usageByAgent').setAttribute('aria-pressed',all);el('usageByModel').setAttribute('aria-pressed',!all);
    load();
  };
  el('usageDate').onchange=e=>{selected=e.target.value;renderUsage();};
  for(const id of ['usageByModel','usageByAgent'])el(id).onclick=()=>{
    el('usageByModel').setAttribute('aria-pressed',id==='usageByModel');
    el('usageByAgent').setAttribute('aria-pressed',id==='usageByAgent');renderUsage();
  };
  el('usageChart').onclick=e=>{const b=e.target.closest('[data-day]');if(b){selected=selected===b.dataset.day?'':b.dataset.day;renderUsage();}};
  for(const b of el('usageView').querySelectorAll('[data-range]'))b.onclick=()=>{range=Number(b.dataset.range);from=day(Date.now()-(range-1)*86400000);to=day(Date.now());selected='';load();};
  return ()=>{el('usageAgent').value='全部';chosen=null;selected='';showDeskView('usage');load();};
}
