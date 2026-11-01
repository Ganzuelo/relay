// Offline tests for Relay Memory: the SQLite store (search, entities, trust, duplicates, secrets), and the real
// coordinator + Relay MCP server over HTTP with scripted "models" (remember/recall/update/forget/rate, cards, undo,
// visibility, the settings toggle and turn-start context). No vendor calls, isolated disk.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'memory-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `
const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export {MemoryStore, looksSecret} from './src/main/memory';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, RelayMcp, MemoryStore, looksSecret } = require(path.join(dir, 'test.cjs'));
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

const results = [];
const check = async (name, fn) => { await fn(); results.push(name); console.log('ok -', name); };

// ---- Store ----
const s = new MemoryStore(':memory:');
await check('store: add, stemmed search, entities and ranking', () => {
  const a = s.add({ content: 'Josh wants Relay to use system fonts only, never the bundled X font.', category: 'preference', authorId: 'a1', authorName: 'Ada' }).fact;
  s.add({ content: 'The "Grok Bot" UI is the reference for every Relay screen.', category: 'project', authorId: 'a1', authorName: 'Ada' });
  s.add({ content: 'Deploys happen on Fridays.', category: 'general' });
  assert.equal(a.trust, 0.5); assert.equal(a.category, 'preference'); assert.equal(a.authorName, 'Ada');
  assert.equal(s.search('which font should I use')[0].id, a.id, 'porter stemming: font matches fonts');
  assert.ok(s.get(2).about.includes('Grok Bot'), 'quoted names become entities');
  assert.deepEqual(s.about('grok bot').map(f => f.id), [2]);
  assert.equal(s.add({ content: 'Deploys happen on Fridays' }).duplicate, true, 'exact duplicate (punctuation/case) is reused');
  assert.equal(s.add({ content: 'deploys happen on fridays.', authorId: 'b' }).fact.id, 3);
  assert.equal(s.get(3).trust, 1, 'facts the user writes start fully trusted');
  assert.equal(s.count(), 3);
});
await check('store: secrets and oversized content are refused', () => {
  assert.throws(() => s.add({ content: 'The OpenAI key is sk-abcdefghijklmnopqrstuvwx' }), /password, key or token/);
  assert.throws(() => s.add({ content: 'password: hunter2hunter2' }), /Credentials/);
  assert.ok(!looksSecret('Josh prefers short passwords prompts in the UI'));
  assert.throws(() => s.add({ content: 'x'.repeat(501) }), /under 500/);
  assert.throws(() => s.add({ content: 'ok', category: 'nope' }), /Category/);
});
await check('store: trust feedback, privacy and update/restore', () => {
  const f = s.add({ content: 'Codex runs in a read-only sandbox for chat.', authorId: 'a1', private: true }).fact;
  assert.equal(s.feedback(f.id, false).trust, 0.4); assert.equal(s.feedback(f.id, true).trust, 0.45);
  assert.ok(s.search('sandbox', { viewerId: 'a1' }).some(x => x.id === f.id), 'author sees its private fact');
  assert.ok(!s.search('sandbox', { viewerId: 'b2' }).some(x => x.id === f.id), 'other agents do not');
  assert.ok(s.search('sandbox').some(x => x.id === f.id), 'the user sees everything');
  for (let i = 0; i < 3; i++) s.feedback(f.id, false);
  assert.ok(!s.search('sandbox', { viewerId: 'a1' }).some(x => x.id === f.id), 'low-trust facts stop reaching agents');
  const before = s.get(f.id);
  s.update(f.id, { content: 'Codex chat mode uses a read-only sandbox.' });
  assert.equal(s.search('chat mode sandbox')[0].content, 'Codex chat mode uses a read-only sandbox.');
  assert.ok(!s.search('runs').some(x => x.id === f.id), 'old text left the index');
  s.remove(f.id); assert.equal(s.get(f.id), undefined);
  s.restore(before); assert.equal(s.get(f.id).content, before.content); assert.equal(s.get(f.id).trust, before.trust);
  assert.throws(() => s.update(f.id, { content: 'Deploys happen on Fridays.' }), /already says that/);
});
await check('store: relevant() gives pinned first within budget and counts uses', () => {
  const pin = s.add({ content: 'Always call them agents, not bots.', pinned: true }).fact;
  const got = s.relevant('what font', 'a1', 2000);
  assert.equal(got[0].id, pin.id); assert.ok(got.some(f => /fonts/.test(f.content)));
  assert.ok(!got.some(f => /Fridays/.test(f.content)), 'unrelated facts are left out');
  assert.equal(s.get(pin.id).uses, 1);
  assert.equal(s.relevant('what font', 'a1', 60).length, 1, 'budget respected');
});
s.close();

