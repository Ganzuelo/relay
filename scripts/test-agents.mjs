// Offline integration tests for @mentions and agent-to-agent messages: real coordinator, store and Relay MCP
// server over HTTP; each agent's "model" is a script. No vendor calls, isolated disk.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'agents-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `
const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export * from './src/shared/mentions'; export * from './src/shared/agentPhase'; export * from './src/shared/sidebarOrder'; export {defaultState,migratePinnedAgents} from './src/main/store';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, RelayMcp, mentionQuery, rankMentions, mentionSegments, mentionedAgents, agentPhase, exchangeView, exchangeLine, pairHistory, reportOnExchange, pairFocus, peerRuns, sortSidebarAgents, withPinnedAgent, withoutPinnedAgent, migratePinnedAgents, defaultState } = require(path.join(dir, 'test.cjs'));
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

const results = [];
const check = async (name, fn) => { await fn(); results.push(name); console.log('ok -', name); };

// ---- Shared mention parsing ----
await check('mention query detection', () => {
  assert.deepEqual(mentionQuery('hi @Ro', 6), { start: 3, query: 'Ro' });
  assert.deepEqual(mentionQuery('@', 1), { start: 0, query: '' });
  assert.deepEqual(mentionQuery('ask @New Ag', 11), { start: 4, query: 'New Ag' });
  assert.equal(mentionQuery('mail a@b', 8), null, 'email-like text is not a mention');
  assert.equal(mentionQuery('@a\nb', 4), null, 'line break ends a mention');
  assert.equal(mentionQuery('@ x', 3), null, 'leading space is not a query');
});
await check('mention ranking and segments', () => {
  const agents = [{ id: '1', name: 'Research Bot', label: 'Researcher' }, { id: '2', name: 'Rex' }, { id: '3', name: 'Designer', label: 'Product Designer' }, { id: '4', name: 'Research' }];
  assert.deepEqual(rankMentions(agents, 're').map(a => a.id), ['1', '2', '4']);
  assert.deepEqual(rankMentions(agents, 'sign').map(a => a.id), ['3']);
  assert.deepEqual(rankMentions(agents, 'Rex ').map(a => a.id), [], 'a finished mention matches nothing');
  assert.deepEqual(rankMentions(agents, 'Research B').map(a => a.id), ['1'], 'names with spaces keep matching');
  assert.deepEqual(rankMentions(agents, 'Research ').map(a => a.id), ['1']);
  assert.deepEqual(rankMentions(agents, 'bot').map(a => a.id), ['1']);
  assert.deepEqual(rankMentions(agents, 'product').map(a => a.id), ['3']);
  const segs = mentionSegments('@Research Bot and @research, not x@Rex or @Rexy', agents);
  assert.deepEqual(segs.filter(s => s.agent).map(s => [s.text, s.agent.id]), [['@Research Bot', '1'], ['@research', '4']]);
  assert.equal(segs.map(s => s.text).join(''), '@Research Bot and @research, not x@Rex or @Rexy');
  assert.deepEqual(mentionedAgents('@Rex @Rex @Designer', agents).map(a => a.id), ['2', '3']);
});

await check('exchange lines and the pair view history', () => {
  const A = { id: 'a', name: 'Bandit' }, B = { id: 'b', name: 'Chilli' }, C = { id: 'c', name: 'Bingo' };
  const ask = (id, botId, agent, at, x) => ({ id, botId, role: 'agent', text: '', createdAt: at, exchange: { agent, initiatedBy: 'user', ...x } });
  const messages = {
    a: [ask('x1', 'a', B, 10, { request: 'brief', reply: 'report', status: 'done' }), ask('x2', 'a', C, 15, { request: 'other pair', status: 'done', reply: 'r' }),
      ask('x4', 'a', B, 40, { request: 'joke?', status: 'running' })],
    b: [{ id: 'u1', botId: 'b', role: 'user', text: 'brief', fromAgent: A, createdAt: 11 }, ask('x3', 'b', A, 20, { request: 'question', status: 'error', error: 'Bandit stopped.' })],
  };
  const fromA = pairHistory(messages, A, B), fromB = pairHistory(messages, B, A);
  assert.deepEqual(fromA.map(p => [p.key, p.from.id]), [['x1:request', 'a'], ['x1:reply', 'b'], ['x3:request', 'b'], ['x4:request', 'a']], 'requests and replies in order, other pairs left out');
  assert.deepEqual(fromB, fromA, 'both agents see the same conversation');
  assert.equal(fromA[2].error, 'Bandit stopped.');
  assert.equal(fromA[3].pending, true);
  assert.equal(pairFocus(fromA, 'a', 11), 'x1:request', "a 'Message from' line points at that agent's message");
  assert.equal(pairFocus(fromA, 'b', 25), 'x3:request');
  assert.equal(pairFocus([], 'b', 25), undefined);
  assert.deepEqual(exchangeLine({ agent: B, status: 'running' }, { name: 'Chilli', status: 'working' }), { name: 'Chilli', status: 'working…', working: true, needsYou: false, done: false, failed: false });
  assert.equal(exchangeLine({ agent: B, status: 'running' }, { name: 'Chilli', status: 'waiting' }).status, 'needs your approval');
  assert.equal(exchangeLine({ agent: B, status: 'running' }, { name: 'Chilli', status: 'idle' }).status, 'waiting for the report');
  assert.equal(exchangeLine({ agent: B, status: 'running' }, undefined).status, 'no longer on the team');
  assert.equal(exchangeLine({ agent: B, status: 'done' }, { name: 'Chilli', status: 'idle' }).done, true);
  assert.equal(exchangeLine({ agent: B, status: 'error' }, { name: 'Chilli', status: 'idle' }).failed, true);
});

// ---- Coordinator + MCP ----
await check('sidebar pin order matches Grok Bot: pins stay put, new pins append, unpinned follow activity', () => {
  const agents = [
    { id: 'old-pin', lastActivityAt: 1 },
    { id: 'fresh', lastActivityAt: 300 },
    { id: 'new-pin', lastActivityAt: 50 },
    { id: 'mid', lastActivityAt: 200 },
  ];
  assert.deepEqual(sortSidebarAgents(agents, ['old-pin', 'new-pin']).map(b => b.id), ['old-pin', 'new-pin', 'fresh', 'mid']);
  assert.deepEqual(sortSidebarAgents(agents, withPinnedAgent(['old-pin', 'new-pin'], 'fresh')).map(b => b.id), ['old-pin', 'new-pin', 'fresh', 'mid']);
  assert.deepEqual(sortSidebarAgents(agents, withoutPinnedAgent(['old-pin', 'new-pin'], 'old-pin')).map(b => b.id), ['new-pin', 'fresh', 'mid', 'old-pin']);
  const held = new Map([['mid', 0], ['fresh', 1], ['old-pin', 2], ['new-pin', 3]]);
  assert.deepEqual(sortSidebarAgents(agents, [], held).map(b => b.id), ['mid', 'fresh', 'old-pin', 'new-pin'], 'a held activity ranking freezes unpinned order');
});

await check('older profiles migrate the primary and boolean pins into Grok Bot\'s pin list', () => {
  const state = defaultState();
  state.bots = [
    { id: 'p', name: 'Primary', pinned: false, lastActivityAt: 1 },
    { id: 'a', name: 'Pinned', pinned: true, lastActivityAt: 2 },
    { id: 'b', name: 'Loose', pinned: false, lastActivityAt: 3 },
  ];
  state.settings.primaryAgentId = 'p';
  migratePinnedAgents(state);
  assert.deepEqual(state.settings.pinnedAgentIds, ['p', 'a']);
  assert.deepEqual(state.bots.map(b => [b.id, b.pinned]), [['p', true], ['a', true], ['b', false]]);
  migratePinnedAgents(state, ['a', 'missing', 'a', 'b']);
  assert.deepEqual(state.settings.pinnedAgentIds, ['a', 'b'], 'a saved list wins and drops unknown or duplicate ids');
});

