// AgentUI: safe expressions, initial state, formatting, and the render_agent_ui validator. No Electron, no model.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const scratch = path.resolve('scratch');
fs.mkdirSync(scratch, { recursive: true });
const fixture = fs.mkdtempSync(path.join(scratch, 'agent-ui-'));
await build({ entryPoints: ['src/shared/agentUi.ts'], outfile: path.join(fixture, 'shared.cjs'), bundle: true, platform: 'node', format: 'cjs' });
await build({ entryPoints: ['src/main/intelligentUi.ts'], outfile: path.join(fixture, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'] });
const req = createRequire(import.meta.url);
const { evalAgentUiExpr, tryEvalAgentUiExpr, initialAgentUiState, formatAgentUiValue } = req(path.join(fixture, 'shared.cjs'));
const { validateAgentUi, AGENT_UI_DESCRIPTION } = req(path.join(fixture, 'main.cjs'));

// Expressions: arithmetic, precedence, comparison, ternary, functions, string join.
assert.equal(evalAgentUiExpr('price * rate / 100', { price: 200, rate: 6.5 }), 13);
assert.equal(evalAgentUiExpr('1 + 2 * 3', {}), 7);
assert.equal(evalAgentUiExpr('term > 15 ? 1 : 2', { term: 30 }), 1);
assert.equal(evalAgentUiExpr("name + ' total'", { name: 'Trip' }), 'Trip total');
assert.equal(evalAgentUiExpr('round(x / 3)', { x: 10 }), 3);
assert.equal(evalAgentUiExpr('clamp(v, 0, 10)', { v: 42 }), 10);
assert.equal(evalAgentUiExpr('len(name)', { name: 'abc' }), 3);
assert.equal(evalAgentUiExpr('a && b', { a: true, b: false }), false);
// Nothing outside the language exists: no unknown names, functions, property access, or assignment.
assert.throws(() => evalAgentUiExpr('nope + 1', {}), /Unknown name/);
assert.throws(() => evalAgentUiExpr('fetch(1)', {}), /Unknown function/);
assert.throws(() => evalAgentUiExpr('a.b', { a: 1 }));
assert.throws(() => evalAgentUiExpr('a = 1', { a: 1 }));
assert.equal(tryEvalAgentUiExpr('nope + 1', {}), undefined);
assert.equal(evalAgentUiExpr('x / 0', { x: 1 }), null, 'non-finite results become null, never NaN/Infinity in the UI');

// Initial state comes from inputs; explicit state wins.
const spec = { root: { type: 'stack', children: [
  { type: 'slider', name: 'rate', min: 0, max: 10, value: 6.5 },
  { type: 'input', name: 'price', variant: 'number', value: 450000 },
  { type: 'checkbox', name: 'extra', value: true },
  { type: 'select', name: 'term', options: ['15', '30'], value: '30' },
] } };
assert.deepEqual(initialAgentUiState(spec), { rate: 6.5, price: 450000, extra: true, term: '30' });
assert.equal(initialAgentUiState({ ...spec, state: { rate: 3 } }).rate, 3);

// Formatting matches the documented specs.
assert.match(formatAgentUiValue(2398, 'currency:USD:0'), /\$2,398/);
assert.equal(formatAgentUiValue(12.5, 'percent:1'), '12.5%');
assert.equal(formatAgentUiValue('', 'number'), '');

// The validator keeps allowlisted fields, rejects unknown types/actions/expressions, and enforces limits.
const good = validateAgentUi({ title: ' Mortgage ', spec });
assert.equal(good.title, 'Mortgage');
assert.equal(good.spec.root.children.length, 4);
assert.throws(() => validateAgentUi({ title: 'T', spec: { root: { type: 'script', text: 'x' } } }), /Unknown AgentUI node type/);
assert.throws(() => validateAgentUi({ title: 'T', spec: { root: { type: 'button', label: 'x', action: { kind: 'link', url: 'http://example.com' } } } }), /Only https/);
assert.throws(() => validateAgentUi({ title: 'T', spec: { root: { type: 'stat', expr: 'evil(1)' } } }), /Bad expression/);
assert.throws(() => validateAgentUi({ title: 'T', spec: { root: { type: 'stat', expr: 'missing + 1' } } }), /Bad expression/);
assert.throws(() => validateAgentUi({ title: '', spec }), /short title/);
const linked = validateAgentUi({ title: 'T', spec: { root: { type: 'button', label: 'Map', action: { kind: 'link', url: 'https://example.com/x' } } } });
assert.equal(linked.spec.root.action.url, 'https://example.com/x');
for (const t of ['render_agent_ui', 'slider', 'tabs', 'chart', 'table', 'submit', 'visibleWhen']) assert.ok(AGENT_UI_DESCRIPTION.includes(t), `contract documents ${t}`);
// Scenario nodes: a weather strip and a directions card validate, icons survive, bad links still fail.
const trip = validateAgentUi({ title: 'Trip', spec: { root: { type: 'stack', children: [
  { type: 'weather', label: 'Lisbon', rows: [['Fri', 24, 17, 10, 'sun']], caption: 'Sample data' },
  { type: 'map', label: 'Alfama', text: 'Lisbon', caption: '20 min', icon: 'map-pin', action: { kind: 'link', url: 'https://www.google.com/maps/dir/?api=1&destination=Alfama' } },
  { type: 'steps', children: [{ type: 'step', label: 'Arrive', caption: '15:00', icon: 'plane', text: 'Check in.' }] },
] } } });
assert.equal(trip.spec.root.children[0].type, 'weather');
assert.equal(trip.spec.root.children[1].icon, 'map-pin');
for (const t of ['map', 'weather', 'Directions', 'Trip plan', 'Web research']) assert.ok(AGENT_UI_DESCRIPTION.includes(t), `contract documents scenario ${t}`);

fs.rmSync(fixture, { recursive: true, force: true });
console.log('agent-ui: expressions, initial state, formatting and validator passed.');