await check('retrieval evaluation: crowded pins preserve relevant, visible, trusted context', () => {
  const store = new MemoryStore(':memory:');
  try {
    for (let i = 0; i < 15; i++) store.add({ content: `Pinned convention ${i}: ${String.fromCharCode(65 + i).repeat(70)}`, pinned: true });
    const target = store.add({ content: 'Deployment requires approval from Morgan.', authorId: 'a' }).fact;
    const secret = store.add({ content: 'Deployment credentials belong to Casey.', authorId: 'b', private: true }).fact;
    const stale = store.add({ content: 'Deployment uses the retired cluster.', authorId: 'a' }).fact;
    for (let i = 0; i < 4; i++) store.feedback(stale.id, false);
    const facts = store.relevant('deployment approval', 'a');
    assert.ok(facts.some(f => f.id === target.id), 'relevant fact survives crowded pins');
    assert.ok(!facts.some(f => f.id === secret.id), 'private fact is excluded');
    assert.ok(!facts.some(f => f.id === stale.id), 'low-trust fact is excluded');
    assert.ok(facts.length <= 12);
    assert.ok(facts.reduce((n, f) => n + f.content.length + 24, 0) <= 2000);
    assert.equal(new Set(facts.map(f => f.id)).size, facts.length);
    assert.ok(store.relevant('deployments', 'a').some(f => f.id === target.id), 'stemmed phrasing retrieves target');
    assert.ok(store.relevant('unrelated zebras', 'a').every(f => f.pinned), 'unmatched query supplies only pins');
  } finally { store.close(); }
});

// ---- Coordinator + MCP ----
const c = new Coordinator(); c.state.skillSources = []; c.state.settings.userName = 'Josh';
const mcp = new RelayMcp(c.skills, c.connections, c.ui, c, c.memoryTools); await mcp.start(); c.setMcp(mcp);
const A = c.createBot({ name: 'Ada', runtime: 'codex' }), B = c.createBot({ name: 'Bea', runtime: 'claude-code' });
await check('retrieval failure is logged and disclosed in model context', () => {
  const original = c.memory.relevant;
  const log = console.error;
  const errors = [];
  try {
    c.memory.relevant = () => { throw new Error('fixture failure'); };
    console.error = (...args) => errors.push(args);
    assert.match(c.memoryContext(A, 'hello'), /retrieval is unavailable/);
    assert.equal(errors.length, 1);
  } finally { c.memory.relevant = original; console.error = log; }
});
const clients = new Map();
const bridge = async id => {
  if (!clients.has(id)) {
    const client = new Client({ name: 'fake-runtime', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(id))));
    clients.set(id, client);
  }
  return clients.get(id);
};
const call = async (id, name, args) => (await bridge(id)).callTool({ name, arguments: args });
const textOf = r => r.content.map(x => x.text).join('');
const cards = id => c.state.messages[id].filter(m => m.role === 'memory');
const models = new Map(); const seen = new Map();
globalThis.__modelRun = async ctx => { seen.set(ctx.bot.id, ctx); const fn = models.get(ctx.bot.id); if (fn) await fn(ctx); };
const events = []; c.onEvent(e => { if (e.type === 'memories') events.push(e.count); });

