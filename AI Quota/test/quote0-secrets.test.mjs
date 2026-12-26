import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { quote0Secrets } from '../src/quote0-secrets.mjs';
import { createQuote0 } from '../src/quote0.mjs';
import { initialAccounts } from '../src/catalog.js';

const key = 'dot_app_synthetic_local_storage_key';
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'quota-secrets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'quote0.json');
  return { dir, path, secretPath: join(dir, 'quote0-key.json') };
}

test('local key survives restarts with user-only permissions and does not use Keychain', async t => {
  const { dir, path, secretPath } = await setup(t);
  let calls = 0;
  const legacy = { get: async () => { calls++; throw new Error('requires authorization'); } };
  const secrets = quote0Secrets(path, { legacy });
  assert.equal((await secrets.initialize()).available, false);
  await secrets.set(key);
  const restarted = quote0Secrets(path, { legacy });
  assert.equal((await restarted.initialize({ migrate: true })).available, true);
  assert.equal(await restarted.get(), key);
  assert.equal(await restarted.get(), key);
  assert.equal(calls, 0);
  assert.equal((await stat(secretPath)).mode & 0o777, 0o600);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
});

test('legacy migration is silent and forgetting prevents restoration from old Keychain', async t => {
  const { path } = await setup(t);
  let calls = 0;
  const legacy = { get: async () => { calls++; return key; } };
  const secrets = quote0Secrets(path, { legacy });
  assert.deepEqual(await secrets.initialize({ migrate: true }), { available: true, migrated: true });
  await secrets.delete();
  const restarted = quote0Secrets(path, { legacy });
  assert.deepEqual(await restarted.initialize({ migrate: true }), { available: false, migrated: false });
  assert.equal(await restarted.get(), null);
  assert.equal(calls, 1);
});

test('denied legacy access preserves settings, disables key use, and accepts one new paste', async t => {
  const { path } = await setup(t);
  const accounts = initialAccounts();
  const old = { version: 1, deviceId: 'AABBCCDDEEFF', taskKey: 'canvas_saved', rowCount: 7, accountIds: ['chatgpt', 'cursor'], keyConfigured: true, autoSync: true };
  await writeFile(path, JSON.stringify(old));
  let calls = 0, sent = 0;
  const secrets = quote0Secrets(path, { legacy: { get: async () => { calls++; throw new Error('denied'); } } });
  const args = { path, secrets, snapshot: () => ({ accounts }), fetchImpl: async () => { sent++; return Response.json({}); } };
  const app = await createQuote0(args); t.after(() => app.close());
  assert.equal(app.status().keyConfigured, false);
  assert.equal(app.status().rowCount, 7);
  assert.equal(app.status().taskKey, old.taskKey);
  assert.match(app.status().lastMessage, /重新粘贴一次/);
  await app.tick(); assert.equal(sent, 0);
  await app.configure({ ...old, apiKey: key });
  await app.send();
  assert.equal(sent, 1);
  assert.equal(calls, 1);
  assert.doesNotMatch(JSON.stringify(app.status()) + await readFile(path, 'utf8'), /synthetic_local_storage_key/);
  const restarted = await createQuote0({ ...args, secrets: quote0Secrets(path, { legacy: { get() { throw new Error('must not be called'); } } }) });
  t.after(() => restarted.close());
  assert.equal(restarted.status().keyConfigured, true);
  await restarted.send(); assert.equal(sent, 2);
});

test('corrupt or invalid local keys are bounded, never echoed and can be replaced', async t => {
  const { path, secretPath } = await setup(t);
  const secrets = quote0Secrets(path);
  await writeFile(secretPath, JSON.stringify({ version: 1, key: 'PRIVATE_INVALID_VALUE' }));
  await assert.rejects(secrets.get(), error => !error.message.includes('PRIVATE_INVALID_VALUE'));
  await secrets.set(key); assert.equal(await secrets.get(), key);
  await assert.rejects(secrets.set('invalid'), /API Key/);
  await writeFile(secretPath, 'x'.repeat(2048));
  await assert.rejects(secrets.get(), /本机密钥文件/);
});
