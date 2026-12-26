import test from 'node:test';
import assert from 'node:assert/strict';
import {closedUsage} from '../src/capacity-cache.mjs';
import {capacityByPool} from '../src/domain.js';
const hour=3600000, now=Date.UTC(2026,11,16), end=now-24*hour;
const sample=(used,h=6,reset=end)=>({pool:'week',bucket:'week',reset,at:reset-h*hour,used});
test('last closed window uses final observation, excludes current, stale and sparse windows',()=>{
  assert.equal(closedUsage([sample(64),sample(13,20),sample(1,150,now+140*hour)],now)[0].percent,64);
  assert.equal(closedUsage([sample(0)],now)[0].percent,0);
  assert.equal(closedUsage([sample(100,49)],now)[0].percent,100);
  for(const s of [sample(0,25),sample(null),sample(95,3,now-170*hour),sample(0,-1),{...sample(90),bucket:'h5'}])
    assert.deepEqual(closedUsage([s],now),[]);
});
test('independent pools sort by usage even without token estimates, unknown always last',()=>{
  const rows=['missing','auto','api'].map(id=>({id:'c',providerId:'cursor',pools:[{id,bucket:'month'}]}));
  const history=['api','auto'].map((pool,i)=>({...sample(i?0:100),pool,bucket:'month'}));
  const usage=new Map([['c',closedUsage(history,now)]]);
  for(const order of ['asc','desc']){
    const values=capacityByPool(rows,new Map(),'capacity-utilization-'+order,usage).map(v=>v.utilization?.percent);
    assert.deepEqual(values,order==='asc'?[0,100,undefined]:[100,0,undefined]);
  }
});
