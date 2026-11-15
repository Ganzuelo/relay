// Routines in the new renderer: sidebar panel list, page list with frequency and disable, detail, edit,
// create, and delete — over the preview bridge. Electron fixture, no network.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/routines-ui-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app"; @source "./fixture.tsx";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import './fixture.css';
const { mockBridge } = await import('../../src/app/dev/mockBridge');
window.relay = mockBridge;
const { createElement: h } = React;
const { startAppState, useReady } = await import('../../src/app/state/store');
const { navigate, useRoute } = await import('../../src/app/state/ui');
const { routines } = await import('../../src/app/features/routines');
const { TooltipProvider } = await import('../../src/app/components/ui/tooltip');
window.__nav = navigate;
startAppState();
navigate({ feature: 'routines' });
function Root() {
  const ready = useReady();
  const route = useRoute();
  if (!ready) return h('p', null, 'loading');
  return h(TooltipProvider, null, h('div', { className: 'bg-background text-foreground flex h-screen' },
    h('aside', { className: 'flex w-72 shrink-0 flex-col gap-0.5 overflow-y-auto border-r p-2' }, h(routines.Panel)),
    h('main', { className: 'min-w-0 flex-1' }, h(routines.Page, { route }))));
}
createRoot(document.getElementById('root')).render(h(Root));
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true } });
  const check = async function () {
    const wait = async fn => { for (let i = 0; i < 140; i++) { const r = fn(); if (r) return r; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const text = () => document.body.textContent;
    const pollState = async fn => { let last; for (let i = 0; i < 140; i++) { const s = await window.relay.getState(); last = s; if (fn(s)) return s; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out waiting for state: ' + JSON.stringify(last.routines.map(r => [r.name, r.enabled]))); };
    const setValue = (el, value) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const buttonByText = (t, scope) => [...(scope ?? document).querySelectorAll('button')].find(el => el.textContent.trim() === t);
    const panel = () => document.querySelector('aside')?.textContent ?? '';

    // Panel list: name + summary, frequency on the right, active state.
    await wait(() => panel().includes('Morning tracker check'));
    assert(panel().includes('Check Tracker for failing tests'), 'panel summary missing: ' + panel().slice(0, 300));
    assert(panel().includes('Daily at'), 'panel frequency missing: ' + panel().slice(0, 300));
    assert(panel().includes('Every 30 minutes'), 'interval frequency missing');

    // Page list: disable Morning from its row switch.
    const pageRow = () => [...document.querySelectorAll('main div')].find(el => el.querySelector?.('[aria-label="Enable Morning tracker check"]'));
    await wait(() => document.querySelector('main [aria-label="Enable Morning tracker check"]'));
    document.querySelector('main [aria-label="Enable Morning tracker check"]').click();
    await pollState(s => s.routines.find(r => r.id === 'rt1').enabled === false);
    await wait(() => document.querySelector('main [aria-label="Enable Morning tracker check"]')?.getAttribute('aria-checked') === 'false');

    // Detail: instructions, trigger, runs, agent.
    document.querySelector('main [aria-label="Open Morning tracker check"]').click();
    await wait(() => text().includes('Routine for Luna') && text().includes('Next run'));
    assert(text().includes('Completed'), 'run history missing');

    // Edit: rename and save lands back on the detail with the new name.
    buttonByText('Edit routine').click();
    await wait(() => document.querySelector('#rt-name'));
    setValue(document.querySelector('#rt-name'), 'Morning check');
    buttonByText('Save routine').click();
    await pollState(s => s.routines.find(r => r.id === 'rt1').name === 'Morning check');
    await wait(() => text().includes('Morning check'));

    // Create: weekday preset, name and instructions; lands on the new routine's detail.
    window.__nav({ feature: 'routines', id: 'new' });
    await wait(() => document.querySelector('#rt-name'));
    setValue(document.querySelector('#rt-name'), 'Weekly report');
    setValue(document.querySelector('#rt-prompt'), 'Summarise the week in Tracker.');
    buttonByText('Weekdays at 9 AM').click();
    await wait(() => document.querySelector('#rt-expression')?.value === '0 9 * * 1-5');
    buttonByText('Save routine').click();
    const created = await pollState(s => s.routines.some(r => r.name === 'Weekly report' && r.trigger.expression === '0 9 * * 1-5'));
    const weekly = created.routines.find(r => r.name === 'Weekly report');
    await wait(() => text().includes('Weekdays at'));

    // Delete opens a confirmation modal (destructive button), and it's gone from state and the list.
    buttonByText('Delete routine').click();
    try { await wait(() => document.querySelector('[role="dialog"]')); } catch { throw Error('No dialog after Delete click. Buttons: ' + [...document.querySelectorAll('button')].map(el => el.textContent.trim()).join('|') + ' Text: ' + text().slice(0, 400)); }
    const dialog = document.querySelector('[role="dialog"]');
    assert(dialog.querySelector('h2')?.textContent.trim() === 'Delete routine?', 'confirmation title is not minimal: ' + dialog.querySelector('h2')?.textContent);
    assert(dialog.querySelector('button[class*="bg-danger"], button.bg-danger') || [...dialog.querySelectorAll('button')].some(el => el.textContent.trim() === 'Delete routine'), 'modal has no destructive delete button');
    [...dialog.querySelectorAll('button')].find(el => el.textContent.trim() === 'Delete routine').click();
    await pollState(s => !s.routines.some(r => r.id === weekly.id));
    await wait(() => text().includes('Morning check'));
    return 'PASS: routine panel/page lists, disable, detail, edit, create with cron preset, and delete.';
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(dir, 'profile'))}); app.disableHardwareAcceleration();
app.whenReady().then(async () => { const win = new BrowserWindow({ show: false, width: 1100, height: 900, webPreferences: { offscreen: true } });
win.webContents.on('console-message', e => { if (e.level === 'error') console.log('renderer:', e.message); });
try { await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))});
console.log(await win.webContents.executeJavaScript(${JSON.stringify('(' + check.toString() + ')()')}));
app.exit(0); } catch (e) { console.error(e); app.exit(1); } });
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
