// Agent harness regressions: plan goals, automatic resumes, explicit holds, review and closing of assignments,
// restart recovery and tool pre-approval. Offline: scripted models against the real Coordinator and Relay MCP server.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'harness-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `
const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export {RELAY_TOOLS, RELAY_TOOLS_ASK} from './src/main/adapters/types'; export {SETUP_TOOL_NAMES} from './src/main/setup'; export {saveState} from './src/main/store'; export {heldForUser, workStatus, workClosed} from './src/shared/workLifecycle';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, RelayMcp, RELAY_TOOLS, RELAY_TOOLS_ASK, SETUP_TOOL_NAMES, saveState, heldForUser, workStatus, workClosed } = require(path.join(dir, 'test.cjs'));
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const DAY = 24 * 3600 * 1000;
globalThis.__coordinationHoldMs = DAY;
let c = new Coordinator(); c.state.skillSources = []; c.state.settings.userName = 'Josh';
c.updateSettings({ taskCollaboration: 'authorized-task' });
let mcp = new RelayMcp(c.skills, c.connections, c.ui, c, undefined, c.setupTools); await mcp.start(); c.setMcp(mcp);
const make = name => c.createBot({ name, runtime: 'codex' });
const A = make('Ada'), B = make('Bea');
c.setPrimaryAgent(A.id);
const models = new Map();
globalThis.__modelRun = async ctx => { const fn = models.get(ctx.bot.id); if (fn) await fn(ctx); };
const approve = e => { if (e.type === 'message' && e.message.approval?.status === 'pending') queueMicrotask(() => c.respondApproval(e.message.botId, e.message.approval.requestId, true)); };
c.onEvent(approve);
const bot = id => c.state.bots.find(b => b.id === id);
const idle = id => !['working', 'waiting'].includes(bot(id).status);
const settle = async () => { for (let calm = 0; calm < 3;) { await sleep(30); calm = c.state.bots.every(b => idle(b.id)) ? calm + 1 : 0; } };
const until = async (cond, what = 'condition') => { for (let i = 0; i < 300 && !cond(); i++) await sleep(20); assert.ok(cond(), what); };
const msgs = id => c.state.messages[id] ?? [];
const planOf = id => bot(id).sessions.find(s => s.plan)?.plan;
const send = (from, agent, message) => c.sendMessage(from, { agent, message });
const coord = p => p.startsWith('Relay coordination:');
const events = (id, pattern) => msgs(id).filter(m => m.role === 'event' && pattern.test(m.text));
const clearPlans = () => { for (const s of bot(A.id).sessions) delete s.plan; };
const progressOf = (ownerId, sessionId) => bot(ownerId).sessions.find(s => s.id === sessionId).contract.progress;
const gate = () => { let open; const wait = new Promise(r => { open = r; }); return { wait, open }; };

let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log(`ok ${name}`); };

