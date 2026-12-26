// A native cumulative Token counter must describe the same subscription pool as
// its percentage. A local history of conversations or a balance in credits
// cannot supply the numerator for these samples.
export function verifiedCapacitySamples(records, account, {model} = {}) {
  const {id, provider, plan, pool, capacitySubject} = account;
  if (!id || !provider || !plan || !pool || !/^[a-f0-9]{64}$/.test(capacitySubject ?? '')) return [];
  const cycles = new Map();
  for (const r of records) {
    if (r.id !== id || r.provider !== provider || r.plan !== plan || r.pool !== pool ||
        r.capacitySubject !== capacitySubject || !Number.isFinite(r.reset) ||
        !Number.isFinite(r.at) || !(r.reset > r.at)) continue;
    const points = cycles.get(r.reset) || [];
    points.push(r);
    cycles.set(r.reset, points);
  }
  const samples = [];
  for (const points of cycles.values()) {
    points.sort((a, b) => a.at - b.at);
    const counted = points.filter(r => Number.isSafeInteger(r.capacityTokens) && r.capacityTokens >= 0 &&
      Number.isFinite(r.used) && r.used >= 0 && r.used <= 100);
    if (counted.length < 2 || (model && counted.some(r =>
      r.capacityModel !== model && !(r.capacityTokens === 0 && r.used === 0)))) continue;
    if (counted.some((r, i) => i && (r.capacityTokens < counted[i-1].capacityTokens ||
      r.used < counted[i-1].used || (r.at === counted[i-1].at &&
        (r.capacityTokens !== counted[i-1].capacityTokens || r.used !== counted[i-1].used))))) continue;
    // A capped 100% can hide further consumption beyond the allowance.
    const first = counted[0], last = counted.findLast(r => r.used < 100);
    if (!last || last.at <= first.at) continue;
    const tokens = last.capacityTokens - first.capacityTokens, spent = last.used - first.used;
    if (tokens > 0 && spent >= 5) samples.push({start:first.at, end:last.at, tokens, spent});
  }
  const accepted = [];
  for (const s of samples.sort((a,b) => a.start - b.start)) {
    if (!accepted.length || accepted.at(-1).end <= s.start) accepted.push(s);
  }
  return accepted;
}

// Evaluated within the signed-in Google quota page. No account address leaves
// the browser. Read only the active account control, not the account switcher.
export async function geminiCapacitySubject() {
  const accounts = new Set();
  for (const el of document.querySelectorAll('button[aria-label],a[aria-label],[role="button"][aria-label]')) {
    const label = el.getAttribute('aria-label');
    if (!/^Google\s*(?:Account|账户|帐号|账号|帳戶|帳號)\s*[:：]/i.test(label)) continue;
    const matches = [...label.matchAll(/\(([\w.+-]+@[\w.-]+\.[a-z]{2,})\)/gi)];
    const address = matches.length === 1 ? matches[0][1] : null;
    if (address) accounts.add(address.toLowerCase());
  }
  if (accounts.size !== 1) return null;
  const value = 'Quota Desk:gemini-account:v1:' + [...accounts][0];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
}
