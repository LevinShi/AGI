import {AsyncLocalStorage} from 'node:async_hooks';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const scope=new AsyncLocalStorage(),exec=promisify(execFile);
const quiet=new Set(['codex','minimax']), interactive=new Set(['gemini','cola','cue','antigravity']);
export const tier=type=>quiet.has(type)?'A':interactive.has(type)?'C':'B';
export const interval=type=>tier(type)==='A'?1800000:tier(type)==='C'||type==='devin'?86400000:43200000;
export function recordRead(kind){
  const s=scope.getStore();
  if(s) s.record(kind);
}
async function idle(){
  const {stdout}=await exec('/usr/sbin/ioreg',['-c','IOHIDSystem','-d','4'],{timeout:3000,maxBuffer:4194304});
  return Number(stdout.match(/"HIDIdleTime"\s*=\s*(\d+)/)?.[1])/1e9>=120;
}
const running=()=>exec('/usr/bin/pgrep',['-ix','Tabbit'],{timeout:2000}).then(()=>true,()=>false);
export function createRefreshPolicy({now=Date.now,isIdle=idle,hasBrowser=running}={}){
  const startedAt=now(),counts={},events=[];
  let queue=Promise.resolve();
  const waiting=new Map();
  function run(reason,fn){
    return scope.run({record(kind){
      const key=reason+' / '+kind;
      counts[key]=(counts[key]||0)+1;
      events.push({at:now(),key});
      if(events.length>100)events.shift();
    }},fn);
  }
  async function eligible(type){
    if(tier(type)==='A')return true;
    if(now()-startedAt<=600000)return false;
    try{return await (tier(type)==='B'?hasBrowser():isIdle());}catch{return false;}
  }
  function dispatch(type,auto,fn){
    const go=async()=>{
      if(auto && !await eligible(type))return;
      return run((auto?'自动额度 ':'手动额度 ')+type,fn);
    };
    if(tier(type)!=='C')return go();
    if(auto&&waiting.has(type))return waiting.get(type);
    const op=queue.then(go).finally(()=>{if(waiting.get(type)===op)waiting.delete(type);});
    if(auto)waiting.set(type,op);
    queue=op.catch(()=>{});
    return op;
  }
  return {run,dispatch,audit:()=>({startedAt,elapsed:now()-startedAt,counts,events})};
}
