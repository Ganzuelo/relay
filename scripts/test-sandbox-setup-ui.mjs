// Exercise the real setup component, preload, IPC and service in an isolated Electron profile.
// All host probes are fake; dry-run mode prevents downloads, elevation and installs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';
import electron from 'electron';
import { dir, fakeHost, ok, HYPERVISOR, PS_KEY, WSL_VERSION, WSL_LIST, cleanup } from './sandbox-fixtures.mjs';

const output = path.resolve('scratch/captures/sandbox-setup');
fs.mkdirSync(output, { recursive: true });
const renderer = path.join(dir, 'setup-renderer.js');
await build({
  stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {SandboxDebug} from './src/renderer/components/SandboxDebug';
    import './src/renderer/styles/tokens.css'; import './src/renderer/styles/app.css'; import './src/renderer/styles/appearance.css';
    createRoot(document.getElementById('root')).render(<main style={{maxWidth:620,margin:'32px auto'}}><SandboxDebug /></main>);`,
    resolveDir: process.cwd(), loader: 'tsx' },
  outfile: renderer, bundle: true, platform: 'browser', format: 'iife', logLevel: 'error',
  plugins: [{ name: 'fixture-ui-bridge', setup(b) {
    b.onResolve({ filter: /\/lib\/ui$/ }, () => ({ path: 'ui', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ loader: 'js', resolveDir: path.resolve('src/renderer/lib'), contents: 'export { Icon } from "./icons"; export const api = () => window.relay;' }));
  } }],
});
fs.writeFileSync(path.join(dir, 'setup.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="setup-renderer.css"></head><body><div id="root"></div><script src="setup-renderer.js"></script></body></html>');
const hostOptions = { platform: 'win32', release: '10.0.22631', commands: {
  [`${PS_KEY}*`]: HYPERVISOR, 'wsl.exe --version': ok(WSL_VERSION), 'wsl.exe --list --verbose': ok(WSL_LIST('')),
} };
const fixture = path.join(dir, 'setup-main.cjs');
fs.writeFileSync(fixture, `
const {app, BrowserWindow, ipcMain} = require('electron');
const fs = require('node:fs');
const sb = require('./sandbox.cjs');
const fakeHost = ${fakeHost.toString()};
app.setPath('userData', ${JSON.stringify(path.join(dir, 'profile'))});
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const service = new sb.SandboxService({host:fakeHost(${JSON.stringify(hostOptions)}),
    paths:{userData:app.getPath('userData'),resources:${JSON.stringify(path.resolve('resources'))},relaunch:[]},
    mode:'dry-run', dryRunDelayMs:150, spawn:()=>{throw Error('A UI preview must never spawn an install');}});
  const win = new BrowserWindow({width:760,height:760,show:false,webPreferences:{
    offscreen:true,backgroundThrottling:false,sandbox:true,contextIsolation:true,nodeIntegration:false,
    preload:${JSON.stringify(path.resolve('dist/main/preload.cjs'))}}});
  sb.registerSandboxIpc((channel, handler)=>ipcMain.handle(channel,(_event,...args)=>handler(...args)),service,
    event=>win.webContents.send('event',event));
  win.webContents.on('console-message', details=>{if(details.level>=2)console.error(details.message);});
  const evaluate = script=>win.webContents.executeJavaScript(script).catch(error=>{throw Error(script+': '+error.message);});
  const wait = async script=>{for(let i=0;i<400;i++){if(await evaluate(script))return;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out: '+script);};
  const capture = async name=>{await new Promise(r=>setTimeout(r,100));fs.writeFileSync(${JSON.stringify(output)}+'/'+name+'.png',(await win.webContents.capturePage()).toPNG());};
  const click = text=>evaluate('Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(text)+').click()');
  await win.loadFile(${JSON.stringify(path.join(dir, 'setup.html'))});
  await wait('Array.from(document.querySelectorAll("button")).some(b=>b.textContent.includes("Download and install")&&!b.disabled)');
  if(await evaluate('document.querySelector("details").open'))throw Error('Technical details should start collapsed');
  await capture('flow-idle');
  await click('Download and install');
  await wait('document.querySelectorAll("progress").length === 2');
  await capture('flow-progress');
  await wait('document.body.textContent.includes("Preview finished; nothing was installed")');
  if(service.getSetupProgress().phase!=='preview')throw Error('Dry run must never report installed');
  if(await service.getState())throw Error('A preview must not persist install completion');
  await capture('flow-preview-complete');
  await click('Download and install');
  await wait('Array.from(document.querySelectorAll("button")).some(b=>b.textContent.trim()==="Cancel setup")');
  await click('Cancel setup');
  await wait('Array.from(document.querySelectorAll("button")).some(b=>b.textContent.trim()==="Resume setup"&&!b.disabled)');
  if(service.getSetupProgress().phase!=='cancelled')throw Error('Cancel should stop the setup sequence');
  service.dispose(); win.destroy(); app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
`);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [fixture], { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
child.stdout.on('data', data => { logs += data; });
child.stderr.on('data', data => { logs += data; });
const timeout = setTimeout(() => child.kill(), 25_000);
try {
  const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  assert.equal(code, 0, logs);
} finally { clearTimeout(timeout); }
cleanup();
console.log('PASS: one-click setup UI through the real preload, IPC and service: progress, completed preview, cancellation and resume. No downloads or installs.');
