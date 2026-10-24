// Dev sandbox panel UI: the copy button's state machine (fake timers, fake clipboard) and the rendered markup of the
// status icons, Install button and copy button (React server rendering, no browser).
import assert from 'node:assert/strict';
import path from 'node:path';
import { bundle, cleanup } from './sandbox-fixtures.mjs';

const ui = await bundle([
  "export * from './src/renderer/lib/copyFeedback'",
  "export { StatusIcon, InstallButton, CopyButton, CopyableBlock, STATUS_ICON, canInstall, copyButtonLabel } from './src/renderer/components/SandboxDebug'",
  "export { createElement } from 'react'", "export { renderToStaticMarkup } from 'react-dom/server'",
].join(';\n'), 'sandbox-ui.cjs', [{ name: 'no-vite-globs', setup(b) {
  // lib/ui loads avatar SVGs with Vite's import.meta.glob, which only exists in the Vite build. These components only
  // need its Icon (the real one, from icons.tsx) and api().
  b.onResolve({ filter: /\/lib\/ui$/ }, () => ({ path: 'ui', namespace: 'stub' }));
  b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ loader: 'js', resolveDir: path.resolve('src/renderer/lib'), contents: 'export { Icon } from "./icons"; export const api = () => globalThis.relay;' }));
} }]);
const { createCopyController, COPY_FEEDBACK_MS, renderToStaticMarkup: render, createElement: h } = ui;

// ---- 1. Copy feedback: copied → back to idle after 1.5 s; failures handled; repeat clicks restart the countdown ----
function fakeTimers() {
  let now = 0, seq = 0;
  const queue = new Map();
  return {
    set: (fn, ms) => { const id = ++seq; queue.set(id, { at: now + ms, fn }); return id; },
    clear: id => queue.delete(id),
    advance(ms) { now += ms; for (const [id, t] of [...queue]) if (t.at <= now) { queue.delete(id); t.fn(); } },
    pending: () => queue.size,
  };
}
{
  assert.equal(COPY_FEEDBACK_MS, 1500);
  const timers = fakeTimers();
  const states = [], written = [];
  const c = createCopyController({ write: async t => { written.push(t); }, onChange: s => states.push(s), timers });
  assert.equal(await c.copy('pkexec /bin/sh -c …'), 'copied');
  assert.deepEqual(written, ['pkexec /bin/sh -c …']); assert.deepEqual(states, ['copied']);
  timers.advance(1499); assert.deepEqual(states, ['copied'], 'still showing the check just before 1.5 s');
  timers.advance(1); assert.deepEqual(states, ['copied', 'idle'], 'back to the copy icon at 1.5 s');
  // A second click during the feedback restarts the countdown.
  await c.copy('a'); timers.advance(1000); await c.copy('b'); timers.advance(1000);
  assert.deepEqual(states.slice(2), ['copied', 'copied'], 'the first click\'s timer was cancelled');
  timers.advance(500); assert.equal(states.at(-1), 'idle'); assert.equal(timers.pending(), 0);
  // Unmount cancels the pending reset.
  await c.copy('c'); c.dispose(); timers.advance(5000); assert.equal(states.at(-1), 'copied'); assert.equal(timers.pending(), 0);
}
{ // Clipboard failures: a rejected write (permission denied) and no clipboard API at all.
  const timers = fakeTimers();
  const states = [];
  const denied = createCopyController({ write: async () => { throw new DOMException('Write permission denied.', 'NotAllowedError'); }, onChange: s => states.push(s), timers });
  assert.equal(await denied.copy('x'), 'failed');
  timers.advance(COPY_FEEDBACK_MS); assert.deepEqual(states, ['failed', 'idle'], 'the failure shows briefly, then the copy icon is back');
  const missing = createCopyController({ write: undefined, onChange: s => states.push(s), timers });
  assert.equal(await missing.copy('x'), 'failed');
  const sync = createCopyController({ write: () => { throw new Error('boom'); }, onChange: s => states.push(s), timers });
  assert.equal(await sync.copy('x'), 'failed', 'a synchronous throw is a failure too, not an unhandled error');
}

