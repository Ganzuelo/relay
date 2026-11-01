// Real ChatView in a hidden Electron test window. No production app or profile is launched.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
const scratch = path.resolve('scratch');
const fixture = fs.mkdtempSync(path.join(scratch, 'work-lifecycle-ui-'));
const captures = path.join(scratch, 'work-history-evidence');
fs.mkdirSync(captures, { recursive: true });
const state = JSON.parse(fs.readFileSync(path.join(scratch, 'work-lifecycle-render-fixture.json'), 'utf8'));
await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatView } from './src/renderer/components/ChatView';
import './src/renderer/styles/tokens.css';
import './src/renderer/styles/app.css';
import './src/renderer/styles/appearance.css';
let state = ${JSON.stringify(state)};
const initial = JSON.stringify(state);
let bot = state.bots.find(b => b.name === 'Rusty')!;
const root = createRoot(document.getElementById('root')!);
(window as any).relay = { listSkills: async () => [], listModels: async () => [], listMcpConnections: async () => [], listProjects: async () => [], listTickets: async () => [], listCommands: async () => [], onEvent: () => () => {} };
const render = () => root.render(<ChatView bot={bot as any} state={state as any} messages={state.messages[bot.id]} accentMode="bot" spellcheck={false} detailsOpen={false}
  onToggleDetails={() => {}} onViewSkill={() => {}} onOpenBot={id => { (window as any).openedBot = id; }} onReviewMemory={() => {}} />);
