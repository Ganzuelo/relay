// Tickets (docs/tickets.md): keys, prefixes, moves, migration from project task lists and tickets.json saving.
// Real store on a disposable profile; no app launch or vendor calls.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const scratch = path.resolve('scratch');
fs.mkdirSync(scratch, { recursive: true });
const fixture = fs.mkdtempSync(path.join(scratch, 'tickets-unit-'));
await build({ stdin: { contents: "export * from './src/main/tickets'; export {defaultState,loadState,saveState,loadTickets,saveTickets,backupState} from './src/main/store';", resolveDir: process.cwd() },
  outfile: path.join(fixture, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', plugins: [{ name: 'profile', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
    b.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const app={getPath:()=>globalThis.__ticketsProfile}; export const safeStorage={};', loader: 'js' }));
  } }] });
const require = createRequire(import.meta.url);
const { TicketService, suggestPrefix, defaultState, loadState, saveState, loadTickets, saveTickets, backupState } = require(path.join(fixture, 'test.cjs'));

const results = [];
const check = (name, fn) => { fn(); results.push(name); console.log('ok -', name); };
let profileCount = 0;
/** A fresh profile folder; returns where state.json and tickets.json live. */
const profile = () => { globalThis.__ticketsProfile = path.join(fixture, `profile-${++profileCount}`); return path.join(globalThis.__ticketsProfile, 'relay'); };
const service = state => new TicketService({ state, load: loadTickets, save: saveTickets, backup: () => backupState('before-tickets'),
  changed() {}, projectsChanged: () => saveState(state, true) });
const project = (id, name) => ({ id, name, path: `/p/${id}`, instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'black', pinned: false, lastActivityAt: 0, createdAt: 0 });

check('prefixes come from the name and never collide', () => {
  assert.equal(suggestPrefix('Relay', new Set()), 'REL');
  assert.equal(suggestPrefix('My cool app', new Set()), 'MCA');
  assert.equal(suggestPrefix('Relay', new Set(['REL'])), 'RELA');
  assert.equal(suggestPrefix('42', new Set()), 'PRJ');
  assert.equal(suggestPrefix('Café', new Set()), 'CAF');
});

check('keys: per-prefix numbers, never reused after a delete or a restart', () => {
  const dir = profile();
  const state = defaultState();
  state.projects.push(project('a', 'Relay'));
  const t = service(state);
  const one = t.add({ title: 'First', projectId: 'a' }, 'user');
  const two = t.add({ title: 'Second', projectId: 'a' }, 'user');
  const loose = t.add({ title: 'Loose thought' }, 'user');
  assert.deepEqual([one.key, two.key, loose.key], ['REL-1', 'REL-2', 'RLY-1']);
  assert.deepEqual([one.status, loose.status], ['todo', 'inbox'], "the user's project tickets skip the Inbox; others wait there");
  assert.equal(t.add({ title: 'From an agent', projectId: 'a' }, 'agent-id').status, 'inbox');
  t.remove(two.id);
  assert.equal(t.add({ title: 'Third', projectId: 'a' }, 'user').key, 'REL-4', 'a deleted number stays used');
  assert.ok(!JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).tickets, 'tickets are not saved in state.json');
  const again = defaultState(); again.projects = state.projects;
  const reloaded = service(again);
  assert.equal(again.tickets.length, 4);
  assert.equal(reloaded.add({ title: 'After restart', projectId: 'a' }, 'user').key, 'REL-5');
});

