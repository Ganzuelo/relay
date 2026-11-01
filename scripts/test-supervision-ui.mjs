// Actual ChatView and MessageQueue, isolated Electron profile, no Relay instance or vendor transport.
// Optional --before=<verified commit> captures the same fixture using those two historical sources.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const scratch = path.resolve('scratch');
const fixture = fs.mkdtempSync(path.join(scratch, 'supervision-ui-'));
const captures = path.join(scratch, 'supervision-evidence');
fs.mkdirSync(captures, { recursive: true });
const state = JSON.parse(fs.readFileSync(path.join(scratch, 'supervision-render-fixture.json'), 'utf8'));
const baseline = process.argv.find(a => a.startsWith('--before='))?.slice(9);
for (const version of [...baseline ? ['before'] : [], 'after']) {
  const out = path.join(fixture, version);
  fs.mkdirSync(out);
  await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatView } from './src/renderer/components/ChatView';
import './src/renderer/styles/tokens.css';
import './src/renderer/styles/app.css';
import './src/renderer/styles/appearance.css';
const state = ${JSON.stringify(state)};
let bot = state.bots.find(b => b.name === 'Rusty')!;
const root = createRoot(document.getElementById('root')!);
(window as any).relay = { listSkills: async () => [], listModels: async () => [], listMcpConnections: async () => [], listProjects: async () => [], listTickets: async () => [], listCommands: async () => [], onEvent: () => () => {} };
const render = () => root.render(<ChatView bot={bot as any} state={state as any} messages={state.messages[bot.id]} accentMode="bot" spellcheck={false} detailsOpen={false} onToggleDetails={() => {}} onViewSkill={() => {}} onOpenBot={() => {}} onReviewMemory={() => {}} />);
(window as any).otherTask = () => { bot = { ...bot, activeSessionId: 'unrelated' }; render(); };
render();
` }, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', outfile: path.join(out, 'ui.js'),
    plugins: version === 'before' ? [{ name: 'verified-before-sources', setup(b) {
      b.onLoad({ filter: /[\\/](workLifecycle\.ts|MessageQueue\.tsx)$/ }, args => {
        const file = path.relative(process.cwd(), args.path).replaceAll('\\', '/');
        const result = spawnSync('git', ['show', `${baseline}:${file}`], { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        return { contents: result.stdout, loader: file.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: path.dirname(args.path) };
      });
    } }] : [],
  });
  fs.writeFileSync(path.join(out, 'ui.html'), '<!doctype html><html><head><link rel="stylesheet" href="ui.css"><style>html,body,#root{height:100%;margin:0}#root{display:flex}</style></head><body><div id="root"></div><script src="ui.js"></script></body></html>');
}
fs.writeFileSync(path.join(fixture, 'boot.cjs'), `
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
app.setPath('userData', ${JSON.stringify(path.join(fixture, 'profile'))});
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 1100, height: 1000, webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: false, nodeIntegration: false } });
  const evaluate = async code => { try { return await window.webContents.executeJavaScript(code); } catch (error) { throw new Error(code + ': ' + error.message); } };
  const wait = async expression => { for (let i = 0; i < 150; i++) { if (await evaluate(expression)) return; await new Promise(r => setTimeout(r, 20)); } throw Error('Timed out: ' + expression); };
  const capture = async () => {
    for (let attempt = 0; ; attempt++) {
      try { return (await window.webContents.capturePage()).toPNG(); }
      catch (error) {
        if (attempt >= 4 || !String(error).includes('UnknownVizError')) throw error;
        window.webContents.invalidate();
        await new Promise(r => setTimeout(r, 150));
      }
    }
  };
  try {
    for (const version of ${JSON.stringify([...baseline ? ['before'] : [], 'after'])}) {
      await window.loadFile(path.join(${JSON.stringify(fixture)}, version, 'ui.html'));
      await wait(version === 'before' ? 'document.querySelectorAll(".work-status").length === 1' : 'document.body.innerText.includes("Task history with")');
      const assertProjection = async () => {
        const rawQueue = await evaluate('document.documentElement.outerHTML.includes("INTERNAL QUEUE PAYLOAD")');
        const standaloneCompletion = await evaluate('Array.from(document.querySelectorAll(".event-line:not(.work-status)")).some(el => el.textContent.includes("Accepted after review"))');
        assert.equal(rawQueue, version === 'before');
        assert.equal(standaloneCompletion, version === 'before');
        assert.equal(await evaluate('document.body.innerText.includes("INTERNAL SUPERVISION SECRET FIXTURE")'), false);
        assert.equal(await evaluate('document.querySelectorAll(".work-status").length'), version === 'before' ? 1 : 0);
        assert.equal(await evaluate('document.querySelectorAll(".request-panel--chat").length'), 5);
        for (const text of ['Substantive review result preserved', 'Substantive error preserved', 'Relay supervision: authored lookalike', 'Rusty: Lifecycle status fix \u2014 complete. Accepted after review']) assert.equal(await evaluate('document.body.innerText.includes(' + JSON.stringify(text) + ')'), true);
        if (version === 'after') {
          assert.equal(await evaluate('document.querySelectorAll(".event-line").length && Array.from(document.querySelectorAll(".event-line")).some(el => el.textContent.includes("Lifecycle status fix"))'), false);
          assert.equal(await evaluate('document.querySelectorAll(".message-queue__steer, .message-queue__editor").length'), 0);
        }
      };
      for (const width of [1100, 420]) {
        window.setSize(width, 1000);
        await assertProjection();
        await evaluate('document.querySelector(".transcript").scrollTop = document.querySelector(".transcript").scrollHeight');
        await new Promise(r => setTimeout(r, 100));
        fs.writeFileSync(path.join(${JSON.stringify(captures)}, version + '-' + width + '.png'), await capture());
      }
      if (version === 'after') {
        await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("Task history with")).click()');
        await wait('document.querySelectorAll(".pair-view .work-status li").length === 12');
      }
      await evaluate('document.querySelector(".work-status summary").click()');
      assert.equal(await evaluate('document.querySelector(".work-status").open'), true);
      if (version === 'after') {
        await evaluate('document.querySelector(".transcript").scrollTop = document.querySelector(".transcript").scrollHeight');
        fs.writeFileSync(path.join(${JSON.stringify(captures)}, 'after-diagnostics.png'), await capture());
        await window.reload(); await wait('document.body.innerText.includes("Task history with")'); await assertProjection();
        await evaluate('window.otherTask()'); await wait('document.querySelectorAll(".work-status").length === 0');
      }
    }
    console.log('PASS actual renderer: narrow/wide, raw queue DOM/ARIA/title exclusion, automatic review/completion folded, diagnostics, approvals, authored results/errors/lookalikes and reload/task isolation.');
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const result = spawnSync(path.resolve('node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'), [path.join(fixture, 'boot.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 30000 });
process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
assert.equal(result.error, undefined); assert.equal(result.status, 0);
console.log(`UI evidence: ${captures}`);
