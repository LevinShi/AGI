import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQuotaServer } from '../src/server.mjs';
import { buildMobileSnapshot } from '../src/mobile-snapshot.mjs';
import { createTailscaleServeController, chooseHttpsPort, findPortRoute } from '../src/tailscale-serve.mjs';
import { createCapacityCache } from '../src/capacity-cache.mjs';
import { createAgentUsageReaders } from '../src/agent-usage.mjs';
import { encodeQrMatrix, qrSvg } from '../src/qr-svg.mjs';
import { quotaViews } from '../src/catalog.js';
import { availableNow, capacityByPool, projectAccount } from '../src/domain.js';

function requestHttp(port, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

function createFakeTailscale({
  running = true,
  httpsCertsEnabled = true,
  selfLogin = 'owner@example.com',
  dnsName = 'my-mac.tail123.ts.net',
  initialServe = {},
  enableError = null
} = {}) {
  const serveConfig = structuredClone(initialServe);
  const calls = [];
  const controller = createTailscaleServeController({
    binary: '/fake/tailscale',
    execFile: async (_bin, args) => {
      calls.push(args);
      if (args[0] === 'status' && args[1] === '--json') {
        return {
          stdout: JSON.stringify({
            BackendState: running ? 'Running' : 'Stopped',
            Self: { DNSName: dnsName + '.', UserID: 42 },
            CurrentTailnet: { MagicDNSEnabled: true },
            CertDomains: httpsCertsEnabled ? [dnsName] : null,
            User: { '42': { ID: 42, LoginName: selfLogin } },
            Peer: { p1: { OS: 'iOS', Online: true } }
          }),
          stderr: ''
        };
      }
      if (args[0] === 'serve' && args[1] === 'status') {
        return { stdout: JSON.stringify(serveConfig), stderr: '' };
      }
      if (args[0] === 'serve' && args.includes('off')) {
        const portArg = args.find(a => a.startsWith('--https='));
        const port = portArg.split('=')[1];
        if (serveConfig.Web) {
          for (const k of Object.keys(serveConfig.Web)) {
            if (k.endsWith(':' + port) || (port === '443' && !k.includes(':'))) delete serveConfig.Web[k];
          }
        }
        if (serveConfig.TCP) delete serveConfig.TCP[port];
        return { stdout: '', stderr: '' };
      }
      if (args[0] === 'serve' && args.includes('--bg')) {
        if (enableError) {
          const err = new Error(enableError);
          err.stderr = enableError;
          throw err;
        }
        const portArg = args.find(a => a.startsWith('--https='));
        const port = portArg.split('=')[1];
        const target = args.at(-1);
        serveConfig.TCP ??= {};
        serveConfig.TCP[port] = { HTTPS: true };
        serveConfig.Web ??= {};
        serveConfig.Web[`${dnsName}:${port}`] = { Handlers: { '/': { Proxy: target } } };
        return { stdout: '', stderr: '' };
      }
      throw new Error('Unexpected tailscale args: ' + args.join(' '));
    }
  });
  return { controller, calls, serveConfig };
}

test('mobile access defaults to disabled, enforces identity/host/origin/readonly/path guards, and never triggers collection', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quota-mobile-sec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dataPath = join(dir, 'quotas.json');

  let adapterCalls = 0;
  const fakeTs = createFakeTailscale();
  const app = await createQuotaServer({
    port: 0,
    dataPath,
    adapters: {
      codex: async a => { adapterCalls++; return a; }
    },
    mobileOptions: { tailscale: fakeTs.controller }
  });
  t.after(() => app.close());

  // 1. Default OFF
  assert.equal(app.mobile.enabled, false);
  assert.equal(app.mobile.port, null);
  const initialStatus = await app.mobile.status();
  assert.equal(initialStatus.enabled, false);
  assert.equal(initialStatus.state, 'disabled');
  assert.equal(initialStatus.url, null);
  assert.equal(initialStatus.qrSvg, null);
  assert.ok(!fakeTs.calls.some(args => args.includes('--bg')));

  // 2. Enable via mobile controller
  const enabled = await app.mobile.enable();
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.state, 'ready');
  assert.equal(enabled.url, 'https://my-mac.tail123.ts.net:8443/');
  assert.ok(enabled.qrSvg.startsWith('<svg '));
  const mPort = app.mobile.port;
  assert.ok(Number.isInteger(mPort) && mPort >= 1024);

  const goodHeaders = {
    Host: 'my-mac.tail123.ts.net:8443',
    'Tailscale-User-Login': 'owner@example.com'
  };

  // 3. Reject missing or non-owner Tailscale-User-Login
  const noLogin = await requestHttp(mPort, '/mobile/v1/snapshot', { headers: { Host: 'my-mac.tail123.ts.net:8443' } });
  assert.equal(noLogin.status, 403);
  const wrongLogin = await requestHttp(mPort, '/mobile/v1/snapshot', {
    headers: { Host: 'my-mac.tail123.ts.net:8443', 'Tailscale-User-Login': 'other-member@example.com' }
  });
  assert.equal(wrongLogin.status, 403);
  assert.match(wrongLogin.headers['cache-control'], /no-store/);

  // 4. Reject bad Host, bad Origin, cross-site Sec-Fetch-Site
  const badHost = await requestHttp(mPort, '/mobile/v1/snapshot', {
    headers: { Host: 'evil.example.com', 'Tailscale-User-Login': 'owner@example.com' }
  });
  assert.equal(badHost.status, 403);
  const badOrigin = await requestHttp(mPort, '/mobile/v1/snapshot', {
    headers: { ...goodHeaders, Origin: 'https://evil.example.com' }
  });
  assert.equal(badOrigin.status, 403);
  const crossSite = await requestHttp(mPort, '/mobile/v1/snapshot', {
    headers: { ...goodHeaders, 'Sec-Fetch-Site': 'cross-site' }
  });
  assert.equal(crossSite.status, 403);
  const crossSiteSnapNav = await requestHttp(mPort, '/mobile/v1/snapshot', {
    headers: { ...goodHeaders, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
  });
  assert.equal(crossSiteSnapNav.status, 403);
  const crossSiteRootFetch = await requestHttp(mPort, '/', {
    headers: { ...goodHeaders, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }
  });
  assert.equal(crossSiteRootFetch.status, 403);
  // Opening the PWA link from a QR scanner or another app sends cross-site top-level navigation to '/'
  const crossSiteRootNav = await requestHttp(mPort, '/', {
    headers: { ...goodHeaders, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
  });
  assert.equal(crossSiteRootNav.status, 200);

  // 5. Reject write methods and path traversal / desktop API routes
  const postAttempt = await requestHttp(mPort, '/mobile/v1/snapshot', { method: 'POST', headers: goodHeaders });
  assert.equal(postAttempt.status, 405);
  const deleteAttempt = await requestHttp(mPort, '/api/remove', { method: 'DELETE', headers: goodHeaders });
  assert.equal(deleteAttempt.status, 405);
  const traversal1 = await requestHttp(mPort, '/../package.json', { headers: goodHeaders });
  assert.equal(traversal1.status, 400);
  const traversal2 = await requestHttp(mPort, '/%2e%2e/package.json', { headers: goodHeaders });
  assert.equal(traversal2.status, 400);
  const desktopApi = await requestHttp(mPort, '/api/snapshot', { headers: goodHeaders });
  assert.equal(desktopApi.status, 404);
  const rootSrc = await requestHttp(mPort, '/src/server.mjs', { headers: goodHeaders });
  assert.equal(rootSrc.status, 404);

  // 6. Valid owner requests succeed, static assets load without desktop token, consecutive syncs trigger 0 collections
  const htmlRes = await requestHttp(mPort, '/', { headers: goodHeaders });
  assert.equal(htmlRes.status, 200);
  assert.ok(htmlRes.body.includes('Quota Desk'));
  assert.ok(!htmlRes.body.includes('quota-token'));

  const swRes = await requestHttp(mPort, '/sw.js', { headers: goodHeaders });
  assert.equal(swRes.status, 200);
  assert.equal(swRes.headers['service-worker-allowed'], '/');

  const manifestRes = await requestHttp(mPort, '/manifest.webmanifest', { headers: goodHeaders });
  assert.equal(manifestRes.status, 200);
  assert.match(manifestRes.headers['content-type'], /application\/manifest\+json/);

  const beforeCalls = adapterCalls;
  for (let i = 0; i < 5; i++) {
    const snapRes = await requestHttp(mPort, '/mobile/v1/snapshot', {
      headers: {
        Host: `127.0.0.1:${mPort}`,
        'X-Forwarded-Host': 'my-mac.tail123.ts.net:8443',
        Origin: 'https://my-mac.tail123.ts.net:8443',
        'Tailscale-User-Login': 'OWNER@EXAMPLE.COM'
      }
    });
    assert.equal(snapRes.status, 200);
    assert.match(snapRes.headers['cache-control'], /no-store/);
    const snap = JSON.parse(snapRes.body);
    assert.equal(snap.schemaVersion, 1);
    assert.equal(snap.meta.readOnly, true);
  }
  assert.equal(adapterCalls, beforeCalls);
});

test('capacityCache.peek() and readUsage.peek() trigger zero recalculations or external readers', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quota-mobile-peek-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  let calcCalls = 0;
  const cache = await createCapacityCache({
    path: join(dir, 'cap.json'),
    snapshot: () => ({
      accounts: [{
        id: 'chatgpt', providerId: 'chatgpt', visible: true, source: 'codex', plan: 'Plus',
        pools: [{ id: 'week', bucket: 'week', remainingPercent: 60 }],
        connection: { type: 'codex', status: 'ready' }
      }],
      history: []
    }),
    calculate: async () => { calcCalls++; return { id: 'chatgpt', items: [] }; }
  });
  t.after(() => cache.close());

  const peeked = cache.peek();
  assert.equal(peeked.accounts.length, 1);
  assert.equal(calcCalls, 0);

  let codexCalls = 0;
  const readUsage = createAgentUsageReaders(async () => { codexCalls++; return { days: [], issues: [] }; });
  await readUsage.ready;
  const usagePeek = readUsage.peek();
  assert.equal(usagePeek.entries.length, 0);
  assert.equal(codexCalls, 0);
});

