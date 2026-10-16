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
const { parsePartialArgs, uiDraft, previewHtml, widgetDocument, draftDocument, validateUi, validateTable, validateForm, kitSource, RENDER_UI_DESCRIPTION } = createRequire(import.meta.url)(path.join(fixture, 'test.cjs'));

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
assert.doesNotMatch(draft, /sendPrompt|openLink|kind:'prompt'|kind:'link'/, 'drafts get no prompt or link bridge');

// The component kit loads before the bridge in views and in drafts, and its source is a standalone script.
const page = widgetDocument(ui);
assert.ok(page.indexOf('relay-ui://lib/kit.js') > 0 && page.indexOf('relay-ui://lib/kit.js') < page.indexOf('window.relay='), 'kit before bridge');
assert.match(page, /Object\.assign\(\{\},window\.__relayKit,/);
assert.match(draft, /relay-ui:\/\/lib\/kit\.js/);
assert.match(draft, /window\.relay=window\.__relayKit/);
const kit = kitSource();
new Function(kit); // parses
for (const tag of ['r-stat', 'r-chart', 'r-slider', 'r-stepper', 'r-field', 'r-segmented', 'r-toggle', 'r-chips', 'r-meter', 'r-tabs', 'r-steps', 'r-list', 'r-item', 'r-action', 'r-icon', 'r-sparkline']) {
  assert.ok(kit.includes(`define("${tag}"`) || kit.includes(`define('${tag}'`), `kit defines ${tag}`);
  assert.ok(tag === 'r-steps' || RENDER_UI_DESCRIPTION.includes(`<${tag}`), `contract documents ${tag}`);
}
assert.match(kit, /"piggy-bank":/, 'icons are baked in');

// show_table: rows must match the columns; cells keep numbers and turn null into blanks.
const table = validateTable({ title: ' Cities ', columns: ['City', 'Population'], rows: [['Lisbon', 545923], ['Porto', null]], source: 'Census 2021' });
assert.deepEqual(table, { title: 'Cities', columns: ['City', 'Population'], rows: [['Lisbon', 545923], ['Porto', '']], source: 'Census 2021' });
assert.throws(() => validateTable({ title: 'T', columns: ['A', 'B'], rows: [['x']] }), /Row 1 has 1 cells; every row needs 2/);
assert.throws(() => validateTable({ title: 'T', columns: [], rows: [] }), /1 to 12 named columns/);
assert.throws(() => validateTable({ title: '', columns: ['A'], rows: [] }), /title/);
assert.throws(() => validateTable({ title: 'T', columns: ['A'], rows: Array.from({ length: 501 }, () => ['x']) }), /at most 500 rows/);

// show_form: unique ids, real options for selects, defaults that fit the type, unknown types fall back to text.
const form = validateForm({ title: 'Trip', fields: [
  { id: 'where', label: 'Destination', required: true },
  { id: 'n', label: 'Travelers', type: 'number', min: 1, max: 9, default: 2 },
  { id: 'pace', label: 'Pace', type: 'select', options: ['Slow', 'Slow', 'Packed'] },
  { id: 'car', label: 'Need a car', type: 'checkbox', default: false },
  { label: 'Notes', type: 'color' },
] });
assert.deepEqual(form.fields.map(f => [f.id, f.type]), [['where', 'text'], ['n', 'number'], ['pace', 'select'], ['car', 'checkbox'], ['field5', 'text']]);
assert.deepEqual(form.fields[1], { id: 'n', label: 'Travelers', type: 'number', min: 1, max: 9, default: 2 });
assert.deepEqual(form.fields[2].options, ['Slow', 'Packed']);
assert.equal('default' in form.fields[3], false);
assert.throws(() => validateForm({ title: 'T', fields: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }), /ids must be unique/);
assert.throws(() => validateForm({ title: 'T', fields: [{ id: 'a', label: 'A', type: 'select', options: ['one'] }] }), /at least two options/);
assert.throws(() => validateForm({ title: 'T', fields: [] }), /1 to 12 fields/);

fs.rmSync(fixture, { recursive: true, force: true });
console.log('intelligent-ui: partial arguments, draft sanitizer, documents, tables and forms passed.');
