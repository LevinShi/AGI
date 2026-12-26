import {runQuotaBrowser} from './tabbit-quota.mjs';
import {AdapterError} from './adapters.mjs';

// A refresh of both rows opens one dashboard. Each response has its own status:
// an expired Grok plan must not discard a successful Cursor reading.
async function queryDashboard(kinds) {
  const program = `
    async function read(kind) {
      const grok = kind === "grokbot";
      try {
        const path = grok ? "/api/dashboard/get-sand-usage-status" : "/api/usage-summary";
        const options = grok ? {method:"POST",headers:{"Content-Type":"application/json"},body:"{}"} : {};
        const r = await page.fetch("https://cursor.com"+path,{...options,as:"json",timeoutMs:15000});
        if (!r.ok) return {status:r.status};
        const d = r.json || {};
        if (grok) {
          const keys=["includedLimitZero","hasNonZeroIncludedLimit","sandTrialExpiresAt","usagePercent","nextResetTimestampUtc","grokPlanLabel"];
          return {status:200,data:Object.fromEntries(keys.filter(k=>Object.hasOwn(d,k)).map(k=>[k,d[k]]))};
        }
        const p=d.individualUsage?.plan || {};
        const keys=["enabled","autoPercentUsed","apiPercentUsed","totalPercentUsed","limit","used"];
        return {status:200,data:{membershipType:d.membershipType,billingCycleStart:d.billingCycleStart,billingCycleEnd:d.billingCycleEnd,
          teamUsage:Object.keys(d.teamUsage||{}).length ? {team:true} : {},
          individualUsage:{plan:Object.fromEntries(keys.filter(k=>Object.hasOwn(p,k)).map(k=>[k,p[k]]))}}};
      } catch { return {status:503}; }
    }
    const kinds=${JSON.stringify(kinds)};
    return Object.fromEntries(await Promise.all(kinds.map(async k=>[k,await read(k)])));
  `;
  return runQuotaBrowser('cursor',program);
}

export function createDashboardReader(query = queryDashboard) {
  let pending = [], timer, previous = Promise.resolve();
  async function deliver(batch) {
    const kinds = [...new Set(batch.map(r=>r.kind))];
    try {
      const results = await query(kinds);
      for (const r of batch) {
        const item = results?.[r.kind];
        if (item?.status===200 && item.data) r.resolve(item.data);
        else if (item?.status===401) r.reject(new AdapterError('请在 Tabbit 登录 Cursor Dashboard 后刷新','auth'));
        else r.reject(new AdapterError('Cursor Dashboard 额度查询未成功，状态 '+(item?.status || '未知'),'unavailable'));
      }
    } catch(error) { for (const r of batch) r.reject(error); }
  }
  return (grok = false) => new Promise((resolve,reject) => {
    pending.push({kind:grok ? 'grokbot':'cursor',resolve,reject});
    if (!timer) timer=setTimeout(()=>{
      const batch = pending; pending=[]; timer=null;
      // Only one scratch tab owns this named browser task at a time.
      previous=previous.then(()=>deliver(batch));
    },25);
  });
}
export const readCursorDashboard=createDashboardReader();
