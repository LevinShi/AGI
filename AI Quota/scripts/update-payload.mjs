import { cp, mkdir, readFile, writeFile, rename, rm, mkdtemp, readdir } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestTree, selectPayload } from '../desktop/payload-loader.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const installed = '/Applications/Quota Desk.app';
const resources = resolve(installed, 'Contents/Resources');
const directory = resolve(homedir(), 'Library/Application Support/Quota Desk');
const activePath = resolve(directory, 'active-payload.json');
const contract = JSON.parse(await readFile(resolve(resources, 'host-contract.json'), 'utf8').catch(() => { throw new Error('请先安装一次支持独立更新的原生宿主。'); }));
if (contract.protocol !== 1 || contract.desktopSha256 !== await digestTree(resolve(root, 'desktop'))) throw new Error('原生宿主源码已改变；不能作为日常更新安装。请单独评审原生升级与授权影响。');
// codesign validation checks the sealed native host, including its bundled Node runtime.
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', installed]);
const hostHash = await digestTree(installed);
await mkdir(directory, { recursive: true, mode: 0o700 });
const lock = resolve(directory, 'payload-update.lock');
await mkdir(lock).catch(() => { throw new Error('已有更新进行中；如之前被强行中断，请核对后移除 payload-update.lock。'); });
let stage;
try {
  const old = JSON.parse(await readFile(activePath, 'utf8').catch(() => '{}'));
  let next;
  if (process.argv.includes('--rollback')) {
    if (!old.previous) throw new Error('没有可回退的独立更新；原生安装自带初始版本。');
    const selected = await selectPayload(directory, '');
    if (selected.source !== 'current') throw new Error('当前版本损坏，请先检查 payload-status.json。');
    // Validate the previous payload directly before changing the active pointer.
    if (await digestTree(resolve(directory,'payloads',old.previous.id)) !== old.previous.sha256) throw new Error('旧版本校验失败');
    next = { current: old.previous, previous: old.current };
  } else {
    const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('无效版本号');
    const payloads = resolve(directory, 'payloads'); await mkdir(payloads, { recursive: true, mode: 0o700 });
    stage = await mkdtemp(resolve(payloads, '.stage-'));
    for (const name of ['src','public','package.json']) await cp(resolve(root,name),resolve(stage,name),{recursive:true});
    await mkdir(resolve(stage,'design')); await cp(resolve(root,'README.md'),resolve(stage,'design/desktop-v0.4.md'));
    // Syntax and isolated startup checks happen before activation, without touching real accounts.
    async function check(folder) {
      for (const entry of await readdir(folder,{withFileTypes:true})) {
        const path=resolve(folder,entry.name);
        if (entry.isDirectory()) await check(path);
        else if (/\.(mjs|js)$/.test(entry.name)) execFileSync(process.execPath,['--check',path]);
      }
    }
    await check(stage);
    const temp = await mkdtemp(resolve(tmpdir(),'quota-update-smoke-'));
    const child = spawn(resolve(resources,'runtime/bin/node'),[resolve(stage,'src/server.mjs')],{env:{...process.env,QUOTA_PORT:'0',QUOTA_SMOKE:'1',QUOTA_DATA_PATH:resolve(temp,'data.json'),QUOTA_PARENT_PID:String(process.pid)},stdio:['ignore','pipe','pipe']});
    try {
      const origin = await new Promise((ok,fail) => {
        const timeout=setTimeout(()=>fail(new Error('新版启动超时')),12000); let out='';
        child.once('error',e=>{clearTimeout(timeout);fail(e)});
        child.once('exit',()=>{clearTimeout(timeout);fail(new Error('新版启动失败'))});
        child.stdout.on('data',b=>{out+=b;const m=out.match(/Quota Desk: (http:\/\/127\.0\.0\.1:\d+)/);if(m){clearTimeout(timeout);ok(m[1])}});
      });
      const response=await fetch(origin,{signal:AbortSignal.timeout(5000)});
      if (!response.ok || !(await response.text()).includes('Quota Desk')) throw new Error('新版页面检查失败');
    } finally { child.kill('SIGTERM'); await new Promise(r=>child.exitCode!==null?r():child.once('exit',r)); await rm(temp,{recursive:true,force:true}); }
    const sha256 = await digestTree(stage), id = `${version}-${sha256.slice(0,16)}`;
    const dest = resolve(payloads,id);
    try { await rename(stage,dest); stage=null; } catch(e) { if(!['EEXIST','ENOTEMPTY'].includes(e.code) || await digestTree(dest)!==sha256) throw e; }
    const current = {protocol:1,id,version,sha256};
    next = {current, previous:old.current?.id===id ? old.previous : old.current};
  }
  if (await digestTree(installed)!==hostHash) throw new Error('更新过程中原生宿主发生变化，未切换版本');
  await writeFile(activePath+'.tmp',JSON.stringify(next,null,2)+'\n',{mode:0o600});
  await rename(activePath+'.tmp',activePath);
  console.log(`已更新功能包 v${next.current.version}；原生应用完整哈希保持不变。`);
  if (!process.argv.includes('--no-restart')) {
    execFileSync('/usr/bin/osascript',['-e','tell application id "local.quota-desk" to quit']);
    // Wait for the previous native process to release its data lock.
    for(let i=0;i<50;i++) {
      const running=execFileSync('/bin/ps',['-axo','comm='],{encoding:'utf8'}).split('\n').some(x=>x.trim()===resolve(installed,'Contents/MacOS/QuotaDesk'));
      if(!running) break;
      await new Promise(r=>setTimeout(r,100));
      if(i===49) throw new Error('功能包已安装，但旧窗口尚未退出；请退出后重开固定入口');
    }
    execFileSync('/usr/bin/open',[installed]);
  }
} finally { if(stage) await rm(stage,{recursive:true,force:true}); await rm(lock,{recursive:true,force:true}); }
