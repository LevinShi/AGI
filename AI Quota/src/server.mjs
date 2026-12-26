import {createRefreshPolicy} from './refresh-policy.mjs';
import {createDevinReportReader} from './devin-report-cache.mjs';
import {cursorCompletedMonth,cursorGrokMonth} from './reference-capacity.mjs';
import {calibratedClaudePools} from './antigravity-calibration.mjs';
import {createCapacityCache} from './capacity-cache.mjs';
import {createBillingSamples} from './billing-samples.mjs';
import {estimateCapacities,spendWindows} from './token-capacity.mjs';
import http from 'node:http';
import { createAgentUsageReaders } from './agent-usage.mjs';
import { createCodexUsageReader } from './codex-usage.mjs';
import { readFile,copyFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createService } from './service.mjs';
import { createQuote0 } from './quote0.mjs';
import { buildMobileSnapshot } from './mobile-snapshot.mjs';
import { createMobileAccess } from './mobile-server.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appVersion = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')).version || '0.21.2';
const assets = { '/cue-panel.js': ['src/cue-panel.js','text/javascript; charset=utf-8'], '/hark-panel.js': ['src/hark-panel.js','text/javascript; charset=utf-8'], '/usage-grouping.js': ['public/usage-grouping.js', 'text/javascript; charset=utf-8'], '/devin-usage-view.js': ['public/devin-usage-view.js', 'text/javascript; charset=utf-8'], '/usage-ui.js': ['public/usage-ui.js', 'text/javascript; charset=utf-8'], '/': ['public/index.html', 'text/html; charset=utf-8'], '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'], '/styles.css': ['public/styles.css', 'text/css; charset=utf-8'], '/domain.js': ['src/domain.js', 'text/javascript; charset=utf-8'], '/catalog.js': ['src/catalog.js', 'text/javascript; charset=utf-8'], '/demo.js': ['src/demo.js', 'text/javascript; charset=utf-8'], '/subscription-page.js': ['src/subscription-page.js','text/javascript; charset=utf-8'], '/quote0-view.js': ['src/quote0-view.js', 'text/javascript; charset=utf-8'], '/design': ['design/desktop-v0.4.md', 'text/plain; charset=utf-8'] };
export async function createQuotaServer({ port = 0, dataPath = resolve(root, '.local/quotas-v10.json'), adapters, quote0Options = {}, mobileOptions = {} } = {}) {
  if (dataPath === resolve(root,'.local/quotas-v10.json')) {
    for (const previous of ['quotas-v09.json','quotas.json']) {
      try { await copyFile(resolve(root,'.local',previous),dataPath,constants.COPYFILE_EXCL); break; }
      catch(e) { if(e.code === 'EEXIST') break; if(e.code !== 'ENOENT') throw e; }
    }
  }
  const policy=createRefreshPolicy();
  const service = await createService(dataPath, adapters,{policy:adapters?null:policy}), token = randomBytes(32).toString('hex');
  const quote0 = await createQuote0({ path: resolve(dirname(dataPath), 'quote0.json'), snapshot: service.snapshot, ...quote0Options });
  const codexUsage = createCodexUsageReader();
  const devinReports = createDevinReportReader({path:dataPath+'.devin-reports.json',account:service.devinStatsAccount});
  const bills=await createBillingSamples(dataPath+'.billing-samples.json');
  const billingContext=()=>{
    const {accounts,history}=service.capacitySnapshot();
    const source=id=>{
      const matches=accounts.filter(a=>a.providerId===id);
      const a=matches[0];
      return matches.length===1 && a.visible!==false && a.capacityEnabled && a.source===id?a:null;
    };
    const bot=source('grokbot');
    const windows=bot?spendWindows(history.filter(r=>r.id===bot.id && r.provider==='grokbot' && r.plan===bot.plan && r.pool==='grok'),{bucket:'week'},'grokbot'):[];
    return {bills,windows,cursor:source('cursor'),bot,zcode:source('zcode')};
  };
  const readUsage = createAgentUsageReaders(codexUsage,Date.now,service.observedUsage,devinReports,dataPath+'.usage-cache.json',service.geminiDays,billingContext);
  const claudeCalibration=await readFile(dataPath+'.antigravity-calibration.json','utf8')
    .then(JSON.parse).catch(()=>null);
  const cursorCalibration=await readFile(dataPath+'.cursor-calibration.json','utf8')
    .then(JSON.parse).catch(()=>null);
  const cursorGrok=await readFile(dataPath+'.cursor-grok.json','utf8').then(JSON.parse).catch(()=>null);
  const capacityCache = await createCapacityCache({
    historical:account=>account.providerId==='cursor' ? [...cursorCompletedMonth(account,cursorCalibration),...cursorGrokMonth(account,cursorGrok)] : calibratedClaudePools(account,claudeCalibration),
    path:dataPath + '.capacity-estimates.json',
    snapshot:service.capacitySnapshot,
    calculate:async (accounts,history,now,id) => policy.run('重估',async()=>(await estimateCapacities(accounts,history,codexUsage,now,{onlyAccountId:id,bills})).find(row=>row.id===id)),
  });
  await readUsage.ready;
  const mobile = await createMobileAccess({
    configPath: dataPath + '.mobile.json',
    getSnapshot: () => buildMobileSnapshot({
      quotaSnapshot: service.snapshot(),
      capacityReport: capacityCache.peek(),
      usagePeek: readUsage.peek(),
      appVersion
    }),
    ...mobileOptions
  });
  let actualPort = port;
  const server = http.createServer(async (req, res) => {
    const origin = `http://127.0.0.1:${actualPort}`;
    const security = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" };
    const send = (status, payload, type = 'application/json; charset=utf-8') => { res.writeHead(status, { ...security, 'Content-Type': type }); res.end(type.startsWith('application/json') ? JSON.stringify(payload) : payload); };
    if (req.headers.host !== `127.0.0.1:${actualPort}` || (req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') { send(403, { error: '来源不被允许' }); return; }
    const path = new URL(req.url, origin).pathname;
    if (path.startsWith('/api/')) {
      const provided = req.headers['x-quota-token'];
      if (typeof provided !== 'string' || !/^[a-f0-9]{64}$/.test(provided) || !timingSafeEqual(Buffer.from(provided), Buffer.from(token))) { send(401, { error: '需要本地页面授权，请重新打开页面' }); return; }
      if (req.method==='GET' && path==='/api/refresh-audit'){send(200,policy.audit());return;}
      if (req.method === 'GET' && path === '/api/token-capacities') {
        try { send(200,new URL(req.url,origin).searchParams.get('refresh')==='1' ? await capacityCache.recalculate() : capacityCache.peek()); }
        catch { send(500,{error:'读取历史计量失败，请重试。'}); }
        return;
      }
      if (req.method === 'GET' && path === '/api/agent-usage') {
        const params = new URL(req.url,origin).searchParams;
        try {
          const agent = params.get('agent'), refresh = params.get('refresh') === '1';
          const filter = {from:params.get('from'),to:params.get('to')};
          const usage=await policy.run('统计 '+agent,()=>readUsage(agent,refresh,filter));
          send(200,usage);
        }
        catch { send(400,{error:'无效的统计来源或日期范围（最多366天）'}); }
        return;
      }
      if (req.method === 'GET' && path === '/api/codex-usage') {
        try { send(200, await codexUsage()); }
        catch { send(500, { error: '无法读取本机 Codex 用量，请重试' }); }
        return;
      }
      if (req.method === 'GET' && path === '/api/snapshot') { send(200, service.snapshot()); return; }
      if (req.method === 'GET' && path === '/api/quote0') { send(200, quote0.status()); return; }
      if (req.method === 'GET' && path === '/api/mobile/status') {
        try { send(200, await mobile.status()); }
        catch { send(500, { error: '无法读取手机访问状态' }); }
        return;
      }
      if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json') { send(405, { error: '请求方法不被允许' }); return; }
      try {
        let size = 0; const chunks = [];
        for await (const chunk of req) { size += chunk.length; if (size > 256 * 1024) { send(413, { error: '数据过大' }); req.resume(); return; } chunks.push(chunk); }
        const body = JSON.parse(Buffer.concat(chunks).toString());
        if (path === '/api/mobile/enable') {
          try { send(200, await mobile.enable({ httpsPort: Number.isInteger(body.httpsPort) ? body.httpsPort : undefined })); }
          catch (error) { send(400, { error: error.message?.slice(0, 220) || '启用手机访问失败', code: error.code || null, actionUrl: error.actionUrl || null }); }
          return;
        }
        if (path === '/api/mobile/disable') { send(200, await mobile.disable()); return; }
        if (path === '/api/mobile/reset-port') { send(200, await mobile.resetLocalPort()); return; }
        if (path === '/api/quote0/config') { send(200, await quote0.configure(body)); return; }
        if (path === '/api/quote0/check') { send(200, await quote0.check()); return; }
        if (path === '/api/quote0/send') { send(200, await quote0.send({ test: body.test === true })); return; }
        if (path === '/api/quote0/forget') { send(200, await quote0.forget()); return; }
        if (path === '/api/focus') await service.tick({quietOnly:true});
        else if (path === '/api/visibility') await service.setVisible(body.ids);
        else if (path === '/api/page-copy') await service.readPageCopy(body.id,body.text);
        else if (path === '/api/appearance') await service.setAppearance(body.value,body.theme,body.icon);
        else if (path === '/api/monthly-base') await service.setMonthlyBase(body.id, body.total);
        else if (path === '/api/manual') await service.manual(body.account);
        else if (path === '/api/add') await service.add(body.providerId, body.alias);
        else if (path === '/api/pin') await service.pin(body.id, body.pinned);
        else if (path === '/api/reorder') await service.reorder(body.ids);
        else if (path === '/api/sort') await service.setSortMode(body.mode,body.panel);
        else if (path === '/api/remove') await service.remove(body.id);
        else if (path === '/api/import') await service.import(body.id, body.payload);
        else if (path === '/api/connect') await service.connect(body.id, body.type);
        else if (path === '/api/disconnect') await service.disconnect(body.id);
        else if (path === '/api/refresh-all') {
          const refreshReport = await service.refreshAll({localOnly:body.localOnly===true});
          send(200,{...service.snapshot(),refreshReport}); void quote0.tick(); return;
        }
        else if (path === '/api/refresh') await service.refresh(body.id);
        else { send(404, { error: '接口不存在' }); return; }
        send(200, service.snapshot());
        void quote0.tick();
      } catch (error) { send(400, { error: error instanceof SyntaxError ? 'JSON 格式无效' : error.message?.slice(0, 180) || '操作失败' }); }
      return;
    }
    if (req.method !== 'GET' || !assets[path]) { send(404, { error: '页面不存在' }); return; }
    try { const [file, type] = assets[path]; let content = await readFile(resolve(root, file), 'utf8'); if (path === '/') content = content.replace('__QUOTA_TOKEN__', token); send(200, content, type); }
    catch { send(500, { error: '界面文件尚未准备好' }); }
  });
  server.requestTimeout = 35_000; server.headersTimeout = 10_000;
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', ok); }); actualPort = server.address().port;
  async function tick() {
    await service.tick();

    await quote0.tick();
  }
  void tick();
  const timer = setInterval(() => tick(), 30_000); timer.unref();
  return { server, service, quote0, mobile, port: actualPort, async close() { clearInterval(timer); await mobile.close(); await capacityCache.close(); quote0.close(); service.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.QUOTA_PORT || 4318);
  if (!Number.isInteger(port) || (port !== 0 && port < 1024) || port > 65535) throw new Error('QUOTA_PORT 必须是 0 或 1024–65535 的端口');
  const app = await createQuotaServer({ port, ...(process.env.QUOTA_SMOKE === '1' ? { adapters: {} } : {}), ...(process.env.QUOTA_DATA_PATH ? { dataPath: resolve(process.env.QUOTA_DATA_PATH) } : {}) });
  console.log(`Quota Desk: http://127.0.0.1:${app.port}`);
  process.on('SIGINT', () => app.close().then(() => process.exit(0)));
  process.on('SIGTERM', () => app.close().then(() => process.exit(0)));
  const parent = Number(process.env.QUOTA_PARENT_PID);
  if (Number.isInteger(parent) && parent > 1) {
    const watchdog = setInterval(() => {
      try { process.kill(parent, 0); }
      catch (error) { if (error.code === 'ESRCH') app.close().then(() => process.exit(0)); }
    }, 3000);
    watchdog.unref();
  }
}
