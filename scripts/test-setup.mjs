// Offline integration test for guided agent setup: real coordinator/store/skill service, fake model, no vendor calls.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'setup-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__runs = [];
globalThis.__turn = async () => {};
// Relay-capable runtimes share one fake; API-key adapters are separate objects, as in the real module.
const adapterStub = `
const run = async ctx => { globalThis.__runs.push(ctx); await globalThis.__turn(ctx); ctx.emit({type: 'text-delta', text: 'OK'}); };
const relay = { run }, api = { run };
export const codexAdapter=relay, codexChatAdapter=relay, claudeCodeAdapter=relay, claudeChatAdapter=relay;
export const anthropicAdapter=api, openaiAdapter=api, xaiAdapter=api, museAdapter=api;
export const detectCodex=async()=>({available:true}), detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}), readClaudeAccount=readOpenAIAccount;
export const signInOpenAI=readOpenAIAccount, signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={};' : adapterStub, loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, RelayMcp } = require(path.join(dir, 'test.cjs'));
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

const c = new Coordinator();
c.state.skillSources = [];
c.setMcp({ urlFor: () => 'http://127.0.0.1:1/mcp/test' });
c.state.skills = [{ id: 'figma-review', name: 'figma-review', description: 'Review Figma files', origin: 'folder', status: 'active', hasScripts: false, installedAt: 1, version: 1 }];
const msgs = id => c.state.messages[id];
const settle = async () => { for (let i = 0; i < 50 && c.state.bots.some(b => b.status === 'working'); i++) await new Promise(r => setTimeout(r, 10)); };

// 1. Creating with setup: no greeting, a kickoff turn with setup instructions that asks a question.
let questionId;
globalThis.__turn = async ctx => {
  assert.throws(() => c.setupTools.askUser(ctx.bot.id, { question: 'Q?', options: ['only one'] }), /two different options/);
  c.setupTools.askUser(ctx.bot.id, { question: 'What will I help with?', options: ['Design reviews', 'Writing code', 'Design reviews'] });
};
const nova = c.createBot({ name: 'Nova', runtime: 'codex', setup: true });
await settle();
assert.equal(nova.setup, 'pending');
assert.equal(globalThis.__runs.length, 1);
assert.match(globalThis.__runs[0].prompt, /You were just created in Relay as "Nova"/);
assert.match(globalThis.__runs[0].relay.instructions, /hasn't been set up yet/);
assert.ok(!msgs(nova.id).some(m => m.role === 'user'), 'Kickoff is not shown as a user message');
assert.ok(!msgs(nova.id).some(m => m.role === 'assistant' && /glad to be on the team/.test(m.text)), 'No canned greeting');
assert.ok(msgs(nova.id).some(m => m.role === 'event' && /ask a few questions/.test(m.text)));
const question = msgs(nova.id).find(m => m.role === 'question');
questionId = question.id;
assert.deepEqual(question.question.options, ['Design reviews', 'Writing code'], 'Duplicate options dropped');
assert.equal(nova.sessions.find(s => s.id === nova.activeSessionId).title, 'Setup');
assert.throws(() => c.setupTools.askUser(nova.id, { question: 'Q?', options: ['a', 'b'] }), /while you are answering/);

// 2. The answer arrives as a user message; the agent proposes its setup.
let proposal;
globalThis.__turn = async ctx => {
  assert.match(ctx.relay.instructions, /hasn't been set up yet/);
  assert.match(await c.setupTools.listCatalog(nova.id), /figma-review \| figma-review \| Review Figma files/);
  await assert.rejects(c.setupTools.proposeSetup(nova.id, { summary: 's', role: 'r', instructions: 'i', skills: [{ key: 'nope', reason: '' }] }), /Unknown skill keys: nope/);
  await c.setupTools.proposeSetup(nova.id, { summary: 'First try', role: 'Designer', instructions: 'Old', skills: [] });
  proposal = await c.setupTools.proposeSetup(nova.id, { summary: 'I review designs.', role: 'Product Designer', instructions: 'Review designs for clarity.', skills: [{ key: 'figma-review', reason: 'You use Figma' }] });
};
await c.sendPrompt(nova.id, 'Design reviews');
assert.match(proposal, /showing in a card/);
const cards = msgs(nova.id).filter(m => m.role === 'setup');
assert.equal(cards.length, 2);
assert.equal(cards[0].setup.status, 'dismissed', 'A newer proposal replaces the open one');
const card = cards[1];
assert.equal(card.setup.status, 'pending');
assert.deepEqual(card.setup.skills.map(s => [s.key, s.reason]), [['figma-review', 'You use Figma']]);

// 3. Applying (with the user's edits) sets role, instructions and skills without losing the setup conversation.
const setupTask = nova.activeSessionId;
const setupMessages = msgs(nova.id).map(m => m.id);
await c.applySetup(nova.id, card.id, { role: 'Product Designer', instructions: 'Review designs for clarity and accessibility.', skillKeys: ['figma-review', 'not-proposed'] });
assert.equal(nova.setup, 'done');
assert.equal(nova.label, 'Product Designer');
assert.equal(nova.role.id, 'starter-product-designer', 'Matches an existing role by title');
assert.equal(nova.role.instructions, '', 'Setup apply keeps the role as a label; the proposal is the agent\'s own instructions');
assert.equal(nova.instructions, 'Review designs for clarity and accessibility.');
assert.deepEqual(nova.skills, ['figma-review']);
assert.equal(nova.runtime, 'codex');
assert.equal(card.setup.status, 'applied');
assert.equal(nova.activeSessionId, setupTask);
assert.deepEqual(msgs(nova.id).filter(m => setupMessages.includes(m.id)).map(m => m.id), setupMessages);
assert.ok(msgs(nova.id).filter(m => setupMessages.includes(m.id)).every(m => m.sessionId === setupTask));
assert.match(msgs(nova.id).at(-1).text, /Nova is set up as Product Designer with 1 skill/);
await assert.rejects(c.applySetup(nova.id, card.id, { role: '', instructions: 'x', skillKeys: [] }), /already handled/);
assert.equal(c.setupTools.pending(nova.id), false);
await assert.rejects(c.setupTools.proposeSetup(nova.id, { summary: 's', role: 'r', instructions: 'i', skills: [] }), /already done/);
globalThis.__turn = async ctx => {
  assert.match(ctx.recoveryContext, /Design reviews/);
  assert.equal(ctx.bot.activeSessionId, setupTask);
  assert.doesNotMatch(ctx.relay.instructions, /hasn't been set up yet/);
  assert.doesNotMatch(ctx.bot.instructions, /Clarify the user need/);
  assert.match(ctx.bot.instructions, /Review designs for clarity and accessibility/);
  assert.match(ctx.bot.instructions, /You are Nova, the Product Designer/);
  assert.match(ctx.bot.instructions, /Never refer to yourself in the third person/);
};
await c.sendPrompt(nova.id, 'Hello');

// 4. Skipping from the card ends setup without changing anything; a new role title becomes an ad-hoc role.
globalThis.__turn = async ctx => { await c.setupTools.proposeSetup(ctx.bot.id, { summary: 's', role: 'Tax Helper', instructions: 'Help with taxes.', skills: [] }); };
const juno = c.createBot({ name: 'Juno', runtime: 'claude-code', setup: true });
await settle();
const junoCard = msgs(juno.id).find(m => m.role === 'setup');
c.dismissSetup(juno.id, junoCard.id);
assert.equal(juno.setup, 'done'); assert.equal(juno.label, ''); assert.equal(junoCard.setup.status, 'dismissed');
assert.match(msgs(juno.id).at(-1).text, /Setup skipped/);
globalThis.__turn = async ctx => { if (ctx.bot.name === 'Atlas') await c.setupTools.proposeSetup(ctx.bot.id, { summary: 's', role: 'Tax Helper', instructions: 'Help with taxes.', skills: [] }); };
const atlas = c.createBot({ name: 'Atlas', runtime: 'codex', setup: true });
await settle();
await c.applySetup(atlas.id, msgs(atlas.id).find(m => m.role === 'setup').id, { role: 'Tax Helper', instructions: 'Help with taxes.', skillKeys: [] });
assert.equal(atlas.label, 'Tax Helper'); assert.ok(c.state.roles.find(r => r.title === 'Tax Helper')?.adHoc);

// 5. API-key agents have no Relay tools: no setup, the normal greeting instead.
c.state.providers.anthropic.authMode = 'apiKey';
const before = globalThis.__runs.length;
const sage = c.createBot({ name: 'Sage', runtime: 'anthropic', setup: true });
await settle();
assert.equal(sage.setup, undefined);
assert.equal(globalThis.__runs.length, before);
assert.ok(msgs(sage.id).some(m => m.role === 'assistant' && /glad to be on the team/.test(m.text)));

// 6. Without the setup flag (Skip, set up later) nothing runs. Relay-capable agents get an event, not a fake greeting.
const plain = c.createBot({ name: 'Plain', runtime: 'codex' });
assert.equal(plain.setup, undefined); assert.equal(globalThis.__runs.length, before);
assert.ok(msgs(plain.id).some(m => m.role === 'event' && m.text === 'Plain is ready.'));
assert.ok(!msgs(plain.id).some(m => m.role === 'assistant'));

// 7. Over Relay's real MCP server: ask_user always, the catalog and proposal tools only while setup is pending.
const mcp = new RelayMcp(c.skills, c.connections, c.ui, c, c.memoryTools, c.setupTools); await mcp.start();
const toolsFor = async id => { const client = new Client({ name: 'fake-runtime', version: '1.0.0' }); await client.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(id))));
  const names = (await client.listTools()).tools.map(t => t.name); await client.close(); return names; };
plain.setup = 'pending';
let names = await toolsFor(plain.id);
for (const t of ['ask_user', 'list_skill_catalog', 'propose_setup']) assert.ok(names.includes(t), t);
names = await toolsFor(nova.id);
assert.ok(names.includes('ask_user')); assert.ok(!names.includes('propose_setup') && !names.includes('list_skill_catalog'));
await mcp.close();

c.closeMemory();
console.log('PASS: kickoff turn with setup instructions and no user bubble, question cards (validation, dedupe, active-run only), catalog listing, proposal validation and replacement, apply (role match, instructions, skills, same task and recovery), skip, ad-hoc roles, no setup for API-key agents or skipped setup, MCP tool exposure. No vendor calls.');
