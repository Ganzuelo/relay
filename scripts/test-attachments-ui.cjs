// Real Electron renderer/preload/main/provider flow; hidden window and temporary profile, no vendor calls.
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
// Running this from inside an Electron-hosted terminal inherits ELECTRON_RUN_AS_NODE, which would
// make the spawned Electron run the fixture as plain Node instead of opening a window.
delete process.env.ELECTRON_RUN_AS_NODE;
const cwd = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(cwd, 'scratch'), { recursive: true });
const profile = fs.mkdtempSync(path.join(cwd, 'scratch', 'attachments-ui-'));
const requests = [];
let electron, ws, server, send, evaluate;
const delay = ms => new Promise(r => setTimeout(r, ms));
async function wait(fn, label) { for (let i = 0; i < 150; i++) { try { const result = await fn(); if (result) return result; } catch {} await delay(100); } throw Error('Timed out: ' + label); }
async function main() {
  const fixture = path.join(cwd, 'dist/main/attachments-ui-fixture.cjs');
  await require('esbuild').build({ entryPoints: [path.join(cwd, 'src/main/main.ts')], outfile: fixture, bundle: true, platform: 'node', format: 'cjs', packages: 'external', plugins: [{ name: 'hidden-test-window', setup(b) {
    b.onLoad({ filter: /[/\\]main[/\\]main\.ts$/ }, args => ({ contents: fs.readFileSync(args.path, 'utf8').replace('ensureStartMenuShortcut();', '').replace('  revealWindow(win);', ''), loader: 'ts', resolveDir: path.dirname(args.path) }));
  } }] });
  server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"data":[{"id":"fixture"}]}'); return; }
    requests.push(JSON.parse(raw));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"type":"response.output_text.delta","delta":"Attachment received."}\n\ndata: {"type":"response.completed","response":{"id":"fixture"}}\n\n');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = path.join(profile, 'relay');
  fs.mkdirSync(path.join(base, 'skills'), { recursive: true });
  fs.writeFileSync(path.join(base, 'skills/sources.json'), JSON.stringify(['anthropic', 'openai'].map(id => ({ id, builtIn: true, commit: 'offline-fixture' }))));
  fs.writeFileSync(path.join(base, 'state.json'), JSON.stringify({
    bots: ['attachment-test', 'other-test'].map((id, i) => ({ id, name: i ? 'Other Agent' : 'Attachment Agent', label: '', avatar: { shape: 'square', color: 'blue' }, runtime: 'openai', model: 'fixture', skills: [], status: 'idle', unread: false, createdAt: i + 1, lastActivityAt: i + 1 })),
    messages: { 'attachment-test': [], 'other-test': [] },
    providers: { openai: { kind: 'openai', authMode: 'apiKey', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, defaultModel: 'fixture', hasKey: false, status: 'unconfigured' } },
    settings: { onboarded: true, primaryIntroSeen: true, primaryAgentId: 'attachment-test', userName: 'Test', notificationSound: false, memory: false, skillAutonomy: 'suggest', spellcheck: false },
  }));
  electron = spawn(path.join(cwd, 'node_modules/electron/dist/electron.exe'), [fixture, '--user-data-dir=' + profile, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'], { cwd, windowsHide: true, stdio: 'ignore', env: { ...process.env, RELAY_RENDERER: 'legacy' } });
  const port = await wait(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')) && fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'debug port');
  const target = await wait(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page' && x.url.includes('/dist/renderer/index.html')), 'renderer');
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data), p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); } };
  send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  evaluate = async expression => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || 'Evaluation failed'); return r.result.value; };
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  // The primary agent is pinned as a tile at the top of the sidebar, not listed as a row.
  const choose = id => evaluate(`(document.querySelector('[data-reorder-key="${id}"] .bot-row') ?? document.querySelector('.pin-tile')).click()`);
  await wait(() => evaluate('!!document.querySelector(".header-pill")'), 'chat');
  await choose('attachment-test');
  assert.equal((await evaluate('window.relay.getState()')).bots[0].id, 'attachment-test');
  await evaluate('window.relay.setProviderKey("openai", "offline-fixture")');
  // Simulate browser file transfer events using actual File/DataTransfer objects.
  await evaluate(`window.fileTransfer = () => { const dt = new DataTransfer(); dt.items.add(new File(['UI_FILE_CONTENT_456'], 'notes.md', {type:'text/plain'})); return dt; }`);
  const drag = (type, selector = '.transcript') => evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new DragEvent(${JSON.stringify(type)}, {bubbles:true,cancelable:true,dataTransfer:fileTransfer()}))`);
  await drag('dragenter'); await wait(() => evaluate('!!document.querySelector(".chat-drop-overlay")'), 'drop overlay');
  await drag('dragenter', '.transcript__inner'); await drag('dragleave', '.transcript__inner');
  assert.equal(await evaluate('!!document.querySelector(".chat-drop-overlay")'), true, 'nested drag does not flicker');
  const captures = path.join(cwd, 'scratch/captures'); fs.mkdirSync(captures, { recursive: true });
  fs.writeFileSync(path.join(captures, 'attachments-drop.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await drag('drop');
  await wait(() => evaluate('document.querySelectorAll(".composer-wrap .attachment-thumb").length===1'), 'dropped file');
  assert.equal(await evaluate('!!document.querySelector(".chat-drop-overlay")'), false);
  await choose('other-test'); assert.equal(await evaluate('document.querySelectorAll(".composer-wrap .attachment-thumb").length'), 0);
  await choose('attachment-test'); await wait(() => evaluate('document.querySelectorAll(".composer-wrap .attachment-thumb").length===1'), 'draft restored');
  await click('[aria-label="Remove notes.md"]'); await wait(() => evaluate('document.querySelectorAll(".composer-wrap .attachment-thumb").length===0'), 'remove');
  // File picker feeds the same importer.
  await evaluate(`(()=>{const el=document.querySelector('input[type=file]');el.files=fileTransfer().files;el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait(() => evaluate('document.querySelectorAll(".composer-wrap .attachment-thumb").length===1'), 'file picker import');
  // Clipboard image with an actual thumbnail.
  await evaluate(`(()=>{const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([bytes],'pixel.png',{type:'image/png'}));document.querySelector('[aria-label=Prompt]').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));})()`);
  await wait(() => evaluate('document.querySelectorAll(".composer-wrap .attachment-thumb").length===2 && !!document.querySelector(".attachment-thumb__img")'), 'pasted image');
  fs.writeFileSync(path.join(captures, 'attachments-draft.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  // Reload preserves both attachment metadata and stored bytes.
  await send('Page.reload'); await wait(() => evaluate('!!document.querySelector(".header-pill")'), 'reloaded chat');
  await choose('attachment-test');
  await wait(() => evaluate('document.querySelectorAll(".composer-wrap .attachment-thumb").length===2'), 'reload persistence');
  await click('[aria-label="Send message"]');
  await wait(() => requests.length === 1, 'provider received attachments');
  assert.match(requests[0].input.at(-1).content[0].text, /UI_FILE_CONTENT_456/);
  assert.equal(requests[0].input.at(-1).content[1].type, 'input_image');
  await wait(() => evaluate('document.querySelectorAll(".transcript .attachment").length===2 && document.querySelectorAll(".composer-wrap .attachment-thumb").length===0'), 'transcript cards');
  await wait(() => evaluate('document.querySelector(".bubble--bot")?.textContent.includes("Attachment received")'), 'provider response');
  // Unsupported uploads show a clear error without adding a card.
  await evaluate(`(()=>{const dt=new DataTransfer();dt.items.add(new File(['unsupported'],'file.exe'));document.querySelector('.chat').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`);
  await wait(() => evaluate('document.querySelector("[role=alert]")?.textContent.includes("not supported")'), 'unsupported file error');
  assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
  fs.writeFileSync(path.join(captures, 'attachments-sent.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  console.log('Passed: chat drop overlay, nested drag, file drop, removal, per-chat drafts, picker, paste, image preview, reload, attachment-only send, real provider payload, transcript, unsupported error. Zero vendor calls.');
  await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]);
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { ws?.close(); if (electron && electron.exitCode === null) electron.kill(); server?.close(); });
