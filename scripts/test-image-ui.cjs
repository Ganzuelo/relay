// Real Electron window: image cards in each state display Relay's local copies with Download buttons,
// retry guidance, and a markdown image link in an agent reply renders inline instead of as a link.
// Hidden window, temporary profile, no vendor calls.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), zlib = require('node:zlib');
const { spawn } = require('node:child_process');
// Running this from inside an Electron-hosted terminal inherits ELECTRON_RUN_AS_NODE, which would
// make the spawned Electron run the fixture as plain Node instead of opening a window.
delete process.env.ELECTRON_RUN_AS_NODE;
const cwd = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(cwd, 'scratch'), { recursive: true });
const profile = fs.mkdtempSync(path.join(cwd, 'scratch', 'image-ui-'));
const delay = ms => new Promise(r => setTimeout(r, ms));
async function wait(fn, label) { for (let i = 0; i < 150; i++) { try { const r = await fn(); if (r) return r; } catch {} await delay(100); } throw Error('Timed out: ' + label); }

/** A real 24x16 PNG (solid colour) decodable by Chromium. */
function png(width = 24, height = 16) {
  const table = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 140)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

let electron, ws, send, evaluate;
async function launch(fixture) {
  fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true });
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
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await openChat();
}
const openChat = async () => {
  await evaluate(`(document.querySelector('[data-reorder-key="image-test"] .bot-row') ?? Array.from(document.querySelectorAll('.pin-tile')).find(t => t.textContent.includes('Bandit')))?.click()`);
  await wait(() => evaluate('document.querySelectorAll(".image-card").length === 3'), 'image cards');
};
async function quit() { await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]); ws?.close(); await wait(() => electron.exitCode !== null || electron.killed, 'exit').catch(() => electron.kill()); }
const shot = async name => { const dir = path.join(cwd, 'scratch/captures'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };

async function main() {
  const fixture = path.join(cwd, 'dist/main/image-ui-fixture.cjs');
  await require('esbuild').build({ entryPoints: [path.join(cwd, 'src/main/main.ts')], outfile: fixture, bundle: true, platform: 'node', format: 'cjs', packages: 'external', plugins: [{ name: 'hidden-test-window', setup(b) {
    b.onLoad({ filter: /[/\\]main[/\\]main\.ts$/ }, args => ({ contents: fs.readFileSync(args.path, 'utf8').replace('ensureStartMenuShortcut();', '').replace('  revealWindow(win);', ''), loader: 'ts', resolveDir: path.dirname(args.path) }));
  } }] });
  const base = path.join(profile, 'relay');
  fs.mkdirSync(path.join(base, 'skills'), { recursive: true }); fs.mkdirSync(path.join(base, 'images'), { recursive: true });
  fs.writeFileSync(path.join(base, 'skills/sources.json'), JSON.stringify(['anthropic', 'openai'].map(id => ({ id, builtIn: true, commit: 'offline-fixture' }))));
  const f1 = '0a1b2c3d-0000-4000-8000-000000000011', f2 = '0a1b2c3d-0000-4000-8000-000000000012';
  fs.writeFileSync(path.join(base, 'images', f1), png()); fs.writeFileSync(path.join(base, 'images', f2), png());
  const now = Date.now();
  const msg = (id, image, at) => ({ id, botId: 'image-test', role: 'image', text: 'Generated image', createdAt: at, image });
  fs.writeFileSync(path.join(base, 'state.json'), JSON.stringify({
    bots: [{ id: 'image-test', name: 'Bandit', label: '', avatar: { shape: 'square', color: 'blue' }, runtime: 'openai', model: 'fixture', skills: [], status: 'idle', unread: false, createdAt: 1, lastActivityAt: 1 }],
    messages: { 'image-test': [
      { id: 'u1', botId: 'image-test', role: 'user', text: 'Generate an image of a red kite', createdAt: now - 4000 },
      msg('done', { key: 'i:flow:F1', connectionId: 'i', source: 'ImageGen', service: 'OpenAI API', model: 'gpt-image-1', chatModel: 'fixture-chat', title: 'Generated image', prompt: 'a red kite over a field', status: 'completed',
        images: [{ id: 'g1', status: 'ready', fileId: f1, mime: 'image/png', width: 24, height: 16, size: 200 }, { id: 'g2', status: 'ready', fileId: f2, mime: 'image/png', width: 24, height: 16, size: 200 }] }, now - 3000),
      msg('gen', { key: 'i:flow:F2', connectionId: 'i', source: 'ImageGen', title: 'Generated image', status: 'generating', images: [{ id: 'p1', status: 'pending' }, { id: 'p2', status: 'pending' }] }, now - 2000),
      msg('part', { key: 'i:flow:F3', connectionId: 'i', source: 'ImageGen', title: 'Generated image', status: 'partial',
        images: [{ id: 'r1', status: 'ready', fileId: f1, mime: 'image/png', width: 24, height: 16 }, { id: 'x1', status: 'failed', error: 'The image link has expired or is no longer accessible.' }] }, now - 1000),
      { id: 'a1', botId: 'image-test', role: 'assistant', text: 'Here is your kite: ![a red kite](https://cdn.example/kite.png) and the file https://cdn.example/other.jpg', createdAt: now },
    ] },
    providers: { openai: { kind: 'openai', authMode: 'apiKey', baseUrl: 'http://127.0.0.1:9/v1', defaultModel: 'fixture', hasKey: false, status: 'unconfigured' } },
    settings: { onboarded: true, primaryIntroSeen: true, primaryAgentId: 'image-test', userName: 'Test', notificationSound: false, memory: false, skillAutonomy: 'suggest', spellcheck: false },
  }));

  await launch(fixture);
  const statuses = await evaluate('Array.from(document.querySelectorAll(".image-card__status")).map(s => s.textContent)');
  assert.deepEqual(statuses, ['2 images', 'Generating 2 images…', '1 of 2 images ready']);
  assert.match(await evaluate('document.querySelectorAll(".image-card")[1].textContent'), /Waiting for ImageGen\. When Bandit checks the status, this card updates\./);
  assert.match(await evaluate('document.querySelectorAll(".image-card")[0].textContent'), /OpenAI API.*gpt-image-1.*chat: fixture-chat/, 'card shows service, image model and chat model');
  assert.match(await evaluate('document.querySelectorAll(".image-card")[2].textContent'), /expired.*Retry/s);
  const labels = await evaluate('Array.from(document.querySelectorAll(".image-card button")).map(e => e.getAttribute("aria-label"))');
  for (const l of ['Download Image 1', 'Download Image 2', 'Retry download of Image 2']) assert.ok(labels.includes(l), l);
  // Ready images load from Relay's local copy and actually decode.
  const imgs = await wait(async () => { const v = await evaluate('Array.from(document.querySelectorAll(".image-card img")).map(i => ({ src: i.src, w: i.naturalWidth }))'); return v.length && v.every(x => x.w > 0) && v; }, 'local images decode');
  assert.ok(imgs.every(x => x.src.startsWith('relay-image://file/')), 'all card images are relay-image:');
  // The reported symptom: a markdown image link in an agent reply renders as an image with Download, not a link.
  // cdn.example is unreachable from the test, so each one is either still an <img> or in its couldn't-load
  // state (which keeps the Download button); it must never degrade to a bare text link.
  await wait(() => evaluate('document.querySelectorAll(".md-image").length === 2'), 'markdown images');
  const mdLabels = await evaluate('Array.from(document.querySelectorAll(".md-image button")).map(e => e.getAttribute("aria-label"))');
  assert.deepEqual(mdLabels, ['Download a red kite', 'Download image']);
  assert.equal(await evaluate('document.querySelector(".bubble--bot")?.textContent.includes("https://cdn.example/kite.png")'), false, 'the image URL is not shown as text');
  await shot('image-cards.png');
  // Retry without a link from this session explains what to do and doesn't start anything.
  await evaluate('document.querySelector(\'[aria-label="Retry download of Image 2"]\').click()');
  await wait(() => evaluate('document.querySelector(".image-card [role=alert]")?.textContent.includes("Ask Bandit to check the generation status again")'), 'retry guidance');
  assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, 'no horizontal overflow');

  // Reload, then a full restart: the cards still show Relay's local copies.
  await send('Page.reload');
  await wait(() => evaluate('!!document.querySelector(".header-pill")'), 'reloaded');
  await openChat();
  await quit();
  await launch(fixture);
  const after = await evaluate('Array.from(document.querySelectorAll(".image-card img")).map(i => i.src)');
  assert.ok(after.length === 3 && after.every(s => s.startsWith('relay-image://file/')), 'images still local after restart');
  await shot('image-after-restart.png');
  console.log('Passed: completed/generating/partial cards, Download + Retry labels, local relay-image: display, markdown image renders inline with Download (not a link), retry guidance, no overflow, reload and full restart from local copies. Zero vendor calls.');
  await quit();
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { ws?.close(); if (electron && electron.exitCode === null) electron.kill(); });
