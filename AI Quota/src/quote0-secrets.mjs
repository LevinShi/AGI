import { readFile, writeFile, mkdir, chmod, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { quote0Keychain } from './quote0-keychain.mjs';

const validKey = key => typeof key === 'string' && /^dot_app_[a-zA-Z0-9_-]{8,512}$/.test(key);

// This file is deliberately local plaintext, protected by user-only permissions.
// It is separate from quota exports and the non-secret device settings.
export function quote0Secrets(configPath, { legacy = quote0Keychain(configPath) } = {}) {
  const path = join(dirname(configPath), 'quote0-key.json');
  async function read() {
    try {
      const raw = await readFile(path, 'utf8');
      if (raw.length > 1024) throw new Error();
      const data = JSON.parse(raw);
      if (data.version !== 1 || (data.key !== null && !validKey(data.key))) throw new Error();
      await chmod(path, 0o600);
      return data;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error('本机密钥文件无法读取，请重新粘贴 API Key 并保存');
    }
  }
  async function write(key) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await chmod(dirname(path), 0o700);
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({ version: 1, key }), { mode: 0o600, flag: 'wx' });
      await rename(tmp, path);
    } finally { await unlink(tmp).catch(() => {}); }
  }
  return {
    async initialize({ migrate = false } = {}) {
      const existing = await read();
      // A null tombstone prevents a forgotten key from being imported again.
      if (existing) return { available: !!existing.key, migrated: false };
      if (migrate) {
        const key = await legacy.get().catch(() => null);
        if (validKey(key)) { await write(key); return { available: true, migrated: true }; }
      }
      return { available: false, migrated: false };
    },
    async get() { return (await read())?.key ?? null; },
    async set(key) {
      if (!validKey(key)) throw new Error('API Key 格式无效，应以 dot_app_ 开头');
      await write(key);
    },
    async delete() { await write(null); }
  };
}