check('lookup, validation, labels and moves', () => {
  profile();
  const state = defaultState();
  state.projects.push(project('a', 'Relay'), project('b', 'Site'));
  state.bots.push({ id: 'agent' });
  const t = service(state);
  const ticket = t.add({ title: '  Fix   the sidebar ', type: 'bug', priority: 'high', labels: ['UI', ' ui ', 'Sidebar'], assigneeId: 'agent' }, 'user');
  assert.deepEqual([ticket.title, ticket.type, ticket.priority, ticket.labels, ticket.assigneeId], ['Fix the sidebar', 'bug', 'high', ['ui', 'sidebar'], 'agent']);
  assert.equal(t.get('rly-1'), ticket, 'keys match in any case');
  assert.throws(() => t.add({ title: ' ' }, 'user'), /1–200/);
  assert.throws(() => t.add({ title: 'x', status: 'later' }, 'user'), /Status must be/);
  assert.throws(() => t.add({ title: 'x', type: 'epic' }, 'user'), /Type must be/);
  assert.throws(() => t.add({ title: 'x', assigneeId: 'nobody' }, 'user'), /no longer exists/);
  const spike = t.add({ title: 'Look into auth', type: 'spike', assigneeId: 'user' }, 'user');
  assert.deepEqual([spike.type, spike.assigneeId], ['spike', 'user']);
  assert.throws(() => t.add({ title: 'x', labels: Array.from({ length: 11 }, (_, i) => `l${i}`) }, 'user'), /up to 10 labels/);
  assert.equal(t.add({ title: 'Parked', status: 'backlog' }, 'user').status, 'backlog');
  assert.equal(t.add({ title: 'Ready for a look', status: 'review' }, 'user').status, 'review');
  assert.equal(t.add({ title: 'Dropped', status: 'canceled' }, 'user').status, 'canceled');
  assert.throws(() => t.add({ title: 'x', attachments: [{ id: 'nope', name: 'a.txt', size: 1, mime: 'text/plain' }] }, 'user'), /Invalid attachment/);
  assert.throws(() => t.get('NOPE-9'), /no ticket NOPE-9/);
  const moved = t.update(ticket.id, { projectId: 'b' }, 'user');
  assert.deepEqual([moved.key, moved.aliases, moved.projectId], ['SIT-1', ['RLY-1'], 'b']);
  t.update('RLY-1', { projectId: 'a' }, 'user');
  assert.deepEqual([ticket.key, ticket.aliases], ['REL-1', ['RLY-1', 'SIT-1']]);
  assert.equal(t.get('SIT-1'), ticket, 'every earlier key still resolves');
  const before = ticket.updatedAt;
  t.update(ticket.id, { title: 'Fix the sidebar' }, 'agent');
  assert.equal(ticket.updatedAt, before, 'an edit that changes nothing is not an update');
});

check('prefixes can change until the first ticket', () => {
  profile();
  const state = defaultState();
  state.projects.push(project('a', 'Relay'), project('b', 'Site'));
  const t = service(state);
  assert.throws(() => t.setPrefix('a', 'R'), /2–5 letters/);
  assert.throws(() => t.setPrefix('a', 'TOOLONG'), /2–5 letters/);
  assert.throws(() => t.setPrefix('a', 'RLY'), /already used/, 'the no-project prefix is reserved');
  t.setPrefix('a', 'core');
  assert.equal(state.projects[0].ticketPrefix, 'CORE');
  t.add({ title: 'x', projectId: 'a' }, 'user');
  assert.throws(() => t.setPrefix('b', 'CORE'), /already used/);
  assert.throws(() => t.setPrefix('a', 'APP'), /already has tickets, so its prefix stays CORE/);
});

