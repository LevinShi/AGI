import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePrivateJson } from './capacity-cache.mjs';
import { qrSvg } from './qr-svg.mjs';
import { createTailscaleServeController, findPortRoute, isOurProxyTarget } from './tailscale-serve.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_LOCAL_PORT = 4328;
const DEFAULT_HTTPS_PORT = 8443;

export const MOBILE_ASSETS = {
  '/': ['public/mobile.html', 'text/html; charset=utf-8', 'no-cache'],
  '/index.html': ['public/mobile.html', 'text/html; charset=utf-8', 'no-cache'],
  '/mobile.css': ['public/mobile.css', 'text/css; charset=utf-8', 'public, max-age=300'],
  '/mobile.js': ['public/mobile.js', 'text/javascript; charset=utf-8', 'public, max-age=300'],
  '/sw.js': ['public/mobile-sw.js', 'text/javascript; charset=utf-8', 'no-cache'],
  '/manifest.webmanifest': ['public/mobile.webmanifest', 'application/manifest+json; charset=utf-8', 'public, max-age=300'],
  '/domain.js': ['src/domain.js', 'text/javascript; charset=utf-8', 'public, max-age=300'],
  '/catalog.js': ['src/catalog.js', 'text/javascript; charset=utf-8', 'public, max-age=300'],
  '/usage-grouping.js': ['public/usage-grouping.js', 'text/javascript; charset=utf-8', 'public, max-age=300'],
  '/icon-terracotta.svg': ['public/mobile-icon.svg', 'image/svg+xml', 'public, max-age=86400'],
  '/icon-180.png': ['public/mobile-icon-180.png', 'image/png', 'public, max-age=86400'],
  '/icon-192.png': ['public/mobile-icon-192.png', 'image/png', 'public, max-age=86400'],
  '/icon-512.png': ['public/mobile-icon-512.png', 'image/png', 'public, max-age=86400']
};

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
};

function hasUnsafePathSequence(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/')) return true;
  const pathPart = rawUrl.split('?')[0].split('#')[0];
  if (pathPart.includes('\0') || pathPart.includes('\\') || pathPart.includes('..')) return true;
  if (/%2e|%2f|%5c|%00/i.test(pathPart)) return true;
  return false;
}

async function probeFreePort(preferredPort = DEFAULT_LOCAL_PORT) {
  for (const candidate of [preferredPort, 0]) {
    if (!Number.isInteger(candidate) || (candidate !== 0 && (candidate < 1024 || candidate > 65535))) continue;
    try {
      const port = await new Promise((ok, fail) => {
        const probe = http.createServer();
        probe.once('error', fail);
        probe.listen(candidate, '127.0.0.1', () => {
          const bound = probe.address().port;
          probe.close(() => ok(bound));
        });
      });
      return port;
    } catch {
      continue;
    }
  }
  throw new Error('无法分配本地空闲端口');
}

