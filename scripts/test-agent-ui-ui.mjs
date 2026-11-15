// AgentUI in the active renderer: a native calculator updates locally with no agent turn, an explicit
// action sends once, a form validates before sending, and a table sorts. Electron fixture, no model.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/agent-ui-ui-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app"; @source "./fixture.tsx";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import './fixture.css';
import { NativeAgentUi, FormCardView, TableCardView } from '../../src/app/features/conversation/AgentUi';
import { TooltipProvider } from '../../src/app/components/ui/tooltip';
window.__calls = [];
window.relay = { sendPrompt: async (botId, text) => { window.__calls.push([botId, text]); } };
const bot = { id: 'a1', name: 'Luna', status: 'idle' };
const calc = { id: 'm1', botId: 'a1', role: 'ui', text: 'Tip calculator', createdAt: 1, ui: { title: 'Tip calculator', html: '', spec: { root: { type: 'stack', children: [
  { type: 'stat', label: 'Tip', variant: 'lg', format: 'currency:USD:0', expr: 'round(bill * rate / 100)' },
  { type: 'input', name: 'bill', label: 'Bill', variant: 'number', value: 100 },
  { type: 'slider', name: 'rate', label: 'Rate', min: 0, max: 30, step: 1, value: 15, format: 'percent:0' },
  { type: 'button', label: 'Ask for more ideas', action: { kind: 'prompt', prompt: 'More ideas please' } },
] } } } };
const tableMsg = { id: 'm2', botId: 'a1', role: 'table', text: 'Cities', createdAt: 2, table: { title: 'Cities', columns: ['City', 'Population'], rows: [['Porto', 200], ['Lisbon', 500]] } };
const formMsg = { id: 'm3', botId: 'a1', role: 'form', text: 'Trip', createdAt: 3, form: { title: 'Trip details', fields: [{ id: 'where', label: 'Destination', required: true }] } };
createRoot(document.getElementById('root')).render(
  <TooltipProvider><main className="bg-background text-foreground mx-auto flex max-w-2xl flex-col gap-6 p-6">
    <NativeAgentUi message={calc} agent={bot} />
    <TableCardView message={tableMsg} />
    <FormCardView message={formMsg} agent={bot} messages={[formMsg]} />
  </main></TooltipProvider>);
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true } });
  const check = async function () {
    const wait = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const setInput = (el, value) => { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    await wait(() => document.body.textContent.includes('Tip calculator'));
    assert(document.body.textContent.includes('$15'), 'Initial computed tip missing: ' + document.body.textContent.slice(0, 200));
    const bill = [...document.querySelectorAll('input')].find(el => el.type === 'number');
    setInput(bill, '200');
    await wait(() => document.body.textContent.includes('$30'));
    assert(window.__calls.length === 0, 'Local interaction started an agent turn');
    [...document.querySelectorAll('button')].find(el => el.textContent.includes('Ask for more ideas')).click();
    await wait(() => window.__calls.length === 1);
    assert(window.__calls[0][1] === 'More ideas please', 'Prompt action sent the wrong text');
    await wait(() => document.body.textContent.includes('Sent to Luna.'));
    // Table: header click sorts ascending by population (Porto 200 before Lisbon 500 already; click City sorts by name).
    const cityHeader = [...document.querySelectorAll('button')].find(el => el.textContent.startsWith('City'));
    cityHeader.click();
    await wait(() => document.querySelector('tbody').textContent.indexOf('Lisbon') < document.querySelector('tbody').textContent.indexOf('Porto'));
    // Form: submitting empty required field validates locally and sends nothing.
    [...document.querySelectorAll('button')].find(el => el.textContent.includes('Send')).click();
    await wait(() => document.body.textContent.includes('Destination is required.'));
    assert(window.__calls.length === 1, 'Invalid form was sent');
    return 'PASS: native AgentUI calculator is local, prompt action sends once, table sorts, form validates.';
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(dir, 'profile'))}); app.disableHardwareAcceleration();
app.whenReady().then(async () => { const win = new BrowserWindow({ show: false, width: 900, height: 900, webPreferences: { offscreen: true } });
win.webContents.on('console-message', e => { if (e.level === 'error') console.log('renderer:', e.message); });
try { await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))});
console.log(await win.webContents.executeJavaScript(${JSON.stringify('(' + check.toString() + ')()')}));
app.exit(0); } catch (e) { console.error(e); app.exit(1); } });
`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise(resolve => {
    const child = spawn(electron, [runner, '--no-sandbox'], { stdio: 'inherit', env });
    const timeout = setTimeout(() => child.kill(), 60000);
    child.on('error', e => { console.error(e); clearTimeout(timeout); resolve(1); });
    child.on('exit', c => { clearTimeout(timeout); resolve(c); });
  });
  if (code !== 0) process.exitCode = 1;
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
