import {recordRead} from './refresh-policy.mjs';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {AdapterError} from './adapters.mjs';

const pending=new Map();
let input;
export async function readNativePanel(provider) {
  if(!['cola','gemini','zcode'].includes(provider))throw new Error('Unknown member panel');
  if(!input){
    input=createInterface({input:process.stdin});
    input.on('line',line=>{
      if(line.length>32000)return;
      let msg;try{msg=JSON.parse(line);}catch{return;}
      pending.get(msg.id)?.(msg);
    });
    input.on('close',()=>{ for(const done of [...pending.values()])done({code:3}); });
  }
  recordRead('面板 '+provider);
  const id=randomUUID();
  const reply=await new Promise(resolve=>{
    const finish=msg=>{clearTimeout(timer);pending.delete(id);resolve(msg);};
    const timer=setTimeout(()=>finish({code:4}),22000);
    pending.set(id,finish);
    process.stdout.write('QuotaPanel '+id+' '+provider+'\n');
  });
  if(reply.code===13)throw new AdapterError('macOS 未向当前安装的 Quota Desk 主程序提供辅助功能权限。请在本项详情点「检查辅助功能授权」。','permission');
  if(reply.code!==0 || typeof reply.text!=='string')throw new AdapterError('请确认'+({gemini:'Chrome 窗口显示 Gemini 官方用量页',cola:'Cola 已登录且主窗口可用',zcode:'ZCode 显示个人套餐面板'}[provider])+'后再刷新。','unavailable');
  return reply.text;
}
