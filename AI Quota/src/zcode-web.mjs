import {runQuotaBrowser} from './tabbit-quota.mjs';
import {AdapterError,baseSnapshot} from './adapters.mjs';

// Called inside the browser. Convert the page's local dates with that browser's timezone.
export function parseZCodeWeb(lines) {
  const rows=lines.map(s=>s.trim()).filter(Boolean);
  const stamp=rows.find(s=>/^最近刷新时间[：:]/.test(s))?.match(/(\d{4})\.(\d{1,2})\.(\d{1,2})\s+(\d{1,2}):(\d{2})/);
  if (!stamp) return null;
  const [,year,month,day,hour,minute]=stamp.map(Number);
  const observed=new Date(year,month-1,day,hour,minute);
  const amount=s=>/^([\d,]+(?:\.\d+)?)(万?)$/.test(s) ? Number(s.replaceAll(',','').replace('万',''))*(s.endsWith('万')?10000:1) : null;
  const pools=[];
  for (const [name,bucket] of [['5小时额度','h5'],['周额度','week']]) {
    const index=rows.findIndex(s=>s.replace(/\s/g,'')===name);
    if(index<0)return null;
    const block=rows.slice(index+1,index+12), metric=block.indexOf('积分'), used=amount(block[metric+1]||''), limit=amount(block[metric+3]||'');
    if(!block.includes('已使用') || metric<0 || block[metric+2]!=='/' || used===null || !(limit>0))return null;
    const reset=block.find(s=>s.startsWith('重置时间'))?.match(/[：:]\s*(?:(\d{4})-(\d{1,2})-(\d{1,2})\s+)?(\d{1,2}):(\d{2})$/);
    let resetsAt=null;
    if(reset && (reset[1] || bucket==='h5')){
      const d=new Date(Number(reset[1]||year),Number(reset[2]||month)-1,Number(reset[3]||day),Number(reset[4]),Number(reset[5]));
      if(!reset[1] && d<observed)d.setDate(d.getDate()+1);
      if(reset[1] || d-observed<=5*3600000)resetsAt=d.toISOString();
    }
    pools.push({id:'coding-'+bucket,label:'Coding Plan',bucket,used,limit,resetsAt,boundaryKind:'reset'});
  }
  return {observedAt:observed.toISOString(),pools};
}
export async function fetchZCodeWeb(account) {
  const data=await runQuotaBrowser('zcode',`
    try{await page.waitForFunction(()=>document.body.innerText.includes('已使用') && document.body.innerText.includes('周额度'),null,{timeout:30000});}
    catch { return {quotaError:await page.getByText(/^(登录|登录注册|立即登录)$/).first().isVisible()?"auth":"unavailable"}; }
    return await page.locator("body").evaluate(body=>{
      const lines=body.innerText.split("\\n");
      const start=lines.findIndex(x=>x.trim().startsWith("最近刷新时间"));
      if(start<0)return null;
      return (${parseZCodeWeb.toString()})(lines.slice(start,start+40));
    });
  `);
  if(!data?.pools?.length)throw new AdapterError('智谱个人用量页未提供完整的已用积分和总额，请核对 Tabbit 中的用量统计。','schema');
  return baseSnapshot(account,'zcode',data.pools,Date.parse(data.observedAt));
}
