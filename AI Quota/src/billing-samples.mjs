import {readFile} from 'node:fs/promises';
import {writePrivateJson} from './capacity-cache.mjs';

// Only model totals and measured intervals, never raw bills, messages or credentials.
export async function createBillingSamples(path, now=Date.now) {
  let entries=new Map(), writing=Promise.resolve();
  try { entries=new Map(JSON.parse(await readFile(path,'utf8'))); } catch {}
  const key=a=>JSON.stringify([a.providerId,a.id,a.plan,a.source,a.capacitySubject??null]);
  function read(account) {
    const entry=account && entries.get(key(account));
    if(entry && now()>=entry.at && now()-entry.at<86400000)return entry.data;
  }
  async function store(account,data) {
    if(!account || !data)return;
    entries.set(key(account),{at:now(),data});
    for(const [k,v] of entries)if(now()-v.at>=86400000)entries.delete(k);
    writing=writing.catch(()=>{}).then(()=>writePrivateJson(path,JSON.stringify([...entries])));
    await writing;
  }
  return {read,store};
}
