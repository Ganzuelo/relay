// Exercise Settings over the real shell using the local preview bridge.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/settings-ui-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import './fixture.css';
const { mockBridge } = await import('../../src/app/dev/mockBridge');
window.relay = mockBridge;
const { startAppState } = await import('../../src/app/state/store');
const { navigate } = await import('../../src/app/state/ui');
const { Shell } = await import('../../src/app/shell/Shell');
window.__nav = navigate;
startAppState();
createRoot(document.getElementById('root')).render(React.createElement(Shell));
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true } });
  const check = async function () {
    const wait = async fn => { for (let i = 0; i < 140; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const dialog = () => document.querySelector('[role="dialog"]');
    const settings = () => document.querySelector('[aria-label="Settings"]');
    const section = label => [...document.querySelectorAll('nav[aria-label="Settings sections"] button')].find(b => b.textContent === label);
    const close = () => dialog().querySelector('[aria-label="Close"]').click();
    await wait(() => settings());
    const railButtons = [...document.querySelectorAll('nav[aria-label="Primary"] button')];
    const index = railButtons.indexOf(settings());
    assert(railButtons[index - 1].ariaLabel.includes('mode'), 'Settings must be directly below theme');
    const workspace = document.querySelector('[data-slot="sidebar-inset"]');
    settings().focus(); settings().click();
    await wait(() => dialog());
    assert(dialog().contains(document.activeElement), 'Dialog did not receive focus');
    assert(dialog().getBoundingClientRect().width >= 1000, 'Settings is not a large modal');
    section('Appearance').click();
    await wait(() => dialog().querySelector('[role="radiogroup"]'));
    const light = [...dialog().querySelectorAll('[role="radio"]')].find(b => b.textContent === 'Light');
    assert(light, 'Light theme control missing'); light.click();
    await wait(() => document.documentElement.dataset.theme === 'light');
    assert(workspace === document.querySelector('[data-slot="sidebar-inset"]'), 'Workspace remounted');
    close();
    await wait(() => !dialog() && document.activeElement === settings());
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true }));
    await wait(() => dialog());
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(() => !dialog());
    window.__nav({ feature: 'settings', id: 'models' });
    await wait(() => dialog()?.querySelector('section > h2')?.textContent === 'Models and accounts');
    close(); await wait(() => !dialog());
    // Settings never enters Back history: returning from Projects lands on Agents.
    window.__nav({ feature: 'projects' });
    await wait(() => document.querySelector('nav[aria-label="Primary"] [aria-label="Projects"][aria-current="page"]'));
    settings().click(); await wait(() => dialog()); close(); await wait(() => !dialog());
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true }));
    await wait(() => document.querySelector('nav[aria-label="Primary"] [aria-label="Agents"][aria-current="page"]'));
    settings().click(); await wait(() => dialog()); section('Appearance').click();
    await wait(() => dialog()?.querySelector('section > h2')?.textContent === 'Appearance');
    return 'PASS: gear placement, modal sizing, section switching, live theme saving, workspace preservation, focus return, Ctrl+comma, Escape, settings links, and navigation history.';
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
app.setPath('userData', ${JSON.stringify(path.join(dir, 'profile'))}); app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1440, height: 1000, webPreferences: { offscreen: true } });
  try {
    await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))});
    console.log(await win.webContents.executeJavaScript(${JSON.stringify('(' + check.toString() + ')()')}));
    const capture = async name => { await new Promise(r => setTimeout(r, 300)); fs.writeFileSync('scratch/settings-' + name + '.png', (await win.webContents.capturePage()).toPNG()); };
    await capture('light');
    await win.webContents.executeJavaScript("window.relay.updateSettings({ theme: 'dark' })");
    await capture('dark');
    win.setSize(540, 760);
    await capture('narrow');
    const fits = await win.webContents.executeJavaScript("(() => { const d = document.querySelector('[role=dialog]'); return d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().right <= innerWidth; })()");
    if (!fits) throw Error('Narrow dialog overflows');
    // Real pointer dismissal on the backdrop.
    win.webContents.sendInputEvent({ type: 'mouseDown', x: 2, y: 200, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: 2, y: 200, button: 'left', clickCount: 1 });
    await new Promise(r => setTimeout(r, 300));
    if (await win.webContents.executeJavaScript("!!document.querySelector('[role=dialog]')")) throw Error('Backdrop did not dismiss');
    console.log('PASS: narrow layout and backdrop dismissal; captured light, dark, and narrow screenshots.');
    app.exit(0);
  } catch (e) { console.error(e); app.exit(1); }
});
`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise(resolve => {
    const child = spawn(electron, [runner, '--no-sandbox'], { stdio: 'inherit', env });
    const timeout = setTimeout(() => child.kill(), 90000);
    child.on('error', e => { console.error(e); clearTimeout(timeout); resolve(1); });
    child.on('exit', c => { clearTimeout(timeout); resolve(c); });
  });
  if (code !== 0) process.exitCode = 1;
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
