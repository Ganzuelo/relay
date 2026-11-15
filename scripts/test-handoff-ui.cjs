// Real Electron window: task handoffs are compact agent-message lines, not cards. A handoff_task line, a legacy
// (exchange-record) handoff and an ordinary message share one presentation; the checkpoint and ownership open in the
// pair view; agent navigation works; the recipient sees "Task from"; narrow and wide layouts don't overflow.
// Hidden window, temporary profile, no model calls.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const cwd = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(cwd, 'scratch'), { recursive: true });
const profile = fs.mkdtempSync(path.join(cwd, 'scratch', 'handoff-ui-'));
const delay = ms => new Promise(r => setTimeout(r, ms));
async function wait(fn, label) { for (let i = 0; i < 150; i++) { try { const r = await fn(); if (r) return r; } catch {} await delay(100); } throw Error('Timed out: ' + label); }

let electron, ws, send, evaluate;
async function launch(fixture) {
  fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true });
  electron = spawn(path.join(cwd, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'), [fixture, '--user-data-dir=' + profile, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'], { cwd, windowsHide: true, stdio: 'ignore', env: { ...process.env, RELAY_RENDERER: 'legacy' } });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const port = await wait(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split('\n')[0], 'debug port');
  const target = await wait(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page' && x.url.includes('/dist/renderer/index.html')), 'renderer');
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data), p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); } };
  send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  evaluate = async expression => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || 'Evaluation failed'); return r.result.value; };
  await wait(() => evaluate('!!document.querySelector(".header-pill")'), 'chat');
}
async function quit() { await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]); ws?.close(); await wait(() => electron.exitCode !== null || electron.killed, 'exit').catch(() => electron.kill()); }
const shot = async name => { const dir = path.join(cwd, 'scratch/captures'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
// The primary agent may be a pinned tile above the agent list rather than a list row.
const openChat = async (id, name) => {
  await evaluate(`(document.querySelector('[data-reorder-key="${id}"] .bot-row') ?? Array.from(document.querySelectorAll('.pin-tile')).find(t => t.textContent.includes(${JSON.stringify(name)})))?.click()`);
  await wait(() => evaluate(`document.querySelector(".header-pill")?.textContent.includes(${JSON.stringify(name)})`), name + ' chat');
};
const rows = 'Array.from(document.querySelectorAll(".transcript:not(.pair-view__transcript) .exchange-line__row")).map(r => r.innerText.replace(/\\s+/g, " ").trim())';
const noCard = async where => {
  assert.equal(await evaluate('document.querySelectorAll(".handoff-card").length'), 0, `no handoff card (${where})`);
  assert.equal(await evaluate('document.querySelector(".transcript").innerText.includes("Task handoff")'), false, `no "Task handoff" badge (${where})`);
};
const noOverflow = async where => {
  assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, `no horizontal overflow (${where})`);
  assert.ok(await evaluate('Array.from(document.querySelectorAll(".exchange-line__row")).every(r => { const b = r.getBoundingClientRect(), t = r.closest(".transcript").getBoundingClientRect(); return b.left >= t.left - 1 && b.right <= t.right + 1; })'), `rows inside the transcript (${where})`);
};

async function main() {
  const fixture = path.join(cwd, 'dist/main/handoff-ui-fixture.cjs');
  await require('esbuild').build({ entryPoints: [path.join(cwd, 'src/main/main.ts')], outfile: fixture, bundle: true, platform: 'node', format: 'cjs', packages: 'external', plugins: [{ name: 'hidden-test-window', setup(b) {
    b.onLoad({ filter: /[/\\]main[/\\]main\.ts$/ }, args => ({ contents: fs.readFileSync(args.path, 'utf8').replace('ensureStartMenuShortcut();', '').replace('  revealWindow(win);', ''), loader: 'ts', resolveDir: path.dirname(args.path) }));
  } }] });
  const base = path.join(profile, 'relay');
  fs.mkdirSync(path.join(base, 'skills'), { recursive: true });
  fs.writeFileSync(path.join(base, 'skills/sources.json'), JSON.stringify(['anthropic', 'openai'].map(id => ({ id, builtIn: true, commit: 'offline-fixture' }))));
  const now = Date.now(), A = { id: 'bandit', name: 'Bandit' }, B = { id: 'bluey', name: 'Bluey' };
  const contract = { deliverable: 'Compact handoff lines', ownerId: 'bluey', coordinatorId: 'bandit', scope: 'Chat renderer only', retained: 'Release notes', acceptance: 'No large card in chat', updatedAt: now };
  const handoff = { sessionId: 'task-1', checkpoint: { objective: 'Ship compact handoffs', decisions: '', files: 'src/renderer/components/ChatView.tsx', completed: '', remaining: 'Verify layouts' }, contract, folders: ['C:\\Projects\\relay'] };
  const summary = 'Objective: Ship compact handoffs\nRemaining: Verify layouts\nFiles: src/renderer/components/ChatView.tsx\n\nScope: Chat renderer only\nDone when: No large card in chat';
  const peer = (botId, other, direction, messageId, text, at, extra = {}) => ({ id: direction === 'out' ? messageId : messageId + ':in', botId, role: 'peer', text, createdAt: at,
    peer: { agent: other, direction, messageId, threadId: messageId, hop: 1, initiatedBy: 'primary', ...extra } });
  const bot = (b, at) => ({ ...b, label: '', avatar: { shape: 'square', color: b.id === 'bandit' ? 'blue' : 'orange' }, runtime: 'openai', model: 'fixture', skills: [], status: 'idle', unread: false, createdAt: at, lastActivityAt: at });
  fs.writeFileSync(path.join(base, 'state.json'), JSON.stringify({
    bots: [bot(A, 1), bot(B, 2)],
    messages: {
      bandit: [
        { id: 'u1', botId: 'bandit', role: 'user', text: 'Give the handoff work to Bluey', createdAt: now - 6000 },
        peer('bandit', B, 'out', 'h1', summary, now - 5000, { handoff }),
        { id: 'a1', botId: 'bandit', role: 'assistant', text: 'Handed off to Bluey.', createdAt: now - 4000 },
        peer('bandit', B, 'out', 'm1', 'Quick question about the chat files.', now - 3000),
        { id: 'a2', botId: 'bandit', role: 'assistant', text: 'Asked Bluey.', createdAt: now - 2500 },
        // A handoff from before one-way messages: an exchange record with the reply on it.
        { id: 'x1', botId: 'bandit', role: 'agent', text: '', createdAt: now - 2000, exchange: { agent: B, request: summary.replace('Ship', 'Earlier:'), reply: 'Earlier handoff done.', status: 'done', initiatedBy: 'agent', handoff } },
      ],
      bluey: [peer('bluey', A, 'in', 'h1', summary, now - 5000, { handoff }), peer('bluey', A, 'in', 'm1', 'Quick question about the chat files.', now - 3000)],
    },
    providers: { openai: { kind: 'openai', authMode: 'apiKey', baseUrl: 'http://127.0.0.1:9/v1', defaultModel: 'fixture', hasKey: false, status: 'unconfigured' } },
    settings: { onboarded: true, primaryIntroSeen: true, primaryAgentId: 'bandit', userName: 'Test', notificationSound: false, memory: false, skillAutonomy: 'suggest', spellcheck: false },
  }));

  await launch(fixture);
  await openChat('bandit', 'Bandit');
  await wait(async () => (await evaluate(rows)).length === 4, 'four agent lines');
  // One compact line per handoff, the same presentation as an ordinary message; the legacy record matches.
  assert.deepEqual(await evaluate(rows), ['Handed off task to Bluey', 'Messaged Bluey', 'Handed off task to Bluey', 'Report from Bluey']);
  await noCard('sender');
  assert.equal(await evaluate('new Set(Array.from(document.querySelectorAll(".transcript .exchange-line")).map(l => l.className)).size'), 1, 'handoff and message lines share one style');
  assert.equal(await evaluate('document.querySelector(".exchange-line__row").getAttribute("aria-label")'), 'Handed off task to Bluey. Open the conversation between Bandit and Bluey');
  // Ordinary assistant text is unaffected.
  assert.ok(await evaluate('document.querySelector(".transcript").innerText.includes("Handed off to Bluey.")'));

  for (const [width, name] of [[1400, 'wide'], [480, 'narrow']]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await delay(250);
    await noOverflow(name);
    await shot(`handoff-lines-${name}.png`);
  }
  await send('Emulation.clearDeviceMetricsOverride');

  // Keyboard: the handoff line is a button; Enter opens the pair view at the checkpoint, with ownership details.
  await evaluate('document.querySelector(".exchange-line__row").focus()');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await wait(() => evaluate('!!document.querySelector(".pair-view")'), 'pair view');
  const pair = await evaluate('document.querySelector(".pair-view").innerText');
  for (const text of ['Ship compact handoffs', 'Verify layouts', 'Chat renderer only', 'No large card in chat']) assert.ok(pair.includes(text), text);
  assert.ok(await evaluate('document.querySelector(".pair-view .is-focused")?.innerText.includes("Ship compact handoffs")'), 'opens at the handoff');
  await shot('handoff-pair-view.png');
  // Agent navigation: the pair header opens the receiving agent's chat.
  await evaluate('document.querySelector(".header-pill__peer").click()');
  await wait(() => evaluate('!document.querySelector(".pair-view") && document.querySelector(".header-pill")?.textContent.includes("Bluey")'), "Bluey's chat");

  // The recipient sees one compact "Task from" line too.
  await wait(async () => (await evaluate(rows)).length >= 2, 'recipient lines');
  assert.deepEqual(await evaluate(rows), ['Task from Bandit', 'Message from Bandit']);
  await noCard('recipient');
  await shot('handoff-recipient.png');
  console.log('Passed: handoff_task and legacy handoffs are one compact line each, styled like agent messages, no Task handoff card (sender and recipient); keyboard opens the pair view at the checkpoint with ownership details; pair header opens the agent; narrow (480px) and wide (1400px) without overflow.');
  await quit();
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { ws?.close(); if (electron && electron.exitCode === null) electron.kill(); });
