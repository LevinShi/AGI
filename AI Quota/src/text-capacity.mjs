import {formatWanTokens} from './domain.js';
const DAY=86400000, MIN_DELTA=2;
const singapore=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Asia/Singapore'});
const fmt=n=>n.toLocaleString('en-US');

// For an approximate reset, even the earliest possible reset must be after the
// second reading. Do not bridge a replenishment, switch of plan or account.
export function quotaTextWindows(records,{id,provider,subject,plan,pool,from,to,cycleLength,confirmAnchor=false}) {
  if(!subject || !(to>from))return [];
  const matched=records.filter(r=>r.id===id && r.provider===provider && r.pool===pool && r.plan===plan &&
    r.capacitySubject===subject && r.at>=from && r.at<=to && Number.isFinite(r.used) && r.used>=0 && r.used<=100).sort((a,b)=>a.at-b.at);
  const candidates=[];
  let first,previous,last,initialUsed,anchored=false;
  const finish=()=>{
    if(first && last && last.at>first.at && last.used-first.used>=MIN_DELTA &&
      (!anchored || !confirmAnchor || last.used>initialUsed || initialUsed===0))
      candidates.push({start:first.at,end:last.at,spent:last.used-first.used,anchored});
  };
  for(const r of matched){
    const sameCycle=previous && r.used>=previous.used && r.at<(first.reset||first.resetEarliestAt) &&
      (first.reset ? first.reset===r.reset : !r.reset && r.at<(previous.resetEarliestAt||0));
    if(!sameCycle){
      finish();first=r;last=null;anchored=false;initialUsed=r.used;
      // Optional scenario for a known fixed window with continuous text coverage.
      const start=r.reset-cycleLength;
      if(cycleLength && start>=from && start<r.at && r.at<r.reset && (!previous || previous.at<start)){
        first={...r,at:start,used:0};anchored=true;
      }
    }
    previous=r;
    if(r.used<100)last=r;
  }
  finish();
  return candidates.filter((w,i,a)=>i===0 || w.start>=a[i-1].end);
}

export function countTextEvents(meter,{start,end},includeReplies=false){
  if(!meter || meter.coverage==='partial' || start<(meter.completeFrom??meter.from) || end>meter.to)return null;
  let tokens=0,count=0;
  for(const event of meter.events){
    const latest=event.at+event.precisionMs-1;
    if(latest<=start || event.at>end)continue;
    if(event.at<=start || latest>end)return null;
    if(includeReplies && !event.outputTokens)return null;
    tokens+=event.tokens+(includeReplies?event.outputTokens:0);count++;
  }
  return {tokens,count};
}

export async function estimateTextCapacity({account,pool,history,from,to,subject,kind,read,evidence,reason,cycleLength,ranges}){
  const single=kind==='prompt';
  const windows=(ranges??[{from,to}]).flatMap(span=>quotaTextWindows(history,{id:account.id,provider:account.providerId,plan:account.plan,subject,
    pool:pool.id,...span,cycleLength,confirmAnchor:kind==='turn'}));
  const samples=[];
  for(const w of windows){
    const count=await read(w);
    if(count?.tokens>0)samples.push({...w,tokens:count.tokens,count:count.count});
  }
  if(!samples.length)return {evidence,reason:reason||'等待同一账号、同一周期内至少 2 个百分点的扣额与完整文本区间配对。'};
  const sum=k=>samples.reduce((n,s)=>n+s[k],0);
  const tokens=sum('tokens'),spent=sum('spent'),capacity=Math.round(tokens*100/spent);
  const last=samples.at(-1),time=t=>singapore.format(t);
  const basis=single?'可见输入':'可见问答';
  return {
    ...(single?{inputCapacity:capacity}:{capacity}),capacityBasis:single?'visible-prompt':'visible-turn',
    method:basis+'按可见字符粗估，四个 ASCII 字符与一个其他字符等权。隐藏推理、附件、缓存和上下文重发未计入。'+
      (samples.some(s=>s.anchored)?'按页面重置时间及窗口长度推算周期起点，假定起始满额。':'采用两次实读额度之差。'),
    evidence:[evidence,samples.length+' 段配对，最近 '+time(last.start)+' – '+time(last.end)+'（新加坡）；'+formatWanTokens(tokens)+' Token 对应 '+Number(spent.toFixed(2))+' 个百分点。'].filter(Boolean).join(' '),
    tokens,spent,samples,
    range:[Math.round(tokens*100/(spent+samples.length)),Math.round(tokens*100/(spent-samples.length))]
  };
}