check('merging, the open-ticket limit and removed projects', () => {
  profile();
  const state = defaultState();
  state.projects.push(project('a', 'Relay'));
  const t = service(state);
  const target = t.add({ title: 'Login is slow', projectId: 'a', notes: 'Seen on Monday', labels: ['perf'] }, 'user');
  const dupe = t.add({ title: 'Slow login again', notes: 'Safari', labels: ['auth'] }, 'user');
  const merged = t.merge(dupe.key, target.key, 'user');
  assert.equal(merged.notes, 'Seen on Monday\n\nFrom RLY-1: Slow login again\nSafari');
  assert.deepEqual([merged.aliases, merged.labels], [['RLY-1'], ['perf', 'auth']]);
  assert.equal(t.get('RLY-1'), merged, "the merged ticket's key leads to the target");
  assert.throws(() => t.merge(target.id, target.id, 'user'), /different ticket/);
  const long = t.add({ title: 'Long', notes: 'x'.repeat(3990) }, 'user');
  assert.throws(() => t.merge(long.id, target.id, 'user'), /4,000/);
  for (let i = state.tickets.filter(x => !x.projectId).length; i < 300; i++) t.add({ title: `Thought ${i}` }, 'user');
  assert.throws(() => t.add({ title: 'One too many' }, 'user'), /up to 300 open tickets without a project/);
  t.update(long.id, { status: 'done' }, 'user');
  t.add({ title: 'Room again' }, 'user');
  state.projects = [];
  t.detachRemovedProjects();
  assert.equal(merged.projectId, undefined);
  assert.match(merged.key, /^RLY-\d+$/);
  assert.ok(merged.aliases.includes('REL-1'));
});

check('project task lists move to tickets once, with a backup, and survive a crash mid-way', () => {
  const dir = profile();
  const old = defaultState();
  const todo = (id, title, createdAt, extra = {}) => ({ id, title, notes: '', status: 'todo', createdBy: 'user', createdAt, updatedAt: createdAt, updatedBy: 'user', ...extra });
  old.projects.push({ ...project('a', 'Relay'), todos: [todo('t2', 'Second', 20, { status: 'doing', assigneeId: 'agent', notes: 'Half' }), todo('t1', 'First', 10)] },
    { ...project('b', 'Site'), todos: [] });
  saveState(old, true);
  const legacy = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');

  // A crash after tickets.json is written but before state.json drops the task lists.
  const crashed = loadState();
  new TicketService({ state: crashed, load: loadTickets, save: saveTickets, backup: () => backupState('before-tickets'), changed() {}, projectsChanged() {} });
  assert.equal(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'), legacy, 'state.json untouched so far');
  assert.equal(fs.readFileSync(path.join(dir, 'state.json.before-tickets'), 'utf8'), legacy, 'backed up first');

  const state = loadState();
  assert.ok(Array.isArray(state.projects[0].todos), 'loading keeps the old lists until they are moved');
  service(state);
  assert.deepEqual(state.tickets.map(t => [t.id, t.key, t.title, t.status, t.assigneeId, t.notes, t.type, t.priority]),
    [['t1', 'REL-1', 'First', 'todo', undefined, '', 'task', 'normal'], ['t2', 'REL-2', 'Second', 'doing', 'agent', 'Half', 'task', 'normal']], 'numbered in the order they were added, not duplicated');
  assert.ok(state.projects.every(p => !('todos' in p)));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.ok(saved.projects.every(p => !('todos' in p)) && saved.projects[0].ticketPrefix === 'REL');
  assert.equal(saved.projects[1].ticketPrefix, undefined, 'a project with no tasks gets its prefix later');
  backupState('before-tickets');
  assert.equal(fs.readFileSync(path.join(dir, 'state.json.before-tickets'), 'utf8'), legacy, 'the backup is never overwritten');
  const next = loadState(); service(next);
  assert.equal(next.tickets.length, 2, 'nothing to migrate the next time');
});

check('tickets.json is replaced whole; an unreadable one is kept, not emptied', () => {
  const dir = profile();
  const state = defaultState();
  const t = service(state);
  t.add({ title: 'Keep me' }, 'user');
  fs.writeFileSync(path.join(dir, 'tickets.json.tmp'), '{"version":1,"tick');
  assert.deepEqual(loadTickets().tickets.map(x => x.title), ['Keep me'], 'a half-written temp file is ignored');
  fs.writeFileSync(path.join(dir, 'tickets.json'), '{"version":1,"tick');
  assert.throws(() => loadTickets(), /could not read its saved tickets/);
  assert.equal(fs.readFileSync(path.join(dir, 'tickets.json'), 'utf8'), '{"version":1,"tick');
});

fs.rmSync(fixture, { recursive: true, force: true });
console.log(`\n${results.length} checks passed`);
