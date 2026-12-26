import { execFile as execFileCb } from 'node:child_process';
import { access } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFileCb);
const CANDIDATE_BINS = [
  '/usr/local/bin/tailscale',
  '/opt/homebrew/bin/tailscale',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  'tailscale'
];
const FALLBACK_HTTPS_PORTS = [8443, 8444, 8445, 8473, 8474, 8475, 10000];

export function isOurProxyTarget(proxyTarget, localPort) {
  if (typeof proxyTarget !== 'string' || !Number.isInteger(localPort)) return false;
  const normalized = proxyTarget.trim().replace(/\/+$/, '').toLowerCase();
  return normalized === `http://127.0.0.1:${localPort}` || normalized === `http://localhost:${localPort}`;
}

export function findPortRoute(serveConfig, httpsPort) {
  const portStr = String(httpsPort);
  const web = serveConfig?.Web || {};
  for (const [hostKey, entry] of Object.entries(web)) {
    const hasPort = hostKey.includes(':');
    const keyPort = hasPort ? hostKey.slice(hostKey.lastIndexOf(':') + 1) : '443';
    if (keyPort !== portStr) continue;
    const handlers = entry?.Handlers || {};
    const rootHandler = handlers['/'] || Object.values(handlers)[0] || null;
    return {
      occupied: true,
      hostKey,
      handlerCount: Object.keys(handlers).length,
      proxyTarget: typeof rootHandler?.Proxy === 'string' ? rootHandler.Proxy : null
    };
  }
  if (serveConfig?.TCP && Object.hasOwn(serveConfig.TCP, portStr)) {
    return { occupied: true, hostKey: `tcp:${portStr}`, handlerCount: 1, proxyTarget: null };
  }
  return { occupied: false, hostKey: null, handlerCount: 0, proxyTarget: null };
}

export function chooseHttpsPort(serveConfig, preferredPort, localPort) {
  const candidates = [];
  if (Number.isInteger(preferredPort) && (preferredPort === 443 || (preferredPort >= 1024 && preferredPort <= 65535))) {
    candidates.push(preferredPort);
  }
  for (const p of FALLBACK_HTTPS_PORTS) {
    if (!candidates.includes(p)) candidates.push(p);
  }
  for (const port of candidates) {
    const route = findPortRoute(serveConfig, port);
    if (!route.occupied || (route.handlerCount === 1 && isOurProxyTarget(route.proxyTarget, localPort))) {
      return port;
    }
  }
  return null;
}