export async function createMobileAccess({
  configPath,
  getSnapshot,
  tailscale = createTailscaleServeController(),
  allowLoopbackHost = false,
  now = Date.now
}) {
  let config = {
    version: 1,
    enabled: false,
    localPort: null,
    httpsPort: DEFAULT_HTTPS_PORT,
    allowedLogin: null,
    allowedHost: null,
    url: null
  };

  try {
    const saved = JSON.parse(await readFile(configPath, 'utf8'));
    if (saved?.version === 1) {
      config = {
        version: 1,
        enabled: saved.enabled === true,
        localPort: Number.isInteger(saved.localPort) && saved.localPort >= 1024 && saved.localPort <= 65535 ? saved.localPort : null,
        httpsPort: Number.isInteger(saved.httpsPort) && (saved.httpsPort === 443 || (saved.httpsPort >= 1024 && saved.httpsPort <= 65535)) ? saved.httpsPort : DEFAULT_HTTPS_PORT,
        allowedLogin: typeof saved.allowedLogin === 'string' && saved.allowedLogin.trim() ? saved.allowedLogin.trim().toLowerCase() : null,
        allowedHost: typeof saved.allowedHost === 'string' && saved.allowedHost.trim() ? saved.allowedHost.trim().toLowerCase() : null,
        url: typeof saved.url === 'string' && saved.url.startsWith('https://') ? saved.url : null
      };
    }
  } catch { /* Default disabled on first start. */ }

  let server = null;
  let actualPort = null;
  let lastError = null;
  let state = 'disabled';
  let lastServedAt = null;
  let writeQueue = Promise.resolve();

  function saveConfig() {
    const text = JSON.stringify(config, null, 2) + '\n';
    writeQueue = writeQueue.catch(() => {}).then(() => writePrivateJson(configPath, text));
    return writeQueue;
  }

  function validateRequest(req, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return { status: 405, code: 'method_not_allowed', message: '手机访问仅支持只读请求' };
    }
    if (hasUnsafePathSequence(req.url)) {
      return { status: 400, code: 'invalid_path', message: '无效请求路径' };
    }
    const isTopLevelDocNav = (pathname === '/' || pathname === '/index.html')
      && req.headers['sec-fetch-mode'] === 'navigate'
      && req.headers['sec-fetch-dest'] === 'document';
    if (req.headers['sec-fetch-site'] === 'cross-site' && !isTopLevelDocNav) {
      return { status: 403, code: 'cross_site_forbidden', message: '拒绝跨站读取' };
    }

    const expectedHost = (config.allowedHost || '').trim().toLowerCase();
    const reqHost = (req.headers.host || '').trim().toLowerCase();
    const fwdHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim().toLowerCase();
    const loopbackHost = `127.0.0.1:${actualPort}`;

    const hostAllowed = (expectedHost && reqHost === expectedHost)
      || (expectedHost && reqHost === loopbackHost && fwdHost === expectedHost)
      || (allowLoopbackHost && reqHost === loopbackHost);

    if (!hostAllowed) {
      return { status: 403, code: 'forbidden_host', message: 'Host 不被允许' };
    }

    if (req.headers.origin) {
      const origin = String(req.headers.origin).trim().toLowerCase();
      const allowedOrigins = new Set();
      if (expectedHost) allowedOrigins.add(`https://${expectedHost}`);
      if (allowLoopbackHost) allowedOrigins.add(`http://${loopbackHost}`);
      if (!allowedOrigins.has(origin)) {
        return { status: 403, code: 'forbidden_origin', message: 'Origin 不被允许' };
      }
    }

    const expectedLogin = (config.allowedLogin || '').trim().toLowerCase();
    const providedLogin = String(req.headers['tailscale-user-login'] || '').trim().toLowerCase();
    if (!expectedLogin || !providedLogin || providedLogin !== expectedLogin) {
      return { status: 403, code: 'access_denied', message: '访问被拒绝：仅允许指定的本人 Tailscale 身份' };
    }

    return null;
  }

  async function startLocalListener(port) {
    if (server) return actualPort;
    const candidate = http.createServer(async (req, res) => {
      const sendJson = (status, payload, extraHeaders = {}) => {
        res.writeHead(status, {
          ...BASE_SECURITY_HEADERS,
          'Cache-Control': 'no-store, private',
          'Pragma': 'no-cache',
          'Vary': 'Tailscale-User-Login',
          'Content-Type': 'application/json; charset=utf-8',
          ...extraHeaders
        });
        if (req.method === 'HEAD') res.end();
        else res.end(JSON.stringify(payload));
      };

      let pathname = '';
      if (!hasUnsafePathSequence(req.url)) {
        try { pathname = new URL(req.url, 'http://127.0.0.1').pathname; } catch { pathname = ''; }
      }
      const violation = validateRequest(req, pathname);
      if (violation) {
        sendJson(violation.status, { error: violation.code, message: violation.message });
        return;
      }

      if (pathname === '/mobile/v1/snapshot') {
        try {
          const snapshot = await getSnapshot();
          lastServedAt = new Date(now()).toISOString();
          sendJson(200, snapshot);
        } catch {
          sendJson(500, { error: 'snapshot_unavailable', message: '快照暂时不可用，请稍后重试' });
        }
        return;
      }

      if (!Object.hasOwn(MOBILE_ASSETS, pathname)) {
        sendJson(404, { error: 'not_found', message: '页面不存在' });
        return;
      }

      const [relFile, contentType, cacheControl] = MOBILE_ASSETS[pathname];
      try {
        const content = await readFile(resolve(root, relFile));
        const extra = pathname === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {};
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Type': contentType,
          'Cache-Control': cacheControl,
          'Vary': 'Tailscale-User-Login',
          ...extra
        });
        if (req.method === 'HEAD') res.end();
        else res.end(content);
      } catch {
        sendJson(500, { error: 'asset_unavailable', message: '静态资源暂未就绪' });
      }
    });
    candidate.requestTimeout = 20_000;
    candidate.headersTimeout = 10_000;

    try {
      await new Promise((ok, fail) => {
        candidate.once('error', fail);
        candidate.listen(port, '127.0.0.1', ok);
      });
    } catch (error) {
      if (error.code === 'EADDRINUSE') {
        const conflict = new Error(`固定端口 127.0.0.1:${port} 已被其他进程占用，未接管该服务。可切换新的空闲端口后重试。`);
        conflict.code = 'PORT_CONFLICT';
        throw conflict;
      }
      throw error;
    }

    server = candidate;
    actualPort = candidate.address().port;
    state = 'running';
    lastError = null;
    return actualPort;
  }

  async function stopLocalListener() {
    if (!server) {
      actualPort = null;
      return;
    }
    const closing = server;
    server = null;
    actualPort = null;
    closing.closeAllConnections();
    await new Promise(resolveClose => closing.close(resolveClose));
  }

  // Restore local read-only listener automatically if previously enabled.
  if (config.enabled && config.localPort) {
    try {
      await startLocalListener(config.localPort);
    } catch (error) {
      state = error.code === 'PORT_CONFLICT' ? 'port_conflict' : 'error';
      lastError = error.message;
    }
  }

  async function status() {
    const ts = await tailscale.inspect();
    const route = config.httpsPort ? findPortRoute(ts.serveConfig, config.httpsPort) : { occupied: false };
    const routeActive = route.occupied && isOurProxyTarget(route.proxyTarget, config.localPort);
    const activeUrl = config.enabled && state === 'running' && routeActive && config.url ? config.url : null;
    let effectiveState = state;
    if (!config.enabled) effectiveState = 'disabled';
    else if (state === 'port_conflict') effectiveState = 'port_conflict';
    else if (!ts.installed || !ts.running) effectiveState = 'tailscale_offline';
    else if (!routeActive) effectiveState = 'route_missing';
    else effectiveState = 'ready';

    return {
      enabled: config.enabled,
      state: effectiveState,
      localPort: config.localPort,
      httpsPort: config.httpsPort,
      allowedLogin: config.allowedLogin || ts.selfLogin || null,
      allowedHost: config.allowedHost,
      url: activeUrl,
      qrSvg: activeUrl ? qrSvg(activeUrl, { label: 'Quota Desk 手机访问二维码' }) : null,
      lastServedAt,
      error: lastError,
      tailscale: {
        installed: ts.installed,
        running: ts.running,
        backendState: ts.backendState,
        dnsName: ts.dnsName,
        selfLogin: ts.selfLogin,
        magicDnsEnabled: ts.magicDnsEnabled,
        httpsCertsEnabled: ts.httpsCertsEnabled,
        mobilePeers: ts.mobilePeers,
        message: ts.message
      },
      offlineWarning: '关闭分享只会停止本机只读服务并移除私网入口，无法远程擦除离线手机中已缓存的旧快照。'
    };
  }

  async function enable({ httpsPort, localPort, skipTailscale = false, testAllowedLogin, testAllowedHost } = {}) {
    lastError = null;
    let targetLocalPort = config.localPort;
    if (Number.isInteger(localPort) && localPort >= 1024 && localPort <= 65535) {
      targetLocalPort = localPort;
    }
    if (!targetLocalPort) {
      targetLocalPort = await probeFreePort(DEFAULT_LOCAL_PORT);
    }

    if (skipTailscale) {
      // Isolated local mode used only by automated tests without mutating Tailscale.
      if (!testAllowedLogin || !testAllowedHost) throw new Error('测试模式需显式提供身份与 Host');
      config.allowedLogin = testAllowedLogin.trim().toLowerCase();
      config.allowedHost = testAllowedHost.trim().toLowerCase();
      config.localPort = targetLocalPort;
      config.httpsPort = httpsPort || config.httpsPort || DEFAULT_HTTPS_PORT;
      config.url = `https://${config.allowedHost}/`;
      await startLocalListener(targetLocalPort);
      config.enabled = true;
      await saveConfig();
      return status();
    }

    // Check Tailscale status before starting or changing anything.
    const tsCheck = await tailscale.inspect();
    if (!tsCheck.installed || !tsCheck.running || !tsCheck.magicDnsEnabled || !tsCheck.dnsName || !tsCheck.selfLogin) {
      lastError = tsCheck.message;
      const err = new Error(tsCheck.message || 'Tailscale 私网不可用');
      err.statusInfo = await status();
      throw err;
    }

    try {
      await startLocalListener(targetLocalPort);
    } catch (error) {
      state = error.code === 'PORT_CONFLICT' ? 'port_conflict' : 'error';
      lastError = error.message;
      throw error;
    }

    const result = await tailscale.enable({
      httpsPort: httpsPort || config.httpsPort || DEFAULT_HTTPS_PORT,
      localPort: actualPort
    });

    if (!result.ok) {
      await stopLocalListener();
      state = 'disabled';
      lastError = result.message;
      const err = new Error(result.message);
      err.code = result.code;
      err.actionUrl = result.actionUrl || null;
      throw err;
    }

    config.enabled = true;
    config.localPort = actualPort;
    config.httpsPort = result.httpsPort;
    config.allowedLogin = result.allowedLogin;
    config.allowedHost = result.host;
    config.url = result.url;
    state = 'running';
    lastError = null;
    await saveConfig();
    return status();
  }

  async function disable({ skipTailscale = false } = {}) {
    const previousHttpsPort = config.httpsPort;
    const previousLocalPort = config.localPort;
    // Always stop the local HTTP listener first, then remove only our Tailscale Serve route.
    await stopLocalListener();
    config.enabled = false;
    state = 'disabled';
    lastError = null;
    await saveConfig();

    let routeResult = { ok: true };
    if (!skipTailscale && previousHttpsPort && previousLocalPort) {
      routeResult = await tailscale.disable({ httpsPort: previousHttpsPort, localPort: previousLocalPort });
      if (!routeResult.ok) lastError = routeResult.message;
    }

    const current = await status();
    return {
      ...current,
      routeRemoved: routeResult.removed === true,
      notice: routeResult.ok
        ? '已停止手机访问并移除本项目私网路由。注意：离线手机中已缓存的历史快照无法远程擦除。'
        : routeResult.message
    };
  }

  async function resetLocalPort() {
    if (config.enabled) throw new Error('请先关闭手机访问，再更换本地端口。');
    const nextPort = await probeFreePort(0);
    config.localPort = nextPort;
    lastError = null;
    await saveConfig();
    return status();
  }

  async function close() {
    // Normal app exit closes the local listener without wiping enabled preference or Tailscale Serve config,
    // so reopening Quota Desk restores mobile access automatically.
    await stopLocalListener();
    await writeQueue.catch(() => {});
  }

  return {
    status,
    enable,
    disable,
    resetLocalPort,
    close,
    get port() { return actualPort; },
    get enabled() { return config.enabled; }
  };
}
