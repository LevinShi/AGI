import {runQuotaBrowser} from './tabbit-quota.mjs';
const categories={chat:'对话',writing:'写作',search:'搜索',image:'图片',audio:'音频',video:'视频',parsing:'解析',sprite:'精灵',computer:'电脑',spatialModel:'空间模型',other:'其他'};
export function decodeYouMindUsage(monthly,daily,{first,today}) {
  function validate(data,pattern){
    if(!Array.isArray(data?.dailyBreakdown)||!data.dailyBreakdown.length)throw Error('缺少积分报表');
    const seen=new Set();let total=0;
    for(const r of data.dailyBreakdown){
      if(!pattern.test(r.date)||seen.has(r.date))throw Error('积分日期重复');seen.add(r.date);
      for(const k of Object.keys(categories))if(!Number.isFinite(r[k])||r[k]<0)throw Error('积分字段不完整');
      total+=Object.keys(categories).reduce((n,k)=>n+r[k],0);
    }
    if(Math.abs(total-data.summary?.totalConsumed)>0.001)throw Error('积分总数不一致');
    if(data.dailyBreakdown[0].date!==data.currentPeriodStartDate||data.dailyBreakdown.at(-1).date!==data.currentPeriodEndDate)throw Error('积分覆盖范围不完整');
  }
  validate(monthly,/^\d{4}-\d{2}$/);validate(daily,/^\d{4}-\d{2}-\d{2}$/);
  const buckets=[],missing=[],byCategory=Object.fromEntries(Object.keys(categories).map(k=>[k,0]));
  for(let cursor=first.slice(0,7);cursor<=today.slice(0,7);){
    const start=cursor+'-01',next=new Date(Date.parse(start+'T00:00:00Z'));next.setUTCMonth(next.getUTCMonth()+1);
    const last=new Date(next.getTime()-86400000).toISOString().slice(0,10),lo=first>start?first:start,hi=today<last?today:last;
    const m=monthly.dailyBreakdown.find(r=>r.date===cursor);
    // Current month is complete only through the official report's latest day.
    if(m&&lo===start&&(hi===last||(cursor===monthly.currentPeriodEndDate&&hi===daily.currentPeriodEndDate))) {
      buckets.push({from:lo,to:hi,unit:'month',data:m});
    } else {
      const ds=daily.dailyBreakdown.filter(r=>r.date>=lo&&r.date<=hi);
      const count=(Date.parse(hi)-Date.parse(lo))/86400000+1;
      if(ds.length===count)buckets.push(...ds.map(r=>({from:r.date,to:r.date,unit:'day',data:r})));
      else missing.push(lo+' 至 '+hi);
    }
    cursor=next.toISOString().slice(0,7);
  }
  for(const b of buckets)for(const k of Object.keys(categories))byCategory[k]+=b.data[k];
  return {rows:[],usageAvailable:false,pointsAvailable:true,issues:missing.length?['YouMind 无法精确拆分所选历史区间：'+missing.join('、')]:[],
    creditSummary:{total:missing.length?null:Object.values(byCategory).reduce((a,b)=>a+b,0),knownTotal:Object.values(byCategory).reduce((a,b)=>a+b,0),complete:!missing.length,
      categories:Object.entries(byCategory).filter(([,v])=>v).map(([k,points])=>({label:categories[k],points})),
      periods:buckets.map(b=>({from:b.from,to:b.to,points:Object.keys(categories).reduce((n,k)=>n+b.data[k],0)})),
      first,today,sourceZone:'unknown'},
    coverageNote:'YouMind 提供积分分类报表，未提供 Token、模型请求数或计时；历史按官方日/月边界统计，接口未声明时区，不能换算新加坡逐日流水。'};
}
export async function youmindUsage(window){
 const data=await runQuotaBrowser('youmind',`
 const reports={};for(const range of ['month','day']){
  const r=await page.fetch('/api/v1/credit/listCreditsConsumeTransactionsInLast30Days',{method:'POST',headers:{'Content-Type':'application/json','x-use-camel-case':'true'},body:JSON.stringify({range}),as:'json',timeoutMs:15000,maxBytes:262144});
  if(!r.ok)return {quotaError:[401,403].includes(r.status)?'auth':r.status===429?'rate_limit':'network'};
  const d=r.json;reports[range]={currentPeriodStartDate:d.currentPeriodStartDate,currentPeriodEndDate:d.currentPeriodEndDate,summary:{totalConsumed:d.summary?.totalConsumed},dailyBreakdown:d.dailyBreakdown?.map(r=>Object.fromEntries(['date',${Object.keys(categories).map(k=>JSON.stringify(k)).join(',')}].map(k=>[k,r[k]])))};
 }return reports;`);
 return decodeYouMindUsage(data.month,data.day,window);
}
