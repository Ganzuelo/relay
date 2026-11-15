// Real Electron window: fenced blocks in agent replies wrap inside the bubble (normal and narrow
// windows, no horizontal overflow) and each has its own Copy button that copies the block's exact
// source text, works from the keyboard and announces success or failure. Markdown inside a block
// stays literal text. Builds into scratch/ (not dist/) so a running Relay is never affected.
// Hidden window, temporary profile, no vendor calls.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
delete process.env.ELECTRON_RUN_AS_NODE;
// Inherited from a Relay dev session, this would load the live dev server instead of the scratch build.
delete process.env.VITE_DEV_URL;
const cwd = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(cwd, 'scratch'), { recursive: true });
const profile = fs.mkdtempSync(path.join(cwd, 'scratch', 'code-ui-'));
const out = path.join(cwd, 'scratch', 'code-ui-build');
const delay = ms => new Promise(r => setTimeout(r, ms));
async function wait(fn, label) { for (let i = 0; i < 150; i++) { try { const r = await fn(); if (r) return r; } catch {} await delay(100); } throw Error('Timed out: ' + label); }

// Indentation (spaces and a tab), a trailing space, a blank line, a very long wrapped line, a long
// unbroken token, and Markdown/HTML that must stay literal.
const PROMPT = [
  'Implement provider-aware image generation in Relay.',
  '',
  'Problem',
  '  Agents currently use whichever connector exposes image generation, even when I explicitly request ChatGPT. Relay should honor my requested provider and otherwise prefer the active runtime’s native capabilities. ',
  '\tTabbed line with **not bold** and [not a link](https://example.com) and <script>alert(1)</script>',
  '    - nested indented item',
  'https://example.com/' + 'a'.repeat(400),
].join('\n');
const SECOND = 'npm run typecheck\nnpm run build';
const REPLY = `Here is the prompt, and \`inline code\` stays inline:\n\n\`\`\`text\n${PROMPT}\n\`\`\`\n\nThen run:\n\n\`\`\`\n${SECOND}\n\`\`\``;