test('mobile snapshot allowlist strips secrets, emails, aliases, hidden subscriptions, raw errors and preserves domain semantics', () => {
  const now = Date.parse('2026-12-14T16:30:00.000Z'); // Singapore 2026-12-15 00:30 (cross-day UTC+8!)
  const quotaSnapshot = {
    sortMode: 'priority',
    capacityRank: 'capacity-equivalent-desc',
    accounts: [
      {
        id: 'antigravity',
        providerId: 'antigravity',
        alias: 'secret.person@example.com',
        plan: 'Google AI Pro',
        visible: true,
        source: 'antigravity',
        observedAt: '2026-12-14T09:37:21.000Z',
        capacitySubject: 'a'.repeat(64),
        coverage: { h5: 'not_applicable', week: 'unknown', month: 'not_applicable' },
        pools: [
          { id: 'gemini-h5', label: 'Gemini 模型', bucket: 'h5', remainingPercent: 100, resetsAt: '2026-12-14T21:00:00.000Z', boundaryKind: 'reset' },
          { id: 'gemini-week', label: 'Gemini 模型', bucket: 'week', remainingPercent: 35, resetsAt: '2026-12-18T09:00:00.000Z', boundaryKind: 'reset' },
          { id: 'claude-gpt-week', label: 'Claude 与 GPT', bucket: 'week', remainingPercent: 0, resetsAt: '2026-12-19T09:00:00.000Z', boundaryKind: 'reset' }
        ],
        connection: { type: 'antigravity', status: 'ready', message: 'internal /Users/example/secret.db ok' }
      },
      {
        id: 'cursor',
        providerId: 'cursor',
        alias: 'work-secret-alias',
        plan: 'Pro',
        visible: true,
        source: 'cursor',
        observedAt: '2026-12-14T09:00:00.000Z',
        purchaseId: 'p-cursor',
        purchase: { amount: 192, currency: 'USD', months: 12, name: 'Cursor Pro 年付' },
        coverage: { h5: 'not_applicable', week: 'not_applicable', month: 'unknown' },
        pools: [
          { id: 'autoPercentUsed', label: 'Cursor Models', bucket: 'month', remainingPercent: 88, resetsAt: '2027-01-13T01:40:00.000Z', boundaryKind: 'reset' },
          { id: 'apiPercentUsed', label: 'Other Models', bucket: 'month', remainingPercent: 73, resetsAt: '2027-01-13T01:40:00.000Z', boundaryKind: 'reset' }
        ],
        connection: { type: 'cursor', status: 'ready', message: 'Cookie token=xyz123' }
      },
      {
        id: 'gemini',
        providerId: 'gemini',
        alias: 'jio-personal@example.com',
        plan: 'Jio Pro',
        visible: true,
        source: 'gemini',
        observedAt: '2026-12-14T08:00:00.000Z',
        coverage: { h5: 'unknown', week: 'unknown', month: 'not_applicable' },
        pools: [{ id: 'week', label: '周额度', bucket: 'week', remainingPercent: 97, boundaryKind: 'reset' }],
        connection: { type: 'gemini', status: 'ready', message: '' }
      },
      {
        id: 'geminipro',
        providerId: 'geminipro',
        alias: 'paid-personal@example.com',
        plan: 'Google AI Pro',
        visible: true,
        source: 'geminipro',
        observedAt: '2026-12-14T08:05:00.000Z',
        coverage: { h5: 'unknown', week: 'unknown', month: 'not_applicable' },
        pools: [{ id: 'week', label: '周额度', bucket: 'week', remainingPercent: 100, boundaryKind: 'reset' }],
        connection: { type: 'geminipro', status: 'error', message: 'Chromium profile /Users/example/Library/Tabbit failed req_12345' }
      },
      {
        id: 'kimi',
        providerId: 'kimi',
        alias: 'hidden-secret-kimi',
        plan: '会员',
        visible: false,
        source: 'kimi',
        observedAt: '2026-12-14T07:00:00.000Z',
        pools: [{ id: 'month-total', label: '月度总量', bucket: 'month', remainingPercent: 50 }],
        connection: { type: 'kimi', status: 'ready', message: '' }
      }
    ]
  };

  const capacityReport = {
    generatedAt: '2026-12-14T09:40:00.000Z',
    accounts: [
      {
        id: 'cursor',
        updatedAt: '2026-12-14T09:40:00.000Z',
        items: [
          {
            pool: 'apiPercentUsed',
            bucket: 'month',
            capacity: 8_326_266,
            weeklyEquivalent: 1_942_795,
            tier: 'B',
            basis: '跨应用模拟',
            capacityBasis: 'cursor-closed-month',
            referenceModel: 'Opus 5.5 Medium',
            range: [6_661_012, 9_991_520],
            evidence: 'raw file /Users/example/secret-bill.csv req_999'
          }
        ]
      },
      {
        id: 'kimi',
        updatedAt: '2026-12-14T09:40:00.000Z',
        items: [{ pool: 'month-total', bucket: 'month', capacity: 9999999 }]
      }
    ]
  };

  const usagePeek = {
    entries: [
      {
        key: '["Codex","2026-12-09","2026-12-15"]',
        time: now - 60_000,
        first: '2026-12-09',
        today: '2026-12-15',
        data: {
          agent: 'Codex',
          observedAt: new Date(now - 60_000).toISOString(),
          usageAvailable: true,
          rows: [
            { date: '2026-12-15', model: 'gpt-6-astra', tokens: 120000, requests: 3, timedTokens: 1000, timedMs: 20000 }
          ]
        }
      }
    ],
    observed: {}
  };

  const snap = buildMobileSnapshot({ quotaSnapshot, capacityReport, usagePeek, appVersion: '0.21.2', now });
  const serialized = JSON.stringify(snap);

  // Privacy assertions
  assert.ok(!serialized.includes('secret.person@example.com'));
  assert.ok(!serialized.includes('work-secret-alias'));
  assert.ok(!serialized.includes('hidden-secret-kimi'));
  assert.ok(!serialized.includes('/Users/example'));
  assert.ok(!serialized.includes('Cookie token=xyz123'));
  assert.ok(!serialized.includes('req_12345'));
  assert.ok(!serialized.includes('req_999'));
  assert.ok(!serialized.includes('a'.repeat(64)));
  assert.ok(!serialized.includes('"purchase"'));
  assert.ok(!serialized.includes('192'));

  // Hidden subscription excluded from both accounts and capacities
  assert.ok(!snap.accounts.some(a => a.id === 'kimi'));
  assert.ok(!snap.capacities.accounts.some(a => a.id === 'kimi'));

  // Singapore cross-day date (2026-12-14T16:30Z -> 2026-12-15 in UTC+8)
  assert.equal(snap.usage.today, '2026-12-15');
  assert.equal(snap.usage.ranges['7'].to, '2026-12-15');
  assert.equal(snap.usage.ranges['7'].complete, false);
  assert.ok(snap.usage.ranges['7'].uncachedAgents.includes('Cursor'));

  // Domain projection parity: Antigravity Gemini & Claude/GPT separated; Claude/GPT week=0 + h5=not_applicable -> availableNow=0 (limited)
  const poolRows = snap.accounts.flatMap(quotaViews).map(a => projectAccount(a, now));
  const agGemini = poolRows.find(r => r.id === 'antigravity' && r.displayKey === 'gemini');
  const agClaude = poolRows.find(r => r.id === 'antigravity' && r.displayKey === 'claude');
  assert.ok(agGemini && agClaude);
  assert.equal(availableNow(agGemini), 35);
  assert.equal(availableNow(agClaude), 0);
  assert.equal(agClaude.cells.h5.state, 'not_applicable');

  // Two Gemini accounts isolated
  const jio = poolRows.find(r => r.id === 'gemini');
  const pro = poolRows.find(r => r.id === 'geminipro');
  assert.equal(jio.productName, 'Gemini Jio');
  assert.equal(pro.productName, 'Gemini Pro');
  assert.equal(availableNow(jio), 97);
  assert.equal(availableNow(pro), 100);
  assert.equal(pro.health, 'error');

  // Cursor Other Models preserves derived weekly equivalent without adding extra allowance
  const estMap = new Map(snap.capacities.accounts.map(a => [a.id, a.items]));
  const capViews = capacityByPool(poolRows, estMap, 'capacity-equivalent-desc');
  const cursorOther = capViews.find(v => v.row.id === 'cursor' && v.row.displayKey === 'other');
  assert.equal(cursorOther.windows.month.capacity, 8_326_266);
  assert.equal(cursorOther.windows.week.capacity, 1_942_795);
  assert.equal(cursorOther.windows.week.derived, true);
  assert.equal(cursorOther.equivalent, 8_326_266); // month value used directly, not double-counted with week!
});

