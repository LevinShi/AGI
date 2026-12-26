// Accept only the labeled meter in Cue's Usage panel. Remaining resets are a count.
export function parseCueText(input) {
  const text = String(input).normalize('NFKC').trim();
  const pattern = /(?:^|\n)\s*(?:每[周週]用量\s*剩[余餘]\s*(\d+(?:\.\d+)?)\s*%|weekly usage\s+(\d+(?:\.\d+)?)\s*%\s*(?:left|remaining))(?=\s|$)/gi;
  const matches = [...text.matchAll(pattern)];
  const values = new Set(matches.map(match => Number(match[1] ?? match[2])));
  if (values.size !== 1 || [...values][0] > 100) throw new Error('请复制 Cue 使用情况面板中唯一一项「每周用量 · 剩余 %」。');
  const tail = text.slice(matches[0].index + matches[0][0].length).trim();
  const when = /^(?:\d+\s*(?:天|小[时時]|分[钟鐘])\s*[后後]重[置設]|resets? in \d+\s*(?:days?|hours?|minutes?))/i.exec(tail);
  return {pools:[{id:'cue-week',bucket:'week',label:'每周用量',remainingPercent:[...values][0],
    resetLabel:when?.[0]||'',boundaryKind:'reset'}],coverage:{h5:'not_applicable',month:'not_applicable'}};
}
