import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export function quote0Keychain(configPath) {
  const namespace = createHash('sha256').update(resolve(configPath)).digest('hex').slice(0, 24);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const helper = process.env.QUOTA_KEYCHAIN_HELPER || resolve(root, 'dist/Quota Desk.app/Contents/MacOS/QuotaDesk');
  const invoke = () => new Promise((ok, fail) => {
    if (process.platform !== 'darwin') { fail(new Error('密钥保存需要 macOS 钥匙串')); return; }
    const child = spawn(helper, ['--quote0-keychain', 'get-silent', namespace], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', settled = false;
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? fail(error) : ok(value); };
    const timer = setTimeout(() => { child.kill(); finish(new Error('旧密钥无法自动迁移')); }, 5_000);
    child.stdout.on('data', data => { output += data; if (output.length > 8192) { child.kill(); finish(new Error('钥匙串响应无效')); } });
    child.stderr.resume();
    child.on('error', () => finish(new Error('钥匙串助手不可用，请先构建或使用新版桌面 App')));
    child.stdin.on('error', () => {});
    child.on('close', code => {
      if (code !== 0) { finish(new Error('无法访问 macOS 钥匙串，请检查系统授权')); return; }
      try { const result = JSON.parse(output); if (result.error) throw new Error(); finish(null, result.key ?? null); }
      catch { finish(new Error('钥匙串操作失败，请检查系统授权')); }
    });
    child.stdin.end();
  });
  // One-time migration only. Never ask the user for Keychain access in this mode.
  return { get: invoke };
}