// A later pair of quota readings may bracket complete replies even if an
// earlier conversation in the same billing week still lacks its response.
function intervalsWithReplies(meter){
  let from=meter.completeFrom??meter.from,hasReply=false;
  const intervals=[];
  for(const e of meter.events){
    if(e.at+e.precisionMs<=from)continue;
    if(e.outputTokens){hasReply=true;continue;}
    if(hasReply && e.at-1>from)intervals.push({from,to:e.at-1});
    from=Math.max(from,e.at+e.precisionMs-1);
    hasReply=false;
  }
  if(hasReply && meter.to>from)intervals.push({from,to:meter.to});
  return intervals;
}

export async function webTextCapacity(account,pool,history){
  const m=account.webTextMeter;
  const c=account.webConversationSample;
  const detail=c && c.subject===account.capacitySubject
    ? '会话详情抽样'+(c.at?'（'+singapore.format(c.at)+'，新加坡）':'')+' '+fmt(c.turns)+' 轮，输入 '+formatWanTokens(c.inputTokens)+'、回答 '+formatWanTokens(c.outputTokens)+' 可见文本 Token。'
    : '';
  if(!m || m.subject!==account.capacitySubject){
    const o=account.unboundTextObservation;
    if(o)return {reason:account.webTextIssue||'该来源缺少可跨采样核对的账号标识。',
      observedText:o.messages>0,observedTextTokens:o.tokens,observedTextKind:'turn',
      evidence:'截至 '+singapore.format(o.observedAt)+'（新加坡）的 '+o.days+' 天，'+fmt(o.messages)+' 条可见消息，输入 '+formatWanTokens(o.inputTokens)+'、输出 '+formatWanTokens(o.outputTokens)+' 文本 Token。'};
    return {reason:account.webTextIssue||'等待本账号的会话文本与额度采样。',evidence:detail};
  }
  const label=m.kind==='prompt'?'输入':'问答';
  const total=m.events.reduce((n,e)=>n+e.tokens,0);
  const replies=m.events.filter(e=>e.outputTokens);
  const repliesNote=replies.length?'已有 '+fmt(replies.length)+' 条对应回答，'+formatWanTokens(replies.reduce((n,e)=>n+e.outputTokens,0))+' 输出 Token。':'';
  const evidence='已读 '+fmt(m.events.length)+' 条可见'+label+'，'+formatWanTokens(total)+' 文本 Token'+
    (m.events.length?'（'+singapore.format(Math.min(...m.events.map(e=>e.at)))+' – '+singapore.format(Math.max(...m.events.map(e=>e.at)))+'，新加坡）':'')+'。'+(m.note||'')+repliesNote+detail+(account.webTextIssue?' 最近采样：'+account.webTextIssue:'');
  const reason=m.coverage==='partial'?'当前仅覆盖部分网页记录，尚无法核对完整扣额区间。':undefined;
  const terms={account,pool,history,subject:m.subject,from:m.completeFrom??m.from,to:m.to,
    cycleLength:['gemini','geminipro'].includes(account.providerId)?({week:7*DAY,h5:5*3600000})[pool.bucket]:undefined,
    evidence,reason};
  let result;
  if(m.kind==='prompt' && m.events.some(e=>e.outputTokens))
    result=await estimateTextCapacity({...terms,kind:'turn',ranges:intervalsWithReplies(m),read:w=>countTextEvents(m,w,true)});
  if(!result?.capacity)
    result=await estimateTextCapacity({...terms,kind:m.kind,read:w=>countTextEvents(m,w)});
  if(!result.capacity && terms.cycleLength){
    const latest=history.filter(r=>r.id===account.id && r.provider===account.providerId && r.plan===account.plan &&
      r.pool===pool.id && r.capacitySubject===m.subject && r.reset>r.at && Number.isFinite(r.used)).sort((a,b)=>b.at-a.at)[0];
    if(latest){
      const events=m.events.filter(e=>e.at>=latest.reset-terms.cycleLength && e.at<=latest.at);
      const paired=events.filter(e=>e.outputTokens>0).length;
      if(latest.used===0)result.reason='本周期额度已用 0%，等待同账号的实际扣额。';
      else if(events.length && paired<events.length)result.reason='本周期额度已用 '+latest.used+'%，'+events.length+' 条活动中已核实 '+paired+' 条回答，等待完整区间。';
    }
  }
  if(!result.capacity && account.providerId==='hark' && pool.bucket==='month' && m.kind==='turn'){
    const readings=history.filter(r=>r.id===account.id && r.provider==='hark' && r.plan===account.plan &&
      r.pool===pool.id && r.capacitySubject===m.subject && r.reset>r.at && r.at<=m.to && r.at>=m.from &&
      Number.isFinite(r.used)).sort((a,b)=>a.at-b.at);
    const last=readings.at(-1);
    if(last && last.used<100){
      const first=readings.find(r=>r.reset===last.reset && r.used<=last.used-5);
      if(first && readings.every(r=>r.at<first.at || (r.reset===last.reset && r.used>=first.used && r.used<=last.used))){
        const turns=m.events.filter(e=>e.at>first.at && e.at<=last.at);
        const tokens=turns.reduce((n,e)=>n+e.tokens,0),spent=last.used-first.used;
        if(tokens>0 && turns.length>=3)result={capacity:Math.round(tokens*100/spent),tokens,spent,
          capacityBasis:'partial-turn',method:'可见问答样本估算，仅覆盖部分会话，可能低估。',evidence:turns.length+' 条可见消息，月用量从 '+first.used+'% 增至 '+last.used+'%。'};
      }
    }
  }
  // Low-coverage estimate stays separate from verified usage and billing.
  if(!result.capacity && pool.bucket==='week' && terms.cycleLength && m.kind==='prompt'){
    const snapshots=history.filter(r=>r.id===account.id && r.provider===account.providerId && r.plan===account.plan &&
      r.pool===pool.id && r.capacitySubject===m.subject && r.reset>r.at && r.at<=m.to && r.at>=m.from &&
      r.used>=2 && r.used<100).sort((a,b)=>b.at-a.at);
    const last=snapshots[0];
    if(last){
      const start=last.reset-terms.cycleLength;
      const events=m.events.filter(e=>e.at>=start && e.at+e.precisionMs-1<=last.at);
      const replies=events.filter(e=>e.outputTokens>0).map(e=>e.outputTokens);
      const anchor=history.find(r=>r.id===account.id && r.provider===account.providerId && r.plan===account.plan &&
        r.pool===pool.id && r.capacitySubject===m.subject && r.reset===last.reset && r.used===0 && r.at<=m.from);
      if((start>=m.from || anchor) && replies.length>=3){
        const spent=last.used, missing=events.length-replies.length;
        const input=events.reduce((n,e)=>n+e.tokens,0), observed=replies.reduce((n,v)=>n+v,0);
        const total=v=>input+observed+missing*v;
        const tokens=Math.round(total(observed/replies.length));
        result={capacity:Math.round(tokens*100/spent),tokens,spent,uncachedTokens:tokens,outputTokens:tokens-input,
          capacityBasis:'sampled-turn',referenceModel:'Gemini 4 Neon',
          range:[total(Math.min(...replies))*100/(spent+1),total(Math.max(...replies))*100/(spent-1)],
          method:'同账号周重置起点假定满额，按可见问答反推。缺失回答用当周已读回答均长补估，提示可能截短，不含隐藏推理和历史上下文。',
          evidence:singapore.format(last.at)+' · '+events.length+' 条输入，'+replies.length+' 条回答，已用 '+spent+'%。'};
      }
    }
  }
  return {...result,observedText:m.events.length>0,observedTextTokens:total,observedTextKind:m.kind};
}