test('Tailscale Serve controller preserves existing routes, detects HTTPS setup requirement, and never resets other services', async () => {
  const existingServe = {
    TCP: { '8443': { HTTPS: true } },
    Web: { 'my-mac.tail123.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } }
  };
  const fakeTs = createFakeTailscale({ initialServe: existingServe });

  assert.equal(chooseHttpsPort(existingServe, 8443, 4328), 8444);

  const enabled = await fakeTs.controller.enable({ httpsPort: 8443, localPort: 4328 });
  assert.equal(enabled.ok, true);
  assert.equal(enabled.httpsPort, 8444);
  assert.equal(enabled.url, 'https://my-mac.tail123.ts.net:8444/');

  // Original :8443 service untouched!
  const originalRoute = findPortRoute(fakeTs.serveConfig, 8443);
  assert.equal(originalRoute.occupied, true);
  assert.equal(originalRoute.proxyTarget, 'http://127.0.0.1:9999');

  // Disable removes ONLY :8444 and NEVER calls reset!
  const disabled = await fakeTs.controller.disable({ httpsPort: 8444, localPort: 4328 });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.removed, true);
  assert.ok(!fakeTs.calls.some(args => args.includes('reset')));
  assert.equal(findPortRoute(fakeTs.serveConfig, 8444).occupied, false);
  assert.equal(findPortRoute(fakeTs.serveConfig, 8443).proxyTarget, 'http://127.0.0.1:9999');

  // Trying to disable a port owned by another service refuses to touch it
  const untouched = await fakeTs.controller.disable({ httpsPort: 8443, localPort: 4328 });
  assert.equal(untouched.ok, true);
  assert.equal(untouched.untouchedOtherService, true);
  assert.equal(findPortRoute(fakeTs.serveConfig, 8443).proxyTarget, 'http://127.0.0.1:9999');

  // Needs HTTPS setup returns official actionUrl without downgrading
  const needsHttps = createFakeTailscale({
    httpsCertsEnabled: false,
    enableError: 'Serve is not enabled on your tailnet. Visit https://login.tailscale.com/f/serve?node=abc123 to enable.'
  });
  const failRes = await needsHttps.controller.enable({ httpsPort: 8443, localPort: 4328 });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.code, 'NEEDS_HTTPS_SETUP');
  assert.equal(failRes.actionUrl, 'https://login.tailscale.com/f/serve?node=abc123');
});

