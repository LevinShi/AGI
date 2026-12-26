import {readFile} from 'node:fs/promises';
import {writePrivateJson} from './capacity-cache.mjs';
import {devinModelUsage} from './devin-client.mjs';
import {devinWebUsage} from './devin-web-usage.mjs';

// Supplemental web metrics are fetched only on an explicit statistics refresh.
// Keep costs tied to the exact report window; the model chart always covers 30 days.
export function createDevinReportReader({path, account=()=>null, now=Date.now, models=devinModelUsage, sessions=devinWebUsage}={}) {
  let saved, writes=Promise.resolve();
  const load=()=>saved??=(path?readFile(path,'utf8').then(JSON.parse).catch(()=>null):Promise.resolve(null))
    .then(data=>data?.version===1 && Array.isArray(data.windows)?data:{version:1,windows:[]});
  return async (window,refresh)=>{
    const state=await load(), subject=account();
    const matches=()=>subject && state.subject===subject;
    const key=window.first+'/'+window.today;
    let chart=matches()?state.chart:null, web=matches()?state.windows.find(w=>w.key===key):null;
    const issues=[];
    if(refresh){
      const [modelReport,webReport]=await Promise.allSettled([models(),sessions(window)]);
      if(modelReport.status==='fulfilled')chart={at:now(),modelMix:modelReport.value.modelMix,activity:modelReport.value.activity};
      else issues.push('Devin 模型统计读取失败');
      if(webReport.status==='fulfilled')web={key,at:now(),data:webReport.value};
      else issues.push('Devin 网页会话读取失败');
      if(subject && account()===subject){
        if(!matches()){state.subject=subject;state.chart=null;state.windows=[];}
        if(chart)state.chart=chart;
        if(web)state.windows=[web,...state.windows.filter(w=>w.key!==key)].slice(0,30);
        if(path){
          const text=JSON.stringify(state);
          writes=writes.catch(()=>{}).then(()=>writePrivateJson(path,text));
          try{await writes;}catch{issues.push('网页统计缓存未能保存');}
        }
      }
    }
    return {modelMix:chart?.modelMix,activity:chart?.activity,modelReportAt:chart?.at,
      webUsage:web?.data,webReportAt:web?.at,issues};
  };
}
