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
const dir = fs.mkdtempSync(path.join(root, 'work-lifecycle-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `
const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {openaiAdapter as actualApiAdapter} from './src/main/adapters/openai-compatible'; export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export {loadState,saveState} from './src/main/store'; export * from './src/shared/workLifecycle'; export * from './src/main/sessions'; export * from './src/shared/agentPhase';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^openai$/ }, () => ({ path: 'openai-sdk', namespace: 'offline' }));
    b.onLoad({ filter: /^openai-sdk$/, namespace: 'offline' }, () => ({ contents: 'export default class OpenAI { responses = { create: async params => { globalThis.__apiPayload = params; return (async function*(){ yield {type: "response.output_text.delta", delta: "API fixture result"}; })(); } }; }', loader: 'js' }));
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);

const { actualApiAdapter, Coordinator, loadState, saveState, projectWorkMessages, primaryWorkMessages, workHistory, workConversation, boundedHistory, recentExcerpts } = require(path.join(dir, 'test.cjs'));
const c = new Coordinator(); c.state.skillSources = [];
const boss = c.createBot({ name: 'Bandit', runtime: 'codex' });
const worker = c.createBot({ name: 'Rusty', runtime: 'codex' });
const session = worker.sessions.find(s => s.id === worker.activeSessionId);
const makeContract = (id, owner = worker, task = session) => task.contract = {
  deliverable: 'Lifecycle status fix', scope: 'Implementation', ownerId: owner.id, coordinatorId: boss.id,
  updatedAt: Date.now(), progress: { id, revision: 0, state: 'running', updatedAt: Date.now(), nextCheckAt: Date.now() + 60000,
    followups: 0, supervisorSessionId: boss.activeSessionId }
};
makeContract('approval-cycles');
const run = { id: 'approval-run', abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map() };
c.runs.set(worker.id, run);
const messages = id => c.state.messages[id];
const project = (id, state = c.state) => projectWorkMessages(state.messages[id], state.bots, state.messages);
const indicators = rows => rows.filter(m => m.workIndicator);
const raw = id => messages(id).filter(m => m.workLifecycle);
const cycle = async (ok = true) => {
  const pending = c.authorize(worker.id, 'Read source', 'Fixture command');
  assert.equal(run.approvals.size, 1);
  [...run.approvals.values()][0](ok, false);
  await pending;
};
try {
  for (let i = 0; i < 5; i++) await cycle();
  for (const id of [boss.id, worker.id]) {
    assert.equal(raw(id).length, 10);
    assert.equal(indicators(project(id)).length, 1);
    assert.equal(indicators(project(id))[0].workIndicator.transitions.length, 10);
    assert.equal(indicators(project(id))[0].workLifecycle.state, 'running');
    assert.equal(workConversation(messages(id), c.state.bots, c.state.messages).filter(m => m.workLifecycle).length, 0);
  }
  assert.equal(project(worker.id).filter(m => m.role === 'approval').length, 5);
  assert.ok(messages(worker.id).filter(m => m.approval).every(m => m.approval.status === 'approved'));
  const snapshot = structuredClone(c.state);
  const stableIndicatorId = indicators(project(worker.id))[0].id;
  console.log('ok - five real authorize/resume cycles: one indicator, five approval cards, ten diagnostic transitions in each session');

  // The exact historical generated fixture folds without mutation; no metadata backfill or storage deletion.
  const legacy = structuredClone(snapshot);
  for (const rows of Object.values(legacy.messages)) for (const m of rows) delete m.workLifecycle;
  const before = JSON.stringify(legacy);
  for (const id of [worker.id, boss.id]) {
    assert.equal(indicators(project(id, legacy)).length, 1);
    assert.equal(indicators(project(id, legacy))[0].workIndicator.transitions.length, 10);
    assert.equal(workConversation(legacy.messages[id], legacy.bots, legacy.messages).filter(m => m.id.startsWith('work:')).length, 0);
  }
  assert.equal(JSON.stringify(legacy), before);
  for (const mutate of [
    m => m.role = 'assistant', m => m.role = 'user', m => m.id += ':authored', m => m.sessionId = 'other-session',
    m => m.text += ' additional words', m => m.audio = { key: 'keep-audio' }, m => m.ui = { id: 'keep-ui' },
    m => m.fromAgent = { id: 'author', name: 'Author' },
  ]) {
    const state = structuredClone(legacy), row = state.messages[boss.id].find(m => m.id.startsWith('work:'));
    mutate(row);
    assert.ok(project(boss.id, state).some(m => m === row), 'ambiguous/authored/card row stays visible');
  }
  for (const mutate of [
    state => state.messages[worker.id].find(m => m.approval).approval.status = 'denied',
    state => state.messages[worker.id].find(m => m.approval).runId = 'unrelated-run',
    state => state.bots.find(b => b.id === worker.id).sessions[0].contract.deliverable = 'Renamed deliverable',
    state => state.messages[worker.id].splice(state.messages[worker.id].findIndex(m => m.id.startsWith('work:')) + 1, 0,
      { id: 'authored', botId: worker.id, sessionId: session.id, role: 'event', text: 'Explicit update', createdAt: Date.now() }),
  ]) {
    const state = structuredClone(legacy); mutate(state);
    const row = state.messages[boss.id].find(m => m.id.startsWith('work:'));
    assert.ok(project(boss.id, state).includes(row), 'uncorroborated legacy pair stays visible');
  }
  const legacyBlocked = structuredClone(legacy);
  const legacyOwner = legacyBlocked.bots.find(b => b.id === worker.id), legacyProgress = legacyOwner.sessions[0].contract.progress;
  Object.assign(legacyProgress, { state: 'blocked', reason: 'Preserve this blocker', revision: 11 });
  for (const id of [worker.id, boss.id]) legacyBlocked.messages[id].push({ id: `work:${legacyProgress.id}:11:${id}`, botId: id,
    sessionId: id === worker.id ? session.id : boss.activeSessionId, role: 'event',
    text: `Rusty: Lifecycle status fix \u2014 blocked. Preserve this blocker`, createdAt: Date.now() });
  assert.equal(indicators(project(worker.id, legacyBlocked))[0].workLifecycle.state, 'blocked');
  assert.ok(project(worker.id, legacyBlocked).some(m => m.id === `work:${legacyProgress.id}:11:${worker.id}`));
  const legacyComplete = structuredClone(legacyBlocked);
  const completedOwner = legacyComplete.bots.find(b => b.id === worker.id), completed = completedOwner.sessions[0].contract.progress;
  Object.assign(completed, { state: 'complete', reason: 'Accepted after review', revision: 12 });
  for (const id of [worker.id, boss.id]) legacyComplete.messages[id].push({ id: `work:${completed.id}:12:${id}`, botId: id,
    sessionId: id === worker.id ? session.id : boss.activeSessionId, role: 'event',
    text: 'Rusty: Lifecycle status fix \u2014 complete. Accepted after review', createdAt: Date.now() });
  assert.equal(indicators(project(worker.id, legacyComplete))[0].workLifecycle.state, 'complete');
  assert.equal(project(worker.id, legacyComplete).some(m => !m.workIndicator && m.id === `work:${completed.id}:12:${worker.id}`), false);
  console.log('ok - exact generated legacy fixture folds; authored, ambiguous, wrong-session, denied and card records survive; stored data unchanged');

  // Explicitly reporting the same waiting text is substantive, even after an automatic wait.
  const pending = c.authorize(worker.id, 'Another command', 'pending');
  c.reportWork(worker.id, { state: 'waiting', reason: 'Waiting for user approval' });
  assert.ok(project(worker.id).some(m => m.workLifecycle?.cause === 'explicit-report'));
  [...run.approvals.values()][0](false); await assert.rejects(pending, /declined/);
  assert.equal(messages(worker.id).filter(m => m.approval).at(-1).approval.status, 'denied');
  assert.equal(indicators(project(worker.id))[0].workLifecycle.state, 'blocked');
  assert.ok(project(worker.id).some(m => m.workLifecycle?.state === 'blocked' && !m.workIndicator));
  c.workState(worker, session, 'error', 'Meaningful failure');
  c.reportWork(worker.id, { state: 'review', result: 'Implemented', evidence: 'Regression', gaps: 'none' });
  c.runs.delete(worker.id);
  c.reviewWork('user', worker.id, session.id, true);
  assert.ok(project(worker.id).some(m => !m.workIndicator && m.workLifecycle?.state === 'error'));
  for (const state of ['review', 'complete']) assert.equal(project(worker.id).some(m => !m.workIndicator && m.workLifecycle?.state === state), false);
  assert.equal(workConversation(messages(worker.id), c.state.bots, c.state.messages).some(m => ['review', 'complete'].includes(m.workLifecycle?.state)), false);
  assert.equal(indicators(project(worker.id))[0].workLifecycle.state, 'complete');
  console.log('ok - explicit waits, blockers and errors stay visible; automatic review/completion fold into status and leave conversational history');

  // Concurrent assignments on the same supervisor task and distinct task sessions never share a key.
  const second = c.createBot({ name: 'Bluey', runtime: 'codex' });
  const secondSession = second.sessions.find(s => s.id === second.activeSessionId);
  makeContract('second-assignment', second, secondSession);
  c.workState(second, secondSession, 'waiting', 'Waiting for user approval', 'approval-wait');
  assert.equal(indicators(project(boss.id)).length, 2);
  assert.equal(indicators(project(worker.id)).length, 1);
  const oldSupervisorSession = boss.activeSessionId;
  boss.sessions.push({ ...structuredClone(boss.sessions[0]), id: 'other-boss-session', contract: undefined }); boss.activeSessionId = 'other-boss-session';
  c.workState(second, secondSession, 'running', undefined, 'approval-resume');
  assert.equal(raw(boss.id).at(-1).sessionId, oldSupervisorSession);
  assert.equal(indicators(projectWorkMessages(messages(boss.id).filter(m => m.sessionId === 'other-boss-session'), c.state.bots, c.state.messages)).length, 0);
  const noSessionCount = messages(boss.id).length;
  delete secondSession.contract.progress.supervisorSessionId;
  c.workState(second, secondSession, 'waiting', 'Waiting for user approval', 'approval-wait');
  assert.equal(messages(boss.id).length, noSessionCount, 'no fallback into unrelated supervisor session');
  const otherWorkerSession = { ...structuredClone(session), id: 'other-worker-session', contract: undefined };
  worker.sessions.push(otherWorkerSession);
  makeContract('same-owner-other-assignment', worker, otherWorkerSession);
  c.workState(worker, otherWorkerSession, 'waiting', 'Waiting for user approval', 'approval-wait');
  assert.equal(indicators(project(worker.id)).length, 2);
  assert.equal(indicators(projectWorkMessages(messages(worker.id).filter(m => m.sessionId === session.id), c.state.bots, c.state.messages)).length, 1);
  assert.equal(indicators(projectWorkMessages(messages(worker.id).filter(m => m.sessionId === otherWorkerSession.id), c.state.bots, c.state.messages)).length, 1);
  console.log('ok - concurrent assignments and worker/supervisor sessions stay separate; absent origin session never falls back');

  // Persistence uses the actual store and load migration; no production profile is touched.
  saveState(snapshot, true);
  const reloaded = loadState();
  assert.equal(indicators(project(worker.id, reloaded))[0].id, stableIndicatorId);
  assert.equal(indicators(project(worker.id, reloaded))[0].workIndicator.transitions.length, 10);
  assert.equal(reloaded.messages[worker.id].filter(m => m.workLifecycle).length, 10);
  console.log('ok - save/load preserves indicator identity and all diagnostic revisions');

  // Real coordinator adapter input: both Relay authorize and adapter-native approvals exercise typed causes.
  const adapterWorker = c.createBot({ name: 'Adapter worker', runtime: 'codex' });
  const adapterSession = adapterWorker.sessions.find(s => s.id === adapterWorker.activeSessionId);
  makeContract('adapter-cycles', adapterWorker, adapterSession);
  c.onEvent(e => { if (e.type === 'message' && e.message.botId === adapterWorker.id && e.message.approval?.status === 'pending')
    queueMicrotask(() => c.respondApproval(adapterWorker.id, e.message.approval.requestId, true)); });
  let adapterInput;
  globalThis.__modelRun = async ctx => { adapterInput = ctx; for (let i = 0; i < 5; i++) assert.equal(await ctx.requestApproval({ title: 'Adapter action', detail: 'Fixture' }), true); };
  await c.sendPrompt(adapterWorker.id, 'Run five approvals');
  assert.equal(raw(adapterWorker.id).filter(m => ['approval-wait', 'approval-resume'].includes(m.workLifecycle.cause)).length, 10);
  assert.equal(project(adapterWorker.id).filter(m => m.approval).length, 5);
  assert.equal(indicators(project(adapterWorker.id)).length, 1);
  globalThis.__modelRun = async ctx => { adapterInput = ctx; };
  await c.sendPrompt(adapterWorker.id, 'Inspect context');
  assert.equal(adapterInput.history.filter(m => m.workLifecycle && ['approval-wait', 'approval-resume'].includes(m.workLifecycle.cause)).length, 0);
  assert.doesNotMatch(adapterInput.recoveryContext, /Waiting for user approval/);
  const apiRows = boundedHistory(snapshot.messages[worker.id], 100000).history;
  assert.equal(apiRows.some(m => m.workLifecycle), false);
  assert.doesNotMatch(recentExcerpts(snapshot.messages[worker.id], 'Rusty'), /Waiting for user approval/);
  console.log('ok - five adapter-native cycles; actual stateful adapter history, API history and recovery excerpts omit routine transitions');

  // The real coordinator's non-stateful path and real API adapter, with only the vendor SDK transport mocked.
  const internalApi = { id: 'api-internal-fixture', botId: adapterWorker.id, sessionId: adapterSession.id, role: 'user',
    text: 'INTERNAL API HISTORY SECRET', createdAt: Date.now(), internal: { kind: 'supervision', assignmentId: 'adapter-cycles', revision: 1 } };
  messages(adapterWorker.id).push(internalApi);
  const adapterFor = c.adapterFor;
  let apiContext;
  c.adapterFor = () => ({ run: async ctx => {
    apiContext = ctx;
    await actualApiAdapter.run({ ...ctx, provider: { kind: 'openai', defaultModel: 'offline-model' }, apiKey: 'offline-fixture' });
  } });
  try {
    await c.sendPrompt(adapterWorker.id, 'Current API prompt must arrive exactly once');
    const payload = globalThis.__apiPayload;
    assert.equal(payload.input.filter(m => m.content === 'Current API prompt must arrive exactly once').length, 1);
    assert.doesNotMatch(JSON.stringify(payload), /INTERNAL API HISTORY SECRET|Waiting for user approval/);
    assert.equal(apiContext.history.some(m => m.internal || m.workLifecycle), false);
    assert.doesNotMatch(apiContext.recoveryContext, /INTERNAL API HISTORY SECRET|Waiting for user approval/);
    assert.equal(messages(adapterWorker.id).some(m => m.id === internalApi.id), true, 'raw evidence retained');
  } finally { c.adapterFor = adapterFor; }
  console.log('ok - real non-stateful coordinator/API adapter sends current prompt once; vendor payload and recovery omit internal history');

  // Cancellation preserves the expired approval card and the substantive stopped-run report.
  globalThis.__modelRun = async ctx => { await ctx.requestApproval({ title: 'Cancel action', detail: 'Hold' }); };
  const cancelWorker = c.createBot({ name: 'Cancel worker', runtime: 'codex' });
  const cancelSession = cancelWorker.sessions.find(s => s.id === cancelWorker.activeSessionId);
  makeContract('cancel-assignment', cancelWorker, cancelSession);
  const cancelRun = c.sendPrompt(cancelWorker.id, 'Wait for approval');
  for (let i = 0; i < 100 && !messages(cancelWorker.id).some(m => m.approval?.status === 'pending'); i++) await new Promise(r => setTimeout(r, 10));
  c.interrupt(cancelWorker.id); await cancelRun;
  assert.ok(project(cancelWorker.id).some(m => m.approval?.status === 'expired'));
  assert.ok(project(cancelWorker.id).some(m => !m.workIndicator && m.workLifecycle?.state === 'blocked'));
  console.log('ok - canceled approval card and actionable stopped-run blocker remain visible');

  // Typed internal provenance survives reload; authored lookalikes and substantive messages remain.
  const internalRow = { id: 'internal-supervision-fixture', botId: worker.id, sessionId: session.id,
    role: 'event', text: 'INTERNAL SUPERVISION SECRET FIXTURE', createdAt: Date.now(),
    internal: { kind: 'supervision', assignmentId: 'approval-cycles', revision: 10 } };
  snapshot.messages[worker.id].push(internalRow,
    { ...internalRow, id: 'authored-supervision-lookalike', internal: undefined, role: 'user', text: 'Relay supervision: authored lookalike' },
    { ...internalRow, id: 'substantive-report', internal: undefined, role: 'assistant', text: 'Substantive review result preserved' },
    { ...internalRow, id: 'substantive-error', internal: undefined, role: 'error', text: 'Substantive error preserved' });
  saveState(snapshot, true);
  const quietReload = loadState();
  assert.ok(quietReload.messages[worker.id].some(m => m.internal));
  const quietRows = projectWorkMessages(quietReload.messages[worker.id], quietReload.bots, quietReload.messages);
  assert.equal(quietRows.some(m => m.internal), false);
  for (const id of ['authored-supervision-lookalike', 'substantive-report', 'substantive-error']) assert.ok(quietRows.some(m => m.id === id));
  assert.equal(workConversation(quietReload.messages[worker.id], quietReload.bots, quietReload.messages).some(m => m.internal), false);
  // Also defend direct API/excerpt callers, independently of the conversation projection.
  assert.equal(boundedHistory([{ ...internalRow, role: 'user' }], 100000).history.length, 0);
  assert.equal(recentExcerpts([{ ...internalRow, role: 'user' }], 'Rusty'), '');

  // Pass a production-derived fixture to the real ChatView renderer test.
  fs.writeFileSync(path.join(root, 'work-lifecycle-render-fixture.json'), JSON.stringify(snapshot));
  for (const saved of [snapshot, legacy]) {
    const before = JSON.stringify(saved);
    for (const id of [worker.id, boss.id]) {
      const rows = saved.messages[id];
      const diagnostics = workHistory(rows, saved.bots, saved.messages);
      const primary = primaryWorkMessages(rows, saved.bots, saved.messages);
      assert.equal(diagnostics.length, 10);
      assert.equal(primary.some(m => diagnostics.some(d => d.id === m.id)), false);
      assert.equal(primary.filter(m => m.approval).length, rows.filter(m => m.approval).length);
      const authored = { ...rows.find(m => m.id.startsWith('work:')), id: 'authored-status', role: 'assistant' };
      assert.ok(primaryWorkMessages([...rows, authored], saved.bots, saved.messages).includes(authored));
    }
    assert.equal(JSON.stringify(saved), before, 'private placement preserves diagnostic storage');
  }
  console.log('ok - primary placement excludes new and saved lifecycle records; private history, authored messages and approvals survive');
  const visual = structuredClone(snapshot);
  for (const bot of visual.bots) bot.status = 'idle';
  visual.messages[worker.id].push({ id: 'authored-complete-lookalike', botId: worker.id, sessionId: session.id, role: 'assistant',
    text: 'Rusty: Lifecycle status fix \u2014 complete. Accepted after review', createdAt: Date.now() });
  for (const id of [worker.id, boss.id]) visual.messages[id].push(...messages(id).filter(m => m.workLifecycle && ['review', 'complete'].includes(m.workLifecycle.state)));
  visual.bots.find(b => b.id === worker.id).queue = [{ id: 'internal-queue-fixture', botId: worker.id, sessionId: session.id, configuration: session.configuration,
    text: 'Relay supervision: INTERNAL QUEUE PAYLOAD task IDs acceptance evidence gaps coordinator instructions', mentions: [], createdAt: Date.now(),
    supervision: { assignmentId: 'approval-cycles', revision: 10 } }];
  fs.writeFileSync(path.join(root, 'supervision-render-fixture.json'), JSON.stringify(visual));
  console.log('PASS lifecycle coordinator, legacy projection, persistence and model-context regressions');
} finally {
  c.closeMemory();
  c.connections?.close?.();
}