function extractTailscaleAdminUrl(text) {
  const match = String(text || '').match(/https:\/\/login\.tailscale\.com\/[^\s"'<>)]+/i);
  return match ? match[0] : null;
}

export function createTailscaleServeController({ execFile = execFileAsync, binary } = {}) {
  let resolvedBin = binary || null;

  async function findBinary() {
    if (resolvedBin) return resolvedBin;
    for (const candidate of CANDIDATE_BINS) {
      if (candidate === 'tailscale') {
        try {
          await execFile('tailscale', ['version'], { timeout: 3000 });
          resolvedBin = 'tailscale';
          return resolvedBin;
        } catch { continue; }
      }
      try {
        await access(candidate);
        resolvedBin = candidate;
        return resolvedBin;
      } catch { continue; }
    }
    return null;
  }

  async function run(args, timeout = 12_000) {
    const bin = await findBinary();
    if (!bin) {
      const err = new Error('未检测到 Tailscale CLI，请先安装并登录 Tailscale。');
      err.code = 'TAILSCALE_NOT_INSTALLED';
      throw err;
    }
    return execFile(bin, args, { timeout, maxBuffer: 2 * 1024 * 1024 });
  }

  async function inspect() {
    const bin = await findBinary();
    if (!bin) {
      return {
        installed: false,
        running: false,
        backendState: 'NotInstalled',
        dnsName: null,
        selfLogin: null,
        magicDnsEnabled: false,
        httpsCertsEnabled: false,
        mobilePeers: { total: 0, online: 0 },
        serveConfig: {},
        message: '本机未安装 Tailscale。请先安装 Tailscale 并登录同一账号。'
      };
    }

    let status;
    try {
      const { stdout } = await run(['status', '--json'], 6000);
      status = JSON.parse(stdout || '{}');
    } catch (error) {
      return {
        installed: true,
        running: false,
        backendState: 'Error',
        dnsName: null,
        selfLogin: null,
        magicDnsEnabled: false,
        httpsCertsEnabled: false,
        mobilePeers: { total: 0, online: 0 },
        serveConfig: {},
        message: '无法读取 Tailscale 状态，请确认 Tailscale 应用已启动并连接。'
      };
    }

    const backendState = status.BackendState || 'Unknown';
    const running = backendState === 'Running';
    const dnsName = typeof status.Self?.DNSName === 'string'
      ? status.Self.DNSName.replace(/\.$/, '').trim().toLowerCase()
      : null;
    const selfUserId = status.Self?.UserID != null ? String(status.Self.UserID) : null;
    const selfLogin = (selfUserId && status.User?.[selfUserId]?.LoginName)
      ? String(status.User[selfUserId].LoginName).trim().toLowerCase()
      : null;
    const magicDnsEnabled = status.CurrentTailnet?.MagicDNSEnabled === true;
    const httpsCertsEnabled = Array.isArray(status.CertDomains) && status.CertDomains.length > 0;

    let mobileTotal = 0;
    let mobileOnline = 0;
    for (const peer of Object.values(status.Peer || {})) {
      if (/ios|android/i.test(peer?.OS || '')) {
        mobileTotal++;
        if (peer.Online) mobileOnline++;
      }
    }

    let serveConfig = {};
    if (running) {
      try {
        const { stdout } = await run(['serve', 'status', '--json'], 6000);
        serveConfig = JSON.parse(stdout || '{}') || {};
      } catch {
        serveConfig = {};
      }
    }

    let message = '';
    if (!running) {
      message = `Tailscale 当前状态为 ${backendState}。请先打开 Tailscale 并连接私网，不会降级为公开访问。`;
    } else if (!magicDnsEnabled || !dnsName) {
      message = 'Tailscale MagicDNS 未启用，请在 Tailscale 管理台开启 MagicDNS。';
    } else if (!selfLogin) {
      message = '无法确认当前 Tailscale 登录身份，已拒绝启用手机访问。';
    } else if (!httpsCertsEnabled) {
      message = 'Tailscale 已连接，但尚未开启 HTTPS 证书。启用时需在 Tailscale 管理台开启 HTTPS Certificates。';
    } else {
      message = 'Tailscale 私网就绪。';
    }

    return {
      installed: true,
      running,
      backendState,
      dnsName,
      selfLogin,
      magicDnsEnabled,
      httpsCertsEnabled,
      mobilePeers: { total: mobileTotal, online: mobileOnline },
      serveConfig,
      message
    };
  }

  async function enable({ httpsPort = 8443, localPort }) {
    if (!Number.isInteger(localPort) || localPort < 1024 || localPort > 65535) {
      return { ok: false, code: 'INVALID_LOCAL_PORT', message: '本地端口无效。' };
    }
    const info = await inspect();
    if (!info.installed) return { ok: false, code: 'NOT_INSTALLED', info, message: info.message };
    if (!info.running) return { ok: false, code: 'NOT_RUNNING', info, message: info.message };
    if (!info.magicDnsEnabled || !info.dnsName) return { ok: false, code: 'NO_MAGIC_DNS', info, message: info.message };
    if (!info.selfLogin) return { ok: false, code: 'NO_SELF_LOGIN', info, message: info.message };

    const chosenPort = chooseHttpsPort(info.serveConfig, httpsPort, localPort);
    if (!chosenPort) {
      return {
        ok: false,
        code: 'SERVE_PORT_CONFLICT',
        info,
        message: 'Tailscale Serve 常用 HTTPS 端口均已被其他服务占用，已避免覆盖原有配置。'
      };
    }

    const target = `http://127.0.0.1:${localPort}`;
    try {
      await run(['serve', '--bg', '--yes', `--https=${chosenPort}`, target], 15_000);
    } catch (error) {
      const combined = `${error.stdout || ''}\n${error.stderr || ''}\n${error.message || ''}`;
      const actionUrl = extractTailscaleAdminUrl(combined);
      const needsHttpsSetup = /https|serve is not enabled|enable https|tailscale\.com\/admin\/dns|login\.tailscale\.com/i.test(combined);
      return {
        ok: false,
        code: needsHttpsSetup ? 'NEEDS_HTTPS_SETUP' : 'SERVE_FAILED',
        info,
        actionUrl: actionUrl || (needsHttpsSetup ? 'https://login.tailscale.com/admin/dns' : null),
        message: needsHttpsSetup
          ? 'Tailscale 尚未在此私网启用 HTTPS / Serve，请先在 Tailscale 管理台开启 HTTPS 证书后再试（不会降级为明文或公开访问）。'
          : '创建 Tailscale Serve 私有 HTTPS 路由失败，请检查 Tailscale 连接状态后重试。'
      };
    }

    // Verify route after applying without touching other routes.
    const verified = await inspect();
    const route = findPortRoute(verified.serveConfig, chosenPort);
    if (!route.occupied || !isOurProxyTarget(route.proxyTarget, localPort)) {
      return {
        ok: false,
        code: 'VERIFY_FAILED',
        info: verified,
        message: 'Tailscale Serve 路由未确认生效，请检查本机 Tailscale 状态。'
      };
    }

    const host = chosenPort === 443 ? verified.dnsName : `${verified.dnsName}:${chosenPort}`;
    return {
      ok: true,
      httpsPort: chosenPort,
      host,
      url: `https://${host}/`,
      allowedLogin: verified.selfLogin,
      info: verified
    };
  }

  async function disable({ httpsPort, localPort }) {
    if (!Number.isInteger(httpsPort)) return { ok: true, alreadyOff: true };
    const info = await inspect();
    if (!info.installed || !info.running) return { ok: true, tailscaleOffline: true };
    const route = findPortRoute(info.serveConfig, httpsPort);
    if (!route.occupied) return { ok: true, alreadyOff: true };
    if (route.handlerCount !== 1 || !isOurProxyTarget(route.proxyTarget, localPort)) {
      return { ok: true, untouchedOtherService: true };
    }
    try {
      await run(['serve', `--https=${httpsPort}`, 'off'], 12_000);
      return { ok: true, removed: true };
    } catch {
      return { ok: false, code: 'DISABLE_FAILED', message: '本地只读服务已关闭，但移除 Tailscale Serve 路由失败，可手动执行 tailscale serve status 核对。' };
    }
  }

  return { inspect, enable, disable };
}
