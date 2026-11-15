// Isolated Electron acceptance test: loopback catalogs; optional native metadata only (no prompts).
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const cwd = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(cwd, 'scratch'), { recursive: true });
const profile = fs.mkdtempSync(path.join(cwd, 'scratch', 'models-ui-'));
const captures = path.resolve(cwd, 'scratch', 'captures'); // screenshots stay inside the repo (gitignored)
fs.mkdirSync(captures, { recursive: true });
fs.mkdirSync(captures, { recursive: true });
let electron, ws, server, fail = false;
const requests = [];
const delay = ms => new Promise(r => setTimeout(r, ms));
async function wait(fn, description) {
  for (let i = 0; i < 300; i++) { try { const result = await fn(); if (result) return result; } catch {} await delay(100); }
  throw Error('Timed out: ' + description);
}
async function main() {
  server = http.createServer((req, res) => {
    requests.push(req.url);
    assert.equal(req.method, 'GET', 'Discovery must never submit a prompt');
    if (fail) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Fixture rejected key' } })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: Array.from({ length: 30 }, (_, i) => ({ id: 'fixture-model-' + String(i).padStart(2, '0'), object: 'model' })) }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = path.join(profile, 'relay');
  fs.mkdirSync(path.join(base, 'skills'), { recursive: true });
  fs.writeFileSync(path.join(base, 'skills', 'sources.json'), JSON.stringify(['anthropic', 'openai'].map(id => ({ id, builtIn: true, commit: 'offline-fixture' }))));
  fs.writeFileSync(path.join(base, 'state.json'), JSON.stringify({
    bots: [{ id: 'models-test', name: 'Model Test Agent', label: '', avatar: { shape: 'hex', color: 'blue' }, runtime: 'openai', model: 'saved-legacy-model', skills: [], status: 'idle', unread: false, createdAt: Date.now(), lastActivityAt: Date.now() }],
    messages: { 'models-test': [] }, providers: { openai: { kind: 'openai', authMode: 'apiKey', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', hasKey: false, status: 'unconfigured' } },
    settings: { userName: 'Test', primaryAgentId: 'models-test', skillAutonomy: 'suggest', spellcheck: false },
  }));
  electron = spawn(path.join(cwd, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.', '--user-data-dir=' + profile, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'], { cwd, windowsHide: true, stdio: 'ignore', env: { ...process.env, RELAY_RENDERER: 'legacy' } });
  const port = await wait(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')) && fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'debug port');
  const target = await wait(async () => (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(x => x.type === 'page' && x.url.includes('/dist/renderer/index.html')), 'renderer');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); } };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || 'Evaluation failed');
    return result.result.value;
  };
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const choose = label => evaluate(`(()=>{const item=[...document.querySelectorAll('.model-menu button')].find(b=>b.textContent.trim().replace('✓','').trim()===${JSON.stringify(label)});if(!item)throw Error('Missing option');item.click()})()`);
  // Runtime/model change through the "Change model" dialog; Switch applies the draft.
  const openChange = async () => { await evaluate('[...document.querySelectorAll(".details button")].find(b=>b.textContent==="Change…").click()'); await wait(() => evaluate('Boolean(document.querySelector(".change-model"))'), 'change dialog'); };
  const applySwitch = () => evaluate('[...document.querySelectorAll(".change-model button")].find(b=>b.textContent==="Switch").click()');
  await wait(() => evaluate('Boolean(window.relay && document.querySelector(".header-pill"))'), 'Relay ready');
  assert.equal((await evaluate('window.relay.getState()')).bots[0].id, 'models-test');
  await evaluate('window.relay.setProviderKey("openai","relay-offline-fixture")');
  await click('.header-pill');
  assert.equal(await evaluate('document.querySelector(".details [aria-label=Model]")'), null, 'Model is read-only in the panel');
  await openChange();
  await wait(() => evaluate('document.querySelector("[aria-label=Model]") && !document.querySelector("[aria-label=Model]").disabled'), 'models loaded');
  assert.equal(await evaluate('document.querySelector("input[aria-label=Model]")===null'), true);
  await click('[aria-label=Model]');
  await wait(() => evaluate('Boolean(document.querySelector(".model-menu"))'), 'model dropdown');
  assert.match(await evaluate('document.querySelector(".model-menu").textContent'), /fixture-model-29/, 'Full catalog loaded');
  assert.match(await evaluate('document.querySelector(".model-menu").textContent'), /saved-legacy-model \(saved\)/);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  assert.equal(await evaluate('document.activeElement.closest(".model-menu")!==null'), true);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(captures, 'models-dropdown.png'), Buffer.from(shot.data, 'base64'));
  await choose('fixture-model-29');
  assert.equal((await evaluate('window.relay.getState()')).bots[0].model, 'saved-legacy-model', 'Choosing alone does not switch');
  await applySwitch();
  await wait(async () => (await evaluate('window.relay.getState()')).bots[0].model === 'fixture-model-29', 'persist model');
  await wait(() => evaluate('!document.querySelector(".change-model") && document.querySelector(".details").textContent.includes("fixture-model-29")'), 'panel shows model');
  await openChange(); await wait(() => evaluate('!document.querySelector("[aria-label=Model]").disabled'), 'models reloaded');
  await click('[aria-label=Model]'); await choose('Default'); await applySwitch();
  await wait(async () => !(await evaluate('window.relay.getState()')).bots[0].model, 'clear model');
  fail = true;
  await openChange();
  await wait(() => evaluate('document.querySelector(".change-model").textContent.includes("API key was rejected")'), 'error feedback');
  fail = false;
  await evaluate('[...document.querySelectorAll(".change-model button")].find(b=>b.textContent.trim()==="Retry").click()');
  await wait(() => evaluate('!document.querySelector("[aria-label=Model]").disabled && !document.querySelector(".change-model").textContent.includes("API key was rejected")'), 'retry recovery');
  // New connection UI: no OAuth button is clicked and no account credentials are used.
  await evaluate('[...document.querySelectorAll(".change-model button")].find(b=>b.textContent.trim()==="Cancel").click()');
  await evaluate('window.relay.updateProvider("openai",{authMode:"account"})');
  await click('[aria-label="Settings"]');
  await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Models").click()');
  await wait(()=>evaluate('Boolean([...document.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")==="Open OpenAI"))'),'provider cards');
  await click('[aria-label="Open OpenAI"]');
  await wait(()=>evaluate('Boolean([...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Continue with ChatGPT"))'),'Relay-owned sign in');
  assert.equal(await evaluate('document.querySelector(".connect-detail").textContent.includes("also signs out the Codex CLI")'),false);
  assert.equal(await evaluate('Boolean([...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Add account"))'),true);
  assert.equal(await evaluate('document.querySelector(".connect-detail").textContent.includes("billed separately")'),true);
  await send('Emulation.setDeviceMetricsOverride',{width:720,height:520,deviceScaleFactor:1,mobile:false});
  const connectionShot=await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(path.join(captures,'chatgpt-connection.png'),Buffer.from(connectionShot.data,'base64'));
  assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'),false);
  const native = {};
  if (process.argv.includes('--native')) {
    for (const runtime of ['codex', 'claude-code']) {
      const result = await evaluate('window.relay.listModels(' + JSON.stringify(runtime) + ')');
      assert.equal(result.ok, true, runtime + ': ' + result.detail);
      assert.ok(result.models.length > 0, runtime + ' live catalog');
      native[runtime] = result.models.map(m => ({ value: m.value, label: m.label }));
    }
  }
  assert.ok(requests.length >= 3);
  assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'), false);
  const report = { verified: ['model read-only in panel', 'change dialog', 'dropdown replaces input', 'full API catalog', 'saved model preserved', 'keyboard focus', 'selection persisted', 'Default clears override', 'failure and retry', 'Relay-owned ChatGPT sign-in controls', 'separate billing labels', 'minimum-window connection layout'], native, profile, requests: requests.length, vendorPrompts: 0 };
  fs.writeFileSync(path.join(captures, 'models-verification.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]);
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => {
  if (ws) ws.close();
  if (electron && electron.exitCode === null) electron.kill();
  if (server) server.close();
});