test('mobile fixed port persists across restart, detects port conflict without taking over, and disables cleanly', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quota-mobile-restart-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dataPath = join(dir, 'quotas.json');

  const fakeTs = createFakeTailscale();
  const app1 = await createQuotaServer({ port: 0, dataPath, adapters: {}, mobileOptions: { tailscale: fakeTs.controller } });
  const s1 = await app1.mobile.enable();
  const fixedPort = s1.localPort;
  assert.ok(fixedPort >= 1024);
  await app1.close();

  // Restart restores the exact fixed port automatically
  const app2 = await createQuotaServer({ port: 0, dataPath, adapters: {}, mobileOptions: { tailscale: fakeTs.controller } });
  assert.equal(app2.mobile.enabled, true);
  assert.equal(app2.mobile.port, fixedPort);
  await app2.close();

  // Occupy fixedPort with another server -> Quota Desk detects conflict without taking over
  const blocker = http.createServer((_req, res) => { res.end('other-service'); });
  await new Promise(ok => blocker.listen(fixedPort, '127.0.0.1', ok));
  t.after(() => new Promise(ok => blocker.close(ok)));

  const app3 = await createQuotaServer({ port: 0, dataPath, adapters: {}, mobileOptions: { tailscale: fakeTs.controller } });
  t.after(() => app3.close());
  const conflictStatus = await app3.mobile.status();
  assert.equal(conflictStatus.state, 'port_conflict');
  assert.equal(app3.mobile.port, null);

  // Other service still serves intact
  const otherRes = await requestHttp(fixedPort, '/');
  assert.equal(otherRes.body, 'other-service');

  // Disable removes route cleanly
  const disabled = await app3.mobile.disable();
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.state, 'disabled');
});