try {
  await check('tools are listed when memory is on; writes need an active run', async () => {
    const tools = (await (await bridge(A.id)).listTools()).tools.map(t => t.name);
    for (const t of ['remember', 'recall', 'update_memory', 'forget_memory', 'rate_memory']) assert.ok(tools.includes(t), t);
    const r = await call(A.id, 'remember', { content: 'Outside a run' });
    assert.equal(r.isError, true); assert.match(textOf(r), /while you are answering/);
  });

  let saved;
  await check('remember during a run: card, count event, instructions and duplicate reuse', async () => {
    models.set(A.id, async ctx => {
      saved = await call(A.id, 'remember', { content: 'Josh wants system fonts only in Relay.', category: 'preference', about: ['Relay'] });
      const dup = await call(A.id, 'remember', { content: 'josh wants system fonts only in relay' });
      assert.match(textOf(dup), /Already remembered as #\d+/);
      ctx.emit({ type: 'text-delta', text: 'Noted.' });
    });
    await c.sendPrompt(A.id, 'Use system fonts only, please.');
    assert.match(textOf(saved), /Saved as memory #(\d+)/);
    assert.match(seen.get(A.id).relay.instructions, /Relay memory is shared/);
    const card = cards(A.id).at(-1);
    assert.equal(card.memory.action, 'saved'); assert.equal(card.memory.content, 'Josh wants system fonts only in Relay.');
    assert.equal(cards(A.id).length, 1, 'no card for the duplicate');
    assert.equal(c.state.memoryCount, 1); assert.equal(events.at(-1), 1);
    const order = c.state.messages[A.id].slice(-3).map(m => m.role);
    assert.deepEqual(order, ['user', 'memory', 'assistant']);
  });

  await check('another agent gets the memory at turn start and can recall it', async () => {
    let recalled;
    models.set(B.id, async () => { recalled = await call(B.id, 'recall', { about: 'Relay' }); });
    await c.sendPrompt(B.id, 'Which font should the sidebar use?');
    assert.match(seen.get(B.id).bot.instructions, /Relay memory \(saved earlier[\s\S]*- #\d+ Josh wants system fonts only in Relay\./);
    assert.match(textOf(recalled), /\[preference\] Josh wants system fonts only in Relay\. \(saved by Ada, trust 0\.50/);
  });

  await check('update, forget and rate: cards with before-state; user-written and pinned facts are protected', async () => {
    const id = Number(textOf(saved).match(/#(\d+)/)[1]);
    const user = c.saveMemory({ content: 'Josh lives in Denver.', category: 'person', pinned: false, private: false });
    let r1, r2, r3, r4;
    models.set(B.id, async () => {
      r1 = await call(B.id, 'update_memory', { id, content: 'Josh wants system fonts only (Segoe UI on Windows).', reason: 'More precise' });
      r2 = await call(B.id, 'rate_memory', { id, helpful: true });
      r3 = await call(B.id, 'update_memory', { id: user.id, content: 'Josh lives in Boulder.', reason: 'guess' });
      r4 = await call(B.id, 'forget_memory', { id, reason: 'test' });
    });
    await c.sendPrompt(B.id, 'Refine the font memory.');
    assert.match(textOf(r1), /Updated memory/); assert.match(textOf(r2), /trust is now 0\.55/);
    assert.equal(r3.isError, true); assert.match(textOf(r3), /only they can change it/);
    assert.match(textOf(r4), /Forgot memory/);
    const [upd, forgot] = cards(B.id);
    assert.equal(upd.memory.action, 'updated'); assert.equal(upd.memory.before.content, 'Josh wants system fonts only in Relay.'); assert.equal(upd.memory.reason, 'More precise');
    assert.equal(forgot.memory.action, 'forgot');
    assert.equal(c.memory.get(id), undefined);
    // Undo the forget, then undo the update: back to the original wording.
    c.undoMemory(B.id, forgot.id); assert.equal(c.memory.get(id).content, 'Josh wants system fonts only (Segoe UI on Windows).');
    c.undoMemory(B.id, upd.id); assert.equal(c.memory.get(id).content, 'Josh wants system fonts only in Relay.');
    assert.equal(cards(B.id)[0].memory.undone, true);
    c.undoMemory(B.id, upd.id); // a second undo is a no-op
    // Undo a save removes the fact.
    c.undoMemory(A.id, cards(A.id)[0].id); assert.equal(c.memory.get(id), undefined);
  });

  await check('private memories stay with their author', async () => {
    let r;
    models.set(A.id, async () => { r = await call(A.id, 'remember', { content: 'My scratch notes live in notes.md.', private: true }); });
    await c.sendPrompt(A.id, 'remember privately');
    const id = Number(textOf(r).match(/#(\d+)/)[1]);
    assert.equal(cards(A.id).at(-1).memory.private, true);
    const other = await call(B.id, 'recall', { query: 'scratch notes' });
    assert.doesNotMatch(textOf(other), /notes\.md/);
    const rate = await call(B.id, 'rate_memory', { id, helpful: false });
    assert.equal(rate.isError, true); assert.match(textOf(rate), /no memory/);
  });

  await check('per-turn write cap', async () => {
    let last;
    models.set(A.id, async () => { for (let i = 0; i < 11; i++) last = await call(A.id, 'remember', { content: `Distinct fact number ${i} about topic${i}.` }); });
    await c.sendPrompt(A.id, 'save lots');
    assert.equal(last.isError, true); assert.match(textOf(last), /already changed 10 memories/);
  });

  await check('turning memory off hides tools and turn-start memories; saved facts are kept', async () => {
    const count = c.state.memoryCount;
    c.updateSettings({ memory: false });
    const tools = (await (await bridge(B.id)).listTools()).tools.map(t => t.name);
    assert.ok(!tools.includes('remember') && !tools.includes('recall'));
    models.set(B.id, async () => {});
    await c.sendPrompt(B.id, 'Distinct fact number 3');
    assert.doesNotMatch(seen.get(B.id).bot.instructions, /Relay memory/);
    assert.doesNotMatch(seen.get(B.id).relay.instructions, /Relay memory is shared/);
    assert.equal(c.memory.count(), count);
    c.updateSettings({ memory: true });
    await c.sendPrompt(B.id, 'Distinct fact number 3');
    assert.match(seen.get(B.id).bot.instructions, /Distinct fact number 3/);
  });

  await check('user review actions: list, search, edit, pin, delete, clear; persists across restart', async () => {
    assert.ok(c.listMemories().length >= 10);
    assert.equal(c.listMemories('topic7')[0].content, 'Distinct fact number 7 about topic7.');
    const f = c.listMemories('topic7')[0];
    const edited = c.saveMemory({ content: 'Edited by Josh.', category: 'decision', pinned: true, private: false }, f.id);
    assert.equal(edited.trust, 1); assert.equal(edited.pinned, true); assert.equal(edited.userEdited, true);
    c.saveMemory({ content: 'Edited by Josh.', category: 'decision', pinned: false, private: false }, f.id);
    models.set(A.id, async () => { const r = await call(A.id, 'forget_memory', { id: f.id, reason: 'x' }); assert.match(textOf(r), /edited or pinned/); });
    await c.sendPrompt(A.id, 'try to forget the edited one');
    assert.throws(() => c.saveMemory({ content: 'Edited by Josh', category: 'general', pinned: false, private: false }), /already says that/);
    c.deleteMemory(f.id); assert.equal(c.memory.get(f.id), undefined);
    const n = c.state.memoryCount;
    c.closeMemory();
    const again = new Coordinator();
    assert.equal(again.state.memoryCount, n, 'memory.db survives a restart');
    again.clearMemories(); assert.equal(again.state.memoryCount, 0);
    again.closeMemory();
  });
} finally {
  for (const client of clients.values()) await client.close().catch(() => {});
  await mcp.close();
  c.closeMemory();
}
console.log(`\n${results.length} checks passed`);
fs.rmSync(dir, { recursive: true, force: true });