// ---- 2. Rendered markup: plain Lucide icons with a tooltip and an accessible name; no pill or tile, no colored text ----
const ICONS = { // the Lucide drawing each icon must contain
  'circle-check': '<path d="m9 12 2 2 4-4"></path>', 'circle-x': '<path d="m15 9-6 6"></path>',
  'circle-alert': '<line x1="12" x2="12.01" y1="16" y2="16"></line>', download: '<polyline points="7 10 12 15 17 10"></polyline>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"></rect>', check: '<path d="M20 6 9 17l-5-5"></path>',
};
const noTiles = html => {
  assert.doesNotMatch(html, /pill-button|text-success|text-danger|text-tertiary|chip/, html);
  assert.doesNotMatch(html, /style="[^"]*background/, html);
};
{
  const expected = { ok: ['circle-check', 'OK'], missing: ['circle-x', 'Missing'], unsupported: ['circle-x', 'Unsupported'], outdated: ['circle-alert', 'Outdated'], error: ['circle-alert', 'Error'], 'not-checked': ['circle-alert', 'Not checked'] };
  for (const [status, [icon, label]] of Object.entries(expected)) {
    const html = render(h(ui.StatusIcon, { status }));
    assert.match(html, new RegExp(`^<span class="sandbox-status" role="img" aria-label="Status: ${label}" title="${label}"><svg class="icon " width="16" height="16"`), html);
    assert.ok(html.includes(ICONS[icon]), `${status} uses ${icon}`);
    assert.match(html, /aria-hidden="true"/, 'the svg itself is hidden; the span carries the name');
    noTiles(html);
  }
  assert.deepEqual(['missing', 'outdated', 'error', 'ok', 'unsupported', 'not-checked'].filter(ui.canInstall), ['missing', 'outdated', 'error']);
  const install = render(h(ui.InstallButton, { step: { label: 'Docker (rootless)' }, disabled: false, onInstall() {} }));
  assert.match(install, /^<button type="button" class="icon-button icon-button--ghost icon-button--sm sandbox-icon-button" aria-label="Install Docker \(rootless\)" title="Install Docker \(rootless\)">/);
  assert.ok(install.includes(ICONS.download)); assert.doesNotMatch(install, />Install</, 'no text label');
  noTiles(install);
  assert.match(render(h(ui.InstallButton, { step: { label: 'x' }, disabled: true, onInstall() {} })), /disabled=""/);
}
{
  for (const [state, icon, label] of [['idle', 'copy', 'Copy commands'], ['copied', 'check', 'Copied'], ['failed', 'circle-alert', 'Couldn&#x27;t copy. Select the text and copy it instead.']]) {
    const html = render(h(ui.CopyButton, { text: 'x', what: 'commands', initialState: state }));
    assert.ok(html.includes(`aria-label="${label}" title="${label}"`), `${state}: ${html}`);
    assert.ok(html.includes(ICONS[icon]), `${state} shows ${icon}`);
    assert.match(html, /sandbox-copyable__button/); assert.match(html, /role="status"/);
    noTiles(html);
  }
  assert.equal(ui.copyButtonLabel('idle', 'install log'), 'Copy install log');
  const block = render(h(ui.CopyableBlock, { text: 'echo "a <b>"', what: 'commands' }));
  assert.match(block, /^<div class="sandbox-copyable"><pre class="sandbox-log">echo &quot;a &lt;b&gt;&quot;<\/pre><button[^>]*aria-label="Copy commands"/, 'the button sits with the block (top-right via CSS)');
}

cleanup();
console.log('PASS: sandbox panel UI. Copy button: copied → check for 1.5 s → copy, repeated clicks, unmount, rejected/missing/throwing clipboard. Status icons (circle-check, circle-x, circle-alert), Install (download) and Copy (copy/check/circle-alert) render as plain Lucide icons with tooltips and accessible names, no pills or tiles.');
