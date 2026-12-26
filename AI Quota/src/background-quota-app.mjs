import {recordRead} from './refresh-policy.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {AdapterError} from './adapters.mjs';

const execute = promisify(execFile);
const apps = new Map([['Cola','ai.colaos.desktop'], ['Cue','ai.manus.agents'], ['Antigravity','com.google.antigravity']]);
// NSRunningApplication checks the bundle id without an Apple Event to the app.
const probe = 'ObjC.import("AppKit"); function run(args) { return String(Number($.NSRunningApplication.runningApplicationsWithBundleIdentifier(args[0]).count)); }';

async function isRunning(id) {
  const {stdout} = await execute('/usr/bin/osascript',['-l','JavaScript','-e',probe,id],{timeout:3000});
  return stdout.trim() !== '0';
}
async function launch(id) {
  recordRead('启动 '+id);
  await execute('/usr/bin/open',['-g','-b',id],{timeout:10000});
}

export async function readBackgroundQuota(name, read, {running=isRunning, open=launch, wait=delay}={}) {
  const id = apps.get(name);
  if (!id) throw new Error('Unknown quota app');
  // A failed process check should never cause an already-open app to reopen.
  let needsLaunch = false;
  try { needsLaunch = !await running(id); } catch {}
  if (!needsLaunch) return read();
  try { await open(id); }
  catch { throw new AdapterError(`系统无法在后台打开 ${name}，请确认已安装并可正常启动。`, 'unavailable'); }
  // LaunchServices can return before the application's authenticated UI exists.
  let lastError;
  const deadline = Date.now() + 12_000;
  for (const milliseconds of [450,1000,1800,3000]) {
    if (Date.now() + milliseconds > deadline) break;
    await wait(milliseconds);
    try { return await read(); }
    catch (error) { if (error.code !== 'unavailable') throw error; lastError=error; }
  }
  if(lastError)throw lastError;
  throw new AdapterError(`${name} 已在后台启动，但额度面板尚未就绪。请确认主窗口已登录，再刷新。`, 'unavailable');
}
