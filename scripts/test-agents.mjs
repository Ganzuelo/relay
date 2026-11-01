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
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export * from './src/shared/mentions'; export * from './src/shared/agentPhase'; export * from './src/shared/sidebarOrder'; export {defaultState,migratePinnedAgents,saveState} from './src/main/store'; export {CollaborationAuthority,collaborationPolicy} from './src/main/collaboration';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, RelayMcp, mentionQuery, rankMentions, mentionSegments, mentionedAgents, agentPhase, agentCommSummary, agentCommLabel, exchangeView, exchangeLine, pairHistory, reportOnExchange, pairFocus, peerRuns, sortSidebarAgents, withPinnedAgent, withoutPinnedAgent, migratePinnedAgents, defaultState, saveState, CollaborationAuthority, collaborationPolicy } = require(path.join(dir, 'test.cjs'));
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

await check("agent-message rows: Grok Bot's single, fan-out and thread summaries", () => {
  const J = { id: 'j', name: 'Jim' }, P = { id: 'p', name: 'Pam' };
  const pm = (id, agent, direction) => ({ id, botId: 'd', role: 'peer', text: id, createdAt: 1, peer: { agent, direction, messageId: id, threadId: id, hop: 1, initiatedBy: 'user' } });
  assert.equal(agentCommLabel(agentCommSummary([pm('1', J, 'in')])), 'Message from Jim');
  assert.equal(agentCommLabel(agentCommSummary([pm('1', J, 'out')])), 'Messaged Jim');
  assert.equal(agentCommLabel(agentCommSummary([pm('1', J, 'out'), pm('2', P, 'out')])), 'Messaged 2 agents');
  assert.equal(agentCommLabel(agentCommSummary([pm('1', J, 'out'), pm('2', J, 'in'), pm('3', P, 'in')])), '3 messages with Jim and Pam');
  assert.equal(agentCommLabel(agentCommSummary([pm('1', J, 'in')]), a => a.id === 'j' ? 'Jimmy' : a.name), 'Message from Jimmy', 'current names win');
  assert.equal(agentCommSummary([]), null);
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

globalThis.__coordinationHoldMs = 24 * 60 * 60 * 1000;
const c = new Coordinator(); c.state.skillSources = []; c.state.settings.userName = 'Josh';
// Exercise legacy contact-approval behavior explicitly; task collaboration cases select their policy below.
c.updateSettings({ taskCollaboration: 'new-contact' });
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
const send = async (fromId, agent, message, extra = {}) => (await bridge(fromId)).callTool({ name: 'send_message', arguments: { agent, message, ...extra } }, undefined, { timeout: 60000 });
const textOf = r => r.content.map(x => x.text).join('');
const until = async (cond, what = 'condition') => { for (let i = 0; i < 300 && !cond(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(cond(), what); };
const idle = id => !['working', 'waiting'].includes(c.state.bots.find(b => b.id === id).status);
/** Waits until no agent is working, twice in a row: a delivered message can start the next turn right after one ends. */
const settle = async () => { for (let calm = 0; calm < 3;) { await new Promise(r => setTimeout(r, 30)); calm = c.state.bots.every(b => idle(b.id)) ? calm + 1 : 0; } };

const msgs = id => c.state.messages[id];
const peers = (id, direction) => msgs(id).filter(m => m.role === 'peer' && (!direction || m.peer.direction === direction));
const last = (id, role) => msgs(id).filter(m => m.role === role).at(-1);
/** Per-agent scripted models, keyed by agent id. */
const models = new Map();
const prompts = new Map();
const supervisionModels = new Set();
globalThis.__modelRun = async ctx => { prompts.set(ctx.bot.id, ctx); if (ctx.prompt.startsWith('Relay supervision:') && !supervisionModels.has(ctx.bot.id)) return; const fn = models.get(ctx.bot.id); if (fn) await fn(ctx); };
let approvals = []; let approve = true; let rememberNext = false; let holdApprovals = false;
c.onEvent(e => {
  if (e.type === 'message' && e.message.approval?.status === 'pending') {
    approvals.push(e.message);
    if (!holdApprovals) queueMicrotask(() => c.respondApproval(e.message.botId, e.message.approval.requestId, approve, rememberNext && !!e.message.approval.canRemember));
  }
});

try {
  await check('tools: send_message replaces message_agent, message_agents and send_report; list_agents excludes the caller', async () => {
    const catalog = (await (await bridge(A.id)).listTools()).tools;
    const tools = catalog.map(t => t.name);
    assert.ok(tools.includes('send_message') && tools.includes('list_agents') && tools.includes('handoff_task'));
    for (const gone of ['message_agent', 'message_agents', 'send_report']) assert.ok(!tools.includes(gone), `${gone} is gone`);
    assert.match(catalog.find(t => t.name === 'send_message').description, /one-way[\s\S]*Your own text always goes to the user[\s\S]*addressing that agent as "you"/);
    assert.match(catalog.find(t => t.name === 'handoff_task').description, /addressing the receiving agent as "you"/);
    const listed = JSON.parse(textOf(await (await bridge(A.id)).callTool({ name: 'list_agents', arguments: {} })));
    assert.deepEqual(listed.map(a => a.name).sort(), ['Bea', 'Cy', 'Dee']);
  });

  await check('user @mention: send_message is one-way, both agents answer the user, the reply comes back as a new message', async () => {
    let sent, replied;
    models.set(A.id, async ctx => {
      if (/sent you this message/.test(ctx.prompt)) return ctx.emit({ type: 'text-delta', text: 'Josh, Bea says four.' });
      sent = await send(A.id, 'Bea', 'What is 2+2? Context: tiny test.');
      ctx.emit({ type: 'text-delta', text: 'I asked Bea.' });
    });
    models.set(B.id, async ctx => { ctx.emit({ type: 'text-delta', text: 'Josh, Ada asked me a sum.' }); replied = await send(B.id, 'Ada', 'Four.'); });
    approvals = [];
    await c.sendPrompt(A.id, '@Bea what is 2+2?', [B.id]);
    assert.match(textOf(sent), /^Sent to Bea \(message id [\w-]+\)\. .*don't wait for it now/);
    await settle();
    assert.equal(approvals.length, 0, 'mentioned agents and replies need no approval');
    assert.match(prompts.get(A.id).relay.instructions, /other agents on your Relay team \(not you\)\. You can message them with send_message[^\n]*:\n- Dee\n- Cy\n- Bea\n/);
    assert.match(prompts.get(A.id).relay.instructions, /Everything you write goes to Josh; other agents only see what you send them with send_message/);
    const out = peers(A.id, 'out').at(-1), inn = peers(B.id, 'in').find(m => m.peer.messageId === out.peer.messageId);
    assert.deepEqual([out.peer.agent.id, out.peer.initiatedBy, out.peer.hop, out.text], [B.id, 'user', 1, 'What is 2+2? Context: tiny test.']);
    assert.ok(inn && inn.peer.agent.id === A.id && inn.peer.threadId === out.peer.messageId, "the recipient's copy shares the id");
    assert.ok(!msgs(B.id).some(m => m.role === 'user' && m.fromAgent), 'no user bubble for an agent message');
    assert.match(prompts.get(B.id).prompt, /^You are Bea\. Speak only as Bea in the first person\. Ada, another agent on your Relay team, sent you this message while working for Josh\. Josh reads this chat: everything you write here goes to Josh, not to Ada\. To answer Ada, call send_message/);
    assert.ok(msgs(B.id).some(m => m.role === 'assistant' && m.text === 'Josh, Ada asked me a sum.' && !m.peerRunOf), "Bea's own text is a normal, visible bubble");
    const bTask = c.state.bots.find(b => b.id === B.id).sessions.find(x => x.id === inn.sessionId);
    if (bTask.title !== 'New task' && bTask.title !== 'Current task') assert.ok(!/sent you this message/.test(bTask.title + bTask.checkpoint.objective), "the task is named by the message, not Relay's framing");
    assert.match(textOf(replied), /^Sent to Ada/);
    const back = peers(B.id, 'out').at(-1);
    assert.deepEqual([back.peer.initiatedBy, back.peer.replyTo, back.peer.threadId, back.peer.hop], ['reply', out.peer.messageId, out.peer.messageId, 2]);
    assert.match(prompts.get(A.id).prompt, /Bea sent you this message \(id [\w-]+, a reply to your message\):\n\nFour\./);
    assert.ok(msgs(A.id).some(m => m.role === 'assistant' && m.text === 'Josh, Bea says four.'));
    assert.equal(c.state.bots.find(b => b.id === A.id).waitingOn, undefined, 'the reply ends the wait');
    assert.deepEqual(pairHistory(c.state.messages, A, B).slice(-2).map(p => [p.from.id, p.text]), [[A.id, 'What is 2+2? Context: tiny test.'], [B.id, 'Four.']], 'the pair view reads one copy of each message');
  });

  await check('agent-initiated message needs approval; decline sends nothing', async () => {
    let got; const before = peers(C.id).length;
    models.set(A.id, async () => { got = await send(A.id, 'Cy', 'Can you help?'); });
    models.set(C.id, async () => {});
    approve = false; approvals = [];
    await c.sendPrompt(A.id, 'do it');
    approve = true;
    assert.equal(approvals.length, 1); assert.equal(approvals[0].approval.title, 'Ada wants to message Cy');
    assert.equal(got.isError, true); assert.equal(peers(C.id).length, before, 'nothing reached Cy');
    await c.sendPrompt(A.id, 'do it');
    await settle();
    assert.equal(peers(C.id).length, before + 1);
    assert.equal(peers(A.id, 'out').at(-1).peer.initiatedBy, 'agent');
  });

  await check('loop control: six agent messages in a row without the user, then the next send is refused', async () => {
    const refusals = [];
    const pingPong = (self, other) => async () => { const r = await send(self, other, 'ping'); if (r.isError) refusals.push(textOf(r)); };
    models.set(A.id, pingPong(A.id, 'Bea')); models.set(B.id, pingPong(B.id, 'Ada'));
    await c.sendPrompt(A.id, '@Bea start', [B.id]);
    await settle();
    const thread = peers(A.id, 'out').at(-1).peer.threadId;
    const hops = [...peers(A.id, 'out'), ...peers(B.id, 'out')].filter(m => m.peer.threadId === thread).map(m => m.peer.hop).sort();
    assert.deepEqual(hops, [1, 2, 3, 4, 5, 6]);
    assert.equal(refusals.length, 1); assert.match(refusals[0], /exchanged 6 messages without Josh/);
    assert.ok(msgs(A.id).some(m => m.role === 'event' && /Stopped Ada from messaging Bea: the agents exchanged 6 messages/.test(m.text)));
    models.set(B.id, async () => {});
  });

  await check('per-turn cap: at most 5 sends in one turn', async () => {
    const results = [];
    models.set(A.id, async () => { for (let i = 0; i < 6; i++) results.push(await send(A.id, 'Bea', `part ${i}`)); });
    await c.sendPrompt(A.id, '@Bea six parts', [B.id]);
    await settle();
    assert.deepEqual(results.map(r => !!r.isError), [false, false, false, false, false, true]);
    assert.match(textOf(results[5]), /already sent 5 messages in this turn/);
  });

  await check('a busy recipient reads queued task scopes separately', async () => {
    c.startTask(A.id, false); c.startTask(C.id, false);
    let release; const blocked = new Promise(r => { release = r; });
    const turns = [];
    models.set(B.id, async ctx => { if (ctx.prompt === 'busy work') await blocked; else turns.push(ctx.prompt); });
    const bRun = c.sendPrompt(B.id, 'busy work');
    await until(() => !idle(B.id));
    models.set(A.id, async () => { await send(A.id, 'Bea', 'from Ada'); });
    models.set(C.id, async () => { await send(C.id, 'Bea', 'from Cy'); });
    await c.sendPrompt(A.id, '@Bea note', [B.id]);
    await c.sendPrompt(C.id, '@Bea note', [B.id]);
    release(); await bRun; await settle();
    assert.equal(turns.length, 2);
    assert.match(turns[0], /Ada[\s\S]*from Ada/);
    assert.match(turns[1], /Cy[\s\S]*from Cy/);
  });

  await check('stopping an agent drops messages waiting for it and leaves the sender alone', async () => {
    let release; const blocked = new Promise(r => { release = r; });
    const turns = [];
    models.set(B.id, async ctx => { if (ctx.prompt === 'long job') await new Promise((r, j) => { blocked.then(r); ctx.signal.addEventListener('abort', () => j(new Error('aborted'))); }); else turns.push(ctx.prompt); });
    const bRun = c.sendPrompt(B.id, 'long job');
    await until(() => !idle(B.id));
    models.set(A.id, async ctx => { await send(A.id, 'Bea', 'are you there?'); ctx.emit({ type: 'text-delta', text: 'sent' }); });
    await c.sendPrompt(A.id, '@Bea ping', [B.id]);
    c.interrupt(B.id);
    await bRun.catch(() => {}); release(); await settle();
    assert.equal(turns.length, 0, 'the waiting message was dropped');
    assert.ok(msgs(B.id).some(m => m.role === 'event' && m.text === 'Stopped before reading a message from other agents.'));
    assert.equal(c.state.bots.find(b => b.id === A.id).lastRun.outcome, 'done', 'the sender is not stopped');
    c.queueCommand(B.id, { action: 'resume' });
  });

  await check('notify_user pings the user, needs a run, and is capped', async () => {
    const pings = []; const off = c.onEvent(e => { if (e.type === 'notify') pings.push(e); });
    const results = [];
    models.set(B.id, async () => { for (let i = 0; i < 4; i++) results.push(await (await bridge(B.id)).callTool({ name: 'notify_user', arguments: { message: `Hi Josh  #${i}` } })); });
    models.set(A.id, async () => { await send(A.id, 'Bea', 'please ping Josh'); });
    await c.sendPrompt(A.id, '@Bea ping me', [B.id]);
    await settle();
    assert.deepEqual(pings.map(p => [p.botId, p.title, p.body]), [[B.id, 'Bea', 'Hi Josh #0'], [B.id, 'Bea', 'Hi Josh #1'], [B.id, 'Bea', 'Hi Josh #2']]);
    assert.equal(results[3].isError, true); assert.match(textOf(results[3]), /already sent 3/);
    assert.ok(msgs(B.id).some(m => m.role === 'event' && m.text === 'Bea sent you a notification: Hi Josh #0'));
    const outside = await (await bridge(B.id)).callTool({ name: 'notify_user', arguments: { message: 'idle ping' } });
    assert.equal(outside.isError, true); assert.equal(pings.length, 3);
    off();
    models.set(B.id, async () => {});
  });

  await check('primary agent delegates without approval (setting on) and with approval (off)', async () => {
    c.setPrimaryAgent(A.id);
    assert.equal(c.state.settings.primaryAgentId, A.id); assert.equal(c.state.settings.primaryIntroSeen, true);
    assert.throws(() => c.deleteBot(A.id), /Choose a different primary agent/);
    models.set(A.id, async ctx => { if (!/sent you/.test(ctx.prompt)) await send(A.id, 'Cy', 'Handle the research part'); });
    models.set(C.id, async () => {});
    approvals = [];
    await c.sendPrompt(A.id, 'plan the launch'); await settle();
    assert.equal(approvals.length, 0); assert.equal(peers(A.id, 'out').at(-1).peer.initiatedBy, 'primary');
    assert.match(prompts.get(A.id).relay.instructions, /You are Josh's primary agent[\s\S]*send_message for a part you will combine yourself[\s\S]*allowed you to delegate without asking/);
    assert.match(prompts.get(C.id).relay.instructions, /- Ada \[primary agent\]/);
    c.updateSettings({ primaryDelegation: false });
    await c.sendPrompt(A.id, 'plan the launch'); await settle();
    assert.equal(approvals.length, 1); assert.equal(peers(A.id, 'out').at(-1).peer.initiatedBy, 'agent');
    assert.match(prompts.get(A.id).relay.instructions, /approves each delegation/);
    c.updateSettings({ primaryDelegation: true });
    // Other agents still need approval to message someone unmentioned.
    approvals = [];
    models.set(B.id, async () => { await send(B.id, 'Cy', 'hi'); });
    await c.sendPrompt(B.id, 'go'); await settle();
    assert.equal(approvals.length, 1);
    models.set(B.id, async () => {});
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
    models.set(A.id, async () => { got = await send(A.id, 'Nobody', 'hi'); });
    await c.sendPrompt(A.id, 'hi');
    assert.match(textOf(got), /no agent named "Nobody"/);
    models.set(A.id, async () => { got = await send(A.id, 'Ada', 'hi'); });
    await c.sendPrompt(A.id, 'hi');
    assert.match(textOf(got), /That's you/);
    models.set(A.id, async () => { got = await send(A.id, 'Bea', 'hi', { reply_to: 'no-such-message' }); });
    await c.sendPrompt(A.id, 'hi');
    assert.match(textOf(got), /no message from Bea with that id/);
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

  await check('interaction phase: working, then waiting for the agents it messaged, then idle once they answer', async () => {
    let release; const blocked = new Promise(r => { release = r; });
    models.set(C.id, async ctx => { await blocked; await send(C.id, 'Ada', 'done'); });
    models.set(A.id, async ctx => {
      if (ctx.prompt.startsWith('Relay coordination:')) return;
      if (!/sent you/.test(ctx.prompt)) await send(A.id, 'Cy', 'research please');
    });
    await c.sendPrompt(A.id, '@Cy research', [C.id]);
    const a = () => c.state.bots.find(b => b.id === A.id);
    await until(() => !idle(C.id));
    const phase = agentPhase(a(), c.state.bots);
    assert.deepEqual([phase.kind, phase.label], ['checking', 'Waiting for Cy']);
    assert.equal(agentPhase({ ...a(), status: 'working' }, c.state.bots).kind, 'working', 'its own work comes first');
    release(); await settle();
    assert.equal(agentPhase(a(), c.state.bots).kind, 'idle');
  });

  await check('primary coordination plan resumes once, when the set is in or the hold expires', async () => {
    c.setPrimaryAgent(A.id);
    c.startTask(A.id, false);
    const plan = () => c.state.bots.find(b => b.id === A.id).sessions.find(s => s.plan)?.plan;
    let releaseCy; const cyGate = new Promise(r => { releaseCy = r; });
    const promptsA = [];
    models.set(A.id, async ctx => {
      promptsA.push(ctx.prompt);
      if (ctx.prompt.startsWith('Relay coordination:')) {
        ctx.emit({ type: 'text-delta', text: 'Bea and Cy are both done.' });
        return;
      }
      const first = await send(A.id, 'Bea', 'Do the first half.');
      await send(A.id, 'Cy', 'Do the second half.');
      assert.match(textOf(first), /Relay resumes you when the replies you are combining are in/);
      ctx.emit({ type: 'text-delta', text: 'I asked Bea and Cy.' });
    });
    models.set(B.id, async () => { await send(B.id, 'Ada', 'Bea half done.'); });
    models.set(C.id, async () => { await cyGate; await send(C.id, 'Ada', 'Cy half done.'); });
    await c.sendPrompt(A.id, 'Split the launch plan');
    await until(() => peers(A.id, 'in').some(m => m.text === 'Bea half done.'));
    await new Promise(r => setTimeout(r, 40));
    assert.equal(promptsA.filter(p => p.startsWith('Relay coordination:')).length, 0, 'the first reply stays held');
    assert.equal(plan().outstanding.length, 1);
    assert.equal(plan().held.length, 1);
    assert.equal(plan().goal, 'Split the launch plan');
    releaseCy();
    await until(() => promptsA.some(p => p.startsWith('Relay coordination:')));
    await settle();
    const wake = promptsA.filter(p => p.startsWith('Relay coordination:'));
    assert.equal(wake.length, 1);
    assert.match(wake[0], /Bea half done/);
    assert.match(wake[0], /Cy half done/);
    assert.match(wake[0], /Combine these results/);
    assert.ok(msgs(A.id).some(m => m.role === 'assistant' && m.text === 'Bea and Cy are both done.'));
    assert.ok(msgs(A.id).some(m => m.internal?.kind === 'coordination' && m.role === 'event'));
    assert.equal(msgs(A.id).some(m => m.role === 'user' && /Relay coordination:/.test(m.text)), false);
    assert.equal(plan(), undefined);

    c.startTask(A.id, false);
    const quiet = [];
    models.set(A.id, async ctx => {
      if (!ctx.prompt.startsWith('Relay coordination:')) { await send(A.id, 'Bea', 'Only Bea.'); return; }
      quiet.push(ctx.prompt);
      if (quiet.length === 1) return;
      ctx.emit({ type: 'text-delta', text: 'Bea finished.' });
    });
    models.set(B.id, async () => { await send(B.id, 'Ada', 'Bea only done.'); });
    await c.sendPrompt(A.id, 'Ask only Bea');
    await until(() => quiet.length >= 2);
    await settle();
    assert.equal(quiet.length, 2, 'a silent resume runs once more');
    assert.match(quiet[1], /You stopped before finishing this plan/);
    assert.match(quiet[1], /Bea only done/);
    assert.ok(msgs(A.id).some(m => m.role === 'assistant' && m.text === 'Bea finished.'));
    assert.equal(plan(), undefined);

    c.startTask(A.id, false);
    const waitingSession = c.state.bots.find(b => b.id === A.id).activeSessionId;
    let waited;
    models.set(A.id, async ctx => {
      if (!ctx.prompt.startsWith('Relay coordination:')) { await send(A.id, 'Bea', 'Need a decision.'); await send(A.id, 'Cy', 'Need a decision.'); return; }
      waited = ctx.prompt;
      await (await bridge(A.id)).callTool({ name: 'wait_for_user', arguments: { reason: 'Need Josh to pick a name' } });
    });
    models.set(B.id, async () => { await send(B.id, 'Ada', 'Bea is ready.'); });
    models.set(C.id, async () => {});
    await c.sendPrompt(A.id, 'Pick a launch name');
    await until(() => peers(A.id, 'in').some(m => m.text === 'Bea is ready.'));
    assert.equal(waited, undefined, 'a partial set does not resume the primary');
    plan().holdUntil = 0;
    c.releaseCoordination();
    await until(() => !!waited);
    await settle();
    assert.match(waited, /Still outstanding: Cy/);
    assert.match(waited, /Bea is ready/);
    assert.ok(msgs(A.id).some(m => m.role === 'event' && m.text === 'Ada is waiting on you: Need Josh to pick a name'));
    assert.equal(msgs(A.id).filter(m => m.sessionId === waitingSession && m.internal?.kind === 'coordination').length, 1, 'an explicit wait is not resumed again');
    assert.equal(plan().blockedOnUser, true);
    delete c.state.bots.find(b => b.id === A.id).sessions.find(s => s.plan).plan;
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

    // A private board is the user's alone; agents can't list, add, change or be sent its tickets.
    assert.ok(project.modules?.some(m => m.kind === 'tickets'), 'the first ticket brought the Tickets module in');
    project.modules = [{ kind: 'tickets', private: true }];
    r = await call(A.id, 'list_tickets', {});
    assert.ok(!JSON.parse(textOf(r)).tickets.some(t => t.project === 'Site'), 'private tickets are left out');
    r = await call(A.id, 'list_tickets', { project: 'Site' });
    assert.ok(r.isError); assert.match(textOf(r), /private to Josh/);
    r = await call(A.id, 'manage_ticket', { action: 'add', project: 'Site', title: 'Peek' });
    assert.ok(r.isError); assert.match(textOf(r), /private/);
    r = await call(A.id, 'manage_ticket', { action: 'update', id: 'SIT-2', notes: 'x' });
    assert.ok(r.isError); assert.match(textOf(r), /no ticket SIT-2/);
    assert.doesNotMatch(prompts.get(A.id).relay.instructions, /- Site \(/, 'the overview leaves private boards out');
    const mine = c.updateTicket(c.tickets.get('SIT-2').id, { assigneeId: B.id });
    assert.equal(c.state.bots.find(b => b.id === B.id).queue?.some(q => q.todo?.todoId === mine.id) ?? false, false, 'assigning on a private board sends nothing');
    assert.throws(() => c.sendTicket(mine.id), /private/);
    c.updateTicket(mine.id, { assigneeId: null });
    project.modules = [{ kind: 'tickets' }];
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
      c.reportWork(B.id, { state: 'review', result: 'Cart implemented', evidence: 'Cart regression passed', gaps: 'none' });
      const r = await (await bridge(B.id)).callTool({ name: 'manage_ticket', arguments: { action: 'update', id: todoOf(id).key, notes: 'Shipped' } });
      assert.ok(!r.isError, textOf(r));
    });
    const unassigned = c.addTicket({ title: 'Nobody yet', projectId: project.id });
    assert.equal(unassigned.status, 'todo', "the user's tickets in a project skip the Inbox");
    assert.equal(bot(B.id).queue?.length ?? 0, 0, 'an unassigned ticket sends nothing');
    const { id } = c.updateTicket(unassigned.id, { title: 'Add a cart', priority: 'high', assigneeId: B.id });
    assert.deepEqual(bot(B.id).queue.map(q => q.todo), [{ projectId: project.id, todoId: id }], 'assigning queues it for the agent');
    c.sendTicket(id); // already queued or running: no duplicate
    await until(() => todoOf(id).status === 'review' && bot(B.id).status === 'idle');
    c.reviewWork('user', B.id, bot(B.id).activeSessionId, true);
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

  await check('runtime without Relay tools: Relay sends the mention and the answer for it, and never answers a reply', async () => {
    const plain = new Coordinator(); plain.state.skillSources = [];
    const a = plain.createBot({ name: 'Api', runtime: 'codex' }), b = plain.createBot({ name: 'Bo', runtime: 'codex' });
    const aPrompts = [];
    models.set(a.id, async ctx => { aPrompts.push(ctx.prompt); ctx.emit({ type: 'text-delta', text: 'Josh, Bo says 42.' }); });
    models.set(b.id, async ctx => ctx.emit({ type: 'text-delta', text: 'Bo here: 42' }));
    await plain.sendPrompt(a.id, '@Bo what is the answer?', [b.id]);
    const busy = () => plain.state.bots.some(x => x.status === 'working');
    for (let calm = 0; calm < 3;) { await new Promise(r => setTimeout(r, 30)); calm = busy() ? 0 : calm + 1; }
    assert.match(aPrompts[0], /Relay sent Bo this message\. Their replies will arrive in this chat later/);
    const toBo = plain.state.messages[b.id].filter(m => m.role === 'peer');
    assert.deepEqual(toBo.map(m => [m.peer.direction, m.text]), [['in', 'what is the answer?'], ['out', 'Bo here: 42']]);
    assert.match(prompts.get(b.id).prompt, /^You are Bo\. Speak only as Bo in the first person\. Api, another agent[\s\S]*Relay sends your reply to Api\.\n\nApi sent you this message[\s\S]*what is the answer\?/);
    assert.equal(aPrompts.length, 2); assert.match(aPrompts[1], /Bo sent you this message \(id [\w-]+, a reply to your message\):\n\nBo here: 42/);
    assert.equal(toBo.length, 2, "Api's answer to the reply isn't sent on");
    const boTask = plain.state.bots.find(x => x.id === b.id).sessions.find(x => x.id === toBo[0].sessionId);
    assert.deepEqual([boTask.title, boTask.checkpoint.objective], ['what is the answer?', 'what is the answer?'], "a fresh task is named by the message, not Relay's framing");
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
    const card = peers(A.id, 'out').at(-1);
    assert.ok(card.peer.handoff, 'the handoff message carries the checkpoint');
    assert.equal(card.peer.handoff.checkpoint.objective, 'Implement OAuth PKCE callback');
    assert.equal(card.peer.handoff.checkpoint.decisions, 'Use S256 challenge method');
    assert.equal(card.peer.handoff.checkpoint.files, 'src/auth/pkce.ts');
    assert.equal(card.peer.handoff.queued, true, 'marked queued while Bea is busy');
    assert.ok(card.peer.handoff.folders?.includes(sharedDir), 'working folder carried over into handoff session');

    // Now configure Bea's handler for the queued handoff turn and release her prior run.
    // Bea's first turn works with the user (visible, no report yet); her second turn finishes and sends a short report.
    let bHandoffCtx;
    let aReportSeen;
    models.set(A.id, async ctx => { aReportSeen = ctx.prompt; ctx.emit({ type: 'text-delta', text: 'Reviewed Bea report.' }); });
    models.set(B.id, async ctx => {
      bHandoffCtx = ctx;
      ctx.emit({ type: 'text-delta', text: 'Here is the callback design. Should state live in a cookie?' });
      c.reportWork(B.id, { state: 'waiting', reason: 'Waiting for Josh to choose where state lives' });
    });
    releaseB();
    await bInitialRun;
    await until(() => c.state.bots.find(b => b.id === B.id).status === 'idle' && !!bHandoffCtx);
    const handoffSession = c.state.bots.find(b => b.id === B.id).activeSessionId;
    const request = peers(B.id, 'in').find(m => m.peer.handoff);
    assert.ok(request && request.peer.agent.id === A.id && request.sessionId === handoffSession, 'the handoff message opens the new task');
    assert.ok(card.peer.handoff.queued !== true || !peers(A.id, 'out').at(-1).peer.handoff.queued, 'no longer queued once Bea starts');
    assert.ok(msgs(B.id).some(m => m.role === 'assistant' && m.text.startsWith('Here is the callback design')), "Bea's work is a visible bubble");
    assert.equal(aReportSeen, undefined, 'a turn that asks the user a question is not the report');
    assert.match(bHandoffCtx.prompt, /You own it now and work on it directly with Josh, who reads this chat/);
    assert.match(bHandoffCtx.relay.instructions, /Ada handed you this task; you own it and work on it with Josh[\s\S]*report_work[\s\S]*review_work/);

    let sent;
    models.set(B.id, async ctx => {
      ctx.emit({ type: 'text-delta', text: 'Done: callback route and PKCE tests are in.' });
      sent = textOf(await send(B.id, 'Ada', 'Callback route and PKCE tests are complete.'));
    });
    await c.sendPrompt(B.id, 'Yes, use a cookie and finish it.');
    await until(() => !!aReportSeen);
    assert.match(sent, /^Sent to Ada/);
    const incoming = peers(A.id, 'in').at(-1);
    assert.deepEqual([incoming.text, incoming.peer.replyTo, incoming.peer.initiatedBy], ['Callback route and PKCE tests are complete.', card.peer.messageId, 'reply'], 'the report answers the handoff message');
    assert.equal(c.state.bots.find(b => b.id === B.id).sessions.find(x => x.id === handoffSession).requestedBy, undefined, 'nothing is owed after the report');
    assert.match(aReportSeen, /Bea sent you this message \(id [\w-]+, a reply to your message\):\n\nCallback route and PKCE tests are complete\./);
    const aSession = c.state.bots.find(b => b.id === A.id).sessions.find(x => x.id === incoming.sessionId);
    assert.ok(!aSession.title.startsWith('Callback route') && !aSession.checkpoint.objective.startsWith('Callback route'), "the report doesn't rename Ada's task");
    assert.ok(bHandoffCtx.writableFolders().includes(sharedDir), 'Bea inherited writable folder access without an approval prompt');
    assert.match(bHandoffCtx.bot.instructions, /Implement OAuth PKCE callback[\s\S]*Use S256 challenge method/, 'checkpoint injected into Bea session context');
    assert.match(bHandoffCtx.prompt, /^You are Bea\. Speak only as Bea in the first person\. Ada, another agent on your Relay team, handed this task off to you/);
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
    assert.equal(peers(A.id, 'out').at(-1).peer.handoff.checkpoint.files, 'src/a.ts, src/b.ts, /repo/docs/notes.md');
  });

  await check('RoleTemplate.handoffTargets pre-authorizes send_message and handoff_task without approval prompts', async () => {
    const until = async cond => { for (let i = 0; i < 300 && !cond(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(cond()); };
    const qaRole = c.saveRole({ title: 'QA Tester', instructions: 'Verify builds.', defaultSkills: [], permissions: 'standard', handoffTargets: [] });
    const devRole = c.saveRole({ title: 'Feature Builder', instructions: 'Build features.', defaultSkills: [], permissions: 'standard', handoffTargets: ['QA Tester'] });
    c.assignRole(C.id, devRole.id);
    c.assignRole(B.id, qaRole.id);
    approvals = [];
    models.set(B.id, async ctx => ctx.emit({ type: 'text-delta', text: 'QA passed all checks' }));
    let msgReply;
    models.set(C.id, async ctx => { if (!/sent you/.test(ctx.prompt)) msgReply = await send(C.id, 'Bea', 'Can you smoke-test the build?'); });
    // C is NOT primary agent and user did NOT @mention B, but C's role has 'QA Tester' in handoffTargets.
    await c.sendPrompt(C.id, 'Ship the feature');
    await settle();
    assert.equal(approvals.length, 0, 'no approval needed when target role is in handoffTargets');
    assert.match(textOf(msgReply), /^Sent to Bea/);
    assert.equal(peers(C.id, 'out').at(-1).peer.initiatedBy, 'role');

    // Also verify userHandoffTask and manage_project_task dispatch: true
    models.set(C.id, async ctx => ctx.emit({ type: 'text-delta', text: 'Ack report' }));
    models.set(B.id, async ctx => { ctx.emit({ type: 'text-delta', text: 'Regression suite passed.' }); await send(B.id, 'Cy', 'Regression suite passed.'); });
    const uiHandoff = await c.userHandoffTask(C.id, B.id, { objective: 'Run regression suite', remaining: 'Check checkout flow' });
    assert.ok(uiHandoff.sessionId);
    const uiCard = peers(C.id, 'out').at(-1);
    assert.equal(uiCard.peer.handoff.sessionId, uiHandoff.sessionId);
    await settle();
    assert.equal(peers(C.id, 'in').at(-1).peer.replyTo, uiCard.peer.messageId, 'the report answers the handoff');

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
  await check('ownership: reassignment cancels a busy recipient\'s queued handoff and report obligation', async () => {
    const sender = make('Ownership Sender'), receiver = make('Ownership Receiver');
    const receiverBot = c.state.bots.find(b => b.id === receiver.id);
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    let deliveries = 0;
    models.set(receiver.id, async ctx => { if (ctx.prompt === 'prior work') await blocked; else deliveries++; });
    const busy = c.sendPrompt(receiver.id, 'prior work');
    await until(() => prompts.get(receiver.id)?.prompt === 'prior work');
    const ticket = c.tickets.add({ title: 'Queued ownership fix', status: 'todo', assigneeId: sender.id }, 'user');
    const handed = await c.userHandoffTask(sender.id, receiver.id, { objective: ticket.title, ticket: ticket.key });
    assert.equal(c.handoffs.filter(h => h.to === receiver.id).length, 1);
    c.updateTicket(ticket.id, { assigneeId: 'user' });
    assert.equal(c.handoffs.filter(h => h.to === receiver.id).length, 0);
    const task = receiverBot.sessions.find(s => s.id === handed.sessionId);
    assert.equal(task.contract, undefined);
    assert.equal(task.requestedBy, undefined);
    assert.match(peers(sender.id, 'out').at(-1).peer.error, /reassigned/);
    assert.equal(peers(sender.id, 'out').at(-1).peer.handoff.queued, false);
    release(); await busy; await settle();
    assert.equal(deliveries, 0, 'old owner never executes the queued work');
  });

  await check('ownership: delivery rechecks ticket ownership even if queue cleanup was bypassed', async () => {
    const sender = make('Guard Sender'), receiver = make('Guard Receiver');
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    let deliveries = 0;
    models.set(receiver.id, async ctx => { if (ctx.prompt === 'prior work') await blocked; else deliveries++; });
    const busy = c.sendPrompt(receiver.id, 'prior work');
    await until(() => prompts.get(receiver.id)?.prompt === 'prior work');
    const ticket = c.tickets.add({ title: 'Guard stale handoff', status: 'todo', assigneeId: sender.id }, 'user');
    await c.userHandoffTask(sender.id, receiver.id, { objective: ticket.title, ticket: ticket.key });
    // Simulate stale persisted/queued state rather than using coordinator cleanup.
    c.tickets.update(ticket.id, { assigneeId: 'user' }, 'user');
    release(); await busy; await settle();
    assert.equal(deliveries, 0);
    assert.match(peers(sender.id, 'out').at(-1).peer.error, /no longer available/);
  });

  await check('ownership: approval cannot overwrite reassignment while the request was pending', async () => {
    const sender = make('Approval Sender'), receiver = make('Approval Receiver');
    const ticket = c.tickets.add({ title: 'Approval ownership race', status: 'todo', assigneeId: sender.id }, 'user');
    let failure;
    models.set(sender.id, async () => {
      try { await c.handoffTask(sender.id, { agent: receiver.id, objective: ticket.title, ticket: ticket.key }); }
      catch (e) { failure = e.message; }
    });
    approvals = []; holdApprovals = true;
    try {
      const running = c.sendPrompt(sender.id, 'Transfer this ticket');
      await until(() => approvals.some(m => m.botId === sender.id));
      const request = approvals.find(m => m.botId === sender.id);
      c.tickets.update(ticket.id, { assigneeId: 'user' }, 'user');
      c.respondApproval(sender.id, request.approval.requestId, true);
      await running; await settle();
      assert.match(failure, /owned by|ownership.*changed/);
      assert.equal(ticket.assigneeId, 'user');
      assert.equal(peers(sender.id, 'out').length, 0, 'no handoff was staged');
    } finally { holdApprovals = false; }
  });

  await check('ownership: first execution receives its ticket contract; another ticket gets a separate task', async () => {
    const owner = make('Context Owner');
    const seen = [];
    models.set(owner.id, async ctx => { seen.push({ sessionId: ctx.bot.activeSessionId, instructions: ctx.bot.instructions, recovery: ctx.recoveryContext }); });
    const first = c.tickets.add({ title: 'First deliverable', status: 'todo', assigneeId: owner.id,
      scope: 'FIRST_SCOPE_ONLY', acceptance: 'FIRST_ACCEPTANCE' }, 'user');
    const second = c.tickets.add({ title: 'Second deliverable', status: 'todo', assigneeId: owner.id,
      scope: 'SECOND_SCOPE_ONLY', acceptance: 'SECOND_ACCEPTANCE' }, 'user');
    c.sendTicket(first.id); c.sendTicket(second.id);
    await until(() => seen.length === 2 && idle(owner.id));
    assert.match(seen[0].instructions, /Work ownership:[\s\S]*FIRST_SCOPE_ONLY[\s\S]*FIRST_ACCEPTANCE/);
    assert.match(seen[0].recovery, /FIRST_SCOPE_ONLY/);
    assert.match(seen[1].instructions, /Work ownership:[\s\S]*SECOND_SCOPE_ONLY[\s\S]*SECOND_ACCEPTANCE/);
    assert.doesNotMatch(seen[1].instructions, /FIRST_SCOPE_ONLY/);
    assert.notEqual(seen[0].sessionId, seen[1].sessionId);
    const bot = c.state.bots.find(b => b.id === owner.id);
    assert.equal(bot.sessions.find(s => s.id === seen[0].sessionId).contract.ticketId, first.id);
    assert.equal(bot.sessions.find(s => s.id === seen[1].sessionId).contract.ticketId, second.id);
  });

  await check('ownership: a scope edit during approval invalidates the approved brief', async () => {
    const sender = make('Scope Sender'), receiver = make('Scope Receiver');
    const ticket = c.tickets.add({ title: 'Approval scope race', status: 'todo', assigneeId: sender.id, scope: 'Original scope' }, 'user');
    let failure;
    models.set(sender.id, async () => {
      try { await c.handoffTask(sender.id, { agent: receiver.id, objective: ticket.title, ticket: ticket.key }); }
      catch (e) { failure = e.message; }
    });
    approvals = []; holdApprovals = true;
    try {
      const running = c.sendPrompt(sender.id, 'Transfer this ticket');
      await until(() => approvals.some(m => m.botId === sender.id));
      const request = approvals.find(m => m.botId === sender.id);
      c.tickets.update(ticket.id, { scope: 'Expanded scope' }, 'user');
      c.respondApproval(sender.id, request.approval.requestId, true);
      await running; await settle();
      assert.match(failure, /scope changed while approval was pending/);
      assert.equal(ticket.assigneeId, sender.id);
      assert.equal(peers(sender.id, 'out').length, 0);
    } finally { holdApprovals = false; }
  });

  await check('ownership: an idle recipient starts only after the ticket transfer is applied', async () => {
    const sender = make('Immediate Sender'), receiver = make('Immediate Receiver');
    const ticket = c.tickets.add({ title: 'Immediate ownership transfer', status: 'todo', assigneeId: sender.id }, 'user');
    let seenOwner;
    models.set(receiver.id, async () => { seenOwner = ticket.assigneeId; });
    await c.userHandoffTask(sender.id, receiver.id, { objective: ticket.title, ticket: ticket.key });
    await until(() => seenOwner !== undefined && idle(receiver.id));
    assert.equal(seenOwner, receiver.id);
    assert.equal(peers(sender.id, 'out').at(-1).peer.error, undefined);
  });
  const supervisedHandoff = async (boss, worker, input) => {
    const ticket = c.tickets.add({ title: input.objective, status: 'todo', assigneeId: boss.id, coordinatorId: boss.id, acceptance: input.acceptance }, 'user');
    return c.userHandoffTask(boss.id, worker.id, { ...input, ticket: ticket.key });
  };

  await check('supervision: unfinished turns wake the coordinator without claiming completion', async () => {
    const boss = make('Followup Boss'), worker = make('Followup Worker');
    const received = [];
    supervisionModels.add(boss.id);
    models.set(boss.id, async ctx => { received.push(ctx.prompt); });
    models.set(worker.id, async ctx => { ctx.emit({ type: 'text-delta', text: 'I inspected one file.' }); });
    const handed = await supervisedHandoff(boss, worker, { objective: 'Finish supervised deliverable', acceptance: 'Tests pass' });
    await until(() => received.some(p => p.startsWith('Relay supervision:')) && idle(boss.id));
    const session = c.state.bots.find(b => b.id === worker.id).sessions.find(s => s.id === handed.sessionId);
    assert.equal(session.contract.progress.state, 'idle-unfinished');
    assert.equal(session.contract.progress.followups, 1);
    assert.equal(msgs(boss.id).filter(m => m.role === 'user' && m.text.startsWith('Relay supervision:')).length, 0);
    assert.ok(msgs(boss.id).some(m => m.role === 'event' && /idle-unfinished/.test(m.text)));
    const before = msgs(boss.id).length;
    c.reconcileWork(); c.reconcileWork(); await settle();
    assert.equal(msgs(boss.id).length, before, 'reconciliation is deduplicated');
  });

  await check('supervision: explicit waits and denied approvals never auto-retry the worker', async () => {
    const boss = make('Wait Boss'), worker = make('Wait Worker');
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'waiting', reason: 'Need the user to choose an option' }));
    let handed = await supervisedHandoff(boss, worker, { objective: 'Wait explicitly' });
    await settle();
    const bot = c.state.bots.find(b => b.id === worker.id);
    let progress = bot.sessions.find(s => s.id === handed.sessionId).contract.progress;
    assert.equal(progress.state, 'waiting');
    assert.equal(progress.followups, 0);
    let executions = 0;
    models.set(worker.id, async ctx => { executions++; await ctx.requestApproval({ title: 'Risky test', detail: 'Decline this' }); });
    approve = false;
    try {
      handed = await supervisedHandoff(boss, worker, { objective: 'Respect a denial' });
      await settle();
    } finally { approve = true; }
    progress = bot.sessions.find(s => s.id === handed.sessionId).contract.progress;
    assert.equal(progress.state, 'blocked');
    c.reconcileWork(false, Date.now() + 1_000_000); await settle();
    assert.equal(progress.followups, 0);
    assert.equal(executions, 1);
  });

  await check('supervision: evidence and coordinator acceptance gate ticket completion', async () => {
    const boss = make('Review Boss'), worker = make('Review Worker'), stranger = make('Review Stranger');
    const ticket = c.tickets.add({ title: 'Evidence-gated delivery', status: 'todo', assigneeId: boss.id, coordinatorId: boss.id }, 'user');
    let incomplete;
    models.set(worker.id, async () => {
      incomplete = await (await bridge(worker.id)).callTool({ name: 'report_work', arguments: { state: 'review', result: 'Implemented' } });
      c.reportWork(worker.id, { state: 'review', result: 'Implemented', evidence: 'Regression test passed', gaps: 'none' });
    });
    const handed = await c.userHandoffTask(boss.id, worker.id, { objective: ticket.title, ticket: ticket.key });
    await settle();
    assert.equal(incomplete.isError, true);
    assert.equal(ticket.status, 'review');
    assert.throws(() => c.updateTicket(ticket.id, { status: 'done' }), /accept its evidence/);
    assert.throws(() => c.reviewWork('user', worker.id, handed.sessionId, false), /Explain/);
    let denied;
    models.set(stranger.id, async () => { try { c.reviewWork(stranger.id, worker.id, handed.sessionId, true); } catch (e) { denied = e.message; } });
    await c.sendPrompt(stranger.id, 'Try to accept');
    assert.match(denied, /Only the coordinator/);
    models.set(boss.id, async () => c.reviewWork(boss.id, worker.id, handed.sessionId, true));
    await c.sendPrompt(boss.id, 'Review the test evidence');
    const progress = c.state.bots.find(b => b.id === worker.id).sessions.find(s => s.id === handed.sessionId).contract.progress;
    assert.equal(progress.state, 'complete');
    assert.equal(ticket.status, 'done');
    assert.equal(progress.evidence, 'Regression test passed');
  });

  await check('supervision: persisted restart recovery is bounded and never replays the worker', async () => {
    const boss = make('Recovery Boss'), worker = make('Recovery Worker');
    const supervisor = c.state.bots.find(b => b.id === boss.id);
    supervisor.queuePaused = { at: Date.now(), reason: 'User pause' };
    models.set(worker.id, async () => {});
    const handed = await supervisedHandoff(boss, worker, { objective: 'Recover unfinished delivery' });
    await settle();
    const workerBot = c.state.bots.find(b => b.id === worker.id);
    const session = workerBot.sessions.find(s => s.id === handed.sessionId);
    const p = session.contract.progress;
    p.state = 'running'; // persisted process-exit snapshot
    const snapshot = JSON.parse(JSON.stringify(p));
    session.contract.progress = snapshot;
    c.reconcileWork(true);
    assert.equal(snapshot.state, 'idle-unfinished');
    assert.equal(supervisor.queue.length, 1, 'existing durable follow-up is not duplicated on restart');
    const notifications = c.state.notifications.filter(n => n.botId === worker.id).length;
    assert.equal(snapshot.followups, 0, 'queued reminders do not spend attempts');
    for (let i = 0; i < 3; i++) {
      delete supervisor.queuePaused;
      await c.dispatch(boss.id); await settle();
      supervisor.queuePaused = { at: Date.now(), reason: 'User pause' };
      c.reconcileWork(false, Date.now() + (i + 1) * 120_000);
    }
    assert.equal(snapshot.followups, 3);
    assert.equal(snapshot.escalated, true);
    assert.equal(c.state.notifications.filter(n => n.botId === worker.id).length, notifications + 1);
    c.reconcileWork(true);
    assert.equal(c.state.notifications.filter(n => n.botId === worker.id).length, notifications + 1, 'escalation is durable and deduplicated');
    assert.equal(workerBot.queue?.length ?? 0, 0, 'no worker command was replayed');
    assert.equal(supervisor.queuePaused.reason, 'User pause');
    supervisor.queue = [];
  });

  await check('supervision: changing coordinator tasks escalates without waking an unrelated task', async () => {
    const boss = make('Switched Boss'), worker = make('Switched Worker');
    c.startTask(boss.id, false);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    models.set(worker.id, async () => { await gate; });
    await supervisedHandoff(boss, worker, { objective: 'Stay scoped to coordinator task' });
    await until(() => !idle(worker.id));
    c.startTask(boss.id, false);
    release(); await settle();
    const supervisor = c.state.bots.find(b => b.id === boss.id);
    assert.equal(supervisor.queue?.length ?? 0, 0);
    const p = c.state.bots.find(b => b.id === worker.id).sessions.at(-1).contract.progress;
    assert.equal(p.escalated, true);
  });

  await check('supervision: a new explicit wait invalidates a queued supervisor follow-up', async () => {
    const boss = make('Stale Boss'), worker = make('Stale Worker');
    const supervisor = c.state.bots.find(b => b.id === boss.id);
    supervisor.queuePaused = { at: Date.now(), reason: 'User pause' };
    let wakes = 0;
    supervisionModels.add(boss.id);
    models.set(boss.id, async () => { wakes++; });
    models.set(worker.id, async () => {});
    const handed = await supervisedHandoff(boss, worker, { objective: 'Invalidate stale nudge' });
    await settle();
    assert.equal(supervisor.queue.length, 1);
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'waiting', reason: 'Waiting for user input' }));
    await c.sendPrompt(worker.id, 'Record the wait');
    delete supervisor.queuePaused;
    c.flushInbox(); await settle();
    assert.equal(wakes, 0);
    assert.equal(supervisor.queue.length, 0);
    const session = c.state.bots.find(b => b.id === worker.id).sessions.find(s => s.id === handed.sessionId);
    assert.equal(session.contract.progress.state, 'waiting');
  });

  await check('task collaboration: primary -> Bingo -> Bluey first contact needs no approval and retains trusted provenance', async () => {
    c.updateSettings({ taskCollaboration: 'authorized-task' });
    const boss = make('Task Boss'), bingo = make('Task Bingo'), bluey = make('Task Bluey');
    c.setPrimaryAgent(boss.id);
    let received, forwarded, receivedFolders;
    models.set(boss.id, async () => { await c.sendMessage(boss.id, { agent: bingo.id, message: 'Check the layout with Bluey for this task' }); });
    models.set(bingo.id, async ctx => {
      assert.match(ctx.relay.instructions, /routine collaboration on this authorized task/);
      forwarded = await c.sendMessage(bingo.id, { agent: bluey.id, message: 'Please check this layout interface for our task.' });
    });
    models.set(bluey.id, async ctx => { received = ctx; receivedFolders = ctx.writableFolders(); });
    approvals = [];
    await c.sendPrompt(boss.id, 'Review this layout with my team'); await settle();
    assert.match(forwarded, /^Sent/); assert.ok(received);
    assert.equal(approvals.length, 0, 'Bingo -> Bluey causes zero approval prompts');
    const copy = peers(bluey.id, 'in').at(-1);
    assert.equal(copy.peer.initiatedBy, 'task'); assert.ok(copy.peer.taskScope);
    assert.equal(copy.peer.taskScope.targetSessionId, copy.sessionId);
    assert.equal(received.bot.permissions, 'standard');
    assert.deepEqual(receivedFolders, [received.bot.cwd], 'message routing transfers no folders; the recipient keeps only its own workspace');
    assert.equal(c.state.bots.find(b => b.id === bluey.id).sessions.at(-1).carryover, '', 'no handoff history copied by a message');
  });

  await check('task collaboration: Standard/read-only cannot borrow Auto or recipient-only connectors', async () => {
    for (const permission of ['standard', 'read-only']) {
      const source = make(`Ceiling ${permission}`), target = make(`Auto ${permission}`);
      c.updateBot(source.id, { permissions: permission }); c.updateBot(target.id, { permissions: 'auto' });
      const connectionId = `recipient-only-${permission}`;
      c.state.mcpConnections.push({ id: connectionId, name: 'Recipient-only fixture', enabled: true, transport: 'http' });
      c.state.bots.find(b => b.id === target.id).mcpConnectionIds = [connectionId];
      let received, commandError;
      models.set(source.id, async () => { await c.sendMessage(source.id, { agent: target.id, message: 'Review only within my authority' }); });
      models.set(target.id, async ctx => {
        received = ctx;
        assert.deepEqual(ctx.bot.mcpConnectionIds, []);
        assert.throws(() => c.connections.checkAccess(target.id, connectionId), /not enabled|outside/);
        try { await c.environmentExec(target.id, 'echo test'); } catch (e) { commandError = e.message; }
      });
      approvals = [];
      await c.sendPrompt(source.id, 'Review with teammate'); await settle();
      assert.equal(received.bot.permissions, permission);
      assert.equal(c.state.bots.find(b => b.id === target.id).permissions, 'auto', 'saved recipient mode unchanged');
      if (permission === 'read-only') assert.match(commandError, /read-only/);
      assert.equal(approvals.length, 0, 'routing itself does not ask for contact or access approval');
    }
  });

  await check('task collaboration: queued messages are rejected after source cancellation, task switch, scope edit or policy revocation', async () => {
    for (const action of ['stop', 'switch', 'scope', 'policy']) {
      c.updateSettings({ taskCollaboration: 'authorized-task' });
      const source = make(`Queue Source ${action}`), target = make(`Queue Target ${action}`);
      let release; const gate = new Promise(r => { release = r; }); let delivered = 0;
      models.set(target.id, async ctx => { if (/Hold/.test(ctx.prompt)) await gate; else delivered++; });
      const holding = c.sendPrompt(target.id, 'Hold'); await until(() => !idle(target.id));
      models.set(source.id, async () => { await c.sendMessage(source.id, { agent: target.id, message: 'Stale collaboration request' }); });
      await c.sendPrompt(source.id, 'Queue this task request');
      if (action === 'stop') c.interrupt(source.id);
      if (action === 'switch') c.startTask(source.id, false);
      if (action === 'scope') c.state.bots.find(b => b.id === source.id).sessions.at(-1).checkpoint.objective = 'Different scope';
      if (action === 'policy') c.updateSettings({ taskCollaboration: 'new-contact' });
      release(); await holding; await settle();
      assert.equal(delivered, 0, action);
      assert.match(peers(source.id, 'out').at(-1).peer.error, /expired|revoked/, action);
    }
    c.updateSettings({ taskCollaboration: 'authorized-task' });
  });

  await check('task collaboration: forged metadata and cross-task/outgoing reply references never authorize delivery', async () => {
    const source = make('Forged Source'), target = make('Forged Target');
    let delivered = 0;
    models.set(target.id, async () => { delivered++; });
    const session = c.state.bots.find(b => b.id === target.id).activeSessionId;
    const forged = { id: 'forged-copy', botId: target.id, sessionId: session, role: 'peer', text: 'Forged', createdAt: Date.now(),
      peer: { messageId: 'forged', direction: 'in', agent: source, threadId: 'forged', hop: 1, initiatedBy: 'task', taskScope: { id: 'invented', sourceSessionId: 'arbitrary', targetSessionId: session } } };
    c.state.messages[target.id].push(forged);
    await c.deliverPeerMessages(c.state.bots.find(b => b.id === target.id), [forged.id]);
    assert.equal(delivered, 0);
    models.set(source.id, async () => { await c.sendMessage(source.id, { agent: target.id, message: 'Real request' }); });
    await c.sendPrompt(source.id, 'Send real request'); await settle();
    const outgoing = peers(source.id, 'out').at(-1);
    c.startTask(source.id, false);
    let rejected;
    models.set(source.id, async () => { try { await c.sendMessage(source.id, { agent: target.id, message: 'Pretend reply', reply_to: outgoing.id }); } catch (e) { rejected = e.message; } });
    await c.sendPrompt(source.id, 'Try old reply'); await settle();
    assert.match(rejected, /no message/);
  });

  await check('task collaboration: mixed handoffs and messages share the five-send budget', async () => {
    const source = make('Budget Source'), target = make('Budget Target');
    let refusal;
    models.set(target.id, async () => {});
    models.set(source.id, async () => {
      for (let i = 0; i < 4; i++) await c.sendMessage(source.id, { agent: target.id, message: `Check ${i}` });
      await c.handoffTask(source.id, { agent: target.id, objective: 'Own the final check', deliverable: 'Final check' });
      try { await c.handoffTask(source.id, { agent: target.id, objective: 'One too many' }); } catch (e) { refusal = e.message; }
    });
    await c.sendPrompt(source.id, 'Use a bounded number of sends'); await settle();
    assert.match(refusal, /budget/);
    assert.equal(peers(source.id, 'out').length, 5);
  });

  await check('task collaboration: handoff folder delta still needs explicit approval; decline transfers no ownership', async () => {
    const source = make('Folder Source'), target = make('Folder Target');
    const collaborationDir = path.join(dir, 'collaboration-project'); fs.mkdirSync(collaborationDir, { recursive: true });
    c.updateBot(source.id, { cwd: collaborationDir, permissions: 'auto' }); c.updateBot(target.id, { permissions: 'auto' });
    let refusal;
    models.set(source.id, async () => { try { await c.handoffTask(source.id, { agent: target.id, objective: 'Change project' }); } catch (e) { refusal = e.message; } });
    approvals = []; approve = false;
    const before = c.state.bots.find(b => b.id === target.id).sessions.length;
    await c.sendPrompt(source.id, 'Ask before widening recipient folders'); await settle(); approve = true;
    assert.equal(approvals.length, 1); assert.match(approvals[0].approval.title, /Share task folders/);
    assert.match(refusal, /declined/);
    assert.equal(c.state.bots.find(b => b.id === target.id).sessions.length, before);
  });

  await check('task collaboration: defaults on and migration preserves explicit restrictions', async () => {
    for (const saved of [{}, { primaryDelegation: true }]) assert.equal(collaborationPolicy(saved), 'authorized-task');
    for (const saved of [{ primaryDelegation: false }, { taskCollaboration: 'new-contact' }, { taskCollaboration: 'invalid' }]) assert.equal(collaborationPolicy(saved), 'new-contact');
    assert.equal(collaborationPolicy({ taskCollaboration: 'authorized-task', primaryDelegation: false }), 'authorized-task');
    assert.equal(defaultState().settings.taskCollaboration, 'authorized-task');
    c.updateSettings({ taskCollaboration: 'authorized-task', primaryDelegation: false });
    const source = make('Restricted Primary'), target = make('Restricted Target'); c.setPrimaryAgent(source.id);
    models.set(source.id, async () => { await c.sendMessage(source.id, { agent: target.id, message: 'Delegate with explicit approval' }); });
    approvals = []; await c.sendPrompt(source.id, 'Respect my primary-agent restriction'); await settle();
    assert.equal(approvals.length, 1); assert.equal(peers(source.id, 'out').at(-1).peer.initiatedBy, 'agent');
    c.updateSettings({ primaryDelegation: true });
  });

  await check('task collaboration: authority registry rejects forged grants, project changes and restart replay', () => {
    const makeTask = (id, projectId) => ({ id, projectId, configuration: '', checkpoint: { objective: 'Authorized task' }, carryover: '' });
    const aTask = makeTask('a-task', 'project-a'), bTask = makeTask('b-task', 'project-a');
    const a = { id: 'a', permissions: 'read-only', activeSessionId: aTask.id, sessions: [aTask] };
    const b = { id: 'b', permissions: 'auto', activeSessionId: bTask.id, sessions: [bTask] };
    const registry = new CollaborationAuthority(() => [a, b]);
    const root = registry.root(a, aTask, ['/project']);
    assert.equal(registry.valid({ ...root }), false, 'copying an id or object cannot mint authority');
    const child = registry.delegate(root, b, bTask);
    assert.equal(child.permissions, 'read-only'); registry.stamp('delivery', root, child);
    assert.ok(registry.delivery('delivery', b.id, bTask.id));
    assert.equal(new CollaborationAuthority(() => [a, b]).delivery('delivery', b.id, bTask.id), undefined, 'no serialized grant is trusted after restart');
    bTask.projectId = 'project-b'; assert.equal(registry.delivery('delivery', b.id, bTask.id), undefined);
    bTask.projectId = 'project-a'; aTask.projectId = 'project-b'; assert.equal(registry.valid(child), false);
    assert.throws(() => registry.delegate(root, b, bTask), /changed|revoked/);
  });

  await check('task collaboration: queued handoff is canceled after the originating task changes', async () => {
    const source = make('Queued Handoff Source'), target = make('Queued Handoff Target');
    let release; const gate = new Promise(r => { release = r; }); let handoffRuns = 0;
    models.set(target.id, async ctx => { if (ctx.prompt === 'Hold') await gate; else handoffRuns++; });
    const busy = c.sendPrompt(target.id, 'Hold'); await until(() => !idle(target.id));
    models.set(source.id, async () => { await c.handoffTask(source.id, { agent: target.id, objective: 'Queued scoped handoff' }); });
    await c.sendPrompt(source.id, 'Hand over this task'); c.startTask(source.id, false);
    release(); await busy; await settle();
    assert.equal(handoffRuns, 0); assert.match(peers(source.id, 'out').at(-1).peer.error, /revoked|expired/);
  });

  await check('task collaboration: same-task queued messages batch without combining unrelated context', async () => {
    const source = make('Batch Source'), target = make('Batch Target');
    let release; const gate = new Promise(r => { release = r; }); const turns = [];
    models.set(target.id, async ctx => { if (ctx.prompt === 'Hold') await gate; else turns.push(ctx.prompt); });
    const busy = c.sendPrompt(target.id, 'Hold'); await until(() => !idle(target.id));
    models.set(source.id, async () => { for (let i = 0; i < 3; i++) await c.sendMessage(source.id, { agent: target.id, message: `Same task part ${i}` }); });
    await c.sendPrompt(source.id, 'Collaborate on these related parts'); release(); await busy; await settle();
    assert.equal(turns.length, 1); assert.match(turns[0], /part 0[\s\S]*part 1[\s\S]*part 2/);
    assert.equal(new Set(peers(source.id, 'out').map(m => m.peer.taskScope.targetSessionId)).size, 1);
  });

  await check('task collaboration: authorized mode retains the six-hop bound', async () => {
    const a = make('Loop A'), b = make('Loop B');
    const failures = [];
    for (const [from, to] of [[a, b], [b, a]]) models.set(from.id, async () => {
      try { await c.sendMessage(from.id, { agent: to.id, message: 'Routine scoped reply' }); } catch (e) { failures.push(e.message); }
    });
    approvals = []; await c.sendPrompt(a.id, 'Bound this collaboration'); await settle();
    assert.equal(peers(a.id, 'out').length + peers(b.id, 'out').length, 6);
    assert.equal(approvals.length, 0); assert.match(failures[0], /exchanged 6/);
  });


  await check('review P1: automatic routines neither mint nor borrow an existing user collaboration grant', async () => {
    const source = make('Routine Authority Source'), target = make('Routine Authority Target');
    models.set(source.id, async () => {});
    await c.sendPrompt(source.id, 'An explicitly authorized user task');
    const bot = c.state.bots.find(b => b.id === source.id), task = bot.sessions.find(s => s.id === bot.activeSessionId);
    const original = c.collaboration.get(bot, task); assert.ok(original);
    const routine = c.routines.save(source.id, { name: 'Automatic scope check', prompt: 'Do this scheduled work', enabled: false, trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'America/New_York' } });
    let refusal, targetRuns = 0;
    models.set(target.id, async () => { targetRuns++; });
    models.set(source.id, async () => {
      assert.equal(c.runs.get(source.id).collaboration, undefined, 'scheduled execution has no user task grant');
      try { await c.sendMessage(source.id, { agent: target.id, message: 'Borrow the last user task scope' }); } catch (e) { refusal = e.message; }
    });
    await c.routines.run(routine.id);
    assert.match(refusal, /authority is missing/); assert.equal(targetRuns, 0);
    assert.equal(c.collaboration.get(bot, task), original, 'routine did not replace or renew the grant');
    c.collaboration.clear(); await c.routines.run(routine.id);
    assert.equal(c.collaboration.get(bot, task), undefined, 'automatic execution cannot create authority after registry loss');
    c.routines.remove(routine.id);
  });

  await check('review P1: agent-dispatched tickets inherit a transient proof and Standard execution ceiling', async () => {
    const source = make('Dispatch Supervisor'), target = make('Dispatch Auto Worker');
    c.setPrimaryAgent(source.id); c.updateBot(target.id, { permissions: 'auto' });
    let received, inherited, ticketId;
    models.set(source.id, async () => {
      c.manageTicket(source.id, { action: 'add', title: 'Scoped delegated assignment', status: 'todo', assignee: target.id, dispatch: true });
      ticketId = c.state.tickets.find(t => t.title === 'Scoped delegated assignment').id;
    });
    models.set(target.id, async ctx => {
      received = ctx;
      inherited = c.runs.get(target.id).collaboration;
      c.reportWork(target.id, { state: 'waiting', reason: 'User review of this fixture is required' });
    });
    await c.sendPrompt(source.id, 'Delegate the scoped assignment'); await settle();
    assert.ok(received); assert.equal(received.bot.permissions, 'standard');
    assert.equal(inherited.parent.botId, source.id);
    assert.ok(msgs(target.id).some(m => m.role === 'event' && m.text.startsWith('Dispatch Supervisor assigned you')));
    assert.equal(c.delegatedQueues.size, 0, 'consumed transient queue proof is released');
    c.removeTicket(ticketId);
  });
  await check('review P2: internal peer and handoff task switches abort running descendants before the next adapter starts', async () => {
    for (const route of ['peer', 'handoff']) {
      const root = make(`Switch Root ${route}`), ancestor = make(`Switch Ancestor ${route}`), child = make(`Switch Child ${route}`), other = make(`Switch Other ${route}`);
      let childSignal, aborted = false, nextStarted = false, afterAbortEffects = 0;
      models.set(child.id, async ctx => {
        childSignal = ctx.signal;
        await new Promise(resolve => ctx.signal.addEventListener('abort', () => { aborted = true; resolve(); }, { once: true }));
        if (!ctx.signal.aborted) afterAbortEffects++;
      });
      models.set(ancestor.id, async ctx => {
        if (/original scope/.test(ctx.prompt)) await c.sendMessage(ancestor.id, { agent: child.id, message: 'Keep working on the original descendant task' });
        else { assert.equal(aborted, true, 'descendant signal fires before new ancestor execution'); nextStarted = true; }
      });
      models.set(root.id, async () => { await c.sendMessage(root.id, { agent: ancestor.id, message: 'Check the original scope with your teammate' }); });
      await c.sendPrompt(root.id, 'Start original authorized scope'); await until(() => childSignal && idle(ancestor.id));
      models.set(other.id, async () => {
        if (route === 'peer') await c.sendMessage(other.id, { agent: ancestor.id, message: 'A different authorized scope' });
        else await c.handoffTask(other.id, { agent: ancestor.id, objective: 'A different authorized handoff' });
      });
      await c.sendPrompt(other.id, 'Start another task'); await settle();
      assert.equal(childSignal.aborted, true); assert.equal(nextStarted, true); assert.equal(afterAbortEffects, 0);
      assert.equal(c.collaboration.get(c.state.bots.find(b => b.id === other.id), c.state.bots.find(b => b.id === other.id).sessions.at(-1)).revoked, false, 'new originating proof survives');
    }
  });

  await check('review P3: making a linked ticket board private immediately revokes active and queued scope, without reviving on reshare', async () => {
    const project = await c.projects.save({ name: 'Privacy Revocation', path: dir, instructions: '', instructionFilePolicy: 'ask', modules: [{ kind: 'tickets' }] });
    const owner = make('Privacy Owner'), child = make('Privacy Child'), queued = make('Privacy Queued');
    let ownerSignal, childSignal, queuedRuns = 0, release;
    const gate = new Promise(r => { release = r; });
    models.set(queued.id, async ctx => { if (ctx.prompt === 'Hold unrelated task') await gate; else queuedRuns++; });
    const holding = c.sendPrompt(queued.id, 'Hold unrelated task'); await until(() => !idle(queued.id));
    models.set(child.id, async ctx => { childSignal = ctx.signal; await new Promise(r => ctx.signal.addEventListener('abort', r, { once: true })); });
    models.set(owner.id, async ctx => {
      ownerSignal = ctx.signal;
      await c.sendMessage(owner.id, { agent: child.id, message: 'Review the linked board task' });
      await c.sendMessage(owner.id, { agent: queued.id, message: 'Queued linked board task context' });
      await new Promise(r => ctx.signal.addEventListener('abort', r, { once: true }));
    });
    const ticket = c.addTicket({ title: 'Private board revocation check', projectId: project.id, assigneeId: owner.id });
    await until(() => !!ownerSignal && !!childSignal);
    const ownerBot = c.state.bots.find(b => b.id === owner.id), task = ownerBot.sessions.find(t => t.id === ownerBot.activeSessionId);
    const original = c.collaboration.get(ownerBot, task); assert.ok(original);
    await c.projects.save({ name: project.name, path: dir, instructions: '', instructionFilePolicy: 'ask', modules: [{ kind: 'tickets', private: true }] }, project.id);
    assert.equal(ownerSignal.aborted, true); assert.equal(childSignal.aborted, true, 'privacy callback aborts descendants synchronously');
    assert.equal(c.collaboration.valid(original), false);
    release(); await holding; await settle();
    assert.equal(queuedRuns, 0);
    assert.match(peers(owner.id, 'out').find(m => m.peer.agent.id === queued.id).peer.error, /revoked|expired/);
    await c.projects.save({ name: project.name, path: dir, instructions: '', instructionFilePolicy: 'ask', modules: [{ kind: 'tickets' }] }, project.id);
    assert.equal(c.collaboration.valid(original), false, 'resharing cannot revive a revoked grant');
    c.removeTicket(ticket.id); c.projects.remove(project.id);
  });


  await check('review P3: original board provenance survives ownership transfer and revokes the former owner scope', async () => {
    const project = await c.projects.save({ name: 'Transferred Privacy', path: dir, instructions: '', instructionFilePolicy: 'ask', modules: [{ kind: 'tickets' }] });
    const source = make('Transferred Original Owner'), target = make('Transferred New Owner');
    let signal;
    models.set(target.id, async ctx => { signal = ctx.signal; await new Promise(r => ctx.signal.addEventListener('abort', r, { once: true })); });
    models.set(source.id, async () => {
      const task = c.state.bots.find(b => b.id === source.id).sessions.at(-1);
      await c.handoffTask(source.id, { agent: target.id, objective: 'Transfer the linked-board task', ticket: task.contract.ticketId });
    });
    const ticket = c.addTicket({ title: 'Preserve original board provenance', projectId: project.id, assigneeId: source.id });
    await until(() => signal && idle(source.id));
    const bot = c.state.bots.find(b => b.id === source.id), task = bot.sessions.find(t => t.id === bot.activeSessionId);
    assert.equal(task.contract, undefined, 'former owner no longer claims the transferred ticket');
    const grant = c.collaboration.get(bot, task); assert.ok(grant); assert.equal(grant.tickets[0].id, ticket.id);
    await c.projects.save({ name: project.name, path: dir, instructions: '', instructionFilePolicy: 'ask', modules: [{ kind: 'tickets', private: true }] }, project.id);
    assert.equal(signal.aborted, true); assert.equal(c.collaboration.valid(grant), false);
    await settle(); c.removeTicket(ticket.id); c.projects.remove(project.id);
  });
  await check('supervision dispatch: acceptance, cancellation, revision, evidence, wait, session and authority changes skip without a turn', async () => {
    for (const change of ['accept', 'cancel', 'revision', 'evidence', 'wait', 'owner-session', 'coordinator-session', 'authority', 'superseded']) {
      const boss = make(`Dispatch ${change} boss`), worker = make(`Dispatch ${change} worker`);
      const supervisor = c.state.bots.find(b => b.id === boss.id);
      supervisor.queuePaused = { at: Date.now(), reason: 'Hold actual reminder queue' };
      let calls = 0;
      supervisionModels.add(boss.id); models.set(boss.id, async () => { calls++; });
      models.set(worker.id, async () => c.reportWork(worker.id, { state: 'review', result: 'Delivered', evidence: 'Passed', gaps: 'none' }));
      const handed = await supervisedHandoff(boss, worker, { objective: `Validate ${change}` }); await settle();
      const owner = c.state.bots.find(b => b.id === worker.id), task = owner.sessions.find(s => s.id === handed.sessionId), p = task.contract.progress;
      assert.equal(supervisor.queue.length, 1); assert.equal(p.followups, 0);
      const item = supervisor.queue[0], revision = p.revision;
      assert.equal(item.supervision.ownerSessionId, task.id);
      for (const action of ['hold', 'send-now', 'rebind']) assert.throws(() => c.queueCommand(boss.id, { action, id: item.id, token: 'fixture' }), /Internal follow-ups/);
      assert.ok(supervisor.queue[0].supervision, 'queue commands cannot strip provenance');
      if (change === 'accept') c.reviewWork('user', worker.id, task.id, true);
      if (change === 'cancel') c.tickets.update(task.contract.ticketId, { status: 'canceled' }, 'user');
      if (change === 'revision') p.revision++;
      if (change === 'evidence') p.evidence = 'Changed evidence without state transition';
      if (change === 'wait') {
        models.set(boss.id, async () => c.acknowledgeReview(boss.id, worker.id, task.id, revision, true, 'Wait for user'));
        await c.sendPrompt(boss.id, 'Wait for me'); models.set(boss.id, async () => { calls++; });
      }
      if (change === 'owner-session') c.startTask(worker.id, false);
      if (change === 'coordinator-session') c.startTask(boss.id, false);
      if (change === 'authority') c.collaboration.revoke(boss.id);
      if (change === 'superseded') task.contract.progress = { ...p, id: p.id + '-replacement' };
      const rows = msgs(boss.id).length, notifications = c.state.notifications.length;
      delete supervisor.queuePaused; await c.dispatch(boss.id); await settle();
      assert.equal(calls, 0, change); assert.equal(supervisor.queue.length, 0, change);
      assert.equal(msgs(boss.id).length, rows, `${change}: no visible or diagnostic model turn`);
      assert.equal(c.state.notifications.length, notifications, `${change}: no stale notification`);
      assert.equal(p.followups, 0, `${change}: no attempt spent`);
    }
  });

  await check('supervision dispatch: a busy coordinator accepts review before queued reminder arbitration', async () => {
    const boss = make('Busy acceptance boss'), worker = make('Busy acceptance worker');
    let release, entered = false, calls = 0;
    const gate = new Promise(resolve => { release = resolve; });
    supervisionModels.add(boss.id);
    models.set(boss.id, async () => { calls++; entered = true; await gate; });
    const busy = c.sendPrompt(boss.id, 'Inspect while the worker finishes'); await until(() => entered);
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'review', result: 'Busy result', evidence: 'Busy evidence', gaps: 'none' }));
    const handed = await supervisedHandoff(boss, worker, { objective: 'Busy acceptance' });
    const supervisor = c.state.bots.find(b => b.id === boss.id);
    await until(() => supervisor.queue?.some(q => q.supervision) && idle(worker.id));
    c.reviewWork('user', worker.id, handed.sessionId, true);
    const before = msgs(boss.id).length;
    release(); await busy; await settle();
    assert.equal(calls, 1, 'only the existing user turn ran');
    assert.equal(supervisor.queue.length, 0); assert.equal(msgs(boss.id).length, before);
    assert.equal(c.listWork(boss.id).find(w => w.sessionId === handed.sessionId).state, 'complete');
  });

  await check('supervision dispatch: acceptance or revocation during async preparation wins the delivery race', async () => {
    for (const action of ['accept', 'revoke']) {
      const boss = make(`Race ${action} boss`), worker = make(`Race ${action} worker`);
      const supervisor = c.state.bots.find(b => b.id === boss.id);
      supervisor.queuePaused = { at: Date.now(), reason: 'Hold reminder' };
      let calls = 0; supervisionModels.add(boss.id); models.set(boss.id, async () => { calls++; });
      models.set(worker.id, async () => c.reportWork(worker.id, { state: 'review', result: 'Race result', evidence: 'Race checks', gaps: 'none' }));
      const handed = await supervisedHandoff(boss, worker, { objective: 'Race boundary' }); await settle();
      const task = supervisor.sessions.find(s => s.id === supervisor.activeSessionId);
      const original = c.prepareTaskWorktree;
      let release, entered = false;
      const gate = new Promise(resolve => { release = resolve; });
      c.prepareTaskWorktree = async () => { entered = true; await gate; };
      task.workspaceMode = 'worktree';
      try {
        delete supervisor.queuePaused;
        const dispatch = c.dispatch(boss.id); await until(() => entered);
        if (action === 'accept') c.reviewWork('user', worker.id, handed.sessionId, true);
        else c.collaboration.revoke(boss.id);
        release(); await dispatch; await settle();
        assert.equal(calls, 0); assert.equal(supervisor.queue.length, 0);
        assert.equal(msgs(boss.id).some(m => m.internal), false);
      } finally { release(); c.prepareTaskWorktree = original; delete task.workspaceMode; }
    }
  });

  await check('review integrity: user queries, peer messages and approval activity preserve submission; reopening is explicit', async () => {
    const boss = make('Integrity boss'), worker = make('Integrity worker');
    const supervisor = c.state.bots.find(b => b.id === boss.id);
    supervisor.queuePaused = { at: Date.now(), reason: 'Hold reminders' };
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'review', result: 'Original result', evidence: 'Original evidence', gaps: 'none' }));
    const handed = await supervisedHandoff(boss, worker, { objective: 'Preserve submission' }); await settle();
    const task = c.state.bots.find(b => b.id === worker.id).sessions.find(s => s.id === handed.sessionId), p = task.contract.progress;
    const revision = p.revision;
    models.set(boss.id, async () => c.acknowledgeReview(boss.id, worker.id, task.id, revision, true, 'User testing'));
    await c.sendPrompt(boss.id, 'Wait while I test');
    models.set(worker.id, async ctx => {
      assert.equal(p.state, 'review'); assert.equal(p.revision, revision);
      assert.throws(() => c.reportWork(worker.id, { state: 'running' }), /Submitted review is preserved/);
      assert.equal(await ctx.requestApproval({ title: 'Inspect submitted result', detail: 'Fixture read' }), true);
      assert.throws(() => c.reviewWork('user', worker.id, task.id, true), /finish their turn/);
    });
    await c.sendPrompt(worker.id, 'What is the status?');
    assert.equal(p.state, 'review'); assert.equal(p.revision, revision); assert.equal(p.reviewWait.revision, revision);
    models.set(worker.id, async () => {
      assert.throws(() => c.reportWork(worker.id, { state: 'running', reopenReview: true, reason: 'Peer asks' }), /Submitted review is preserved/);
    });
    models.set(boss.id, async () => c.sendMessage(boss.id, { agent: worker.id, message: 'Status query only' }));
    await c.sendPrompt(boss.id, 'Ask the worker for status'); await settle();
    assert.equal(p.state, 'review'); assert.equal(p.revision, revision); assert.equal(p.reviewWait.revision, revision);
    models.set(worker.id, async () => {
      c.reportWork(worker.id, { state: 'running', reopenReview: true, reason: 'User requested an implementation change' });
      assert.equal(p.state, 'running');
      assert.equal(p.evidence, 'Original evidence');
      c.reportWork(worker.id, { state: 'review', result: 'Updated result', evidence: 'Updated checks', gaps: 'none' });
    });
    await c.sendPrompt(worker.id, 'Implement my requested change');
    assert.ok(p.revision > revision); assert.equal(p.reviewWait, undefined);
    c.reviewWork('user', worker.id, task.id, false, 'Change requested through review');
    assert.equal(p.state, 'blocked'); assert.equal(p.result, 'Updated result');
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'review', result: 'Final result', evidence: 'Final checks', gaps: 'none' }));
    await c.sendPrompt(worker.id, 'Apply the review feedback');
    c.reviewWork('user', worker.id, task.id, true);
    assert.equal(p.state, 'complete'); assert.equal(p.evidence, 'Final checks');
  });

  await check('supervision: typed prompts stay internal and acknowledged review waits are revision-specific', async () => {
    const boss = make('Quiet Boss'), worker = make('Quiet Worker'), other = make('Other Quiet Worker');
    const supervisor = c.state.bots.find(b => b.id === boss.id);
    supervisor.queuePaused = { at: Date.now(), reason: 'Fixture pause' };
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'review', result: 'Implemented', evidence: 'Checks pass', gaps: 'none' }));
    models.set(other.id, async () => c.reportWork(other.id, { state: 'review', result: 'Other result', evidence: 'Other checks', gaps: 'none' }));
    const handed = await supervisedHandoff(boss, worker, { objective: 'Quiet review' });
    await settle();
    const task = c.state.bots.find(b => b.id === worker.id).sessions.find(s => s.id === handed.sessionId);
    const p = task.contract.progress;
    const revision = p.revision;
    assert.ok(supervisor.queue.some(q => q.supervision?.assignmentId === p.id));
    const preWaitReminder = structuredClone(supervisor.queue.find(q => q.supervision?.assignmentId === p.id));
    models.set(boss.id, async () => {
      const result = await (await bridge(boss.id)).callTool({ name: 'acknowledge_review', arguments: {
        ownerId: worker.id, sessionId: task.id, revision, waiting: true, reason: 'Waiting for Joshua to verify the UI'
      } });
      assert.ok(!result.isError);
      assert.throws(() => c.acknowledgeReview(boss.id, worker.id, task.id, revision - 1, true, 'Stale'), /revision changed/);
    });
    await c.sendPrompt(boss.id, 'Acknowledge this review and wait for me');
    assert.equal(p.reviewWait.revision, revision);
    supervisor.queue.push(preWaitReminder); // Isolated legacy/crash snapshot: queued before acknowledgement persisted.
    saveState(c.state, true);
    const restartedWait = new Coordinator(); restartedWait.state.skillSources = [];
    try {
      const resumedBoss = restartedWait.state.bots.find(b => b.id === boss.id);
      const resumedProgress = restartedWait.state.bots.find(b => b.id === worker.id).sessions.find(s => s.id === task.id).contract.progress;
      assert.equal(resumedProgress.reviewWait.revision, revision);
      restartedWait.reconcileWork(true);
      delete resumedBoss.queuePaused;
      await restartedWait.dispatch(boss.id);
      assert.equal(resumedBoss.queue.length, 0, 'restart drops reminder queued before the durable wait');
      assert.equal(resumedProgress.reviewWait.revision, revision);
      assert.equal(resumedProgress.escalated, undefined, 'a persisted user wait does not escalate on restart');
    } finally { restartedWait.closeMemory(); }
    const saved = JSON.parse(JSON.stringify(p));
    task.contract.progress = saved;
    c.reconcileWork(true);
    delete supervisor.queuePaused;
    await c.dispatch(boss.id); await settle();
    assert.equal(supervisor.queue.length, 0, 'queued pre-wait reminder is dropped after persisted wait');
    c.reconcileWork(false, Date.now() + 1_000_000);
    assert.equal(supervisor.queue.length, 0);
    models.set(boss.id, async ctx => assert.match(ctx.bot.instructions, /Reviews explicitly waiting on the user/));
    await c.sendPrompt(boss.id, 'An unrelated question');
    assert.equal(saved.reviewWait.revision, revision, 'unrelated replies leave wait intact');
    supervisor.queuePaused = { at: Date.now(), reason: 'Fixture pause' };
    await supervisedHandoff(boss, other, { objective: 'Independent quiet review' }); await settle();
    assert.ok(supervisor.queue.some(q => q.supervision?.assignmentId !== saved.id), 'unrelated assignments continue');
    supervisor.queue = [];
    models.set(boss.id, async () => c.acknowledgeReview(boss.id, worker.id, task.id, revision, false, 'Joshua verified the UI'));
    await c.sendPrompt(boss.id, 'I verified that UI; continue its review');
    assert.equal(saved.reviewWait, undefined);
    c.reconcileWork(false, Date.now() + 1_000_000);
    let reminder;
    supervisionModels.add(boss.id);
    models.set(boss.id, async ctx => { reminder = ctx; });
    const bossTask = supervisor.sessions.find(s => s.id === supervisor.activeSessionId);
    const checkpointBeforeReminder = structuredClone(bossTask.checkpoint), titleBeforeReminder = bossTask.title;
    delete supervisor.queuePaused;
    await c.dispatch(boss.id); await settle();
    assert.deepEqual(bossTask.checkpoint, checkpointBeforeReminder); assert.equal(bossTask.title, titleBeforeReminder);
    assert.ok(reminder.prompt.includes('Relay supervision:'), 'intended model receives current prompt');
    const internal = msgs(boss.id).filter(m => m.internal);
    assert.ok(internal.length > 0);
    assert.ok(internal.every(m => m.role === 'event' && m.internal.kind === 'supervision'));
    const typed = internal.find(m => m.internal.assignmentId === saved.id);
    assert.ok(typed);
    assert.equal(internal.filter(m => m.internal.assignmentId === saved.id).length, 1, 'current prompt committed once');
    await c.dispatch(boss.id);
    assert.equal(msgs(boss.id).filter(m => m.internal?.assignmentId === saved.id).length, 1, 'dispatch cannot replay consumed intent');
    models.set(boss.id, async ctx => {
      assert.equal(ctx.history.some(m => m.internal), false);
      assert.ok(!ctx.recoveryContext.includes(typed.text));
    });
    await c.sendPrompt(boss.id, 'Check context after supervision');
    supervisor.queuePaused = { at: Date.now(), reason: 'Fixture pause' };
    models.set(boss.id, async () => c.acknowledgeReview(boss.id, worker.id, task.id, revision, true, 'Wait for another check'));
    await c.sendPrompt(boss.id, 'Wait again');
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'review', result: 'Updated implementation', evidence: 'New evidence', gaps: 'none' }));
    await c.sendPrompt(worker.id, 'Add the new evidence');
    assert.ok(saved.revision > revision);
    assert.equal(saved.reviewWait, undefined, 'new evidence invalidates old wait');
    console.log('ok - real MCP acknowledgement, durable wait, queued race, independent work, relevant resume, typed delivery and history exclusion');
  });

  await check('review P1: full coordinator restart and durable supervision/delegation queues cannot mint authority or execute until user renewal', async () => {
    await settle(); c.closeMemory();
    const previousProfile = globalThis.__rolesProfile;
    const recoveryProfile = fs.mkdtempSync(path.join(dir, 'restart-profile-'));
    globalThis.__rolesProfile = recoveryProfile;
    let before, restarted;
    try {
      before = new Coordinator(); before.state.skillSources = []; before.updateSettings({ taskCollaboration: 'authorized-task' });
      const boss = before.createBot({ name: 'Restart Supervisor', runtime: 'codex' });
      const worker = before.createBot({ name: 'Restart Worker', runtime: 'codex' });
      const delegated = before.createBot({ name: 'Restart Delegated', runtime: 'codex' });
      const collaborator = before.createBot({ name: 'Restart Collaborator', runtime: 'codex' });
      before.setPrimaryAgent(boss.id); before.updateBot(boss.id, { permissions: 'auto' });
      const supervisor = before.state.bots.find(b => b.id === boss.id), pendingWorker = before.state.bots.find(b => b.id === delegated.id);
      supervisor.queuePaused = { at: Date.now(), reason: 'Hold follow-ups until restart' };
      pendingWorker.queuePaused = { at: Date.now(), reason: 'Hold delegated work until restart' };
      models.set(worker.id, async () => {});
      models.set(boss.id, async () => {
        await before.handoffTask(boss.id, { agent: worker.id, objective: 'Persist unfinished work for restart' });
        before.manageTicket(boss.id, { action: 'add', title: 'Persist a delegated queue item', status: 'todo', assignee: delegated.id, dispatch: true });
      });
      await before.sendPrompt(boss.id, 'Authorize work before process restart');
      await until(() => supervisor.queue?.some(q => q.supervision) && !before.runs.has(worker.id));
      assert.equal(pendingWorker.queue[0].initiation, 'delegation');
      saveState(before.state, true); before.closeMemory();
      restarted = new Coordinator(); restarted.state.skillSources = [];
      let supervisorRuns = 0, workerRuns = 0, delegatedRuns = 0, collaboratorRuns = 0, nativeActions = 0;
      supervisionModels.add(boss.id);
      models.set(boss.id, async () => {
        supervisorRuns++;
        await restarted.sendMessage(boss.id, { agent: collaborator.id, message: 'Only a renewed user task may delegate this' });
        await restarted.environmentExec(boss.id, 'echo renewed');
      });
      models.set(worker.id, async () => { workerRuns++; });
      models.set(delegated.id, async () => { delegatedRuns++; });
      models.set(collaborator.id, async () => { collaboratorRuns++; });
      restarted.setEnvironments({ exec: async () => { nativeActions++; return {}; } });
      restarted.setMcp({ urlFor: () => 'http://127.0.0.1/offline-review-fixture' });
      const resumedBoss = restarted.state.bots.find(b => b.id === boss.id), resumedDelegated = restarted.state.bots.find(b => b.id === delegated.id);
      delete resumedBoss.queuePaused; delete resumedDelegated.queuePaused;
      await restarted.dispatch(boss.id); await restarted.dispatch(delegated.id);
      await new Promise(r => setTimeout(r, 30));
      assert.deepEqual([supervisorRuns, workerRuns, delegatedRuns, collaboratorRuns, nativeActions], [0, 0, 0, 0, 0]);
      assert.equal(restarted.collaboration.get(resumedBoss, resumedBoss.sessions.find(s => s.id === resumedBoss.activeSessionId)), undefined);
      assert.equal(resumedBoss.queue.length, 0, 'expired supervision is dropped, not replayed');
      assert.match(resumedDelegated.queue[0].error, /authority expired/);
      assert.equal(restarted.state.messages[boss.id].some(m => /Automatic supervision stopped/.test(m.text)), false, 'stale dispatch adds no chatter');
      assert.equal(restarted.state.notifications.some(n => n.title === 'Task authority needs renewal'), false);
      await restarted.sendPrompt(boss.id, 'Renew this task and continue the review');
      await until(() => collaboratorRuns === 1 && !restarted.runs.size);
      assert.deepEqual([supervisorRuns, workerRuns, delegatedRuns, collaboratorRuns, nativeActions], [1, 0, 0, 1, 1]);
      assert.ok(restarted.collaboration.get(resumedBoss, resumedBoss.sessions.find(s => s.id === resumedBoss.activeSessionId)));
      restarted.queueCommand(delegated.id, { action: 'send-now', id: resumedDelegated.queue[0].id });
      await until(() => delegatedRuns === 1 && !restarted.runs.size);
      assert.equal(resumedDelegated.queue.length, 0, 'specific user Send now explicitly renews the reviewed queue entry');
    } finally {
      before?.closeMemory(); restarted?.closeMemory();
      if (restarted) saveState(restarted.state, true);
      globalThis.__rolesProfile = previousProfile;
    }
  });
} finally {
  for (const client of clients.values()) await client.close().catch(() => {});
  await mcp.close();
  c.closeMemory(); // Windows can't delete the profile while memory.db is open
}
console.log(`\n${results.length} checks passed`);
fs.rmSync(dir, { recursive: true, force: true });
