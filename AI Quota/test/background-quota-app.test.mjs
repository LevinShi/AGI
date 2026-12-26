import test from 'node:test';
import assert from 'node:assert/strict';
import {readBackgroundQuota} from '../src/background-quota-app.mjs';
import {AdapterError} from '../src/adapters.mjs';

test('running app and uncertain process state are read without relaunching', async () => {
  for (const running of [async()=>true, async()=>{throw Error('process list unavailable');}]) {
    const value = await readBackgroundQuota('Cue', async()=>'50%', {running,open:assert.fail,wait:assert.fail});
    assert.equal(value,'50%');
  }
});

test('closed quota app launches once by bundle id and waits for its main window', async () => {
  for (const [name,id] of [['Cue','ai.manus.agents'],['Cola','ai.colaos.desktop']]) {
    const opened = [];
    let reads = 0;
    const result = await readBackgroundQuota(name, async()=>{
      if (++reads === 1) throw new AdapterError('window missing','unavailable');
      return 'ready';
    },{running:async()=>false,open:async value=>opened.push(value),wait:async()=>{}});
    assert.deepEqual(opened,[id]);
    assert.equal(result,'ready');
    assert.equal(reads,2);
  }
});

test('background launch preserves login and permission failures and bounds startup retries', async () => {
  for (const [code,count] of [['auth',1],['permission',1],['unavailable',4]]) {
    let calls = 0;
    await assert.rejects(readBackgroundQuota('Cue', async()=>{
      calls++;
      throw new AdapterError('unavailable',code);
    },{running:async()=>false,open:async()=>{},wait:async()=>{}}), {code});
    assert.equal(calls,count);
  }
});
