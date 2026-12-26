const billedMonths = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
// Return instants using the time zone of the browser that produced the labels.
function resetInstant(label, now, zone) {
  const match = /^(Today|Tomorrow|([A-Za-z]{3,9}) (\d{1,2}),? (\d{4})) (?:at )?(\d{1,2}):(\d{2}) ?(AM|PM)$/i.exec(label || '');
  if (!match || Number(match[5]) < 1 || Number(match[5]) > 12 || Number(match[6]) > 59) return null;
  let clock;
  try { clock = new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}); }
  catch { return null; }
  const wall = instant => Object.fromEntries(clock.formatToParts(instant).map(p=>[p.type, Number(p.value)]));
  const local = wall(now);
  const day = match[2] ? new Date(Date.UTC(Number(match[4]), billedMonths.findIndex(m=>m.toLowerCase()===match[2].slice(0,3).toLowerCase()), Number(match[3])))
    : new Date(Date.UTC(local.year,local.month-1,local.day+Number(/^tomorrow$/i.test(match[1]))));
  if (match[2] && (billedMonths[day.getUTCMonth()]?.toLowerCase()!==match[2].slice(0,3).toLowerCase() || day.getUTCDate()!==Number(match[3]))) return null;
  const hour = Number(match[5])%12 + (match[7].toUpperCase()==='PM'?12:0);
  const target = Date.UTC(day.getUTCFullYear(),day.getUTCMonth(),day.getUTCDate(),hour,Number(match[6]));
  let candidate = target;
  for (let i=0;i<4;i++) {
    const w = wall(candidate);
    const delta = target-Date.UTC(w.year,w.month-1,w.day,w.hour,w.minute);
    if (delta===0) return new Date(candidate).toISOString();
    candidate+=delta;
  }
  return null;
}

export function parseHarkPanel(data) {
  if (!Array.isArray(data?.lines) || !Number.isFinite(data.captured) || !data.zone)
    throw new Error('Hark 用量页未返回有效的读取时间和周期额度');
  const lines=data.lines.filter(line=>typeof line==='string').map(line=>line.replace(/\s+/g,' ').trim());
  const joined=lines.join(' ');
  const pools = [['daily','hark-day','other','日额度'],['monthly','hark-month','month','月额度']].map(([period,id,bucket,label])=>{
    const usage = new RegExp('^(\\d+(?:\\.\\d+)?)% of '+period+' limit used$','i');
    const values = [...new Set(lines.map(line=>usage.exec(line)?.[1]).filter(v=>v!==undefined).map(Number))];
    if (values.length!==1 || values[0]>100) throw new Error('Hark 用量页没有完整的日、月额度，请确认 Usage and plan 已加载');
    const pattern=new RegExp('\\b'+period+' resets[: ]+((?:Today|Tomorrow|[A-Za-z]{3,9} \\d{1,2},? \\d{4}) (?:at )?\\d{1,2}:\\d{2} ?(?:AM|PM))\\b','gi');
    const dates=[...new Set(Array.from(joined.matchAll(pattern),m=>m[1]))];
    const resetsAt = dates.length===1 ? resetInstant(dates[0],data.captured,data.zone) : null;
    return {id,bucket,label,remainingPercent:100-values[0],resetsAt,boundaryKind:resetsAt?'reset':'unknown'};
  });
  return {plan:/^hark pro[²³23]?$/i.test(data.plan)?'Hark Pro'+data.plan.slice(8):'',pools,coverage:{h5:'not_applicable',week:'not_applicable'}};
}

// Reconstruct the previous billing boundary only for unambiguous calendar
// anniversaries. A month-end reset may reflect a clamped day in the prior month.
export function harkPreviousMonthlyReset(next,zone) {
  const end=Date.parse(next);
  if(!Number.isFinite(end) || !zone)return null;
  let parts;
  try {
    parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'numeric',
      day:'numeric',hour:'numeric',minute:'numeric',hourCycle:'h23'}).formatToParts(end).map(p=>[p.type,Number(p.value)]));
  } catch {return null;}
  if(parts.day>28)return null;
  const prior=new Date(Date.UTC(parts.year,parts.month-2,parts.day));
  if(prior.getUTCDate()!==parts.day || (parts.month===2 && parts.day===28))return null;
  const label=billedMonths[prior.getUTCMonth()]+' '+parts.day+', '+prior.getUTCFullYear()+' at '+(parts.hour%12||12)+':'+
    String(parts.minute).padStart(2,'0')+' '+(parts.hour>=12?'PM':'AM');
  return resetInstant(label,end,zone);
}


export function parseHarkText(text, now=Date.now()) {
  const lines=String(text).split(/\r?\n/).map(line=>line.trim());
  const plan=lines.find(line=>/^hark pro[²³23]?$/i.test(line)) || '';
  return parseHarkPanel({lines,captured:now,zone:Intl.DateTimeFormat().resolvedOptions().timeZone,plan});
}
