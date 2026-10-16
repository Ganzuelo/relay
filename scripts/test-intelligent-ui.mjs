// Intelligent UI streaming: partial render_ui arguments and the draft sanitizer. No Electron, no model.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const scratch = path.resolve('scratch');
fs.mkdirSync(scratch, { recursive: true });
const fixture = fs.mkdtempSync(path.join(scratch, 'intelligent-ui-'));
await build({ entryPoints: ['src/main/intelligentUi.ts'], outfile: path.join(fixture, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'] });
const { parsePartialArgs, uiDraft, previewHtml, widgetDocument, draftDocument, validateUi } = createRequire(import.meta.url)(path.join(fixture, 'test.cjs'));

// Every prefix of a real call parses without throwing, and values only ever grow.
const args = { title: 'Tip "calc"', height: 420, css: '.x{color:var(--good)}\n', html: '<div class="card">Tip \\ 15% &amp; more é</div>', js: 'go()' };
const json = JSON.stringify(args);
let prev = { title: '', html: '', css: '' };
for (let n = 0; n <= json.length; n++) {
  const d = uiDraft(json.slice(0, n));
  for (const k of ['title', 'html', 'css']) assert.ok(args[k].startsWith(d[k]) && d[k].length >= prev[k].length, `prefix ${n}: ${k}`);
  prev = d;
}
assert.deepEqual(parsePartialArgs(json).values, args);
assert.equal(parsePartialArgs(json).complete.size, 5);

// Numbers count only once something follows them; css is done once the model moves past it.
assert.equal(uiDraft('{"title":"A","height":42').height, undefined);
assert.equal(uiDraft('{"title":"A","height":420,').height, 420);
assert.equal(uiDraft('{"title":"A","css":"a{').cssDone, false);
assert.equal(uiDraft('{"title":"A","css":"a{}","ht').cssDone, true);
assert.equal(uiDraft('{"title":"A","html":"<p>').cssDone, true, 'no css argument: html shows straight away');
assert.equal(uiDraft('{"title":"A\\u00').title, 'A', 'a cut \\u escape is dropped');
assert.equal(uiDraft('{"title":"A\\').title, 'A', 'a cut escape is dropped');
assert.equal(uiDraft('').html, '');

// Drafts never carry scripts, styles, handlers, or half-written tags.
assert.equal(previewHtml('<p>Hi</p><div cla'), '<p>Hi</p>');
assert.equal(previewHtml('<p>a &am'), '<p>a ');
assert.equal(previewHtml('<p>a</p><script>alert(1)</script><p>b</p>'), '<p>a</p><p>b</p>');
assert.equal(previewHtml('<p>a</p><script src="relay-ui://lib/d3.js"></script><script>let x = "'), '<p>a</p>');
assert.equal(previewHtml('<style>p{}</style><p>a</p><style>p{col'), '<p>a</p>');
assert.equal(previewHtml('<img src=x onerror="alert(1)"><button onclick=go()>Go</button><svg onload=\'x()\'></svg>'), '<img src=x><button>Go</button><svg></svg>');
assert.equal(previewHtml('<svg><script>bad()</script><rect/></svg>'), '<svg><rect/></svg>');
assert.equal(previewHtml('<html><body><p>a</p></body></html>'), '<p>a</p>');

// The finished view can skip the entrance animation it would replay after a draft.
const ui = validateUi({ title: 'T', html: '<p>x</p>' });
assert.match(widgetDocument(ui, '#905afb', true), /<html lang="en" class="settled">/);
assert.doesNotMatch(widgetDocument(ui), /class="settled"/);
const draft = draftDocument('#905afb');
assert.match(draft, /class="draft"/);
assert.match(draft, /relay-ui:\/\/lib\/idiomorph\.js/);
assert.match(draft, /connect-src 'none'/);
assert.doesNotMatch(draft, /window\.relay=/, 'drafts get no prompt or link bridge');

fs.rmSync(fixture, { recursive: true, force: true });
console.log('intelligent-ui: partial arguments, draft sanitizer and documents passed.');
