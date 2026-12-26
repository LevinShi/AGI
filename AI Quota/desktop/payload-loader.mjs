// Stable native host entry point. Feature releases live outside the signed bundle.
import { readFile, realpath, readdir, lstat, writeFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve, relative, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
export async function digestTree(root) {
  const hash = createHash('sha256');
  async function walk(folder) {
    for (const name of (await readdir(folder)).sort()) {
      const path = resolve(folder, name), stat = await lstat(path);
      if (stat.isSymbolicLink()) throw new Error('Payload symlinks are not allowed');
      if (stat.isDirectory()) await walk(path);
      else if (stat.isFile()) { hash.update(relative(root, path)); hash.update('\0'); hash.update(await readFile(path)); hash.update('\0'); }
      else throw new Error('Unsupported payload file');
    }
  }
  await walk(root); return hash.digest('hex');
}
export async function selectPayload(directory, bundled) {
  let manifest;
  try { manifest = JSON.parse(await readFile(resolve(directory, 'active-payload.json'), 'utf8')); } catch { return { path: bundled, source: 'bundled' }; }
  for (const [source, entry] of [['current', manifest.current], ['previous', manifest.previous]]) {
    try {
      if (entry?.protocol !== 1 || !/^[a-zA-Z0-9.-]+$/.test(entry?.id ?? '') || !/^[a-f0-9]{64}$/.test(entry?.sha256 ?? '')) continue;
      const base = await realpath(resolve(directory, 'payloads'));
      const path = await realpath(resolve(base, entry.id));
      if (!path.startsWith(base + sep) || await digestTree(path) !== entry.sha256) continue;
      await readFile(resolve(path, 'src/server.mjs'));
      return { path, source, version: entry.version };
    } catch { /* Retain previous release when an update is missing or damaged. */ }
  }
  return { path: bundled, source: 'bundled' };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const resources = dirname(fileURLToPath(import.meta.url));
  const directory = dirname(process.env.QUOTA_DATA_PATH);
  const chosen = process.env.QUOTA_SMOKE === '1' ? { path: resolve(resources, 'app'), source: 'bundled' } : await selectPayload(directory, resolve(resources, 'app'));
  const server = resolve(chosen.path, 'src/server.mjs');
  // Preserve the server's existing direct-entry lifecycle and parent watchdog.
  process.argv[1] = server;
  await import(pathToFileURL(server).href);
  const status = resolve(directory, 'payload-status.json');
  await writeFile(status + '.tmp', JSON.stringify({ ...chosen, loadedAt: new Date().toISOString(), hostProtocol: 1 }), { mode: 0o600 });
  await rename(status + '.tmp', status);
}
