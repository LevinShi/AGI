// A locally reconciled exhaustion event can supply a historical estimate even
// when the live panel is unavailable. Store observations, not display values.
export function calibratedClaudePools(account, record) {
  if (!record || record.version !== 1 || record.id !== account.id || record.plan !== account.plan ||
      account.providerId !== 'antigravity' || !['antigravity','pagecopy'].includes(account.source) ||
      (account.capacitySubject || null) !== (record.subject || null)) return [];
  const {short,week}=record, positive=n=>Number.isSafeInteger(n)&&n>0;
  if (!short || !week || short.remaining!==0 || !positive(short.blockedAt) || !positive(short.resetAt) ||
      short.resetAt<=short.blockedAt || short.resetAt-short.blockedAt>=5*3600000 ||
      !(week.start<week.firstAt && week.firstAt<short.blockedAt && short.blockedAt<=week.lastAt &&
        week.lastAt<week.end && week.end-week.start===7*86400000)) return [];
  if (![short.medium, short.requests, week.highBefore, week.highAfter, week.mediumAfter].every(positive) ||
      !Number.isSafeInteger(short.edgeTokens) || short.edgeTokens<0 || short.edgeTokens>=short.medium ||
      !(week.firstUsed>0 && week.lastUsed>week.firstUsed && week.lastUsed<=100)) return [];
  const referenceModel='Opus 5.5 Medium';
  const shortItem={pool:'claude-gpt-h5',bucket:'h5',capacity:short.medium,tokens:short.medium,spent:100,range:[short.medium-short.edgeTokens,short.medium],referenceModel,
    method:'按首次限额拒绝及重置倒计时核对同一 5 小时池。按本机已计量请求估算，含缓存。',
    evidence:short.requests+' 个 Medium 请求合计 '+short.medium.toLocaleString('zh-CN')+' Token。起点附近的首笔按完成计入；排除它为 '+(short.medium-short.edgeTokens).toLocaleString('zh-CN')+' Token。'};
  const highSpent=week.firstUsed*week.highAfter/week.highBefore;
  const mediumSpent=week.lastUsed-week.firstUsed-highSpent;
  if (!(mediumSpent>0 && mediumSpent<=100)) return [shortItem];
  return [shortItem,{pool:'claude-gpt-week',bucket:'week',tokens:week.mediumAfter,spent:mediumSpent,capacity:Math.round(week.mediumAfter*100/mediumSpent),referenceModel,
    method:'本机周内先单用 High，再混用 High 和 Medium。按前段 High 平均每 Token 扣额剔除后段 High 消耗，折算纯 Medium 满周。假设同一账号、没有其他设备消耗，且前后两段 High 的扣额率相近。',
    evidence:'周已用 '+week.firstUsed+'% → '+week.lastUsed+'%。前段 High '+week.highBefore.toLocaleString('zh-CN')+' Token，后段 High '+week.highAfter.toLocaleString('zh-CN')+' Token。Medium '+week.mediumAfter.toLocaleString('zh-CN')+' Token 对应 '+mediumSpent.toFixed(2)+' 个百分点。'}];
}
