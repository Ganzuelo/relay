// Exercises the real renderer and settings persistence in an isolated Electron profile.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const cwd = path.resolve(__dirname, '..');
const scratch = path.join(cwd, 'scratch');
fs.mkdirSync(scratch, { recursive: true });
const profile = fs.mkdtempSync(path.join(scratch, 'appearance-ui-'));
const captures = path.join(scratch, 'captures');
fs.mkdirSync(captures, { recursive: true });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(fn, label) {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await delay(100); }
  throw Error('Timed out: ' + label);
}
let electron, ws, send;
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? 'Evaluation failed');
  return result.result.value;
}
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
async function choose(label, option) {
  await click(`[role="combobox"][aria-label="${label}"]`);
  await evaluate(`Array.from(document.querySelectorAll('.menu__item')).find(el => el.querySelector('.menu__label')?.textContent === ${JSON.stringify(option)}).click()`);
  await wait(() => evaluate('!document.querySelector(".menu")'), 'menu closed');
}
async function launch(fixture) {
  const env = { ...process.env, RELAY_RENDERER: 'legacy' }; delete env.ELECTRON_RUN_AS_NODE;
  electron = spawn(require('electron'), [fixture, '--no-sandbox', '--user-data-dir=' + profile, '--remote-debugging-port=9257', '--remote-debugging-address=127.0.0.1'], { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  electron.on('error', error => console.error(error));
  electron.stdout.on('data', data => process.stdout.write(data));
  electron.on('exit', code => console.log('Test Electron exited:', code));
  electron.stderr.on('data', data => process.stderr.write(data));
  let target;
  await wait(async () => { try { target = (await (await fetch('http://127.0.0.1:9257/json/list')).json()).find(t => t.type === 'page' && t.url.includes('/dist/renderer/index.html')); return !!target; } catch { return false; } }, 'renderer');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0; const pending = new Map();
  ws.onmessage = event => { const m = JSON.parse(event.data); if (pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); } };
  send = (method, params = {}) => new Promise((resolve, reject) => { const next = ++id; pending.set(next, { resolve, reject }); ws.send(JSON.stringify({ id: next, method, params })); });
  await wait(() => evaluate('!!document.querySelector(".sidebar__settings")'), 'app ready');
}
async function close() {
  const exited = new Promise(resolve => electron.once('exit', resolve));
  void send('Browser.close').catch(() => {});
  await Promise.race([exited, delay(5000)]); ws.close();
}
async function capture(name) {
  await evaluate('document.querySelectorAll(".scrim,.modal").forEach(el=>el.getAnimations().forEach(a=>a.finish()))');
  const image = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(captures, name + '.png'), Buffer.from(image.data, 'base64'));
  assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
}
async function main() {
  const fixture = path.join(cwd, 'dist/main/appearance-ui-fixture.cjs');
  await require('esbuild').build({ entryPoints: [path.join(cwd, 'src/main/main.ts')], outfile: fixture, bundle: true, platform: 'node', format: 'cjs', packages: 'external', plugins: [{ name: 'isolated-startup', setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]main[\\/]main\.ts$/ }, args => ({ contents: fs.readFileSync(args.path, 'utf8')
      .replace('  ensureStartMenuShortcut();', '')
      .replace('  revealWindow(win);', '')
      .replace('  try { setCaptureShortcut(coordinator.state.settings.captureShortcut); }', '  try { /* no global shortcut in tests */ }')
      .replace('  void Promise.allSettled([coordinator.detectRuntimes(), coordinator.refreshAccounts()]);', ''), resolveDir: path.dirname(args.path), loader: 'ts' }));
  } }] });
  fs.mkdirSync(path.join(profile, 'relay/skills'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'relay/skills/sources.json'), JSON.stringify(['anthropic', 'openai'].map(id => ({ id, builtIn: true, commit: 'offline-fixture' }))));
  fs.writeFileSync(path.join(profile, 'relay/state.json'), JSON.stringify({ settings: { onboarded: true, primaryIntroSeen: true, userName: 'Appearance Test' } }));
  await launch(fixture);
  assert.equal(await evaluate('document.documentElement.dataset.theme'), 'dark', 'old profiles keep dark');
  await click('.sidebar__settings');
  await evaluate('Array.from(document.querySelectorAll(".settings__nav-item")).find(el=>el.textContent==="Appearance").click()');
  await choose('Theme', 'Light');
  await wait(() => evaluate('document.documentElement.dataset.theme === "light"'), 'light');
  assert.equal(await evaluate('getComputedStyle(document.documentElement).backgroundColor'), 'rgb(255, 255, 255)');
  await capture('appearance-light');
  await choose('Theme', 'Dark');
  await wait(() => evaluate('document.documentElement.dataset.theme === "dark"'), 'dark');
  await capture('appearance-dark');
  await choose('Theme', 'System');
  for (const mode of ['light', 'dark']) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
    await wait(() => evaluate(`document.documentElement.dataset.theme === '${mode}'`), 'system ' + mode);
  }
  await choose('Theme', 'Light');
  await choose('App font', 'Georgia');
  await wait(() => evaluate('getComputedStyle(document.body).fontFamily.includes("Georgia")'), 'preset font');
  await choose('App font', 'Custom font…');
  await evaluate(`(()=>{ const el=document.querySelector('#custom-font'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'Courier New'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await evaluate('Array.from(document.querySelectorAll(".appearance-font-controls button")).find(el=>el.textContent==="Apply").click()');
  await wait(() => evaluate('getComputedStyle(document.body).fontFamily.includes("Courier New")'), 'custom font');
  await capture('appearance-custom-font');
  await close();
  const saved = JSON.parse(fs.readFileSync(path.join(profile, 'relay/state.json'), 'utf8')).settings;
  assert.equal(saved.theme, 'light'); assert.equal(saved.fontFamily, 'Courier New');
  await launch(fixture);
  assert.equal(await evaluate('document.documentElement.dataset.theme'), 'light');
  assert.match(await evaluate('getComputedStyle(document.body).fontFamily'), /Courier New/);
  await close();
  console.log('Appearance UI passed: theme choices, live system changes, preset/custom fonts, and restart persistence.');
}
main().catch(error => { console.error(error); ws?.close(); electron?.kill(); process.exitCode = 1; });