(window as any).fixture = {
  coordinator() { state = JSON.parse(initial); const worker = state.bots.find(b => b.name === 'Rusty')!; bot = state.bots.find(b => b.id !== worker.id)!; render(); },
  multiple() {
    const worker = state.bots.find(b => b.name === 'Rusty')!;
    const original = state.messages[bot.id].find(m => m.workLifecycle)!;
    for (let i = 0; i < 3; i++) {
      const session = structuredClone(worker.sessions.find(s => s.id === original.workLifecycle.ownerSessionId)!);
      session.id = 'extra-session-' + i; session.contract.progress.id = 'extra-' + i; worker.sessions.push(session);
      const next = structuredClone(original); next.workLifecycle.assignmentId = 'extra-' + i;
      next.workLifecycle.ownerSessionId = session.id;
      next.id = 'work:extra-' + i + ':' + next.workLifecycle.revision + ':' + bot.id;
      state.messages[bot.id].push(next);
    }
    const peer = structuredClone(worker); peer.id = 'second-peer'; peer.name = 'Bluey'; state.bots.push(peer); state.messages[peer.id] = [];
    const next = structuredClone(original); next.workLifecycle.ownerId = peer.id; next.workLifecycle.assignmentId = 'second-peer';
    next.id = 'work:second-peer:' + next.workLifecycle.revision + ':' + bot.id; state.messages[bot.id].push(next);
    render();
  },
  rerender() { render(); },
  restoreTask() { bot = state.bots.find(b => b.id === bot.id)!; render(); },
  legacy() { state = JSON.parse(initial); for (const rows of Object.values(state.messages)) for (const m of rows as any[]) delete m.workLifecycle; bot = state.bots.find(b => b.name === 'Rusty')!; render(); },
  resume() { state = JSON.parse(initial); bot = state.bots.find(b => b.name === 'Rusty')!; const last = state.messages[bot.id].filter(m => m.workLifecycle).at(-1)!; const next = structuredClone(last); next.id = next.id.replace(':10:', ':11:'); next.workLifecycle!.revision = 11; next.workLifecycle!.state = 'waiting'; next.workLifecycle!.cause = 'approval-wait'; next.text = 'Rusty: Lifecycle status fix \\u2014 waiting. Waiting for user approval'; state.messages[bot.id].push(next); render(); },
  authored() { state.messages[bot.id].push({ id: 'authored', botId: bot.id, sessionId: bot.activeSessionId, role: 'assistant', text: 'Rusty: Lifecycle status fix \\u2014 waiting. Waiting for user approval', createdAt: Date.now() } as any); render(); },
  otherSession() { bot = { ...bot, activeSessionId: 'unrelated-session' }; render(); },
  pending() { state = JSON.parse(initial); const worker = bot = state.bots.find(b => b.name === 'Rusty')!; state.messages[worker.id].find(m => m.approval)!.approval!.status = 'pending'; bot = state.bots.find(b => b.id !== worker.id)!; (window as any).expectedBot = worker.id; render(); },
};
render();
` }, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', outfile: path.join(fixture, 'ui.js') });
fs.writeFileSync(path.join(fixture, 'ui.html'), '<!doctype html><html><head><link rel="stylesheet" href="ui.css"><style>html,body,#root{height:100%;margin:0}#root{display:flex}</style></head><body><div id="root"></div><script src="ui.js"></script></body></html>');
fs.writeFileSync(path.join(fixture, 'boot.cjs'), `
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
app.setPath('userData', ${JSON.stringify(path.join(fixture, 'profile'))});
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, height: 1000, webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: false, nodeIntegration: false } });
  const evaluate = code => window.webContents.executeJavaScript(code);
  const wait = async expression => { for (let i = 0; i < 150; i++) { if (await evaluate(expression)) return; await new Promise(r => setTimeout(r, 20)); } throw Error('Timed out: ' + expression + '\\n' + await evaluate('document.body.innerText')); };
  try {
    await window.loadFile(${JSON.stringify(path.join(fixture, 'ui.html'))});
    await wait('document.body.innerText.includes("Task history with")');
    // Multiple assignments share a peer destination. Count controls, not matching transcript text.
    await evaluate('window.fixture.coordinator()');
    await wait('Array.from(document.querySelectorAll("button")).some(b => b.textContent === "Task history with Rusty")');
    await evaluate('window.fixture.multiple()');
    await wait('Array.from(document.querySelectorAll("button")).some(b => b.textContent === "Task history with Bluey")');
    for (const width of [1100, 420]) {
      window.setSize(width, 1000);
      for (let pass = 0; pass < 3; pass++) {
        await evaluate('window.fixture.rerender()');
        await new Promise(r => setTimeout(r, 30));
        for (const peer of ['Rusty', 'Bluey']) {
          const buttons = 'Array.from(document.querySelectorAll("button")).filter(b => b.textContent === ' + JSON.stringify('Task history with ' + peer) + ')';
          assert.equal(await evaluate(buttons + '.length'), 1, peer + ' has one mounted history control');
          assert.equal(await evaluate(buttons + '.filter(b => !b.closest("[inert]") && b.getClientRects().length && b.tabIndex >= 0).length'), 1);
        }
      }
      for (const peer of ['Rusty', 'Bluey']) assert.equal(await evaluate('document.querySelectorAll(' + JSON.stringify('nav[aria-label="Private task history with ' + peer + '"]') + ').length'), 1);
      await evaluate('document.querySelector(".transcript").scrollTop = document.querySelector(".transcript").scrollHeight');
      await new Promise(r => setTimeout(r, 100));
      fs.writeFileSync(path.join(${JSON.stringify(captures)}, 'history-' + width + '.png'), (await window.webContents.capturePage()).toPNG());
      await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Task history with Rusty").click()');
      await wait('document.querySelectorAll(".pair-view .work-status li").length === 13');
      assert.equal(await evaluate('Array.from(document.querySelectorAll("button")).filter(b => b.textContent.startsWith("Task history with") && !b.closest("[inert]")).length'), 0);
      await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Close chat").click()');
      await wait('document.querySelectorAll(".pair-view").length === 0');
      await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Task history with Bluey").click()');
      await wait('document.querySelector(".pair-view")?.getAttribute("aria-label").includes("Bluey")');
      await evaluate('window.fixture.otherSession()');
      await wait('document.querySelectorAll(".pair-view").length === 0');
      assert.equal(await evaluate('Array.from(document.querySelectorAll("button")).filter(b => b.textContent.startsWith("Task history with")).length'), 0);
      await evaluate('window.fixture.restoreTask()');
      await wait('Array.from(document.querySelectorAll("button")).filter(b => b.textContent.startsWith("Task history with")).length === 2');
      assert.equal(await evaluate('document.querySelectorAll(".pair-view").length'), 0, 'switching back must not resurrect a history overlay');
    }
    await window.reload();
    await wait('document.body.innerText.includes("Task history with")');
    assert.equal(await evaluate('document.querySelectorAll(".work-status").length'), 0);
    assert.equal(await evaluate('document.body.innerText.includes("INTERNAL SUPERVISION SECRET FIXTURE")'), false);
    assert.equal(await evaluate('document.body.innerText.includes("Relay supervision: authored lookalike")'), true);
    assert.equal(await evaluate('document.body.innerText.includes("Substantive review result preserved")'), true);
    assert.equal(await evaluate('document.body.innerText.includes("Substantive error preserved")'), true);
    assert.equal(await evaluate('document.querySelectorAll(".request-panel--chat").length'), 5);
    await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("Task history with")).click()');
    await wait('document.querySelectorAll(".pair-view .work-status li").length === 10');
    assert.equal(await evaluate('Array.from(document.querySelectorAll(".event-line:not(.work-status)")).filter(el => el.textContent.includes("Lifecycle status fix")).length'), 0);
    assert.equal(await evaluate('document.querySelector(".work-status summary").textContent'), 'Task update history');
    await evaluate('document.querySelector(".work-status summary").click()');
    assert.equal(await evaluate('document.querySelector(".work-status").open'), true);
    await evaluate('window.fixture.resume()');
    await wait('document.querySelectorAll(".work-status li").length === 11');
    assert.equal(await evaluate('document.querySelectorAll(".work-status").length'), 1);
    assert.equal(await evaluate('document.querySelector(".work-status").open'), true, 'stable key preserves expanded diagnostics');
    assert.ok(await evaluate('document.querySelector(".work-status li:last-child").textContent.includes("Waiting for user approval")'));
    await window.reload();
    await wait('document.body.innerText.includes("Task history with")');
    assert.equal(await evaluate('document.querySelectorAll(".work-status").length'), 0);
    assert.equal(await evaluate('document.body.innerText.includes("INTERNAL SUPERVISION SECRET FIXTURE")'), false);
    assert.equal(await evaluate('document.body.innerText.includes("Relay supervision: authored lookalike")'), true);
    await evaluate('window.fixture.legacy()');
    await wait('document.body.innerText.includes("Task history with")');
    assert.equal(await evaluate('document.querySelectorAll(".work-status").length'), 0);
    assert.equal(await evaluate('document.querySelectorAll(".request-panel--chat").length'), 5);
    await evaluate('window.fixture.authored()');
    await wait('document.querySelectorAll(".bubble--bot").length === 2');
    // The link sits at its first lifecycle record in the timeline, so later messages render below it.
    assert.equal(await evaluate('Array.from(document.querySelectorAll(".bubble--bot")).at(-1).compareDocumentPosition(document.querySelector("nav.exchange-line")) & Node.DOCUMENT_POSITION_PRECEDING'), 2);
    await evaluate('window.fixture.otherSession()');
    await wait('document.querySelectorAll(".work-status").length === 0');
    await evaluate('window.fixture.pending()');
    await wait('document.body.innerText.includes("needs your approval")');
    await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Review").click()');
    assert.equal(await evaluate('window.openedBot === window.expectedBot'), true, 'coordinator Review opens the approving worker directly');
    console.log('PASS: one history control per peer across multiple assignments, wide/narrow, rerenders, close/reopen, reload and task switching; private diagnostics and direct approval Review retained.');
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const electron = process.platform === 'win32' ? 'electron.exe' : 'electron';
const result = spawnSync(path.resolve('node_modules/electron/dist', electron), [path.join(fixture, 'boot.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 30000 });
process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
assert.equal(result.error, undefined); assert.equal(result.status, 0);