test('local QR generator produces valid matrix and clean SVG without external dependencies', () => {
  const url = 'https://my-mac.tail123.ts.net:8443/';
  const matrix = encodeQrMatrix(url);
  assert.ok(matrix.version >= 3 && matrix.version <= 10);
  assert.equal(matrix.size, 17 + 4 * matrix.version);
  // Finder pattern corners must be dark
  assert.equal(matrix.modules[0][0], 1);
  assert.equal(matrix.modules[0][matrix.size - 1], 1);
  assert.equal(matrix.modules[matrix.size - 1][0], 1);
  const svg = qrSvg(url);
  assert.ok(svg.startsWith('<svg '));
  assert.ok(!svg.includes('https://') && !svg.includes('<image') && !svg.includes('href='));
});

test('desktop /api/mobile endpoints require desktop token and drive enable/disable lifecycle', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quota-mobile-api-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fakeTs = createFakeTailscale();
  const app = await createQuotaServer({
    port: 0,
    dataPath: join(dir, 'quotas.json'),
    adapters: {},
    mobileOptions: { tailscale: fakeTs.controller }
  });
  t.after(() => app.close());

  const host = `127.0.0.1:${app.port}`;
  const html = (await requestHttp(app.port, '/', { headers: { Host: host } })).body;
  const token = html.match(/name="quota-token" content="([a-f0-9]{64})"/)?.[1];
  assert.ok(token);

  // Reject missing token
  const unauth = await requestHttp(app.port, '/api/mobile/status', { headers: { Host: host } });
  assert.equal(unauth.status, 401);

  // Authenticated status -> disabled
  const st0 = JSON.parse((await requestHttp(app.port, '/api/mobile/status', {
    headers: { Host: host, 'X-Quota-Token': token }
  })).body);
  assert.equal(st0.enabled, false);

  // Enable via desktop POST
  const enableRes = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: app.port, path: '/api/mobile/enable', method: 'POST',
      headers: { Host: host, 'X-Quota-Token': token, 'Content-Type': 'application/json' }
    }, res => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(c).toString()) }));
    });
    req.on('error', reject);
    req.end('{}');
  });
  assert.equal(enableRes.status, 200);
  assert.equal(enableRes.body.enabled, true);
  assert.equal(enableRes.body.state, 'ready');
  assert.ok(enableRes.body.qrSvg.includes('<svg '));

  // Disable via desktop POST
  const disableRes = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: app.port, path: '/api/mobile/disable', method: 'POST',
      headers: { Host: host, 'X-Quota-Token': token, 'Content-Type': 'application/json' }
    }, res => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(c).toString()) }));
    });
    req.on('error', reject);
    req.end('{}');
  });
  assert.equal(disableRes.status, 200);
  assert.equal(disableRes.body.enabled, false);
  assert.equal(disableRes.body.routeRemoved, true);
});