// Join overlapping, fully enumerated slices. Never fill a gap between polls.
// The newer slice replaces its whole covered interval, including deleted events.
export function mergeTextMeter(old,current){
  if(!old || !current || old.subject!==current.subject || old.kind!==current.kind)return current;
  if(current.kind==='prompt' && old.events.some(e=>e.outputTokens)){
    const replies=new Map(old.events.filter(e=>e.outputTokens).map(e=>[e.id,e]));
    current={...current,events:current.events.map(e=>{
      const previous=replies.get(e.id);
      return !e.outputTokens && previous?.at===e.at && previous.tokens===e.tokens && previous.precisionMs===e.precisionMs
        ? {...e,outputTokens:previous.outputTokens} : e;
    })};
  }
  if(old.coverage==='partial' || current.coverage==='partial')return current;
  const a=old.completeFrom??old.from,b=current.completeFrom??current.from;
  if(old.to<b || a>=b || old.to>current.to)return current;
  if(old.events.some(e=>e.at<b && e.at+e.precisionMs>b))return current;
  const cutoff=Math.max(old.from,current.observedAt-90*DAY);
  const events=new Map(old.events.filter(e=>e.at>=cutoff && e.at<b).map(e=>[e.id,e]));
  for(const e of current.events)if(e.at>=b)events.set(e.id,e);
  const sorted=[...events.values()].sort((x,y)=>x.at-y.at);
  const extra=sorted.length-10000;
  const from=extra>0?Math.max(cutoff,...sorted.slice(0,extra).map(e=>e.at+e.precisionMs)):cutoff;
  return {...current,from,completeFrom:Math.max(from,a),events:sorted.slice(Math.max(0,extra)),coverage:'recent'};
}