try {
  await check('plan goal: a resume carries the request that delegated the work, not what the task started with', async () => {
    c.startTask(A.id, false);
    const seen = [];
    models.set(A.id, async ctx => { seen.push(ctx.prompt); if (coord(ctx.prompt)) { ctx.emit({ type: 'text-delta', text: 'combined' }); return; } if (/billing/.test(ctx.prompt)) await send(A.id, 'Bea', 'Audit the billing export, please.'); });
    const g = gate();
    models.set(B.id, async () => { await g.wait; await send(B.id, 'Ada', 'Billing export looks fine.'); });
    await c.sendPrompt(A.id, 'Redesign the Delegated work board'); await settle();
    await c.sendPrompt(A.id, 'Audit the billing export');
    await until(() => !!planOf(A.id), 'plan opened');
    assert.equal(planOf(A.id).goal, 'Audit the billing export');
    g.open(); await until(() => seen.some(coord), 'primary resumed'); await settle();
    const wakes = seen.filter(coord);
    assert.equal(wakes.length, 1, 'one resume for one reply set');
    assert.doesNotMatch(wakes[0], /Delegated work board/, 'the stale task objective is not presented as the goal');
    assert.match(wakes[0], /Goal: Audit the billing export/);
    assert.match(wakes[0], /Bea replied[^\n]*to your ask "Audit the billing export, please\."/, 'each reply is shown with the ask it answers');
    assert.match(wakes[0], /Billing export looks fine\./);
    assert.equal(planOf(A.id), undefined, 'the plan closes once the primary answers');
  });

  await check('resume: an agent that is still working is not late, and its reply resumes the primary once', async () => {
    c.startTask(A.id, false);
    globalThis.__coordinationHoldMs = 60;
    const seen = [];
    models.set(A.id, async ctx => { seen.push(ctx.prompt); if (coord(ctx.prompt)) { ctx.emit({ type: 'text-delta', text: 'combined' }); return; } await send(A.id, 'Bea', 'Long job.'); });
    const g = gate();
    models.set(B.id, async () => { await g.wait; await send(B.id, 'Ada', 'Long job done.'); });
    const noise = events(A.id, /waiting on|did not answer/).length;
    await c.sendPrompt(A.id, 'Run the long job');
    await sleep(600);
    assert.equal(seen.filter(coord).length, 0, 'no "continue the plan" prompt while the worker is running');
    assert.equal(events(A.id, /waiting on|did not answer/).length, noise, 'no status noise in the primary chat');
    assert.ok(planOf(A.id) && !planOf(A.id).blockedOnUser, 'the plan stays open and automatic');
    g.open(); await until(() => seen.some(coord), 'primary resumed on the reply'); await settle(); await sleep(200); await settle();
    assert.equal(seen.filter(coord).length, 1, 'exactly one resume');
    assert.equal(planOf(A.id), undefined);
    globalThis.__coordinationHoldMs = DAY;
  });

  await check('resume: an agent whose turn ended without answering is reported once, and its late reply still arrives', async () => {
    c.startTask(A.id, false);
    globalThis.__coordinationHoldMs = 60;
    const seen = [];
    models.set(A.id, async ctx => { seen.push(ctx.prompt); if (coord(ctx.prompt)) { if (/Everyone has replied/.test(ctx.prompt)) ctx.emit({ type: 'text-delta', text: 'combined late' }); return; } await send(A.id, 'Bea', 'Quick question.'); });
    models.set(B.id, async ctx => { if (/answer now/.test(ctx.prompt)) await send(B.id, 'Ada', 'Late answer.'); });
    await c.sendPrompt(A.id, 'Ask the quick question');
    await until(() => seen.some(coord), 'primary told the agent went quiet'); await settle();
    assert.match(seen.find(coord), /No answer came from Bea: their turn ended without a reply/);
    await sleep(500); await settle();
    assert.equal(seen.filter(coord).length, 1, 'a quiet agent is not re-prompted about');
    assert.equal(events(A.id, /Bea did not answer Ada\. Automatic resume stopped/).length, 1, 'the user is told once that it is their move');
    assert.equal(planOf(A.id)?.blockedOnUser, true);
    await c.sendPrompt(B.id, 'answer now');
    await until(() => seen.filter(coord).length === 2, 'the late reply resumes the plan'); await settle();
    assert.match(seen.filter(coord)[1], /Late answer\./);
    assert.equal(seen.filter(coord).length, 2);
    assert.equal(planOf(A.id), undefined);
    globalThis.__coordinationHoldMs = DAY;
    clearPlans();
  });

  await check('concurrent plans: a reply joins the plan of the task that asked, not an older plan for the same agent', async () => {
    c.startTask(A.id, false); const T1 = bot(A.id).activeSessionId;
    c.startTask(A.id, false); const T2 = bot(A.id).activeSessionId;
    c.switchTask(A.id, T1);
    const combined = [];
    models.set(A.id, async ctx => { if (coord(ctx.prompt)) { combined.push(ctx.prompt); ctx.emit({ type: 'text-delta', text: 'combined T2' }); return; } await send(A.id, 'Bea', `Ask for ${ctx.prompt}`); });
    models.set(B.id, async () => {});
    await c.sendPrompt(A.id, 'first task question'); await settle();
    const stale = bot(A.id).sessions.find(s => s.id === T1).plan;
    assert.ok(stale?.outstanding.length === 1, 'the first task still waits on Bea');
    c.switchTask(A.id, T2);
    models.set(B.id, async () => { await send(B.id, 'Ada', 'Answer for the second task.'); });
    await c.sendPrompt(A.id, 'second task question'); await settle(); await sleep(100); await settle();
    assert.equal(stale.held.length, 0, 'the older plan did not swallow the reply');
    assert.equal(stale.outstanding.length, 1);
    assert.equal(bot(A.id).sessions.find(s => s.id === T2).plan, undefined, 'the asking task combined and closed');
    assert.equal(combined.length, 1);
    assert.match(combined[0], /Goal: second task question/);
    assert.match(combined[0], /Answer for the second task\./);
    clearPlans();
  });

  await check('tools: every registered Relay tool is either pre-approved or deliberately left to ask', async () => {
    const boss = make('ToolBoss'), worker = make('ToolWorker');
    const names = new Set();
    for (const id of [A.id, B.id, boss.id, worker.id]) {
      const client = new Client({ name: 'fake', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(id))));
      for (const t of (await client.listTools()).tools) names.add(t.name);
      await client.close();
    }
    const known = new Set([...RELAY_TOOLS, ...RELAY_TOOLS_ASK, ...SETUP_TOOL_NAMES]);
    assert.deepEqual([...names].filter(n => !known.has(n)), [], 'a registered tool is missing from RELAY_TOOLS and RELAY_TOOLS_ASK');
    assert.deepEqual(RELAY_TOOLS_ASK.filter(n => RELAY_TOOLS.includes(n)), [], 'a tool cannot be both pre-approved and left to ask');
    for (const n of ['list_work', 'report_work', 'list_tickets', 'manage_ticket', 'send_message', 'wait_for_user']) assert.ok(RELAY_TOOLS.includes(n), `${n} is routine and never prompts`);
    for (const n of ['review_work', 'resolve_work', 'set_task_contract']) assert.ok(RELAY_TOOLS_ASK.includes(n) && names.has(n), `${n} is registered and keeps its prompt`);
  });

  await check('review: the owner being busy on another task does not block acceptance; a turn on the same assignment does', async () => {
    const boss = make('Boss5'), worker = make('Worker5');
    const ticket = c.tickets.add({ title: 'R5 deliverable', status: 'todo', assigneeId: boss.id, coordinatorId: boss.id }, 'user');
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'review', result: 'done', evidence: 'tests', gaps: 'none' }));
    const handed = await c.userHandoffTask(boss.id, worker.id, { objective: ticket.title, ticket: ticket.key });
    await settle();
    const g = gate();
    models.set(worker.id, async () => { await g.wait; });
    const same = c.sendPrompt(worker.id, 'status?');
    await until(() => !idle(worker.id), 'worker busy on the assignment');
    assert.throws(() => c.reviewWork('user', worker.id, handed.sessionId, true), /working on this assignment right now/);
    assert.equal(progressOf(worker.id, handed.sessionId).state, 'review', 'a status turn does not withdraw the submission');
    g.open(); await same; await settle();
    c.startTask(worker.id, false);
    const g2 = gate();
    models.set(worker.id, async () => { await g2.wait; });
    const other = c.sendPrompt(worker.id, 'unrelated new work');
    await until(() => !idle(worker.id), 'worker busy elsewhere');
    c.reviewWork('user', worker.id, handed.sessionId, true);
    assert.equal(progressOf(worker.id, handed.sessionId).state, 'complete');
    assert.equal(c.tickets.find(ticket.id).status, 'done');
    g2.open(); await other; await settle();
    // Accepted work is not reopened by a later message on its task.
    c.switchTask(worker.id, handed.sessionId);
    models.set(worker.id, async () => {});
    await c.sendPrompt(worker.id, 'one more thing');
    assert.notEqual(bot(worker.id).activeSessionId, handed.sessionId, 'the new request got its own task');
    assert.equal(progressOf(worker.id, handed.sessionId).state, 'complete');
  });

  await check('holds: an explicit blocker survives another agent\'s message and is released by the user', async () => {
    const boss = make('Boss6'), worker = make('Worker6');
    const ticket = c.tickets.add({ title: 'R6 deliverable', status: 'todo', assigneeId: boss.id, coordinatorId: boss.id }, 'user');
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'blocked', waitingOn: 'user', reason: 'Josh declined the deploy; do not retry' }));
    const pings = c.state.notifications?.length ?? 0;
    const handed = await c.userHandoffTask(boss.id, worker.id, { objective: ticket.title, ticket: ticket.key });
    await settle();
    const progress = () => progressOf(worker.id, handed.sessionId);
    assert.deepEqual([progress().state, progress().detail], ['blocked', 'user']);
    assert.deepEqual(workStatus(progress()), { label: 'Blocked', needsUser: true });
    assert.equal((c.state.notifications?.length ?? 0), pings + 1, 'a wait on the user reaches the user');
    let wakes = 0, prompts = [];
    models.set(boss.id, async ctx => { if (ctx.prompt.startsWith('Relay supervision:')) wakes++; else await send(boss.id, worker.id, 'FYI, unrelated note.'); });
    models.set(worker.id, async ctx => { prompts.push(ctx.relay?.instructions ?? ''); });
    await c.sendPrompt(boss.id, 'send the worker a note'); await settle(); await sleep(100); await settle();
    assert.deepEqual([progress().state, progress().reason], ['blocked', 'Josh declined the deploy; do not retry'], 'a peer turn is not a go-ahead');
    assert.equal(wakes, 0, 'no supervision reminder for work held on the user');
    await c.sendPrompt(worker.id, 'OK, go ahead and deploy'); await settle();
    assert.equal(progress().state, 'idle-unfinished', 'the user\'s own turn released the hold');
  });

  await check('status: holds and labels come from recorded detail, including records saved before it existed', () => {
    assert.equal(heldForUser({ state: 'blocked', cause: 'lifecycle', detail: 'declined' }), true);
    assert.equal(heldForUser({ state: 'blocked', cause: 'lifecycle', detail: 'stopped' }), true);
    assert.equal(heldForUser({ state: 'blocked', cause: 'lifecycle', reason: 'The user declined approval; do not retry' }), true, 'legacy declined record');
    assert.equal(heldForUser({ state: 'blocked', cause: 'review-decision', detail: 'changes-requested' }), false, 'requested changes are the owner\'s to act on');
    assert.equal(heldForUser({ state: 'waiting', cause: 'explicit-report' }), true);
    assert.equal(heldForUser({ state: 'waiting', cause: 'explicit-report', detail: 'agent' }), false);
    assert.equal(heldForUser({ state: 'waiting', cause: 'lifecycle', detail: 'agent' }), false);
    assert.equal(heldForUser({ state: 'running' }), false);
    const label = p => workStatus(p).label;
    assert.deepEqual([label({ state: 'running' }), label({ state: 'waiting', detail: 'agent' }), label({ state: 'waiting', detail: 'user' }), label({ state: 'waiting', detail: 'approval' }),
      label({ state: 'blocked', detail: 'stopped' }), label({ state: 'blocked', detail: 'declined' }), label({ state: 'blocked' }), label({ state: 'review' }), label({ state: 'complete' }),
      label({ state: 'superseded' }), label({ state: 'canceled' }), label({ state: 'idle-unfinished', detail: 'interrupted' })],
    ['Working', 'Waiting for an agent', 'Waiting for you', 'Waiting for your approval', 'Stopped', 'Approval declined', 'Blocked', 'Ready for review', 'Complete', 'Superseded', 'Canceled', 'Interrupted']);
    assert.equal(workStatus({ state: 'waiting', reason: 'Waiting for user approval' }).needsUser, true, 'legacy approval wait');
    assert.deepEqual([workClosed('complete'), workClosed('superseded'), workClosed('canceled'), workClosed('review'), workClosed(undefined)], [true, true, true, false, false]);
  });

  await check('closing: an accepted replacement supersedes the interrupted attempt and the ticket closes with evidence kept', async () => {
    const boss = make('Boss7'), worker = make('Worker7');
    const ticket = c.tickets.add({ title: 'R7 deliverable', status: 'todo', assigneeId: worker.id, coordinatorId: boss.id }, 'user');
    models.set(worker.id, async () => {});
    c.sendTicket(ticket.id); await settle();
    const s1 = bot(worker.id).activeSessionId;
    assert.equal(progressOf(worker.id, s1).state, 'idle-unfinished');
    assert.throws(() => c.updateTicket(ticket.id, { status: 'done' }), /Still open: Worker7 \(unfinished\).*resolve_work/s, 'the gate names what is open and how to close it');
    c.startTask(worker.id, false);
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'review', result: 'replacement result', evidence: 'replacement evidence', gaps: 'none' }));
    c.sendTicket(ticket.id); await settle();
    const s2 = bot(worker.id).activeSessionId;
    assert.notEqual(s2, s1);
    c.reviewWork('user', worker.id, s2, true);
    const first = progressOf(worker.id, s1), second = progressOf(worker.id, s2);
    assert.equal(second.state, 'complete');
    assert.equal(first.state, 'superseded');
    assert.equal(first.closure.replacement.sessionId, s2);
    assert.deepEqual(second.supersedes.map(s => s.sessionId), [s1]);
    assert.equal(c.tickets.find(ticket.id).status, 'done', 'the original ticket closed on the replacement evidence');
    c.updateTicket(ticket.id, { status: 'doing' }); c.updateTicket(ticket.id, { status: 'done' });
  });

  await check('closing: resolve_work keeps evidence, never accepts, and is limited to the coordinator or the user', async () => {
    const boss = make('Boss8'), worker = make('Worker8'), outsider = make('Outsider8');
    const ticket = c.tickets.add({ title: 'R8 deliverable', status: 'todo', assigneeId: boss.id, coordinatorId: boss.id }, 'user');
    models.set(worker.id, async () => c.reportWork(worker.id, { state: 'review', result: 'partial result', evidence: 'partial evidence', gaps: 'half missing' }));
    const handed = await c.userHandoffTask(boss.id, worker.id, { objective: ticket.title, ticket: ticket.key });
    await settle();
    const progress = () => progressOf(worker.id, handed.sessionId);
    assert.equal(progress().state, 'review');
    assert.throws(() => c.resolveWork('user', worker.id, handed.sessionId, { resolution: 'canceled', reason: ' ' }), /Explain why/);
    assert.throws(() => c.resolveWork('user', worker.id, handed.sessionId, { resolution: 'accepted', reason: 'x' }), /superseded or canceled/);
    assert.throws(() => c.resolveWork('user', worker.id, handed.sessionId, { resolution: 'superseded', reason: 'x' }), /Name the assignment that replaced/);
    assert.throws(() => c.resolveWork(outsider.id, worker.id, handed.sessionId, { resolution: 'canceled', reason: 'x' }), /active run is required/);
    // Inside real runs: the owner and an unrelated agent are refused; the tool goes through Relay's MCP server.
    const tried = {};
    const viaMcp = id => async () => {
      const client = new Client({ name: 'fake', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(id))));
      const r = await client.callTool({ name: 'resolve_work', arguments: { ownerId: worker.id, sessionId: handed.sessionId, resolution: 'canceled', reason: 'tidy up' } });
      tried[id] = { error: !!r.isError, text: r.content.map(x => x.text).join('') };
      await client.close();
    };
    models.set(outsider.id, viaMcp(outsider.id));
    await c.sendPrompt(outsider.id, 'close that assignment'); await settle();
    assert.equal(tried[outsider.id].error, true);
    assert.match(tried[outsider.id].text, /Only the coordinator of this assignment or Josh can close it/);
    c.startTask(worker.id, false);
    models.set(worker.id, viaMcp(worker.id));
    await c.sendPrompt(worker.id, 'close your own assignment'); await settle();
    assert.equal(tried[worker.id].error, true, 'an owner cannot close its own assignment');
    assert.equal(progress().state, 'review', 'refused attempts changed nothing');
    const revision = progress().revision;
    c.resolveWork('user', worker.id, handed.sessionId, { resolution: 'canceled', reason: 'Scope was dropped' });
    assert.equal(progress().state, 'canceled');
    assert.deepEqual([progress().result, progress().evidence, progress().gaps], ['partial result', 'partial evidence', 'half missing'], 'evidence kept');
    assert.deepEqual([progress().closure.by, progress().closure.reason], ['user', 'Scope was dropped']);
    assert.ok(progress().revision > revision);
    assert.notEqual(c.tickets.find(ticket.id).status, 'done', 'canceling never marks the ticket done');
    assert.throws(() => c.resolveWork('user', worker.id, handed.sessionId, { resolution: 'canceled', reason: 'again' }), /already canceled/);
    assert.throws(() => c.reviewWork('user', worker.id, handed.sessionId, true), /already canceled/, 'a closed assignment cannot be accepted afterwards');
    // The canceled assignment no longer gates the ticket, and a late report on it is refused.
    c.switchTask(worker.id, handed.sessionId);
    let late = '';
    models.set(worker.id, async () => { try { c.reportWork(worker.id, { state: 'review', result: 'late', evidence: 'late', gaps: 'none' }); } catch (e) { late = e.message; } });
    await c.sendPrompt(worker.id, 'report again'); await settle();
    assert.equal(progress().state, 'canceled', 'a new message did not reopen it');
    assert.equal(progress().result, 'partial result');
  });

  await check('restart: an open plan says once that it will not resume, and interrupted work is not left as running', async () => {
    c.startTask(A.id, false);
    models.set(A.id, async ctx => { if (!coord(ctx.prompt)) await send(A.id, 'Bea', 'Before restart.'); });
    models.set(B.id, async () => {});
    await c.sendPrompt(A.id, 'Ask Bea before the restart'); await settle();
    const task = bot(A.id).activeSessionId;
    assert.equal(planOf(A.id)?.outstanding.length, 1);
    const boss = make('Boss9'), worker = make('Worker9'), held = make('Held9');
    const t1 = c.tickets.add({ title: 'R9 running', status: 'todo', assigneeId: boss.id, coordinatorId: boss.id }, 'user');
    const t2 = c.tickets.add({ title: 'R9 held', status: 'todo', assigneeId: boss.id, coordinatorId: boss.id }, 'user');
    models.set(worker.id, async () => {});
    models.set(held.id, async () => c.reportWork(held.id, { state: 'waiting', waitingOn: 'user', reason: 'Need the API key from Josh' }));
    const h1 = await c.userHandoffTask(boss.id, worker.id, { objective: t1.title, ticket: t1.key });
    const h2 = await c.userHandoffTask(boss.id, held.id, { objective: t2.title, ticket: t2.key });
    await settle();
    // What a crash mid-turn leaves on disk.
    Object.assign(progressOf(worker.id, h1.sessionId), { state: 'running', reason: undefined });
    saveState(c.state, true);
    await mcp.close(); c.closeMemory();

    c = new Coordinator(); c.state.skillSources = [];
    mcp = new RelayMcp(c.skills, c.connections, c.ui, c, undefined, c.setupTools); await mcp.start(); c.setMcp(mcp);
    const notice = () => events(A.id, /Relay restarted while Ada was waiting on Bea\..*send Ada a message to continue/);
    assert.equal(notice().length, 1, 'the user is told the combined answer is not coming on its own');
    const plan = bot(A.id).sessions.find(s => s.id === task).plan;
    assert.deepEqual([plan.interrupted, plan.blockedOnUser], [true, true]);
    c.setMcp(mcp);
    assert.equal(notice().length, 1, 'said once');
    const running = progressOf(worker.id, h1.sessionId), waiting = progressOf(held.id, h2.sessionId);
    assert.deepEqual([running.state, running.detail, workStatus(running).label], ['idle-unfinished', 'interrupted', 'Interrupted']);
    assert.deepEqual([waiting.state, waiting.detail, waiting.reason], ['waiting', 'user', 'Need the API key from Josh'], 'an explicit wait survives the restart');
    assert.equal(c.state.bots.every(b => idle(b.id)), true, 'nothing was replayed');
  });

  await check('tickets: an unavailable ticket is reported as unavailable, not as a sign-in or permission problem', async () => {
    let message = '';
    const lead = make('Lead10');
    models.set(lead.id, async () => { try { c.manageTicket(lead.id, { action: 'update', id: 'NOPE-999', status: 'doing' }); } catch (e) { message = e.message; } });
    c.onEvent(approve);
    await c.sendPrompt(lead.id, 'update a ticket that does not exist'); await settle();
    assert.match(message, /There's no ticket NOPE-999 that agents can use/);
    assert.match(message, /not a sign-in or permission prompt problem/);
  });
} finally {
  await mcp.close().catch(() => {}); c.closeMemory();
}
console.log(`\n${passed} harness checks passed`);
fs.rmSync(dir, { recursive: true, force: true });
