import test from 'node:test';
import assert from 'node:assert/strict';
import {projectAccount, progressGap, sortByRecovery, recommendations, resetDisplay} from '../src/domain.js';
import {quotaViews, poolTitles} from '../src/catalog.js';
const now=Date.parse('2026-12-20T04:00:00Z');
const row=(id,hours,pct,short=95)=>projectAccount({id,providerId:'chatgpt',observedAt:new Date(now).toISOString(),pools:[
 {bucket:'week',remainingPercent:pct,resetsAt:new Date(now+hours*3600000).toISOString()},
 {bucket:'h5',remainingPercent:short}]},now);
test('主周期进度优先，同差距先重置，短窗只做可用性检查',()=>{
 const a=row('a',84,90,10),b=row('b',1,7),c=row('c',42,65),d=row('d',12,28);
 const rows=[a,b,c,d,row('blocked',1,100,0),{...a,health:'stale'},row('expired',-1,95)];
 assert.deepEqual(recommendations(rows,now).map(r=>r.id),['c','a','d']);
 assert.deepEqual(sortByRecovery(rows,'priority',now).slice(0,4),[c,a,d,b]);
 assert.deepEqual(recommendations([rows[4],rows[5],rows[6]],now),[]);
});
test('按采集日期解析跨年，日期级精度不造时刻',()=>{
 const m=projectAccount({providerId:'muse',observedAt:new Date(now).toISOString(),pools:[{id:'subscription',bucket:'week',resetLabel:'Dec 21',usedPercent:27}]},now);
 assert.equal(resetDisplay(m).text,'12/21 --:--');
 assert.equal(resetDisplay(m,{resetLabel:'Jan 2'}).at,Date.parse('2027-01-02T23:59:59+08:00'));
 assert.equal(resetDisplay({providerId:'cola'},{resetDay:'2027-01-11',resetLabel:'01/11 到期'}).text,'01/11 --:--');
 assert.equal(resetDisplay(row('sg',13,50)).text,'12/21 01:00');
 assert.equal(resetDisplay(m,{resetLabel:'Feb 31'}).text,'—');
 assert.equal(recommendations([m],now).length,1);
});
test('池名优先且账单归属不变',()=>{
 const [bot]=quotaViews({providerId:'grokbot'});
 assert.deepEqual(poolTitles(bot),['Grokbot','Grokbuild']);
 assert.equal(bot.productName,'Cursor');
 assert.deepEqual(quotaViews({providerId:'antigravity'}).map(poolTitles),[['Antigravity','Gemini'],['Claude / GPT','Antigravity']]);
 assert.deepEqual(quotaViews({providerId:'geminipro'}).map(poolTitles),[['Gemini','Google AI Pro']]);
 assert.deepEqual(quotaViews({providerId:'cursor'}).map(poolTitles),[['Grok','Grokbuild'],['Other Models','Grokbuild']]);
 assert.deepEqual(quotaViews({providerId:'gemini'}).map(poolTitles),[['Gemini Jio','网页']]);
});
test('自然月按新加坡日历回推，上月较短时取月末',()=>{
 const now=Date.parse('2028-03-15T12:00:00+08:00');
 const cola=projectAccount({providerId:'cola',observedAt:new Date(now).toISOString(),pools:[
  {id:'cola-general',bucket:'month',remainingPercent:60,resetDay:'2028-03-31'}]},now);
 assert.equal(progressGap(cola,now),7);
});
test('快到期单独按主周期时间选 72 小时内可用的前三项',async()=>{
 const {expiringSoon}=await import('../src/domain.js');
 const rows=[row('a',72,90),row('b',1,7),row('c',42,65),row('d',12,28),row('blocked',0.5,100,0),row('past',-1,90),{...row('old',2,100),health:'stale'}];
 assert.deepEqual(expiringSoon(rows,now).map(r=>r.id),['b','d','c']);
 assert.deepEqual(expiringSoon([rows[0],row('far',73,100)],now),[rows[0]]);
});
test('Coding Plan 合并原开闭源，跨组产品按池归属，Muse 保留 PA',()=>{
 const rows=['zcode','minimax','chatgpt','gemini','geminipro','cursor','antigravity','muse'].flatMap(providerId=>quotaViews({providerId}));
 assert.deepEqual(rows.map(r=>r.displayGroup),['coding','coding','coding','coding','coding','coding','claude','coding','claude','pa']);
 assert.equal(rows.at(-1).productName,'Muse');
});
