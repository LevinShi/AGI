// User-triggered historical calibration only. Persist numeric aggregates, no CSV.
import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {cursorUsage} from '../src/agent-usage.mjs';
import {cursorGrokMonth} from '../src/reference-capacity.mjs';
import {writePrivateJson} from '../src/capacity-cache.mjs';
const file=join(homedir(),'Library/Application Support/Quota Desk/quotas-v10.json');
const read=async suffix=>JSON.parse(await readFile(file+suffix,'utf8'));
const accounts=(await read('')).accounts.filter(a=>a.providerId==='cursor'&&a.visible!==false);
if(accounts.length!==1)throw Error('需要唯一的 Cursor 账号');
const [account]=accounts;
const nextReset=Date.parse(account.pools.find(p=>p.id==='autoPercentUsed').resetsAt);
const readings=(await read('.capacity-samples.json')).samples.filter(s=>s.id===account.id&&s.provider==='cursor'&&s.plan===account.plan&&
  s.pool==='autoPercentUsed'&&(s.capacitySubject??null)===(account.capacitySubject??null)&&s.reset>s.at&&s.reset<Date.now()&&
  nextReset-s.reset>=28*86400000&&nextReset-s.reset<=31*86400000&&Number.isFinite(s.used)&&s.used<100).sort((a,b)=>a.at-b.at);
if(readings.length<2||readings.some((s,i)=>s.reset!==readings[0].reset||i&&s.used<readings[i-1].used))throw Error('无连续账期');
const first=readings[0],last=readings.at(-1);
const window={start:first.at+1,end:last.at};
const rows=(await cursorUsage(window,{includedOnly:true,pricing:true})).filter(r=>/^(cursor-)?grok-4[.-]7[- .]/i.test(r.model));
const record={id:account.id,plan:account.plan,subject:account.capacitySubject??null,reset:first.reset,nextReset,
  spent:last.used-first.used,...window,rows};
const item=cursorGrokMonth(account,record)[0];
if(!item){
  throw Error('账单与额度无法对齐');
}
await writePrivateJson(file+'.cursor-grok.json',JSON.stringify(record));
console.log(item.capacity,item.evidence);