await check('legacy peer runs stop at user/task boundaries; missing pair text is recovered from either side', () => {
  const a = { id: 'a', name: 'A' }, b = { id: 'b', name: 'B' };
  const seed = (id, role, text, extra = {}) => ({ id, botId: 'b', role, text, createdAt: Number(id), ...extra });
  const old = [seed('1', 'user', 'Lost request', { fromAgent: a }), seed('2', 'assistant', 'Lost reply', { runId: 'old' }),
    seed('3', 'tool', '', { runId: 'old' }), seed('4', 'approval', ''), seed('5', 'user', 'For the user'), seed('6', 'assistant', 'Visible')];
  assert.deepEqual(peerRuns(old).map(g => g.messages.map(m => m.id)), [['1', '2', '3', '4']]);
  assert.equal(peerRuns([...old.slice(0, 2), seed('7', 'assistant', 'New task', { sessionId: 'new' })])[0].messages.length, 2);
  const history = pairHistory({ b: old }, a, b);
  assert.deepEqual(history.map(m => m.text), ['Lost request', 'Lost reply']);
  assert.deepEqual(pairHistory({ b: old }, b, a), history);
  const report = [seed('1', 'user', 'Report', { fromAgent: a, peerReport: true }), seed('2', 'assistant', 'User answer')];
  assert.equal(peerRuns(report).length, 0, 'a received report does not hide its recipient\'s answer to the user');
  const oldReport = [seed('1', 'agent', '', { exchange: { agent: a, request: 'Work', reply: 'Old report', status: 'done' } }),
    seed('2', 'user', 'Old report', { fromAgent: a }), seed('3', 'assistant', 'User-facing report response')];
  assert.equal(peerRuns(oldReport).length, 0, 'old received reports are recognized from the local exchange');
  const resumed = [...old.slice(0, 3), seed('5', 'user', 'Resume'), seed('6', 'assistant', 'Report draft', { runId: 'report' }),
    seed('7', 'tool', '', { runId: 'report', tool: { name: 'mcp__relay__send_report' } })];
  assert.deepEqual(peerRuns(resumed).map(g => [g.outgoing, g.messages.map(m => m.id)]), [[false, ['1', '2', '3']], [true, ['6', '7']]], 'old report-writing output is grouped too');
  const missingText = { a: [{ id: 'exchange', botId: 'a', role: 'agent', text: '', createdAt: 0, exchange: { agent: b, request: '', status: 'done' } }], b: old };
  assert.deepEqual(pairHistory(missingText, a, b).map(m => m.text), ['Lost request', 'Lost reply'], 'canonical record missing text is repaired in the view without duplication');
});

const c = new Coordinator(); c.state.skillSources = []; c.state.settings.userName = 'Josh';
const mcp = new RelayMcp(c.skills, c.connections, c.ui, c); await mcp.start(); c.setMcp(mcp);
const make = name => c.createBot({ name, runtime: 'codex' });
const A = make('Ada'), B = make('Bea'), C = make('Cy'), D = make('Dee');
const clients = new Map();
const bridge = async id => {
  if (!clients.has(id)) {
    const client = new Client({ name: 'fake-runtime', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(id))));
    clients.set(id, client);
  }
  return clients.get(id);
};
const ask = async (fromId, agent, message) => (await bridge(fromId)).callTool({ name: 'message_agent', arguments: { agent, message } }, undefined, { timeout: 60000 });
const textOf = r => r.content.map(x => x.text).join('');
const msgs = id => c.state.messages[id];
const last = (id, role) => msgs(id).filter(m => m.role === role).at(-1);
/** Per-agent scripted models, keyed by agent id. */
const models = new Map();
const prompts = new Map();
globalThis.__modelRun = async ctx => { prompts.set(ctx.bot.id, ctx); const fn = models.get(ctx.bot.id); if (fn) await fn(ctx); };
let approvals = []; let approve = true; let rememberNext = false; let holdApprovals = false;
c.onEvent(e => {
  if (e.type === 'message' && e.message.approval?.status === 'pending') {
    approvals.push(e.message);
    if (!holdApprovals) queueMicrotask(() => c.respondApproval(e.message.botId, e.message.approval.requestId, approve, rememberNext && !!e.message.approval.canRemember));
  }
});

