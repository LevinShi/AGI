import {APP_ICONS} from '../src/catalog.js';
import { mkdir, cp, writeFile, realpath, rm, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv.includes('--native-host')) throw new Error('原生宿主仅在安装或原生能力变化时构建：加 --native-host。日常更新请运行 npm run update。');
if (process.platform !== 'darwin') throw new Error('This native desktop build requires macOS.');
const release = process.argv.includes('--release');
const { version } = JSON.parse(await readFile(resolve(root,'package.json'),'utf8'));
const app = resolve(root, release ? `dist/release/QuotaDesk-v${version}-macos-${process.arch}/Quota Desk.app` : 'dist/Quota Desk.app'), contents = resolve(app, 'Contents'), resources = resolve(contents, 'Resources');
if (release) await rm(app, { recursive: true, force: true });
await mkdir(resolve(contents, 'MacOS'), { recursive: true });
await mkdir(resolve(root, '.local/swift-cache'), { recursive: true });
await mkdir(resolve(resources, 'app'), { recursive: true });
await cp(resolve(root, 'desktop/payload-loader.mjs'), resolve(resources, 'payload-loader.mjs'));
const { digestTree } = await import('../desktop/payload-loader.mjs');
await writeFile(resolve(resources, 'host-contract.json'), JSON.stringify({protocol:1, desktopSha256:await digestTree(resolve(root,'desktop'))}));
await mkdir(resolve(root, 'design/native-qa'), { recursive: true });
for (const dir of ['public', 'src']) await cp(resolve(root, dir), resolve(resources, 'app', dir), { recursive: true });
await mkdir(resolve(resources, 'app/design'), { recursive: true });
await cp(resolve(root,'README.md'),resolve(resources,'app/design/desktop-v0.4.md'));
await cp(resolve(root, 'package.json'), resolve(resources, 'app/package.json'));
let codex;
try { codex = execFileSync('/usr/bin/which', ['codex'], { encoding: 'utf8' }).trim(); } catch {}
if (release) {
  const runtime = resolve(resources, 'runtime/bin'); await mkdir(runtime, { recursive: true });
  await cp(await realpath(process.execPath), resolve(runtime, 'node'));
  const nodeLicense = resolve(dirname(await realpath(process.execPath)), '../LICENSE');
  await cp(nodeLicense, resolve(resources, 'NODE-LICENSE.txt'));
  await cp(resolve(root,'LICENSES'),resolve(resources,'LICENSES'),{recursive:true});
  for (const name of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) await cp(resolve(root,name), resolve(resources,name));
  await cp(resolve(root,'README.md'),resolve(resources,'app/design/desktop-v0.4.md'));
  await writeFile(resolve(resources,'runtime.json'), '{}');
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', resolve(runtime,'node')]);
} else {
  await writeFile(resolve(resources, 'runtime.json'), JSON.stringify({ node: await realpath(process.execPath), legacyData: resolve(root, '.local/quotas.json'), smokeData: resolve(root, '.local/desktop-smoke'), smokeOutput: resolve(root, 'design/native-qa'), ...(codex ? { codex } : {}) }));
}
await writeFile(resolve(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleName</key><string>Quota Desk</string><key>CFBundleDisplayName</key><string>Quota Desk</string><key>CFBundleIdentifier</key><string>local.quota-desk</string><key>CFBundleExecutable</key><string>QuotaDesk</string><key>CFBundleDocumentTypes</key><array><dict><key>CFBundleTypeName</key><string>Quota Desk 使用统计</string><key>CFBundleTypeRole</key><string>Viewer</string><key>LSHandlerRank</key><string>Owner</string><key>LSItemContentTypes</key><array><string>local.quota-desk.usage-shortcut</string></array></dict></array><key>UTExportedTypeDeclarations</key><array><dict><key>UTTypeIdentifier</key><string>local.quota-desk.usage-shortcut</string><key>UTTypeDescription</key><string>Quota Desk 使用统计</string><key>UTTypeConformsTo</key><array><string>public.data</string></array><key>UTTypeTagSpecification</key><dict><key>public.filename-extension</key><array><string>quotadesk</string></array></dict></dict></array><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleVersion</key><string>${version}</string><key>CFBundleIconFile</key><string>QuotaDesk.icns</string><key>LSMinimumSystemVersion</key><string>13.0</string><key>LSUIElement</key><false/><key>NSAppleEventsUsageDescription</key><string>通过 Google Chrome 读取您打开的 Gemini 用量页。</string><key>NSHighResolutionCapable</key><true/><key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict></dict></plist>`);
const icons = resolve(resources, 'icons');
await mkdir(icons, {recursive:true});
for (const {id} of APP_ICONS) {
  const iconset = resolve(root, '.local', id+'.iconset');
  execFileSync('/usr/bin/swift', ['-module-cache-path', resolve(root, '.local/swift-cache'), resolve(root, 'scripts/draw-icon.swift'), iconset, id], {stdio:'inherit'});
  execFileSync('/usr/bin/iconutil', ['-c','icns',iconset,'-o',resolve(icons,id+'.icns')]);
}
await cp(resolve(icons,'terracotta.icns'),resolve(resources,'QuotaDesk.icns'));
await cp(resolve(root,'desktop/QuotaDesk.swift'),resolve(root,'.local/main.swift'));
execFileSync('/usr/bin/swiftc', ['-O', '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx13.0`, '-module-cache-path', resolve(root, '.local/swift-cache'), '-framework', 'AppKit', '-framework', 'WebKit', resolve(root, '.local/main.swift'), resolve(root, 'desktop/ColaBalance.swift'), '-o', resolve(contents, 'MacOS/QuotaDesk')], { stdio: 'inherit' });
execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'inherit' });
console.log(`Built ${app}\n${release ? 'Includes Node.js; no personal data or source-machine paths.' : 'Development build uses this Mac’s Node.js.'}`);
