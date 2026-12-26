import {runQuotaBrowser} from './tabbit-quota.mjs';

// These functions also run inside the signed-in Devin report. Only daily
// counts and attributed costs leave the tab, never session IDs or titles.
export function sessionKey(value) {
  if(typeof value!=='string'||!value.trim())return null;
  return value.replace(/^devin-(?=[0-9a-f-]{32,36}$)/i,'');
}

export function summarizeWebSessions(sessions,bills,from,to,keyOf=sessionKey) {
  const byId=new Map(),days=new Map();
  for(const s of sessions) {
    // The source list is already filtered to this creator, org and Web.
    if(s.session_origin && s.session_origin!=='webapp')continue;
    if(s.is_example_session)continue;
    const id=keyOf(s.devin_id),time=Date.parse(s.created_at);
    if(!id||!Number.isFinite(time))throw Error('Invalid session row');
    if(time<from||time>to||byId.has(id))continue;
    const date=new Date(time+8*3600000).toISOString().slice(0,10);
    byId.set(id,date);days.set(date,(days.get(date)||0)+1);
  }
  const costs=new Map();
  for(const b of bills) {
    const id=keyOf(b.session_id);
    if(!byId.has(id))continue;
    if(!Object.hasOwn(b,'overage_dollars') && !Object.hasOwn(b,'acu_used'))continue;
    const usd=b.overage_dollars, acu=b.acu_used;
    if(usd!=null && (typeof usd!=='number'||!Number.isFinite(usd)||usd<0))continue;
    if(acu!=null && (typeof acu!=='number'||!Number.isFinite(acu)))continue;
    // Same precedence as the personal billing table: positive overage, ACU
    // when provided, otherwise "Included in quota". ACU is a separate unit.
    const cost={usd:usd??(acu?null:0),acu:acu==null?null:Math.abs(acu)};
    if(costs.has(id)&&JSON.stringify(costs.get(id))!==JSON.stringify(cost))throw Error('Inconsistent session cost');
    costs.set(id,cost);
  }
  const values=[...costs.values()],complete=values.length===byId.size;
  return {sessions:byId.size,days:[...days].sort().map(([date,count])=>({date,count})),
    billed:values.length,dollars:complete&&values.every(c=>c.usd!=null)?values.reduce((a,c)=>a+c.usd,0):null,
    acus:complete&&values.length&&values.every(c=>c.acu!=null)?values.reduce((a,c)=>a+c.acu,0):null};

}

function selfId(el){
  for(let f=el[Object.keys(el).find(k=>k.startsWith('__reactFiber$'))];f;f=f.return){
    const cache=f.memoizedProps?.value;
    if(typeof cache?.getQueryCache!=='function')continue;
    const [q,...rest]=cache.getQueryCache().findAll({queryKey:['windsurf-user-metrics'],type:'active'});
    const id=q?.queryKey[1];
    if(!rest.length&&typeof id==='string'&&id.length>0)return id;
  }
  return null;
}

async function readWebList(el,{creator,from,to},summarize,keyOf) {
  let cache,api;
  for(let f=el[Object.keys(el).find(k=>k.startsWith('__reactFiber$'))];f;f=f.return) {
    const ctx=f.memoizedProps?.value;
    if(typeof ctx?.getQueryCache==='function')cache=ctx.getQueryCache();
    if(typeof ctx?.api?.get==='function')api=ctx.api;
  }
  const matches=cache?.findAll({queryKey:['sessions-list'],type:'active'}).filter(q=>{
    const filter=q.queryKey.find(k=>k?.session_origin?.length);
    return q.meta?.sessionIntake==='full-list' && q.queryKey[1]==='org' &&
      filter?.session_origin.length===1&&filter.session_origin[0]==='webapp'&&
      filter.creator?.length===1&&filter.creator[0]===creator&&
      !filter.archived?.length && new Date(filter.createdDate?.[0]?.from).getTime()===from;
  })||[];
  // Prefer the flat list so collapsed children and virtual scrolling do not
  // affect the count. Date and identity are checked again before aggregation.
  const report=matches.find(q=>!q.queryKey.includes('group-children'))||matches[0];
  if(!report || report.state.fetchStatus!=='idle'||report.state.status==='pending')return null;
  if(report.state.status!=='success')throw Error('Session report failed');
  const cursors=new Set();
  while(true){
    const pages=report.state.data?.pages;
    if(!Array.isArray(pages)||!pages.length||pages.some(p=>!Array.isArray(p.result)))throw Error('Invalid session page');
    const cursor=pages.at(-1).next_cursor;
    if(!cursor)break;
    if(cursors.has(cursor)||cursors.size>=100)throw Error('Incomplete session pages');
    cursors.add(cursor);
    await report.fetch(undefined,{meta:{fetchMore:{direction:'forward'}}});
  }
  const rows=report.state.data.pages.flatMap(p=>p.result).filter(r=>!r.user_id||r.user_id===creator);
  const bare=summarize(rows,[],from,to,keyOf);
  if(!bare.sessions||!api)return bare;
  const org=report.queryKey[2];
  if(typeof org!=='string'||!/^org-[a-z0-9-]+$/i.test(org))return bare;
  const bills=[];
  try {
    for(let page=0;page<100;page++){
      const d=await api.get(org+'/billing/usage/sessions',{searchParams:{page,page_size:20},retry:0}).json();
      if(!Number.isSafeInteger(d.total)||!Array.isArray(d.sessions))return bare;
      bills.push(...d.sessions);
      const result=summarize(rows,bills,from,to,keyOf);
      if(result.billed===result.sessions||!d.sessions.length||20*(page+1)>=d.total)return result;
    }
  }catch{/* Keep the session count when its billing window is unavailable. */}
  return bare;
}

export async function devinWebUsage({start,end}) {
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end)throw Error('Invalid usage window');
  const data=await runQuotaBrowser('devinAnalytics',`
    const chart=page.getByText('Local model usage',{exact:true}).first();
    await chart.waitFor({timeout:15000});
    const creator=await chart.evaluate(${selfId.toString()});
    if(!creator)throw Error('Missing personal report');
    const from=${start},to=${end};
    const params=new URLSearchParams({creator,session_origin:'webapp',session_type:'devin',createdDate:new Date(from).toISOString()});
    await page.goto('https://app.devin.ai/sessions?'+params,{waitUntil:'domcontentloaded'});
    const list=page.locator('.enhanced-sessions-list').first();
    await list.waitFor({timeout:15000});
    const read=(el,arg)=>(${readWebList.toString()})(el,arg,(${summarizeWebSessions.toString()}),(${sessionKey.toString()}));
    for(let i=0;i<24;i++){
      const data=await list.evaluate(read,{creator,from,to});
      if(data)return data;
      await page.waitForTimeout(300);
    }
    throw Error('Session list unavailable');`);
  if(!data||!Number.isSafeInteger(data.sessions)||!Array.isArray(data.days))throw Error('Invalid web usage');
  return data;
}