try {
  await check('tools are listed and list_agents excludes the caller', async () => {
    const catalog = (await (await bridge(A.id)).listTools()).tools;
    const tools = catalog.map(t => t.name);
    assert.ok(tools.includes('message_agent') && tools.includes('list_agents') && tools.includes('handoff_task'));
    assert.match(catalog.find(t => t.name === 'message_agent').description, /address that agent as "you"/);
    assert.match(catalog.find(t => t.name === 'message_agents').description, /addressing that agent as "you"/);
    assert.match(catalog.find(t => t.name === 'handoff_task').description, /addressing the receiving agent as "you"/);
    const listed = JSON.parse(textOf(await (await bridge(A.id)).callTool({ name: 'list_agents', arguments: {} })));
    assert.deepEqual(listed.map(a => a.name).sort(), ['Bea', 'Cy', 'Dee']);
  });

  await check('user @mention: agent asks the mentioned agent without approval', async () => {
    let got;
    models.set(A.id, async ctx => { got = await ask(A.id, 'Bea', 'What is 2+2? Context: tiny test.'); ctx.emit({ type: 'text-delta', text: `Bea says ${textOf(got)}` }); });
    models.set(B.id, async ctx => { await new Promise(r => setTimeout(r, 50)); ctx.emit({ type: 'text-delta', text: 'Four.' }); ctx.emit({ type: 'text-break' }); ctx.emit({ type: 'text-delta', text: 'Done.' }); });
    approvals = [];
    await c.sendPrompt(A.id, '@Bea what is 2+2?', [B.id]);
    assert.equal(got.isError, undefined);
    assert.equal(textOf(got), 'Four.\n\nDone.');
    assert.equal(approvals.length, 0, 'mentioned agents need no approval');
    const userMsg = last(A.id, 'user');
    assert.deepEqual(userMsg.mentions, [{ id: B.id, name: 'Bea' }]);
    assert.match(prompts.get(A.id).prompt, /@mentioned Bea.*message_agent/s);
    assert.match(prompts.get(A.id).prompt, /addressing that agent as "you"/);
    assert.match(prompts.get(A.id).relay.instructions, /other agents on your Relay team \(not you\).*message_agent tool.*:\n- Dee\n- Cy\n- Bea\n/);
    const ex = last(A.id, 'agent').exchange;
    assert.equal(ex.status, 'done'); assert.equal(ex.initiatedBy, 'user'); assert.equal(ex.reply, 'Four.\n\nDone.'); assert.equal(ex.agent.id, B.id);
    const inbound = last(B.id, 'user');
    assert.deepEqual(inbound.fromAgent, { id: A.id, name: 'Ada' });
    assert.equal(inbound.text, 'What is 2+2? Context: tiny test.');
    assert.match(prompts.get(B.id).prompt, /^You are Bea\. Speak only as Bea in the first person\. Ada, another agent on your Relay team, is asking you this while working for Josh/);
    assert.equal(c.state.bots.find(b => b.id === B.id).status, 'idle');
    assert.equal(c.state.bots.find(b => b.id === B.id).unread, true, "the asked agent's chat shows unread");
    // The exchange card sits between A's own messages, in order.
    const order = msgs(A.id).slice(-3).map(m => m.role);
    assert.deepEqual(order, ['user', 'agent', 'assistant']);
  });

  await check('every asked-run message is tagged and linked, including host cards and approval updates', async () => {
    models.set(A.id, async ctx => { await ask(A.id, 'Bea', 'Tagged request'); ctx.emit({ type: 'text-delta', text: 'User answer stays visible' }); });
    models.set(B.id, async ctx => {
      ctx.emit({ type: 'text-delta', text: 'Peer reply' }); ctx.emit({ type: 'text-break' });
      ctx.emit({ type: 'tool', id: 'tag-tool', name: 'Read', detail: 'fixture', status: 'done' });
      ctx.emit({ type: 'notice', text: 'Peer notice' });
      await ctx.requestApproval({ title: 'Peer approval', detail: 'fixture' });
      c.ui.renderUi(B.id, { title: 'Peer UI', html: '<p>fixture</p>' });
      for (const role of ['memory', 'skill']) c.putMessage({ id: 'tag-' + role, botId: B.id, role, text: 'host card', createdAt: Date.now() });
    });
    await c.sendPrompt(A.id, '@Bea test tags', [B.id]);
    const inbound = last(B.id, 'user'), exchange = last(A.id, 'agent');
    assert.ok(inbound.runId);
    const turn = msgs(B.id).filter(m => m.runId === inbound.runId);
    assert.deepEqual(new Set(turn.map(m => m.role)), new Set(['user', 'assistant', 'tool', 'event', 'approval', 'ui', 'memory', 'skill']));
    for (const m of turn) assert.deepEqual(m.peerRunOf, { id: A.id, name: 'Ada', exchangeId: exchange.id });
    assert.equal(last(B.id, 'approval').approval.status, 'approved');
    assert.equal(last(A.id, 'assistant').peerRunOf, undefined);
  });

  await check('agent-initiated message needs approval; decline blocks it', async () => {
    let got; let bRan = false;
    models.set(A.id, async () => { got = await ask(A.id, 'Bea', 'Unprompted question'); });
    models.set(B.id, async ctx => { bRan = true; ctx.emit({ type: 'text-delta', text: 'hi' }); });
    approve = false; approvals = [];
    const before = msgs(B.id).length;
    await c.sendPrompt(A.id, 'do something');
    assert.equal(approvals.length, 1); assert.equal(approvals[0].approval.title, 'Ada wants to message Bea');
    assert.equal(got.isError, true); assert.match(textOf(got), /declined/);
    assert.equal(bRan, false); assert.equal(msgs(B.id).length, before, 'nothing reaches the other agent');
    approve = true; approvals = [];
    await c.sendPrompt(A.id, 'do something');
    assert.equal(approvals.length, 1); assert.equal(textOf(got), 'hi'); assert.equal(last(A.id, 'agent').exchange.initiatedBy, 'agent');
  });

  await check('busy agent and cycles are refused', async () => {
    let release; const blocked = new Promise(r => { release = r; });
    models.set(B.id, async () => { await blocked; });
    const bRun = c.sendPrompt(B.id, 'long task');
    let got;
    models.set(A.id, async () => { got = await ask(A.id, 'Bea', 'hello?'); });
    await c.sendPrompt(A.id, '@Bea hi', [B.id]);
    assert.equal(got.isError, true); assert.match(textOf(got), /busy/);
    assert.equal(last(A.id, 'agent').exchange.status, 'error');
    release(); await bRun;
    // A asks B, B tries to ask A back (A is running): refused, B answers anyway.
    models.set(B.id, async ctx => { const back = await ask(B.id, 'Ada', 'loop?'); ctx.emit({ type: 'text-delta', text: back.isError ? `couldn't: ${textOf(back)}` : 'looped' }); });
    await c.sendPrompt(A.id, '@Bea hi', [B.id]);
    assert.match(textOf(got), /^couldn't: .*busy/);
  });

  await check('depth limit: user -> A -> B -> C, C cannot ask further', async () => {
    let deep;
    models.set(A.id, async ctx => { const r = await ask(A.id, 'Bea', 'step 1'); ctx.emit({ type: 'text-delta', text: textOf(r) }); });
    models.set(B.id, async ctx => { const r = await ask(B.id, 'Cy', 'step 2'); ctx.emit({ type: 'text-delta', text: textOf(r) }); });
    models.set(C.id, async ctx => { deep = await ask(C.id, 'Dee', 'step 3'); ctx.emit({ type: 'text-delta', text: 'C answered itself' }); });
    approvals = [];
    await c.sendPrompt(A.id, '@Bea go', [B.id]);
    assert.equal(deep.isError, true); assert.match(textOf(deep), /Answer it yourself/);
    assert.equal(approvals.length, 1, "B asking Cy unprompted needed approval (in B's chat)");
    assert.equal(approvals[0].botId, B.id);
    assert.equal(last(A.id, 'agent').exchange.reply, 'C answered itself');
    assert.match(prompts.get(C.id).relay.instructions, /answer it yourself/i);
  });

  await check('stopping the asking agent stops the asked agent', async () => {
    let bSignal; let got;
    models.set(B.id, async ctx => { bSignal = ctx.signal; await new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })); });
    models.set(A.id, async ctx => { got = ask(A.id, 'Bea', 'wait forever'); await new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })); });
    const run = c.sendPrompt(A.id, '@Bea wait', [B.id]);
    while (!bSignal) await new Promise(r => setTimeout(r, 10));
    c.interrupt(A.id); await run;
    assert.equal(bSignal.aborted, true);
    const r = await got; assert.equal(r.isError, true); assert.match(textOf(r), /stopped before replying/);
    assert.equal(last(B.id, 'event').text, 'Stopped');
    assert.equal(c.state.bots.find(b => b.id === B.id).status, 'idle');
  });

  await check('notify_user pings the user, needs a run, and is capped', async () => {
    const pings = []; const off = c.onEvent(e => { if (e.type === 'notify') pings.push(e); });
    const results = [];
    models.set(B.id, async () => { for (let i = 0; i < 4; i++) results.push(await (await bridge(B.id)).callTool({ name: 'notify_user', arguments: { message: `Hi Josh  #${i}` } })); });
    models.set(A.id, async ctx => { const r = await ask(A.id, 'Bea', 'please ping Josh'); ctx.emit({ type: 'text-delta', text: textOf(r) }); });
    await c.sendPrompt(A.id, '@Bea ping me', [B.id]);
    assert.match(prompts.get(B.id).prompt, /Josh can read this chat in Relay; to get their attention, use the Relay tool notify_user/);
    assert.deepEqual(pings.map(p => [p.botId, p.title, p.body]), [[B.id, 'Bea', 'Hi Josh #0'], [B.id, 'Bea', 'Hi Josh #1'], [B.id, 'Bea', 'Hi Josh #2']]);
    assert.equal(results[3].isError, true); assert.match(textOf(results[3]), /already sent 3/);
    assert.ok(msgs(B.id).some(m => m.role === 'event' && m.text === 'Bea sent you a notification: Hi Josh #0'));
    const outside = await (await bridge(B.id)).callTool({ name: 'notify_user', arguments: { message: 'idle ping' } });
    assert.equal(outside.isError, true); assert.equal(pings.length, 3);
    off();
  });

  await check('primary agent delegates without approval (setting on) and with approval (off)', async () => {
    c.setPrimaryAgent(A.id);
    assert.equal(c.state.settings.primaryAgentId, A.id); assert.equal(c.state.settings.primaryIntroSeen, true);
    assert.throws(() => c.deleteBot(A.id), /Choose a different primary agent/);
    let got;
    models.set(A.id, async () => { got = await ask(A.id, 'Cy', 'Handle the research part'); });
    models.set(C.id, async ctx => ctx.emit({ type: 'text-delta', text: 'research done' }));
    approvals = [];
    await c.sendPrompt(A.id, 'plan the launch');
    assert.equal(approvals.length, 0); assert.equal(textOf(got), 'research done');
    assert.equal(last(A.id, 'agent').exchange.initiatedBy, 'primary');
    assert.match(prompts.get(A.id).relay.instructions, /You are Josh's primary agent[\s\S]*message_agents asks several in parallel[\s\S]*allowed you to delegate without asking/);
    assert.match(prompts.get(C.id).relay.instructions, /- Ada \[primary agent\]/);
    c.updateSettings({ primaryDelegation: false });
    await c.sendPrompt(A.id, 'plan the launch');
    assert.equal(approvals.length, 1); assert.equal(last(A.id, 'agent').exchange.initiatedBy, 'agent');
    assert.match(prompts.get(A.id).relay.instructions, /approves each delegation/);
    c.updateSettings({ primaryDelegation: true });
    // Other agents still need approval to message someone unmentioned.
    approvals = [];
    models.set(B.id, async () => { got = await ask(B.id, 'Cy', 'hi'); });
    await c.sendPrompt(B.id, 'go');
    assert.equal(approvals.length, 1);
  });

  await check('message_agents runs requests in parallel and reports each outcome', async () => {
    const live = new Set(); let overlap = 0;
    const worker = label => async ctx => { live.add(ctx.bot.id); overlap = Math.max(overlap, live.size); await new Promise(r => setTimeout(r, 120)); live.delete(ctx.bot.id); ctx.emit({ type: 'text-delta', text: `${label} done` }); };
    models.set(B.id, worker('design')); models.set(C.id, worker('research'));
    let release; const blocked = new Promise(r => { release = r; });
    models.set(D.id, async () => { await blocked; });
    const dRun = c.sendPrompt(D.id, 'busy work');
    let got;
    models.set(A.id, async ctx => {
      got = await (await bridge(A.id)).callTool({ name: 'message_agents', arguments: { requests: [{ agent: 'Bea', message: 'design part' }, { agent: 'Cy', message: 'research part' }, { agent: 'Dee', message: 'ops part' }] } }, undefined, { timeout: 60000 });
      ctx.emit({ type: 'text-delta', text: 'combined' });
    });
    const started = Date.now();
    await c.sendPrompt(A.id, 'split this up');
    assert.equal(overlap, 2, 'both agents worked at the same time');
    assert.ok(Date.now() - started < 1000);
    const out = textOf(got);
    assert.match(out, /## Bea replied\ndesign done/); assert.match(out, /## Cy replied\nresearch done/); assert.match(out, /## Dee couldn't answer\nDee is busy/);
    assert.equal(msgs(A.id).filter(m => m.role === 'agent' && m.runId === last(A.id, 'agent').runId).length, 3);
    release(); await dRun;
    models.set(A.id, async () => { got = await (await bridge(A.id)).callTool({ name: 'message_agents', arguments: { requests: [{ agent: 'Bea', message: 'a' }, { agent: '@bea', message: 'b' }] } }); });
    await c.sendPrompt(A.id, 'dup');
    assert.match(textOf(got), /Ask each agent once/);
  });

  await check('creating a primary agent', async () => {
    const created = c.createPrimaryAgent();
    assert.equal(created.name, 'Relay Agent'); assert.deepEqual(created.avatar, { shape: 'circle', color: 'black' });
    assert.equal(c.state.settings.primaryAgentId, created.id);
    assert.ok(c.state.settings.pinnedAgentIds.includes(created.id), 'Grok Bot auto-pins the primary Bot');
    assert.equal(c.createPrimaryAgent().name, 'Relay Agent 2');
    c.setPrimaryAgent(A.id);
    c.deleteBot(created.id); // no longer primary, so it can be deleted
    assert.ok(!c.state.settings.pinnedAgentIds.includes(created.id));
  });

  await check('pinning agents follows Grok Bot\'s append-only pin list', async () => {
    const pins = () => c.state.settings.pinnedAgentIds;
    assert.ok(pins().includes(A.id), 'the current primary stays pinned');
    const before = pins().slice();
    c.updateBot(B.id, { pinned: true });
    c.updateBot(C.id, { pinned: true });
    assert.deepEqual(pins(), [...before, B.id, C.id], 'new pins append');
    assert.equal(c.state.bots.find(b => b.id === B.id).pinned, true);
    B.lastActivityAt = Date.now() + 1e9;
    assert.deepEqual(sortSidebarAgents(c.state.bots, pins()).filter(b => pins().includes(b.id)).map(b => b.id), pins(), 'activity does not reorder pins');
    c.updateBot(B.id, { pinned: false });
    assert.deepEqual(pins(), [...before, C.id]);
    assert.equal(c.state.bots.find(b => b.id === B.id).pinned, false);
    c.updateBot(A.id, { pinned: false });
    assert.ok(!pins().includes(A.id), 'the primary can be unpinned');
    c.setPrimaryAgent(A.id);
    assert.ok(pins().includes(A.id), 'choosing a primary pins it again');
    c.updateBot(C.id, { pinned: false });
  });

  await check('invalid mentions are rejected', async () => {
    await assert.rejects(c.sendPrompt(A.id, '@ghost hi', ['no-such-agent']), /no longer exists/);
    await assert.rejects(c.sendPrompt(A.id, 'x', [B.id, C.id, D.id, 'a', 'b', 'c']), /up to 5/);
    let got;
    models.set(A.id, async () => { got = await ask(A.id, 'Nobody', 'hi'); });
    await c.sendPrompt(A.id, 'hi');
    assert.match(textOf(got), /no agent named "Nobody"/);
    models.set(A.id, async () => { got = await ask(A.id, 'Ada', 'hi'); });
    await c.sendPrompt(A.id, 'hi');
    assert.match(textOf(got), /That's you/);
  });

  await check('task folders: use_folder and "allow folder for this task" widen Auto for the task only', async () => {
    const repo = path.join(dir, 'repo'), other = path.join(dir, 'other');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true }); fs.mkdirSync(path.join(repo, 'src'), { recursive: true }); fs.mkdirSync(other);
    const real = fs.realpathSync.native(repo);
    c.updateBot(D.id, { permissions: 'auto' });
    const use = async folder => textOf(await (await bridge(D.id)).callTool({ name: 'use_folder', arguments: { folder, reason: 'Build the sidebar' } }, undefined, { timeout: 60000 }));
    let out = [], writable = [];
    models.set(D.id, async ctx => {
      out.push(await use(path.join(repo, 'src')), await use(repo), await use(os.homedir()));
      // An outside-folder prompt offers the folder; answering with "Allow … for this task" grants it.
      out.push(await ctx.requestApproval({ title: 'Dee wants to use Edit', detail: 'x', folder: other }));
      writable = ctx.writableFolders();
    });
    approve = true; approvals = []; rememberNext = true;
    await c.sendPrompt(D.id, 'Build it in the repo');
    rememberNext = false;
    assert.match(prompts.get(D.id).relay.instructions, /Your working folder is .*call the Relay tool use_folder/s);
    assert.equal(approvals[0].approval.title, 'Dee wants to work in repo for this task', 'a subfolder widens to the repository root');
    assert.match(out[0], /^Approved/); assert.match(out[1], /already change files/); assert.match(out[2], /too broad/);
    assert.equal(out[3], true);
    assert.equal(approvals[1].approval.rememberLabel, 'Allow other for this task');
    assert.ok(writable.includes(real) && writable.includes(other), 'both grants apply live, mid-run');
    assert.equal(last(D.id, 'approval').approval.remembered, true);
    assert.ok(msgs(D.id).some(m => m.role === 'event' && m.text.startsWith(`Dee can change files in ${real} for this task`)));
    c.startTask(D.id, true, 'Next job');
    models.set(D.id, async ctx => { writable = ctx.writableFolders(); });
    await c.sendPrompt(D.id, 'Next');
    assert.equal(writable.length, 1, 'a new task starts with only the working folder');
    c.updateBot(D.id, { permissions: 'read-only' });
    models.set(D.id, async () => { out = [await use(repo)]; });
    await c.sendPrompt(D.id, 'x');
    assert.match(out[0], /read-only/);
    c.updateBot(D.id, { permissions: 'standard' });
  });

  await check('handoffs: a timed-out ask keeps the other agent working and its reply comes back later', async () => {
    const until = async cond => { for (let i = 0; i < 300 && !cond(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(cond()); };
    const aPrompts = []; let bSignal, timedOut;
    models.set(A.id, async ctx => {
      aPrompts.push(ctx.prompt);
      if (aPrompts.length > 1) return;
      // The runtime's tool timeout gives up long before Bea is done and drops the connection.
      const runtime = new Client({ name: 'impatient-runtime', version: '1.0.0' });
      await runtime.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(A.id))));
      setTimeout(() => runtime.close(), 150);
      timedOut = await runtime.callTool({ name: 'message_agent', arguments: { agent: 'Bea', message: 'Build the sidebar' } }).catch(e => e);
    });
    models.set(B.id, async ctx => { bSignal = ctx.signal; await new Promise(r => setTimeout(r, 600)); ctx.emit({ type: 'text-delta', text: 'Built it. Two questions for Ada.' }); });
    approvals = [];
    await c.sendPrompt(A.id, '@Bea build the sidebar', [B.id]);
    assert.ok(timedOut instanceof Error, "the dropped call failed on the runtime side");
    assert.equal(c.state.bots.find(b => b.id === A.id).waitingOn, undefined, 'after the handoff Ada is no longer shown checking with Bea');
    await until(() => aPrompts.length === 2);
    assert.equal(bSignal.aborted, false, "Bea wasn't stopped when Ada's tool call gave up");
    assert.match(aPrompts[1], /^You are Ada\. Speak only as Ada in the first person\. Bea finished the work you handed over[\s\S]*Built it\. Two questions for Ada\.$/);
    const card = msgs(A.id).filter(m => m.exchange?.agent.id === B.id).at(-1).exchange;
    assert.equal(card.status, 'done'); assert.equal(card.reply, 'Built it. Two questions for Ada.');
    assert.deepEqual(msgs(A.id).filter(m => m.role === 'user').at(-1).fromAgent, { id: B.id, name: 'Bea' });
    assert.equal(last(B.id, 'event').text, 'Sent the report to Ada.');
    const bBot = c.state.bots.find(b => b.id === B.id);
    assert.equal(bBot.sessions.find(s => s.id === bBot.activeSessionId).requestedBy, undefined, 'nothing owed after delivery');
    await until(() => c.state.bots.find(b => b.id === A.id).status !== 'working');
  });

  await check('handoffs: after a stop, the user resumes the asked agent and send_report reaches the asker', async () => {
    const until = async cond => { for (let i = 0; i < 300 && !cond(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(cond()); };
    // Bea's run dies mid-handoff (here: a runtime error), so her task still owes Ada a report.
    models.set(A.id, async () => { await ask(A.id, 'Bea', 'Build the page'); });
    models.set(B.id, async () => { throw new Error('connection closed'); });
    await c.sendPrompt(A.id, '@Bea build the page', [B.id]);
    const card = () => msgs(A.id).filter(m => m.exchange?.agent.id === B.id).at(-1);
    assert.equal(card().exchange.status, 'error');
    // While Ada waits on a reply, send_report is refused (the reply already goes back).
    let refused;
    models.set(A.id, async () => { await ask(A.id, 'Bea', 'Quick question'); });
    models.set(B.id, async ctx => { refused = textOf(await (await bridge(B.id)).callTool({ name: 'send_report', arguments: { report: 'x' } })); ctx.emit({ type: 'text-delta', text: 'ok' }); });
    await c.sendPrompt(A.id, '@Bea quick', [B.id]);
    assert.match(refused, /waiting on this reply/);
    // That answered ask cleared the debt; hand the page over again and let it fail.
    models.set(A.id, async () => { await ask(A.id, 'Bea', 'Build the page'); });
    models.set(B.id, async () => { throw new Error('connection closed'); });
    await c.sendPrompt(A.id, '@Bea build the page', [B.id]);
    // Ada is busy when the report arrives, so it waits until she's free.
    let releaseA; const aPrompts = [];
    models.set(A.id, async ctx => { aPrompts.push(ctx.prompt); if (aPrompts.length === 1) await new Promise(r => { releaseA = r; }); });
    const aBusy = c.sendPrompt(A.id, 'something else');
    await until(() => releaseA);
    let sent, instructions;
    models.set(B.id, async ctx => {
      instructions = ctx.relay.instructions;
      ctx.emit({ type: 'text-delta', text: 'Writing the report.' }); ctx.emit({ type: 'text-break' });
      ctx.emit({ type: 'tool', id: 'report-read', name: 'Read', detail: 'report', status: 'done' });
      assert.equal(last(B.id, 'assistant').peerRunOf, undefined, "a turn the user started stays visible until it's a report");
      sent = textOf(await (await bridge(B.id)).callTool({ name: 'send_report', arguments: { report: 'Page built.' } }));
      ctx.emit({ type: 'text-delta', text: 'Done, Josh. Report sent to Ada.' });
    });
    await c.sendPrompt(B.id, 'You can continue now.');
    assert.match(instructions, /Ada handed you this task and is waiting for your report.*send_report/);
    assert.match(sent, /^Delivered to Ada/);
    assert.equal(card().exchange.status, 'done'); assert.equal(card().exchange.reply, 'Page built.');
    const reportRun = last(B.id, 'assistant').runId;
    assert.ok(msgs(B.id).filter(m => m.runId === reportRun && m.role !== 'user').every(m => m.peerRunOf?.id === A.id), 'the whole report-writing turn stays hidden');
    await new Promise(r => setTimeout(r, 50));
    assert.equal(aPrompts.length, 1, 'the report waits while Ada is busy');
    releaseA(); await aBusy;
    await until(() => aPrompts.length === 2);
    assert.match(aPrompts[1], /^You are Ada\. Speak only as Ada in the first person\. Bea finished the work you handed over[\s\S]*Page built\.$/);
    await until(() => c.state.bots.find(b => b.id === A.id).status !== 'working');
    assert.equal(last(A.id, 'user').peerReport, true);
    assert.equal(last(A.id, 'user').peerRunOf, undefined);
    // Nothing is owed now, so the next run gets no report instructions.
    models.set(B.id, async ctx => { instructions = ctx.relay.instructions; });
    await c.sendPrompt(B.id, 'thanks');
    assert.doesNotMatch(instructions, /waiting for your report/);
    assert.equal(last(B.id, 'user').peerRunOf, undefined, 'later user turns are not peer work');
  });

  await check("handoffs: an unrelated user turn in a task that still owes a report isn't hidden", async () => {
    // Bea fails mid-handoff (a session limit), so her task still owes Ada a report.
    models.set(A.id, async () => { await ask(A.id, 'Bea', 'Clean up the screens'); });
    models.set(B.id, async () => { throw new Error("You've hit your session limit"); });
    await c.sendPrompt(A.id, '@Bea clean up the screens', [B.id]);
    const bBot = c.state.bots.find(b => b.id === B.id);
    assert.ok(bBot.sessions.find(s => s.id === bBot.activeSessionId).requestedBy, 'the handoff can still be resumed');
    // Later the user asks Bea about something else; her reply must show in her chat, not collapse under Ada.
    models.set(B.id, async ctx => { ctx.emit({ type: 'tool', id: 'icon-read', name: 'Read', detail: 'icon', status: 'done' }); ctx.emit({ type: 'text-delta', text: 'Icon is back.' }); });
    await c.sendPrompt(B.id, 'Put the app icon back.');
    const turn = last(B.id, 'assistant').runId;
    assert.ok(msgs(B.id).filter(m => m.runId === turn).every(m => !m.peerRunOf), 'no message in the turn is filed under the handoff');
    assert.ok(!peerRuns(msgs(B.id)).some(r => r.messages.some(m => m.runId === turn)), 'the chat shows the reply');
  });

  await check('interaction phase: parallel peers, a peer approval and resume, then composing; outcomes and ordering', async () => {
    const until = async cond => { for (let i = 0; i < 300 && !cond(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(cond()); };
    const bot = id => c.state.bots.find(b => b.id === id);
    const phase = id => agentPhase(bot(id), c.state.bots);
    let releaseBea; const beaGate = new Promise(r => { releaseBea = r; });
    let composing;
    models.set(D.id, async ctx => {
      const r = await (await bridge(D.id)).callTool({ name: 'message_agents', arguments: { requests: [{ agent: 'Bea', message: 'part 1' }, { agent: 'Cy', message: 'part 2' }] } }, undefined, { timeout: 60000 });
      composing = phase(D.id);
      ctx.emit({ type: 'text-delta', text: textOf(r) });
    });
    models.set(B.id, async ctx => { await beaGate; ctx.emit({ type: 'text-delta', text: 'B done' }); });
    models.set(C.id, async ctx => { await ctx.requestApproval({ title: 'Cy wants to run a command', detail: 'npm test' }); ctx.emit({ type: 'text-delta', text: 'C done' }); });
    const beaActivity = bot(B.id).lastActivityAt;
    holdApprovals = true; approvals = [];
    const run = c.sendPrompt(D.id, '@Bea @Cy split this', [B.id, C.id]);
    await until(() => approvals.some(m => m.botId === C.id));
    assert.deepEqual(bot(D.id).waitingOn.map(a => a.name), ['Bea', 'Cy'], 'both parallel peers are tracked');
    assert.equal(phase(D.id).kind, 'checking');
    assert.equal(phase(D.id).label, 'Cy needs your approval', "a peer's approval prompt is surfaced on the asker");
    const cyCard = msgs(D.id).filter(m => m.exchange?.agent.id === C.id).at(-1).exchange;
    assert.equal(exchangeView(cyCard, bot(C.id)).title, 'Cy needs your approval', 'the card says the same');
    assert.equal(bot(B.id).lastActivityAt, beaActivity, "an asked agent doesn't move up the sidebar when it starts");
    // Approve Cy: it resumes and replies; Dee is still checking with Bea.
    holdApprovals = false;
    const pending = approvals.find(m => m.botId === C.id);
    c.respondApproval(C.id, pending.approval.requestId, true);
    await until(() => bot(C.id).status === 'idle');
    assert.deepEqual(bot(D.id).waitingOn.map(a => a.name), ['Bea']);
    assert.equal(phase(D.id).label, 'Checking with Bea');
    assert.equal(bot(C.id).lastRun.outcome, 'done');
    releaseBea(); await run;
    assert.equal(composing.kind, 'working', 'after the replies the asker is composing again, not checking');
    assert.equal(bot(D.id).waitingOn, undefined);
    assert.ok(bot(B.id).lastActivityAt > beaActivity, 'it moves when it finishes');
    assert.equal(bot(D.id).lastRun.outcome, 'done');
    // Stops and errors are recorded, so avatars don't celebrate them.
    models.set(D.id, async ctx => { await new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })); });
    const stopped = c.sendPrompt(D.id, 'long');
    await until(() => bot(D.id).status === 'working');
    c.interrupt(D.id); await stopped;
    assert.equal(bot(D.id).lastRun.outcome, 'stopped');
    models.set(D.id, async () => { throw new Error('boom'); });
    await c.sendPrompt(D.id, 'fail');
    assert.equal(bot(D.id).lastRun.outcome, 'error');
    // Deleting a waited-on agent ends the wait with an error card, and the asker stops checking.
    const E = make('Eve');
    models.set(E.id, async ctx => { await new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })); });
    let gone;
    models.set(D.id, async ctx => { gone = await ask(D.id, 'Eve', 'hold on'); ctx.emit({ type: 'text-delta', text: 'ok' }); });
    const deleting = c.sendPrompt(D.id, '@Eve hold', [E.id]);
    await until(() => bot(D.id)?.waitingOn?.length === 1);
    c.deleteBot(E.id); await deleting;
    assert.equal(gone.isError, true);
    assert.equal(last(D.id, 'agent').exchange.status, 'error');
    assert.equal(bot(D.id).waitingOn, undefined);
    assert.equal(exchangeView({ agent: { id: E.id, name: 'Eve' }, status: 'running' }, undefined).title, 'Eve is no longer on the team');
    const dee = { id: D.id, name: 'Dee' }, bea = { id: B.id, name: 'Bea' };
    const pairs = pairHistory(c.state.messages, dee, bea);
    assert.ok(pairs.some(p => p.from.id === D.id) && pairs.some(p => p.from.id === B.id), 'the pair view has both sides of a real handoff');
    assert.deepEqual(pairHistory(c.state.messages, bea, dee), pairs, 'and reads the same from either agent');
  });

  await check('tickets: the primary agent manages them, other agents update only their own, the Inbox is the user\'s', async () => {
    const project = await c.projects.save({ name: 'Site', path: dir, instructions: '', instructionFilePolicy: 'ask' });
    const call = (id, name, args) => new Promise(resolve => {
      models.set(id, async () => { resolve(await (await bridge(id)).callTool({ name, arguments: args })); });
      void c.sendPrompt(id, 'go');
    }).then(async r => { await new Promise(res => setTimeout(res, 20)); return r; });
    const ticketsOf = () => c.state.tickets.filter(t => t.projectId === project.id);
    assert.equal(c.state.settings.primaryAgentId, A.id);
    let r = await call(A.id, 'manage_project_task', { project: 'site', action: 'add', title: 'Build the pricing page', assignee: 'Bea' });
    assert.ok(!r.isError, textOf(r));
    const todo = ticketsOf()[0];
    assert.deepEqual([todo.title, todo.assigneeId, todo.createdBy, todo.status, todo.key], ['Build the pricing page', B.id, A.id, 'todo', 'SIT-1']);
    assert.match(textOf(r), /Added SIT-1 to Site/);
    assert.match(prompts.get(A.id).relay.instructions, /You keep the tickets[\s\S]*- Site \(no tickets yet\): 0 open/, 'composed when the turn starts');
    r = await call(C.id, 'manage_project_task', { project: 'Site', action: 'add', title: 'Sneaky' });
    assert.ok(r.isError); assert.match(textOf(r), /Ada \(the primary agent\) keeps/);
    r = await call(C.id, 'manage_project_task', { project: 'Site', action: 'update', id: todo.id, status: 'done' });
    assert.ok(r.isError, 'not assigned to Cy'); assert.match(textOf(r), /assigned to you/);
    r = await call(B.id, 'manage_ticket', { action: 'update', id: 'sit-1', status: 'doing', notes: 'Layout done' });
    assert.ok(!r.isError, textOf(r));
    assert.match(prompts.get(B.id).relay.instructions, /update its status and notes with manage_ticket/);
    r = await call(B.id, 'manage_project_task', { project: 'Site', action: 'update', id: todo.id, assignee: 'Cy' });
    assert.ok(r.isError, "assignees can't reassign");
    r = await call(B.id, 'manage_ticket', { action: 'update', id: 'SIT-1', priority: 'high' });
    assert.ok(r.isError, "assignees can't reprioritize");
    r = await call(B.id, 'list_project_tasks', { project: 'Site' });
    const listed = JSON.parse(textOf(r));
    assert.equal(listed.youManage, false);
    assert.deepEqual(listed.projects[0].tasks.map(t => [t.key, t.status, t.assignee, t.notes, t.addedBy]), [['SIT-1', 'doing', 'Bea', 'Layout done', 'Ada']]);
    r = await call(B.id, 'list_tickets', { assignee: 'Bea', text: 'pricing' });
    assert.deepEqual(JSON.parse(textOf(r)).tickets.map(t => [t.key, t.project]), [['SIT-1', 'Site']]);

    // A ticket without a project waits in the Inbox; agents can't triage it.
    r = await call(A.id, 'manage_ticket', { action: 'add', title: 'Look into flaky login', type: 'bug' });
    assert.ok(!r.isError, textOf(r)); assert.match(textOf(r), /Added RLY-\d+ to no project's Inbox for Josh to triage/);
    const inbox = c.state.tickets.find(t => t.title === 'Look into flaky login');
    assert.deepEqual([inbox.status, inbox.type, inbox.projectId], ['inbox', 'bug', undefined]);
    r = await call(A.id, 'manage_ticket', { action: 'update', id: inbox.key, status: 'todo' });
    assert.ok(r.isError); assert.match(textOf(r), /Inbox is Josh's to triage/);
    r = await call(A.id, 'manage_ticket', { action: 'update', id: 'SIT-1', status: 'inbox' });
    assert.ok(r.isError, "can't send a ticket back to the Inbox");
    // The user accepts it into the project: new key, the old one still resolves.
    const oldKey = inbox.key;
    const accepted = c.updateTicket(inbox.id, { status: 'todo', projectId: project.id });
    assert.deepEqual([accepted.key, accepted.aliases], ['SIT-2', [oldKey]]);
    r = await call(A.id, 'manage_ticket', { action: 'update', id: oldKey, notes: 'Repro on Safari' });
    assert.ok(!r.isError, textOf(r));
    assert.equal(c.tickets.get('SIT-2').notes, 'Repro on Safari');

    r = await call(A.id, 'manage_project_task', { project: 'Site', action: 'remove', id: todo.id });
    assert.ok(!r.isError);
    assert.deepEqual(ticketsOf().map(t => t.key), ['SIT-2']);
    assert.throws(() => c.manageProjectTodo(A.id, { project: 'Site', action: 'add', title: 'x' }), /while working/);
    c.projects.remove(project.id);
    const orphan = c.tickets.get('SIT-2');
    assert.equal(orphan.projectId, undefined, 'a removed project leaves its tickets without a project');
    assert.match(orphan.key, /^RLY-/);
    c.removeTicket(orphan.id);
  });

  await check('assigning a ticket messages the agent, who picks it up and reports back', async () => {
    const project = await c.projects.save({ name: 'Shop', path: dir, instructions: '', instructionFilePolicy: 'ask' });
    const todoOf = id => c.state.tickets.find(t => t.id === id);
    const bot = id => c.state.bots.find(b => b.id === id);
    const until = async cond => { for (let i = 0; i < 300 && !cond(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(cond()); };
    let seen, statusDuringRun;
    models.set(B.id, async ctx => {
      seen = ctx.prompt; statusDuringRun = todoOf(id).status;
      const r = await (await bridge(B.id)).callTool({ name: 'manage_ticket', arguments: { action: 'update', id: todoOf(id).key, status: 'done', notes: 'Shipped' } });
      assert.ok(!r.isError, textOf(r));
    });
    const unassigned = c.addTicket({ title: 'Nobody yet', projectId: project.id });
    assert.equal(unassigned.status, 'todo', "the user's tickets in a project skip the Inbox");
    assert.equal(bot(B.id).queue?.length ?? 0, 0, 'an unassigned ticket sends nothing');
    const { id } = c.updateTicket(unassigned.id, { title: 'Add a cart', priority: 'high', assigneeId: B.id });
    assert.deepEqual(bot(B.id).queue.map(q => q.todo), [{ projectId: project.id, todoId: id }], 'assigning queues it for the agent');
    c.sendTicket(id); // already queued or running: no duplicate
    await until(() => todoOf(id).status === 'done' && bot(B.id).status === 'idle');
    assert.match(seen, /Josh assigned you SHO-\d+ in the Shop project[\s\S]*Task: Add a cart\nPriority: high[\s\S]*manage_ticket \(id SHO-\d+\)/);
    assert.equal(statusDuringRun, 'doing', 'delivery marks it in progress');
    assert.equal(todoOf(id).notes, 'Shipped');
    assert.equal(msgs(B.id).filter(m => m.role === 'user' && /Add a cart/.test(m.text)).length, 1, 'sent once');
    assert.throws(() => c.sendTicket(id), /done/);
    c.updateTicket(id, { status: 'todo', assigneeId: B.id });
    assert.equal(bot(B.id).queue?.length ?? 0, 0, 'reopening without a new assignee sends nothing');
    // Captured tickets wait in the Inbox and can't be sent until accepted.
    const captured = c.captureTicket('Idea from chat', project.id, { botId: B.id, sessionId: bot(B.id).activeSessionId });
    assert.deepEqual([captured.status, captured.links.map(l => l.kind)], ['inbox', ['session']]);
    c.updateTicket(captured.id, { assigneeId: B.id });
    assert.equal(bot(B.id).queue?.length ?? 0, 0, 'assigning an Inbox ticket sends nothing');
    assert.throws(() => c.sendTicket(captured.id), /Inbox/);
    const merged = c.mergeTicket(captured.id, id);
    assert.match(merged.notes, /Shipped\n\nFrom SHO-\d+: Idea from chat/);
    assert.ok(merged.aliases.includes(captured.key));
    models.delete(B.id);
    c.projects.remove(project.id);
    for (const t of [...c.state.tickets]) c.removeTicket(t.id);
  });

  await check('runtime without Relay tools: Relay forwards the mention and passes the reply in', async () => {
    const plain = new Coordinator(); plain.state.skillSources = [];
    const a = plain.createBot({ name: 'Api', runtime: 'codex' }), b = plain.createBot({ name: 'Bo', runtime: 'codex' });
    models.set(a.id, async ctx => ctx.emit({ type: 'text-delta', text: 'ok' }));
    models.set(b.id, async ctx => ctx.emit({ type: 'text-delta', text: 'Bo here: 42' }));
    await plain.sendPrompt(a.id, '@Bo what is the answer?', [b.id]);
    assert.match(prompts.get(a.id).prompt, /Relay asked them[\s\S]*Bo replied:\nBo here: 42/);
    assert.equal(plain.state.messages[b.id].filter(m => m.role === 'user').at(-1).text, 'what is the answer?');
    assert.match(prompts.get(b.id).prompt, /^You are Bo\. Speak only as Bo in the first person\. Api, another agent[\s\S]*\n\nwhat is the answer\?/);
    assert.equal(plain.state.messages[a.id].find(m => m.role === 'agent').exchange.status, 'done');
    plain.closeMemory();
  });

  await check('handoff_task: transfers structured checkpoint, inherits folders, queues when busy, and delivers report back', async () => {
    const until = async cond => { for (let i = 0; i < 300 && !cond(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(cond()); };
    const sharedDir = path.join(dir, 'handoff-workspace');
    fs.mkdirSync(sharedDir, { recursive: true });
    c.updateBot(A.id, { cwd: sharedDir, permissions: 'auto' });
    c.updateBot(B.id, { permissions: 'auto' });
    // Hold B busy while A calls handoff_task, so we also test busy queueing and drainage.
    let releaseB; const bBlocked = new Promise(r => { releaseB = r; });
    models.set(B.id, async ctx => { await bBlocked; ctx.emit({ type: 'text-delta', text: 'prior work done' }); });
    const bInitialRun = c.sendPrompt(B.id, 'finish prior task');
    await until(() => c.state.bots.find(b => b.id === B.id).status === 'working');

    let handoffResult;
    models.set(A.id, async ctx => {
      handoffResult = await (await bridge(A.id)).callTool({
        name: 'handoff_task',
        arguments: {
          agent: 'Bea',
          objective: 'Implement OAuth PKCE callback',
          decisions: 'Use S256 challenge method',
          files: 'src/auth/pkce.ts',
          completed: 'Created PKCE verifier helper',
          remaining: 'Wire callback route and tests',
          message: 'Please finish the callback handler.',
        },
      });
      ctx.emit({ type: 'text-delta', text: 'Handed off to Bea.' });
    });
    await c.sendPrompt(A.id, 'Start PKCE work and hand off to Bea');
    assert.ok(!handoffResult.isError, textOf(handoffResult));
    assert.match(textOf(handoffResult), /Handed off task "Implement OAuth PKCE callback" to Bea/);
    const card = last(A.id, 'agent');
    assert.ok(card.exchange.handoff, 'exchange card includes structured handoff metadata');
    assert.equal(card.exchange.handoff.checkpoint.objective, 'Implement OAuth PKCE callback');
    assert.equal(card.exchange.handoff.checkpoint.decisions, 'Use S256 challenge method');
    assert.equal(card.exchange.handoff.checkpoint.files, 'src/auth/pkce.ts');
    assert.equal(card.exchange.handoff.queued, true, 'marked queued while Bea is busy');
    assert.ok(card.exchange.handoff.folders?.includes(sharedDir), 'working folder carried over into handoff session');

    // Now configure Bea's handler for the queued handoff turn and release her prior run.
    // Bea's first turn works with the user (visible, no report yet); her second turn finishes and sends a short report.
    let bHandoffCtx;
    let aReportSeen;
    models.set(A.id, async ctx => { aReportSeen = ctx.prompt; ctx.emit({ type: 'text-delta', text: 'Reviewed Bea report.' }); });
    models.set(B.id, async ctx => {
      bHandoffCtx = ctx;
      ctx.emit({ type: 'text-delta', text: 'Here is the callback design. Should state live in a cookie?' });
    });
    releaseB();
    await bInitialRun;
    await until(() => c.state.bots.find(b => b.id === B.id).status === 'idle' && !!bHandoffCtx);
    const handoffSession = c.state.bots.find(b => b.id === B.id).activeSessionId;
    const request = msgs(B.id).find(m => m.role === 'user' && m.peerHandoff);
    assert.ok(request && request.fromAgent.id === A.id, 'the handoff request is marked as a handoff');
    assert.ok(msgs(B.id).filter(m => m.runId === request.runId).every(m => !m.peerRunOf), "Bea's handoff turn isn't filed under the peer line");
    assert.ok(!peerRuns(msgs(B.id)).some(g => g.anchor.id === request.id), "the chat doesn't hide Bea's handoff work");
    assert.equal(last(A.id, 'agent').exchange.status, 'running', 'a turn that asks the user a question is not the report');
    assert.equal(aReportSeen, undefined);
    assert.match(bHandoffCtx.prompt, /You own it now and work on it directly with Josh, who reads this chat/);
    assert.match(bHandoffCtx.relay.instructions, /Ada handed you this task; you own it and work on it with Josh[\s\S]*short note for Ada/);

    let sent;
    models.set(B.id, async ctx => {
      ctx.emit({ type: 'text-delta', text: 'Done: callback route and PKCE tests are in.' });
      sent = textOf(await (await bridge(B.id)).callTool({ name: 'send_report', arguments: { report: 'Callback route and PKCE tests are complete.' } }));
    });
    await c.sendPrompt(B.id, 'Yes, use a cookie and finish it.');
    await until(() => last(A.id, 'agent').exchange.status === 'done' && aReportSeen);
    assert.match(sent, /Delivered to Ada/);
    assert.ok(msgs(B.id).filter(m => m.sessionId === handoffSession && m.role !== 'user').every(m => !m.peerRunOf), 'send_report keeps the handoff work visible');
    assert.equal(last(A.id, 'agent').exchange.reply, 'Callback route and PKCE tests are complete.');
    assert.match(aReportSeen, /has already worked with Bea on it[\s\S]*without repeating Bea's findings/);
    const incoming = msgs(A.id).find(m => m.peerReport && m.fromAgent.id === B.id);
    assert.ok(reportOnExchange(incoming, msgs(A.id)), 'the report is shown once, on the handoff line');
    const aSession = c.state.bots.find(b => b.id === A.id).sessions.find(x => x.id === incoming.sessionId);
    assert.ok(!aSession.title.startsWith('Callback route') && !aSession.checkpoint.objective.startsWith('Callback route'), "the report doesn't rename Ada's task");
    assert.ok(bHandoffCtx.writableFolders().includes(sharedDir), 'Bea inherited writable folder access without an approval prompt');
    assert.match(bHandoffCtx.bot.instructions, /Implement OAuth PKCE callback[\s\S]*Use S256 challenge method/, 'checkpoint injected into Bea session context');
    assert.match(bHandoffCtx.prompt, /^You are Bea\. Speak only as Bea in the first person\. Ada, another agent on your Relay team, handed this task off to you/);
    assert.match(aReportSeen, /You are Ada\. Speak only as Ada in the first person\. Bea finished the work you handed over and sent this report/);
  });

  await check('handoff_task: inferred files list only file tools, never commands or tool arguments', async () => {
    const until = async cond => { for (let i = 0; i < 300 && !cond(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(cond()); };
    models.set(B.id, async () => {});
    models.set(A.id, async ctx => {
      const tools = [['relay · message_agent', '{"agent":"Bea","message":"Look at src/x.ts"}'], ['Ran command', '/bin/bash -lc "rg --files ."'],
        ['Edited files', 'src/a.ts, src/b.ts'], ['Read', '/repo/docs/notes.md']];
      tools.forEach(([name, detail], i) => ctx.emit({ type: 'tool', id: 't' + i, name, detail, status: 'done' }));
      await (await bridge(A.id)).callTool({ name: 'handoff_task', arguments: { agent: 'Bea', objective: 'Check the files' } });
    });
    await c.sendPrompt(A.id, 'New task: look around, then hand it to Bea');
    await until(() => c.state.bots.find(b => b.id === B.id).status === 'idle');
    assert.equal(last(A.id, 'agent').exchange.handoff.checkpoint.files, 'src/a.ts, src/b.ts, /repo/docs/notes.md');
  });

  await check('RoleTemplate.handoffTargets pre-authorizes message_agent and handoff_task without approval prompts', async () => {
    const until = async cond => { for (let i = 0; i < 300 && !cond(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(cond()); };
    const qaRole = c.saveRole({ title: 'QA Tester', instructions: 'Verify builds.', defaultSkills: [], permissions: 'standard', handoffTargets: [] });
    const devRole = c.saveRole({ title: 'Feature Builder', instructions: 'Build features.', defaultSkills: [], permissions: 'standard', handoffTargets: ['QA Tester'] });
    c.assignRole(C.id, devRole.id);
    c.assignRole(B.id, qaRole.id);
    approvals = [];
    models.set(B.id, async ctx => ctx.emit({ type: 'text-delta', text: 'QA passed all checks' }));
    let msgReply;
    models.set(C.id, async ctx => {
      msgReply = await ask(C.id, 'Bea', 'Can you smoke-test the build?');
      ctx.emit({ type: 'text-delta', text: textOf(msgReply) });
    });
    // C is NOT primary agent and user did NOT @mention B, but C's role has 'QA Tester' in handoffTargets.
    await c.sendPrompt(C.id, 'Ship the feature');
    assert.equal(approvals.length, 0, 'no approval needed when target role is in handoffTargets');
    assert.equal(textOf(msgReply), 'QA passed all checks');
    assert.equal(last(C.id, 'agent').exchange.initiatedBy, 'role');

    // Also verify userHandoffTask and manage_project_task dispatch: true
    models.set(C.id, async ctx => ctx.emit({ type: 'text-delta', text: 'Ack report' }));
    models.set(B.id, async ctx => { await (await bridge(B.id)).callTool({ name: 'send_report', arguments: { report: 'Regression suite passed.' } }); ctx.emit({ type: 'text-delta', text: 'Regression suite passed.' }); });
    const uiHandoff = await c.userHandoffTask(C.id, B.id, { objective: 'Run regression suite', remaining: 'Check checkout flow' });
    assert.ok(uiHandoff.sessionId);
    await until(() => c.state.bots.find(b => b.id === B.id).status === 'idle' && last(C.id, 'agent').exchange.status === 'done');
    assert.equal(last(C.id, 'agent').exchange.handoff.sessionId, uiHandoff.sessionId);

    const proj = await c.projects.save({ name: 'AutoDispatchProj', path: dir, instructions: '', instructionFilePolicy: 'ask' });
    let dispatchedPrompt;
    models.set(B.id, async ctx => { dispatchedPrompt = ctx.prompt; ctx.emit({ type: 'text-delta', text: 'Task done' }); });
    models.set(A.id, async ctx => {
      const res = await (await bridge(A.id)).callTool({
        name: 'manage_project_task',
        arguments: { project: 'AutoDispatchProj', action: 'add', title: 'Verify release notes', assignee: 'Bea', dispatch: true },
      });
      assert.ok(!res.isError, textOf(res));
      ctx.emit({ type: 'text-delta', text: 'Added and dispatched' });
    });
    await c.sendPrompt(A.id, 'plan release');
    await until(() => !!dispatchedPrompt && c.state.bots.find(b => b.id === B.id).status === 'idle');
    assert.match(dispatchedPrompt, /Task: Verify release notes/);
    c.projects.remove(proj.id);
  });
} finally {
  for (const client of clients.values()) await client.close().catch(() => {});
  await mcp.close();
  c.closeMemory(); // Windows can't delete the profile while memory.db is open
}
console.log(`\n${results.length} checks passed`);
fs.rmSync(dir, { recursive: true, force: true });