let electron, ws, send, evaluate;
async function launch(fixture, width) {
  fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true });
  electron = spawn(path.join(cwd, 'node_modules/electron/dist/electron.exe'), [fixture, '--user-data-dir=' + profile, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'], { cwd, windowsHide: true, stdio: 'ignore', env: { ...process.env, RELAY_RENDERER: 'legacy', RELAY_TEST_WIDTH: width ? String(width) : '' } });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const port = await wait(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split('\n')[0], 'debug port');
  const target = await wait(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page' && x.url.includes('/code-ui-build/renderer/index.html')), 'renderer');
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data), p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); } };
  send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  evaluate = async expression => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || 'Evaluation failed'); return r.result.value; };
  await wait(() => evaluate('!!document.querySelector(".header-pill")'), 'chat');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await evaluate(`(document.querySelector('[data-reorder-key="code-test"] .bot-row') ?? Array.from(document.querySelectorAll('.pin-tile')).find(t => t.textContent.includes('Bandit')))?.click()`);
  await wait(() => evaluate('document.querySelectorAll(".md-code").length === 2'), 'code blocks');
}
async function quit() { await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]); ws?.close(); await wait(() => electron.exitCode !== null || electron.killed, 'exit').catch(() => electron.kill()); }
const shot = async name => { const dir = path.join(cwd, 'scratch/captures'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
/** The Windows clipboard stores line breaks as CRLF. */
const lf = s => s.replace(/\r\n/g, '\n');

/** Every block fits its bubble, the page has no horizontal scroll, and nothing scrolls sideways. */
const layout = () => evaluate(`(() => {
  const bubble = document.querySelector('.md-code').closest('.bubble').getBoundingClientRect();
  const blocks = Array.from(document.querySelectorAll('.md-code')).map(b => { const r = b.getBoundingClientRect(), pre = b.querySelector('pre'); return { inside: r.left >= bubble.left - 0.5 && r.right <= bubble.right + 0.5, scrolls: pre.scrollWidth > pre.clientWidth + 1, wraps: getComputedStyle(pre).whiteSpace }; });
  const wide = Array.from(document.querySelectorAll('body *')).filter(e => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 6).map(e => (e.className || e.tagName) + '@' + Math.round(e.getBoundingClientRect().right));
  return { pageOverflow: document.documentElement.scrollWidth > innerWidth && wide.join(', '), bubbleRight: bubble.right, width: innerWidth, blocks };
})()`);
function assertFits(l, label) {
  assert.equal(l.pageOverflow, false, label + ': no horizontal page overflow');
  assert.ok(l.bubbleRight <= l.width, label + ': bubble within window');
  for (const b of l.blocks) { assert.ok(b.inside, label + ': block inside bubble'); assert.equal(b.scrolls, false, label + ': no sideways scroll'); assert.equal(b.wraps, 'pre-wrap', label + ': wraps'); }
}

async function main() {
  fs.rmSync(out, { recursive: true, force: true });
  execFileSync(process.execPath, [path.join(cwd, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', path.join(out, 'renderer'), '--emptyOutDir', '--logLevel', 'error'], { cwd, stdio: 'inherit' });
  const esbuild = require('esbuild');
  const fixture = path.join(out, 'main/main.cjs');
  const external = ['electron', '@anthropic-ai/claude-agent-sdk', '@anthropic-ai/sdk', 'openai', '@modelcontextprotocol/sdk', 'zod'];
  await esbuild.build({ entryPoints: [path.join(cwd, 'src/preload/preload.ts')], outfile: path.join(out, 'main/preload.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node22', external });
  await esbuild.build({ entryPoints: [path.join(cwd, 'src/main/main.ts')], outfile: fixture, bundle: true, platform: 'node', format: 'cjs', packages: 'external', plugins: [{ name: 'hidden-test-window', setup(b) {
    b.onLoad({ filter: /[/\\]main[/\\]main\.ts$/ }, args => ({ contents: fs.readFileSync(args.path, 'utf8').replace('ensureStartMenuShortcut();', '').replace('  revealWindow(win);', '').replace('width: 1055,', 'width: Number(process.env.RELAY_TEST_WIDTH) || 1055,'), loader: 'ts', resolveDir: path.dirname(args.path) }));
  } }] });
  const base = path.join(profile, 'relay');
  fs.mkdirSync(path.join(base, 'skills'), { recursive: true });
  fs.writeFileSync(path.join(base, 'skills/sources.json'), JSON.stringify(['anthropic', 'openai'].map(id => ({ id, builtIn: true, commit: 'offline-fixture' }))));
  const now = Date.now();
  fs.writeFileSync(path.join(base, 'state.json'), JSON.stringify({
    bots: [{ id: 'code-test', name: 'Bandit', label: '', avatar: { shape: 'square', color: 'blue' }, runtime: 'openai', model: 'fixture', skills: [], status: 'idle', unread: false, createdAt: 1, lastActivityAt: 1 }],
    messages: { 'code-test': [
      { id: 'u1', botId: 'code-test', role: 'user', text: 'Write me a prompt', createdAt: now - 1000 },
      { id: 'a1', botId: 'code-test', role: 'assistant', text: REPLY, createdAt: now },
    ] },
    providers: { openai: { kind: 'openai', authMode: 'apiKey', baseUrl: 'http://127.0.0.1:9/v1', defaultModel: 'fixture', hasKey: false, status: 'unconfigured' } },
    settings: { onboarded: true, primaryIntroSeen: true, primaryAgentId: 'code-test', userName: 'Test', notificationSound: false, memory: false, skillAutonomy: 'suggest', spellcheck: false },
  }));

  await launch(fixture);
  // Rendering: language label, explicit labelled Copy buttons, source shown exactly, Markdown/HTML literal, inline code unchanged.
  const info = await evaluate(`(() => { const b = Array.from(document.querySelectorAll('.md-code')); return {
    langs: b.map(x => x.querySelector('.md-code__lang').textContent),
    buttons: b.map(x => { const btn = x.querySelector('button'); return { text: btn.textContent.trim(), label: btn.getAttribute('aria-label'), type: btn.type }; }),
    codes: b.map(x => x.querySelector('pre code').textContent),
    injected: !!document.querySelector('.bubble script, .bubble--bot pre a, .bubble--bot pre strong'),
    inline: Array.from(document.querySelectorAll('.bubble--bot p code')).map(c => c.textContent),
  }; })()`);
  assert.deepEqual(info.langs, ['text', '']);
  assert.deepEqual(info.buttons, [{ text: 'Copy', label: 'Copy text block', type: 'button' }, { text: 'Copy', label: 'Copy block', type: 'button' }]);
  assert.deepEqual(info.codes, [PROMPT, SECOND], 'displayed text is the exact source');
  assert.equal(info.injected, false, 'Markdown/HTML inside a block is not rendered');
  assert.deepEqual(info.inline, ['inline code']);

  // Wrapping at the default window size.
  assertFits(await layout(), 'default');
  await shot('code-blocks-default.png');

  // Keyboard: Tab-focusable, Enter copies the exact text (newlines, tabs, indentation, trailing space) through the real clipboard.
  // Record exactly what Relay hands the clipboard, then let the real write go through.
  await evaluate('window.__written = []; const w = navigator.clipboard.writeText.bind(navigator.clipboard); navigator.clipboard.writeText = t => { window.__written.push(t); return w(t); }');
  await evaluate('document.querySelectorAll(".md-code__copy")[0].focus()');
  assert.equal(await evaluate('document.activeElement === document.querySelectorAll(".md-code__copy")[0]'), true, 'focusable');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await wait(() => evaluate('document.querySelectorAll(".md-code__copy")[0].textContent.trim() === "Copied"'), 'copied');
  assert.equal(await evaluate('document.querySelectorAll(".md-code__status")[0].textContent'), 'Copied to clipboard');
  assert.deepEqual(await evaluate('window.__written'), [PROMPT], 'copies the exact source, no inserted line breaks');
  // The OS clipboard on Windows stores line breaks as CRLF; otherwise the text must round-trip unchanged.
  assert.equal(lf(await evaluate('navigator.clipboard.readText()')), PROMPT, 'system clipboard holds the source');
  assert.equal(await evaluate('document.querySelectorAll(".md-code__copy")[1].textContent.trim()'), 'Copy', 'other block unaffected');

  // Second block copies its own text independently.
  await evaluate('document.querySelectorAll(".md-code__copy")[1].click()');
  await wait(() => evaluate('document.querySelectorAll(".md-code__copy")[1].textContent.trim() === "Copied"'), 'second copied');
  assert.deepEqual(await evaluate('window.__written'), [PROMPT, SECOND]);
  assert.equal(lf(await evaluate('navigator.clipboard.readText()')), SECOND);

  // Failure: a rejected clipboard write shows and announces the failure, then resets.
  await delay(1700);
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".md-code__copy")).map(b => b.textContent.trim())'), ['Copy', 'Copy'], 'feedback resets');
  await evaluate('navigator.clipboard.writeText = () => Promise.reject(new Error("denied")); document.querySelectorAll(".md-code__copy")[1].click()');
  await wait(() => evaluate('document.querySelectorAll(".md-code__copy")[1].textContent.trim() === "Couldn\'t copy"'), 'failed');
  assert.match(await evaluate('document.querySelectorAll(".md-code__status")[1].textContent'), /Couldn't copy to the clipboard/);
  assert.equal(await evaluate('document.querySelectorAll(".md-code__copy")[1].getAttribute("aria-label")'), 'Couldn\'t copy');
  assert.equal(await evaluate('document.querySelectorAll(".md-code__copy")[0].textContent.trim()'), 'Copy', 'failure stays on its own block');
  await shot('code-blocks-failed.png');

  // The narrowest window Relay allows (main.ts minWidth 720), then a bubble squeezed to 260px.
  // A real 720px window: the titlebar and composer size from the window, so viewport emulation would misreport them.
  await quit();
  await launch(fixture, 720);
  await delay(200);
  const narrow = await layout();
  assertFits(narrow, 'narrow window');
  assert.ok(narrow.width <= 725, 'window is narrow: ' + narrow.width); // DPI scaling can round to 721
  await shot('code-blocks-narrow.png');
  await evaluate('document.querySelector(".md-code").closest(".bubble").style.maxWidth = "260px"');
  await delay(100);
  assertFits(await layout(), '260px bubble');
  assert.ok(await evaluate('document.querySelector(".md-code").closest(".bubble").getBoundingClientRect().width <= 260.5'));
  await shot('code-blocks-260.png');

  console.log('Passed: fenced blocks wrap in default and 720px (minimum) windows and a 260px bubble with no horizontal overflow, labelled Copy buttons, exact source copied via keyboard and click (indentation, tabs, trailing space, long lines), independent blocks, failure feedback and reset, literal Markdown/HTML in blocks, inline code unchanged. Zero vendor calls.');
  await quit();
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { ws?.close(); if (electron && electron.exitCode === null) electron.kill(); });
