// Project modules in the new renderer: Docs, Tickets and Deployments on the project page, plus
// module remove/add. Electron fixture over the preview bridge, no network.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/project-modules-ui-'));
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
const { projects } = await import('../../src/app/features/projects');
const { TooltipProvider } = await import('../../src/app/components/ui/tooltip');
startAppState();
navigate({ feature: 'projects', id: 'p1' });
function Root() {
  const ready = useReady();
  const route = useRoute();
  if (!ready) return h('p', null, 'loading');
  return h(TooltipProvider, null, h(projects.Page, { route }));
}
createRoot(document.getElementById('root')).render(h(Root));
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true } });
  const check = async function () {
    const wait = async fn => { for (let i = 0; i < 140; i++) { const r = fn(); if (r) return r; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const text = () => document.body.textContent;
    const state = () => window.relay.getState();
    const poll = async fn => { for (let i = 0; i < 140; i++) { const s = await state(); if (fn(s)) return s; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out waiting for state'); };
    const setValue = (el, value) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const buttonByText = (t, scope) => [...(scope ?? document).querySelectorAll('button')].find(el => el.textContent.trim() === t);

    // All three modules render for Tracker.
    await wait(() => text().includes('Setup') && text().includes('TRK-142') && text().includes('Tracker web'));
    assert(text().includes('Due date picker skips months'), 'ticket row missing');
    assert(text().includes('Saved link · Vercel'), 'deployment link missing');

    // Docs: opening a doc resolves through the bridge without an error surfacing.
    document.querySelector('[title="Open docs/setup.md"]').click();
    await new Promise(r => setTimeout(r, 300));
    assert(!text().includes('needs the Relay app'), 'doc open leaked a preview error');

    // Tickets: edit the title, then add a new ticket.
    document.querySelector('[aria-label^="Open TRK-142"]').click();
    await wait(() => document.querySelector('#tk-title'));
    setValue(document.querySelector('#tk-title'), 'Due date picker skips a month');
    buttonByText('Save').click();
    await poll(s => s.tickets.find(t => t.id === 't1').title === 'Due date picker skips a month');
    buttonByText('New ticket').click();
    await wait(() => document.querySelector('#tk-title'));
    setValue(document.querySelector('#tk-title'), 'Export bills as CSV');
    buttonByText('Add ticket').click();
    await poll(s => s.tickets.some(t => t.title === 'Export bills as CSV' && t.projectId === 'p1'));
    await wait(() => text().includes('Export bills as CSV'));

    // Deployments: connect a Vercel status connection with a token; status reads Ready.
    buttonByText('Connect status').click();
    await wait(() => document.querySelector('#dc-name'));
    setValue(document.querySelector('#dc-name'), 'Vercel prod');
    setValue(document.querySelector('#dc-project'), 'prj_tracker');
    setValue(document.querySelector('#dc-token'), 'preview-token');
    buttonByText('Connect').click();
    await wait(() => text().includes('Vercel prod') && text().includes('Ready'));

    // Site links: rename the saved link and save.
    buttonByText('Edit site links').click();
    await wait(() => document.querySelector('#dl-dl1-label'));
    setValue(document.querySelector('#dl-dl1-label'), 'Tracker site');
    [...document.querySelectorAll('[role="dialog"] button')].find(el => el.textContent.trim() === 'Save').click();
    await poll(s => s.projects.find(p => p.id === 'p1').deploymentLinks[0].label === 'Tracker site');

    // Module remove (with confirmation) and add back.
    document.querySelector('[aria-label="Docs module options"]').click();
    await wait(() => [...document.querySelectorAll('button')].some(el => el.textContent.trim() === 'Remove Docs'));
    [...document.querySelectorAll('[role="menu"] button')].find(el => el.textContent.trim() === 'Remove Docs').click();
    await wait(() => document.querySelector('[role="dialog"]'));
    [...document.querySelectorAll('[role="dialog"] button')].find(el => el.textContent.trim() === 'Remove').click();
    await poll(s => !(s.projects.find(p => p.id === 'p1').modules ?? []).some(m => m.kind === 'docs') && s.projects.find(p => p.id === 'p1').modules !== undefined);
    await wait(() => !text().includes('docs/setup.md'));
    [...document.querySelectorAll('button')].find(el => el.textContent.includes('Markdown from the docs folders')).click();
    await poll(s => (s.projects.find(p => p.id === 'p1').modules ?? []).some(m => m.kind === 'docs'));
    await wait(() => text().includes('docs/setup.md'));
    return 'PASS: docs list/open, ticket edit/add, deployment link + status connection, module remove/add.';
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(dir, 'profile'))}); app.disableHardwareAcceleration();
app.whenReady().then(async () => { const win = new BrowserWindow({ show: false, width: 1100, height: 1000, webPreferences: { offscreen: true } });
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
