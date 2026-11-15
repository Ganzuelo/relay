// Real Electron window: audio cards in each state, keyboard playback, one take at a time, seeking, retry errors,
// and playback from Relay's local copy after reload and a full restart. Hidden window, temporary profile, no vendor calls.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const cwd = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(cwd, 'scratch'), { recursive: true });
const profile = fs.mkdtempSync(path.join(cwd, 'scratch', 'audio-ui-'));
const delay = ms => new Promise(r => setTimeout(r, ms));
async function wait(fn, label) { for (let i = 0; i < 150; i++) { try { const r = await fn(); if (r) return r; } catch {} await delay(100); } throw Error('Timed out: ' + label); }

/** A real, decodable 16-bit mono WAV tone. */
function wav(seconds, hz) {
  const rate = 8000, n = rate * seconds, data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * hz * i / rate) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'latin1'); h.write('fmt ', 12, 'latin1');
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

let electron, ws, send, evaluate;
async function launch(fixture) {
  fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true }); // a restart must not read the last run's port
  electron = spawn(path.join(cwd, 'node_modules/electron/dist/electron.exe'), [fixture, '--user-data-dir=' + profile, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'], { cwd, windowsHide: true, stdio: 'ignore', env: { ...process.env, RELAY_RENDERER: 'legacy' } });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const port = await wait(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split('\n')[0], 'debug port');
  const target = await wait(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page' && x.url.includes('/dist/renderer/index.html')), 'renderer');
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data), p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); } };
  send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  evaluate = async expression => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || 'Evaluation failed'); return r.result.value; };
  await wait(() => evaluate('!!document.querySelector(".header-pill")'), 'chat');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }); // the hidden window never has OS focus
  await openChat();
}
/** Focus a control by its accessible name and check it took focus, so key presses land on it. */
const focus = async label => {
  await evaluate(`document.querySelector('[aria-label="${label}"]').focus()`);
  assert.equal(await evaluate('document.activeElement?.getAttribute("aria-label")'), label);
};
// The primary agent may be a pinned tile above the agent list rather than a list row.
const openChat = async () => {
  await evaluate(`(document.querySelector('[data-reorder-key="audio-test"] .bot-row') ?? Array.from(document.querySelectorAll('.pin-tile')).find(t => t.textContent.includes('Bandit')))?.click()`);
  await wait(() => evaluate('document.querySelectorAll(".audio-card").length === 3'), 'audio cards');
};
async function quit() { await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]); ws?.close(); await wait(() => electron.exitCode !== null || electron.killed, 'exit').catch(() => electron.kill()); }
const shot = async name => { const dir = path.join(cwd, 'scratch/captures'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
// Real key presses: Enter and Space carry text (that is what activates a button); arrows are raw keys.
const key = async (k, code) => {
  const text = { Enter: '\r', ' ': ' ' }[k], windowsVirtualKeyCode = { Enter: 13, ' ': 32, ArrowRight: 39 }[k];
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode, ...(text ? { text, unmodifiedText: text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode });
};
const players = 'Array.from(document.querySelectorAll(".audio-card audio")).map(a => ({ paused: a.paused, t: a.currentTime, d: a.duration, src: a.src }))';

async function main() {
  const fixture = path.join(cwd, 'dist/main/audio-ui-fixture.cjs');
  await require('esbuild').build({ entryPoints: [path.join(cwd, 'src/main/main.ts')], outfile: fixture, bundle: true, platform: 'node', format: 'cjs', packages: 'external', plugins: [{ name: 'hidden-test-window', setup(b) {
    b.onLoad({ filter: /[/\\]main[/\\]main\.ts$/ }, args => ({ contents: fs.readFileSync(args.path, 'utf8').replace('ensureStartMenuShortcut();', '').replace('  revealWindow(win);', ''), loader: 'ts', resolveDir: path.dirname(args.path) }));
  } }] });
  const base = path.join(profile, 'relay');
  fs.mkdirSync(path.join(base, 'skills'), { recursive: true }); fs.mkdirSync(path.join(base, 'audio'), { recursive: true });
  fs.writeFileSync(path.join(base, 'skills/sources.json'), JSON.stringify(['anthropic', 'openai'].map(id => ({ id, builtIn: true, commit: 'offline-fixture' }))));
  const f1 = '0a1b2c3d-0000-4000-8000-000000000001', f2 = '0a1b2c3d-0000-4000-8000-000000000002';
  fs.writeFileSync(path.join(base, 'audio', f1), wav(3, 440)); fs.writeFileSync(path.join(base, 'audio', f2), wav(4, 660));
  const now = Date.now();
  const msg = (id, audio, at) => ({ id, botId: 'audio-test', role: 'audio', text: 'Generated audio', createdAt: at, audio });
  fs.writeFileSync(path.join(base, 'state.json'), JSON.stringify({
    bots: [{ id: 'audio-test', name: 'Bandit', label: '', avatar: { shape: 'square', color: 'blue' }, runtime: 'openai', model: 'fixture', skills: [], status: 'idle', unread: false, createdAt: 1, lastActivityAt: 1 }],
    messages: { 'audio-test': [
      { id: 'u1', botId: 'audio-test', role: 'user', text: 'Narrate the test line', createdAt: now - 3000 },
      msg('done', { key: 'e:flow:F1', connectionId: 'e', source: 'ElevenLabs', title: 'Generated audio', text: "Hey Josh, it's Bandit. Here's a quick voice narration test from Relay.", status: 'completed',
        takes: [{ id: 'g1', status: 'ready', fileId: f1, mime: 'audio/wav', durationSecs: 3, voice: 'George - Warm, Captivating Storyteller', model: 'eleven_v4' }, { id: 'g2', status: 'ready', fileId: f2, mime: 'audio/wav', durationSecs: 4, voice: 'George - Warm, Captivating Storyteller', model: 'eleven_v4' }] }, now - 2000),
      msg('gen', { key: 'e:flow:F2', connectionId: 'e', source: 'ElevenLabs', title: 'Generated audio', status: 'generating', takes: [{ id: 'p1', status: 'pending' }, { id: 'p2', status: 'pending' }] }, now - 1000),
      msg('part', { key: 'e:flow:F3', connectionId: 'e', source: 'ElevenLabs', title: 'Generated audio', status: 'partial',
        takes: [{ id: 'r1', status: 'ready', fileId: f1, mime: 'audio/wav', durationSecs: 3 }, { id: 'x1', status: 'failed', error: 'The audio link has expired or is no longer accessible.' }] }, now),
    ] },
    providers: { openai: { kind: 'openai', authMode: 'apiKey', baseUrl: 'http://127.0.0.1:9/v1', defaultModel: 'fixture', hasKey: false, status: 'unconfigured' } },
    settings: { onboarded: true, primaryIntroSeen: true, primaryAgentId: 'audio-test', userName: 'Test', notificationSound: false, memory: false, skillAutonomy: 'suggest', spellcheck: false },
  }));

  await launch(fixture);
  // States and labels
  const statuses = await evaluate('Array.from(document.querySelectorAll(".audio-card__status")).map(s => s.textContent)');
  assert.deepEqual(statuses, ['2 takes', 'Generating 2 takes…', '1 of 2 takes ready']);
  assert.match(await evaluate('document.querySelectorAll(".audio-card")[1].textContent'), /Waiting for ElevenLabs\. When Bandit checks the status, this card updates\./);
  assert.match(await evaluate('document.querySelectorAll(".audio-card")[2].textContent'), /expired.*Retry/s);
  const labels = await evaluate('Array.from(document.querySelectorAll(".audio-card button, .audio-card input")).map(e => e.getAttribute("aria-label"))');
  for (const l of ['Play Take 1', 'Seek Take 1', 'Download Take 1', 'Play Take 2', 'Seek Take 2', 'Download Take 2', 'Retry download of Take 2']) assert.ok(labels.includes(l), l);
  await wait(async () => (await evaluate(players)).slice(0, 2).every(p => Math.round(p.d) > 0), 'metadata from local copy');
  assert.deepEqual((await evaluate(players)).slice(0, 2).map(p => Math.round(p.d)), [3, 4]);
  assert.ok((await evaluate(players)).every(p => p.src.startsWith('relay-audio://file/') && p.paused), 'click-to-play: nothing autoplays, all from relay-audio:');
  await shot('audio-cards.png');

  // Keyboard: focus Play Take 1 and press Enter.
  await focus('Play Take 1');
  await key('Enter', 'Enter');
  await wait(async () => { const p = await evaluate(players); return !p[0].paused && p[0].t > 0.2; }, 'take 1 plays');
  assert.ok(await evaluate('!!document.querySelector(\'[aria-label="Pause Take 1"]\')'), 'label switches to Pause');
  await shot('audio-playing.png');
  // Space on Take 2 starts it and pauses Take 1: takes never play together.
  await focus('Play Take 2');
  await key(' ', 'Space');
  await wait(async () => { const p = await evaluate(players); return p[0].paused && !p[1].paused; }, 'take 2 plays alone');
  // Partial card's ready take also pauses Take 2.
  await evaluate('document.querySelectorAll(".audio-card")[2].querySelector(".audio-player__toggle").click()');
  await wait(async () => { const p = await evaluate(players); return p.filter(x => !x.paused).length === 1 && !p[2].paused; }, 'one player across cards');
  await evaluate('document.querySelectorAll(".audio-card")[2].querySelector(".audio-player__toggle").click()');
  await wait(async () => (await evaluate(players)).every(p => p.paused), 'pause');
  // Seek with the keyboard: arrow keys on the range move the playhead.
  await focus('Seek Take 1');
  await key('ArrowRight', 'ArrowRight'); await key('ArrowRight', 'ArrowRight');
  await wait(async () => Math.round((await evaluate(players))[0].t) === 2, 'keyboard seek to 2s');
  assert.match(await evaluate('document.querySelector(\'[aria-label="Seek Take 1"]\').getAttribute("aria-valuetext")'), /^0:02 of 0:03$/);
  // Retry without a link from this session explains what to do and doesn't start anything.
  await evaluate('document.querySelector(\'[aria-label="Retry download of Take 2"]\').click()');
  await wait(() => evaluate('document.querySelector(".audio-card [role=alert]")?.textContent.includes("Ask Bandit to check the generation status again")'), 'retry guidance');
  await shot('audio-retry.png');
  assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, 'no horizontal overflow');

  // Reload, then a full restart: the cards and local copies still play (no remote links exist anywhere).
  await send('Page.reload');
  await wait(() => evaluate('!!document.querySelector(".header-pill")'), 'reloaded');
  await openChat();
  await quit();
  await launch(fixture);
  await evaluate('document.querySelector(\'[aria-label="Play Take 2"]\').click()');
  await wait(async () => { const p = await evaluate(players); return !p[1].paused && p[1].t > 0.2; }, 'plays after restart');
  await shot('audio-after-restart.png');
  console.log('Passed: completed/generating/partial cards, accessible labels, click-to-play (no autoplay), keyboard play (Enter/Space), one take at a time across cards, keyboard seek with aria-valuetext, retry guidance, no overflow, reload and full restart playback from local copies. Zero vendor calls.');
  await quit();
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { ws?.close(); if (electron && electron.exitCode === null) electron.kill(); });
