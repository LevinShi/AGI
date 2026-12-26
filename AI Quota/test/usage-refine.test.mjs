import test from 'node:test';
import assert from 'node:assert/strict';
import {geminiTextDays} from '../src/gemini-activity.mjs';
import {modelTitle} from '../public/usage-grouping.js';
test('网页只计同账号的可见文本，保留未识别模型，按新加坡日统计',()=>{
 const subject='a'.repeat(64),at=Date.parse('2026-12-19T16:00Z');
 const meter={subject,kind:'prompt',events:[{at,tokens:10,outputTokens:20},{at:at+60000,tokens:5}]};
 const w={start:at,end:at+60000};
 assert.deepEqual(geminiTextDays(meter,subject,w),[{date:'2026-12-20',input:15,output:20,prompts:2,replies:1}]);
 assert.deepEqual(geminiTextDays(meter,'b'.repeat(64),w),[]);
 for(const n of ['neon','hydrogen','helium'])assert.equal(modelTitle('Antigravity','gemini-4-'+n).toLowerCase(),'gemini 4 '+n);
 assert.equal(modelTitle('Antigravity','gemini-4-hydrogen-tiered-high'),'Gemini 4 Hydrogen · Tiered High');
});
