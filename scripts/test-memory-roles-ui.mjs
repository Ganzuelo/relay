// Memory browser and Roles management in the new renderer's Settings, over the preview bridge:
// search/pin/edit/add/delete memories, and create/edit/delete role templates. Electron fixture.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/memory-roles-ui-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app"; @source "./fixture.tsx";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import './fixture.css';
const { mockBridge } = await import('../../src/app/dev/mockBridge');
window.relay = mockBridge;
const { createElement: h, useEffect, useState } = React;
const { startAppState, useReady } = await import('../../src/app/state/store');
const { MemorySettings } = await import('../../src/app/features/settings/Memory');
const { RolesSettings } = await import('../../src/app/features/settings/Roles');
const { TooltipProvider } = await import('../../src/app/components/ui/tooltip');
startAppState();
function Root() {
  const ready = useReady();
  const [stage, setStage] = useState('memory');
  useEffect(() => { window.__setStage = setStage; }, []);
  if (!ready) return h('p', null, 'loading');
  return h(TooltipProvider, null, h('main', { className: 'bg-background text-foreground mx-auto max-w-3xl p-6' },
    stage === 'roles' ? h(RolesSettings) : h(MemorySettings)));
}
createRoot(document.getElementById('root')).render(h(Root));
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true } });
  const check = async function () {
    const wait = async fn => { for (let i = 0; i < 140; i++) { const r = fn(); if (r) return r; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const text = () => document.body.textContent;
    const facts = async () => window.relay.listMemories();
    const pollFacts = async fn => { for (let i = 0; i < 140; i++) { const f = await facts(); if (fn(f)) return f; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out waiting for memories'); };
    const pollRoles = async fn => { for (let i = 0; i < 140; i++) { const s = await window.relay.getState(); if (fn(s.roles)) return s.roles; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out waiting for roles'); };
    const setValue = (el, value) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const buttonByText = (t, scope) => [...(scope ?? document).querySelectorAll('button')].find(el => el.textContent.trim() === t);

    // Memory: list, search narrows, pin flips, edit saves, add creates, delete confirms in a modal.
    await wait(() => text().includes('Tracker deploys'));
    setValue(document.querySelector('[aria-label="Search memories"]'), 'shadcn');
    await wait(() => text().includes('Use existing shadcn') && !text().includes('Tracker deploys'));
    setValue(document.querySelector('[aria-label="Search memories"]'), '');
    await wait(() => text().includes('Tracker deploys'));
    document.querySelector('[aria-label="Pin memory"]').click();
    await pollFacts(f => f.find(x => x.id === 43).pinned === true);
    const rows = () => [...document.querySelectorAll('li')];
    rows().find(el => el.textContent.includes('Use existing shadcn')).querySelector('[aria-label="Edit memory"]').click();
    await wait(() => document.querySelector('textarea[aria-label="Memory"]'));
    setValue(document.querySelector('textarea[aria-label="Memory"]'), 'Use shadcn components for UI changes.');
    buttonByText('Save').click();
    await pollFacts(f => f.find(x => x.id === 42).content === 'Use shadcn components for UI changes.');
    buttonByText('Add').click();
    await wait(() => document.querySelector('textarea[aria-label="Memory"]'));
    setValue(document.querySelector('textarea[aria-label="Memory"]'), 'Josh prefers short answers.');
    [...document.querySelectorAll('button')].filter(el => el.textContent.trim() === 'Add').at(-1).click();
    await pollFacts(f => f.some(x => x.content === 'Josh prefers short answers.'));
    rows().find(el => el.textContent.includes('Josh prefers short answers.')).querySelector('[aria-label="Delete memory"]').click();
    await wait(() => document.querySelector('[role="dialog"] h2')?.textContent.trim() === 'Delete memory?');
    [...document.querySelectorAll('[role="dialog"] button')].find(el => el.textContent.trim() === 'Delete').click();
    await pollFacts(f => !f.some(x => x.content === 'Josh prefers short answers.'));

    // Roles: edit a template's title, create a new one, delete it with modal confirmation.
    window.__setStage('roles');
    await wait(() => text().includes('Software Engineer'));
    document.querySelector('[aria-label="Edit Software Engineer"]').click();
    await wait(() => document.querySelector('#role-title'));
    setValue(document.querySelector('#role-title'), 'Software Engineer II');
    buttonByText('Save template').click();
    await pollRoles(r => r.find(x => x.id === 'r1').title === 'Software Engineer II');
    await wait(() => text().includes('Software Engineer II'));
    buttonByText('New role').click();
    await wait(() => document.querySelector('#role-title'));
    setValue(document.querySelector('#role-title'), 'Designer');
    buttonByText('Save template').click();
    await pollRoles(r => r.some(x => x.title === 'Designer'));
    await wait(() => document.querySelector('[aria-label="Delete Designer"]'));
    document.querySelector('[aria-label="Delete Designer"]').click();
    await wait(() => document.querySelector('[role="dialog"] h2')?.textContent.trim() === 'Delete role?');
    [...document.querySelectorAll('[role="dialog"] button')].find(el => el.textContent.trim() === 'Delete').click();
    await pollRoles(r => !r.some(x => x.title === 'Designer'));
    return 'PASS: memory search/pin/edit/add/delete and role edit/create/delete with modal confirmations.';
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(dir, 'profile'))}); app.disableHardwareAcceleration();
app.whenReady().then(async () => { const win = new BrowserWindow({ show: false, width: 1000, height: 900, webPreferences: { offscreen: true } });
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
