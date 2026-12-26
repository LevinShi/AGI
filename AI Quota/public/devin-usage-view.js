import {usageWan} from './usage-grouping.js';
// Supplementary units stay inside the parent disclosure; main view uses the
// same Token/request/model table as every other agent.
export function renderDevinUsage(source,{safe,num,range=7,selected='',from='',to=''}) {
  if(!source)return '<p>Devin 数据读取中</p>';
  const local=source.modelMix,activity=source.activity,web=source.webUsage;
  const n=v=>Number.isFinite(v)?num(Math.round(v)):'—';
  const pairs=rows=>'<dl class="usage-facts">'+rows.map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+v+'</dd></div>').join('')+'</dl>';
  const updated=at=>at?' · '+new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Singapore',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(at)+' 更新':' · 点「刷新统计」读取';
  let html='<h3 class="usage-detail-title">Devin · 官方近 30 天'+updated(source.modelReportAt)+'</h3>'+pairs([
    ['消息',n(local?.messages)],['代码行',n(activity?.linesWritten)],['网页搜索',n(activity?.webSearches)],['MCP',n(activity?.mcpInvocations)]
  ]);
  if(local?.models?.length)html+='<details class="usage-notes"><summary>官方消息分布</summary><table class="usage-models"><thead><tr><th>模型</th><th>消息数</th><th>占比</th></tr></thead><tbody>'+local.models.map(m=>'<tr><td>'+safe(m.model)+'</td><td>'+n(m.count)+'</td><td>'+n(m.percent)+'%</td></tr>').join('')+'</tbody></table></details>';
  if(source.usageAvailable){
    const first=from||new Date(Date.parse(source.observedAt)+28800000-(range-1)*86400000).toISOString().slice(0,10);
    const rows=(source.rows||[]).filter(r=>selected?r.date===selected:r.date>=first&&(!to||r.date<=to));
    const total=f=>rows.reduce((a,r)=>a+(r[f]||0),0);
    html+='<details class="usage-notes"><summary>Token 构成（万） · '+safe(selected||(from?from+' 至 '+to:'近 '+range+' 天'))+'</summary>'+pairs([['未缓存输入',usageWan(total('inputUncached'))],['缓存读取',usageWan(total('cacheRead'))],['缓存写入',usageWan(total('cacheWrite'))],['输出',usageWan(total('outputTokens'))]])+'</details>';
  }
  html+='<h3 class="usage-detail-title">Devin · 网页会话（所选区间）'+updated(source.webReportAt)+'</h3>'+pairs([
    ['新建会话',n(web?.sessions)],['额外费用 USD',web?.dollars==null?'—':safe(new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(web.dollars))],['ACU',n(web?.acus)]
  ])+'<p class="usage-empty-note">消息、会话及费用不计入 Token／请求合计。网页 Token 尚不可用。</p>';
  if(web?.sessions>web?.billed)html+='<p>已匹配账单 '+n(web.billed)+' / '+n(web.sessions)+' 个会话。</p>';
  return html;
}
