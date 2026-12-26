import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { digestTree, selectPayload } from '../desktop/payload-loader.mjs';
test('feature update selects verified release and falls back on corruption, missing files and incompatible protocol', async t => {
 const dir=await mkdtemp(resolve(tmpdir(),'qd-payload-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const entries=[];
 for(const id of ['1.0.0','1.0.1']){const path=resolve(dir,'payloads',id);await mkdir(resolve(path,'src'),{recursive:true});await writeFile(resolve(path,'src/server.mjs'),`// ${id}`);entries.push({id,version:id,protocol:1,sha256:await digestTree(path)});}
 const manifest={current:entries[1],previous:entries[0]};
 const save=()=>writeFile(resolve(dir,'active-payload.json'),JSON.stringify(manifest));await save();
 assert.equal((await selectPayload(dir,'bundled')).version,'1.0.1');
 await writeFile(resolve(dir,'payloads/1.0.1/src/server.mjs'),'corrupted');
 assert.equal((await selectPayload(dir,'bundled')).version,'1.0.0');
 manifest.current={...entries[0],protocol:2};delete manifest.previous;await save();
 assert.equal((await selectPayload(dir,'bundled')).source,'bundled');
 manifest.current={...entries[0],id:'../escape'};await save();assert.equal((await selectPayload(dir,'bundled')).source,'bundled');
 await writeFile(resolve(dir,'active-payload.json'),'{');assert.equal((await selectPayload(dir,'bundled')).source,'bundled');
});
test('payload hashing rejects symlinks and covers content and filenames',async t=>{
 const dir=await mkdtemp(resolve(tmpdir(),'qd-digest-'));t.after(()=>rm(dir,{recursive:true,force:true}));await writeFile(resolve(dir,'a'),'hello');const first=await digestTree(dir);await writeFile(resolve(dir,'a'),'world');assert.notEqual(await digestTree(dir),first);await symlink('/tmp',resolve(dir,'link'));await assert.rejects(digestTree(dir),/symlinks/);
});
