// Real ChatView in a hidden Electron test window. No production app or profile is launched.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
const scratch = path.resolve('scratch');
const fixture = fs.mkdtempSync(path.join(scratch, 'work-lifecycle-ui-'));
const state = JSON.parse(fs.readFileSync(path.join(scratch, 'work-lifecycle-render-fixture.json'), 'utf8'));
await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatView } from './src/renderer/components/ChatView';
let state = ${JSON.stringify(state)};
const initial = JSON.stringify(state);
let bot = state.bots.find(b => b.name === 'Rusty')!;
const root = createRoot(document.getElementById('root')!);
(window as any).relay = { listSkills: async () => [], listModels: async () => [], listMcpConnections: async () => [], listProjects: async () => [], listTickets: async () => [], listCommands: async () => [], onEvent: () => () => {} };
const render = () => root.render(<ChatView bot={bot as any} state={state as any} messages={state.messages[bot.id]} accentMode="bot" spellcheck={false} detailsOpen={false}
  onToggleDetails={() => {}} onViewSkill={() => {}} onOpenBot={() => {}} onReviewMemory={() => {}} />);
(window as any).fixture = {
  legacy() { state = JSON.parse(initial); for (const rows of Object.values(state.messages)) for (const m of rows as any[]) delete m.workLifecycle; bot = state.bots.find(b => b.name === 'Rusty')!; render(); },
  resume() { state = JSON.parse(initial); bot = state.bots.find(b => b.name === 'Rusty')!; const last = state.messages[bot.id].filter(m => m.workLifecycle).at(-1)!; const next = structuredClone(last); next.id = next.id.replace(':10:', ':11:'); next.workLifecycle!.revision = 11; next.workLifecycle!.state = 'waiting'; next.workLifecycle!.cause = 'approval-wait'; next.text = 'Rusty: Lifecycle status fix \\u2014 waiting. Waiting for user approval'; state.messages[bot.id].push(next); render(); },
  authored() { state.messages[bot.id].push({ id: 'authored', botId: bot.id, sessionId: bot.activeSessionId, role: 'assistant', text: 'Rusty: Lifecycle status fix \\u2014 waiting. Waiting for user approval', createdAt: Date.now() } as any); render(); },
  otherSession() { bot = { ...bot, activeSessionId: 'unrelated-session' }; render(); },
};
render();
` }, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', outfile: path.join(fixture, 'ui.js') });
fs.writeFileSync(path.join(fixture, 'ui.html'), '<!doctype html><html><body><div id="root"></div><script src="ui.js"></script></body></html>');
fs.writeFileSync(path.join(fixture, 'boot.cjs'), `
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
app.setPath('userData', ${JSON.stringify(path.join(fixture, 'profile'))});
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false, nodeIntegration: false } });
  const evaluate = code => window.webContents.executeJavaScript(code);
  const wait = async expression => { for (let i = 0; i < 150; i++) { if (await evaluate(expression)) return; await new Promise(r => setTimeout(r, 20)); } throw Error('Timed out: ' + expression + '\\n' + await evaluate('document.body.innerText')); };
  try {
    await window.loadFile(${JSON.stringify(path.join(fixture, 'ui.html'))});
    await wait('document.querySelectorAll(".work-status").length === 1');
    assert.equal(await evaluate('document.body.innerText.includes("INTERNAL SUPERVISION SECRET FIXTURE")'), false);
    assert.equal(await evaluate('document.body.innerText.includes("Relay supervision: authored lookalike")'), true);
    assert.equal(await evaluate('document.body.innerText.includes("Substantive review result preserved")'), true);
    assert.equal(await evaluate('document.body.innerText.includes("Substantive error preserved")'), true);
    assert.equal(await evaluate('document.querySelectorAll(".request-panel--chat").length'), 5);
    assert.equal(await evaluate('document.querySelectorAll(".work-status li").length'), 10);
    assert.equal(await evaluate('Array.from(document.querySelectorAll(".event-line:not(.work-status)")).filter(el => el.textContent.includes("Lifecycle status fix")).length'), 0);
    assert.ok(await evaluate('document.querySelector(".work-status summary").textContent.endsWith("running")'));
    await evaluate('document.querySelector(".work-status summary").click()');
    assert.equal(await evaluate('document.querySelector(".work-status").open'), true);
    await evaluate('window.fixture.resume()');
    await wait('document.querySelectorAll(".work-status li").length === 11');
    assert.equal(await evaluate('document.querySelectorAll(".work-status").length'), 1);
    assert.equal(await evaluate('document.querySelector(".work-status").open'), true, 'stable key preserves expanded diagnostics');
    assert.ok(await evaluate('document.querySelector(".work-status summary").textContent.includes("Waiting for user approval")'));
    await window.reload();
    await wait('document.querySelectorAll(".work-status li").length === 10');
    assert.equal(await evaluate('document.body.innerText.includes("INTERNAL SUPERVISION SECRET FIXTURE")'), false);
    assert.equal(await evaluate('document.body.innerText.includes("Relay supervision: authored lookalike")'), true);
    await evaluate('window.fixture.legacy()');
    await wait('document.querySelectorAll(".work-status li").length === 10');
    assert.equal(await evaluate('document.querySelectorAll(".work-status").length'), 1);
    assert.equal(await evaluate('document.querySelectorAll(".request-panel--chat").length'), 5);
    await evaluate('window.fixture.authored()');
    await wait('document.querySelectorAll(".bubble--bot").length === 2');
    await evaluate('window.fixture.otherSession()');
    await wait('document.querySelectorAll(".work-status").length === 0');
    console.log('PASS: real ChatView renders one updating indicator, five approval cards, expandable diagnostics, safe historical folding, authored text and session isolation; reload preserves presentation.');
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const electron = process.platform === 'win32' ? 'electron.exe' : 'electron';
const result = spawnSync(path.resolve('node_modules/electron/dist', electron), [path.join(fixture, 'boot.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 30000 });
process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
assert.equal(result.error, undefined); assert.equal(result.status, 0);
