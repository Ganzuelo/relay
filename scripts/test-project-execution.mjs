// Project execution: Start task binding, ticket tasks, writer leases, boundary checks and
// restart reconciliation. Real Coordinator + real Git, stubbed runtime adapters.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'project-execution-'));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-project-execution-'));
globalThis.__rolesProfile = dir;
globalThis.__captured = [];
globalThis.__hold = null;
const stub = `const adapter={run:async ctx=>{globalThis.__captured.push(ctx); if(globalThis.__hold) await globalThis.__hold;}};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export * as leases from './src/main/projectLeases'; export * as risk from './src/main/risk';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, a => a.importer.endsWith('coordinator.ts') ? { path: 'adapters', namespace: 'offline' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'offline' }, a => ({ loader: 'js', contents: a.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : stub }));
  } }],
});
const { Coordinator, leases, risk } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const repo = path.join(outside, 'repo'); fs.mkdirSync(repo);
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Relay Test'); git(repo, 'config', 'core.autocrlf', 'false');
fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'initial');

const c = new Coordinator(async () => ({ response: 1 }));
c.state.skillSources = [];
const project = await c.projects.save({ name: 'Repo', path: repo, instructions: '', instructionFilePolicy: 'ask' });
await c.projectTrust.confirm(project.id);
const agent = (name, permissions) => {
  const { id } = c.createBot({ name, runtime: 'claude-code' });
  const b = c.state.bots.find(x => x.id === id); b.permissions = permissions; return b;
};
const task = b => b.sessions.find(s => s.id === b.activeSessionId);
const capture = async b => { const before = globalThis.__captured.length; await c.execute(b.id, 'work', { initiation: 'user' }); return globalThis.__captured[before]; };
const poll = async (fn, timeout = 5000) => { const end = Date.now() + timeout; while (Date.now() < end) { if (fn()) return; await new Promise(r => setTimeout(r, 25)); } throw new Error('Timed out waiting'); };

try {
  // Claim primitives: area normalization/parsing, atomic overlap, release, orphan reconciliation.
  assert.deepEqual(leases.normalizeClaimAreas(['src\\auth\\', '/docs/', 'src/auth']), ['src/auth', 'docs']);
  assert.throws(() => leases.normalizeClaimAreas(['../outside']), /inside the project/);
  assert.throws(() => leases.normalizeClaimAreas(['C:\\outside']), /inside the project/);
  assert.deepEqual(leases.claimAreasFromText('src/auth, docs/login.md; the API design'), ['src/auth', 'docs/login.md']);
  assert.equal(leases.areasOverlap([], ['src']), true, 'a root claim overlaps everything');
  assert.equal(leases.areasOverlap(['src'], ['src/auth']), true);
  assert.equal(leases.areasOverlap(['src/auth'], ['src/other']), false);
  const state = { bots: [{ id: 'b1', sessions: [{ id: 's1' }] }, { id: 'b2', sessions: [{ id: 's2' }] }, { id: 'b3', sessions: [{ id: 's3' }] }], projectLeases: {} };
  const first = leases.acquireProjectLease(state, { projectId: project.id, resourceKey: 'repo-key', botId: 'b1', sessionId: 's1', now: 1000, areas: ['src/auth'] });
  assert.equal(first.resourceKey, 'repo-key');
  assert.equal(first.key, leases.leaseKey('repo-key', 's1'));
  const parallel = leases.acquireProjectLease(state, { projectId: project.id, resourceKey: 'repo-key', botId: 'b2', sessionId: 's2', now: 1001, areas: ['docs'] });
  assert.ok(parallel, 'disjoint areas claim atomically in parallel');
  assert.throws(() => leases.acquireProjectLease(state, { projectId: project.id, resourceKey: 'repo-key', botId: 'b3', sessionId: 's3', now: 1001, areas: ['src'] }), /already writing in src/);
  assert.equal(leases.acquireProjectLease(state, { projectId: project.id, resourceKey: 'repo-key', botId: 'b1', sessionId: 's1', now: 1002, areas: ['src/auth'] }).botId, 'b1', 'the holder can renew');
  leases.releaseProjectLease(state, parallel.key, 'b1', 's1');
  assert.ok(state.projectLeases[parallel.key], 'only the holder releases');
  leases.releaseProjectLease(state, first.key, 'b1', 's1');
  leases.releaseProjectLease(state, parallel.key, 'b2', 's2');
  assert.deepEqual(state.projectLeases, {});
  state.projectLeases.stale = { key: 'stale', projectId: project.id, resourceKey: 'repo-key', botId: 'gone', sessionId: 'nope', acquiredAt: 1, expiresAt: 2 };
  leases.reconcileProjectLeases(state, 5000);
  assert.deepEqual(state.projectLeases, {}, 'expired/missing-holder claims are reconciled away');

  // Start task: a fresh project task for an agent, bound for project scheduling and folder trust.
  const auto = agent('Builder', 'auto');
  const started = await c.startProjectTask(project.id, auto.id);
  assert.equal(task(auto).id, started.sessionId);
  assert.equal(task(auto).projectId, project.id);
  assert.equal(task(auto).trustedProjectId, project.id);
  assert.equal(task(auto).workspaceMode, 'worktree');
  let ctx = await capture(auto);
  const ws = task(auto).workspace;
  assert.equal(ws.mode, 'git-worktree');
  assert.equal(ctx.bot.cwd, ws.executionPath, 'project task runs in its worktree');
  assert.ok(!Object.values(c.state.projectLeases ?? {}).length, 'lease released when the run ends');
  const activityAt = project.lastActivityAt;
  await capture(auto);
  assert.ok(project.lastActivityAt >= activityAt, 'project activity is touched by task runs');

  // A checkpoint may take time. Keep the task reserved and let Send now steer its queue.
  let enteredSnapshot, releaseSnapshot;
  const snapshotStarted = new Promise(resolve => { enteredSnapshot = resolve; });
  const snapshotGate = new Promise(resolve => { releaseSnapshot = resolve; });
  const snapshot = c.snapshotTaskCheckpoint.bind(c);
  c.snapshotTaskCheckpoint = async (...args) => { enteredSnapshot(); await snapshotGate; await snapshot(...args); };
  const beforeSnapshot = globalThis.__captured.length;
  const snapshotTurn = c.execute(auto.id, 'superseded during snapshot', { initiation: 'user' });
  await snapshotStarted;
  assert.equal(auto.status, 'working');
  assert.throws(() => c.switchTask(auto.id, task(auto).id), /Stop this agent/);
  c.submitPrompt(auto.id, 'queued during snapshot');
  c.submitPrompt(auto.id, 'steer during snapshot');
  assert.deepEqual(auto.queue.map(item => item.text), ['queued during snapshot', 'steer during snapshot']);
  c.queueCommand(auto.id, { action: 'send-now', id: auto.queue[1].id });
  c.snapshotTaskCheckpoint = snapshot;
  releaseSnapshot();
  const redirected = await snapshotTurn;
  assert.equal(redirected.outcome, 'stopped');
  assert.equal(redirected.queueRedirect, true);
  await poll(() => globalThis.__captured.length === beforeSnapshot + 2 && auto.status === 'idle');
  assert.deepEqual(globalThis.__captured.slice(beforeSnapshot).map(run => run.prompt), ['steer during snapshot', 'queued during snapshot']);
  assert.ok(!c.state.messages[auto.id].some(m => m.text === 'superseded during snapshot'));
  assert.ok(!Object.values(c.state.projectLeases ?? {}).length, 'steering during a checkpoint leaves no writer lease behind');

  // Writer lease: a second writer on the same repository waits; a reader does not.
  const second = agent('Second', 'auto');
  await c.startProjectTask(project.id, second.id);
  const reader = agent('Reader', 'read-only');
  await c.startProjectTask(project.id, reader.id);
  let releaseHold;
  globalThis.__hold = new Promise(resolve => { releaseHold = resolve; });
  const heldBefore = globalThis.__captured.length;
  const p1 = c.execute(auto.id, 'first', { initiation: 'user' });
  await poll(() => globalThis.__captured.length === heldBefore + 1);
  assert.equal(Object.values(c.state.projectLeases ?? {}).length, 1, 'the running writer holds the lease');
  const preparing = c.execute(second.id, 'stop before delivery', { initiation: 'user' });
  assert.throws(() => c.startTask(second.id, false), /Stop this agent/);
  assert.throws(() => c.switchTask(second.id, task(second).id), /Stop this agent/);
  assert.throws(() => c.updateBot(second.id, { permissions: 'read-only' }), /Stop this agent/);
  await assert.rejects(c.sendPrompt(second.id, 'overlapping send'), /still working/);
  await poll(() => c.state.messages[second.id].some(m => m.text.startsWith('Waiting for Builder')));
  c.interrupt(second.id);
  assert.equal((await preparing).outcome, 'stopped');
  assert.equal(second.status, 'idle');
  assert.equal(second.lastRun.outcome, 'stopped');
  assert.ok(!c.state.messages[second.id].some(m => m.text === 'stop before delivery'), 'stopping preparation leaves delivery uncommitted');
  assert.equal(Object.values(c.state.projectLeases ?? {}).length, 1, 'the stopped waiter leaves the running writer’s lease held');
  const p2 = c.execute(second.id, 'second', { initiation: 'user' });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(globalThis.__captured.length, heldBefore + 1, 'second writer waits for the lease');
  globalThis.__hold = null; releaseHold();
  await p1; await p2;
  assert.equal(globalThis.__captured.length, heldBefore + 2, 'second writer runs after the first finishes');
  assert.ok(!Object.values(c.state.projectLeases ?? {}).length, 'all leases released');
  // Area claims: disjoint worktree writers run in parallel; an overlapping claim waits.
  const claimA = agent('ClaimA', 'auto');
  await c.startProjectTask(project.id, claimA.id, ['src/auth']);
  const claimB = agent('ClaimB', 'auto');
  await c.startProjectTask(project.id, claimB.id, ['docs']);
  const claimC = agent('ClaimC', 'auto');
  await c.startProjectTask(project.id, claimC.id, ['src']);
  let releaseClaimHold;
  globalThis.__hold = new Promise(resolve => { releaseClaimHold = resolve; });
  const claimBefore = globalThis.__captured.length;
  const ca = c.execute(claimA.id, 'claim a', { initiation: 'user' });
  await poll(() => globalThis.__captured.length === claimBefore + 1);
  const cb = c.execute(claimB.id, 'claim b', { initiation: 'user' });
  await poll(() => globalThis.__captured.length === claimBefore + 2);
  assert.equal(Object.values(c.state.projectLeases ?? {}).length, 2, 'disjoint claims run in parallel');
  const cc = c.execute(claimC.id, 'claim c', { initiation: 'user' });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(globalThis.__captured.length, claimBefore + 2, 'an overlapping claim waits');
  globalThis.__hold = null; releaseClaimHold();
  await ca; await cb; await cc;
  assert.equal(globalThis.__captured.length, claimBefore + 3, 'the waiting claim runs once the overlap clears');
  assert.ok(!Object.values(c.state.projectLeases ?? {}).length, 'all claims released');
  assert.deepEqual(task(claimA).claims, ['src/auth'], 'claims stay on the task for the next run');

  // Ticket tasks bind to their project and execute in a worktree.
  const worker = agent('Worker', 'auto');
  c.startTask(worker.id, false); // sync the fresh session with the permissions set above
  const ticket = c.tickets.add({ title: 'Fix login', projectId: project.id, status: 'todo', assigneeId: worker.id }, 'user');
  assert.equal(c.sendTicket(ticket.id), 'queued');
  await poll(() => globalThis.__captured.some(x => x.bot.id === worker.id));
  const ticketTask = worker.sessions.find(s => s.contract?.ticketId === ticket.id);
  assert.equal(ticketTask.projectId, project.id);
  assert.equal(ticketTask.workspace.mode, 'git-worktree');

  // Composer binding (@project / Work in): setTaskProject binds scheduling, not just trust.
  const bound = agent('Bound', 'auto');
  c.startTask(bound.id, false); // sync the fresh session with the permissions set above
  await c.setTaskProject(bound.id, project.id);
  assert.equal(task(bound).projectId, project.id, 'binding a task to a project schedules it in that project');
  const boundCtx = await capture(bound);
  assert.equal(boundCtx.bot.cwd, task(bound).workspace.executionPath, 'a composer-bound task runs in its worktree');
  c.runs.set(bound.id, { id: 'fake', taskSessionId: task(bound).id, abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map(), uiDrafts: [], notifications: 0, memoryWrites: 0, sends: 0, mentioned: new Set() });
  assert.match(c.claimAreas(bound.id, ['src/api']), /Claimed src\/api/);
  assert.deepEqual(task(bound).claims, ['src/api'], 'claim_areas records the areas on the task');
  assert.throws(() => c.claimAreas(bound.id, ['../outside']), /inside the project/);
  c.runs.delete(bound.id);
  await c.discardTaskWorkspace(bound.id); // a task with a worktree must merge or discard before unbinding
  await c.setTaskProject(bound.id, null);
  assert.equal(task(bound).projectId, undefined, 'unbinding clears project scheduling');
  assert.equal(task(bound).claims, undefined, 'unbinding clears claims');
  // Structured delegation: a project task splits off a parallel subtask (own worktree and
  // claims, supervised by the delegator) without handing over the delegator's own task.
  const boss = agent('Boss', 'auto');
  await c.startProjectTask(project.id, boss.id);
  await capture(boss);
  const bossWorktree = task(boss).workspace.worktreePath;
  const bee = agent('Bee', 'auto');
  c.startTask(bee.id, false); // sync the fresh session with the permissions set above
  const fakeRun = { id: 'boss-run', taskSessionId: task(boss).id, abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map(), uiDrafts: [], notifications: 0, memoryWrites: 0, sends: 0, mentioned: new Set(), collaboration: c.collaboration.root(boss, task(boss), c.writableFolders(boss)) };
  c.runs.set(boss.id, fakeRun);
  const delegated = await c.delegateTask(boss.id, { agent: 'Bee', objective: 'Build the API endpoints', deliverable: 'API endpoints', scope: 'REST handlers for login', interfaces: 'src/api, docs/api.md', acceptance: 'Endpoint tests pass', areas: ['src/api'] });
  assert.match(delegated, /Delegated "API endpoints" to Bee/);
  c.runs.delete(boss.id);
  const sub = bee.sessions.find(s => s.contract?.deliverable === 'API endpoints');
  assert.ok(sub, 'the recipient got a structured subtask');
  assert.equal(sub.projectId, project.id);
  assert.equal(sub.workspaceMode, 'worktree');
  assert.equal(sub.workspace, undefined, 'the delegator keeps its worktree; the subtask gets its own on first run');
  assert.equal(task(boss).workspace.worktreePath, bossWorktree, 'the delegator task is untouched');
  assert.deepEqual(sub.claims, ['src/api']);
  assert.equal(sub.contract.ownerId, bee.id);
  assert.equal(sub.contract.coordinatorId, boss.id, 'the delegator supervises the subtask');
  assert.equal(sub.contract.fromSessionId, task(boss).id, 'the subtask links back to the delegating task');
  assert.equal(sub.contract.progress.state, 'queued');
  await poll(() => globalThis.__captured.some(x => x.bot.id === bee.id), 8000);
  assert.ok(sub.workspace?.worktreePath && sub.workspace.worktreePath !== bossWorktree, 'the subtask runs in its own worktree');
  assert.equal(c.listWork(boss.id).find(w => w.sessionId === sub.id)?.fromSessionId, task(boss).id, 'list_work shows the delegation link');
  // Delegation validates: no self-delegation, and only from a project task.
  c.runs.set(boss.id, fakeRun);
  await assert.rejects(c.delegateTask(boss.id, { agent: 'Boss', objective: 'Loop back' }), /That's you/);
  c.runs.delete(boss.id);
  const plain = agent('Plain', 'auto');
  c.runs.set(plain.id, { ...fakeRun, id: 'plain-run', taskSessionId: task(plain).id, collaboration: c.collaboration.root(plain, task(plain), []) });
  await assert.rejects(c.delegateTask(plain.id, { agent: 'Bee', objective: 'Nowhere' }), /project task/);
  c.runs.delete(plain.id);
  // Instruction-file policy: the project setting resolves for its instruction files only,
  // and the shared decision denies (never), forces a prompt (ask) or leaves edits alone (allow).
  const policyRoot = task(auto).workspace.executionPath;
  project.instructionFilePolicy = 'never';
  assert.equal(c.instructionEditPolicy(auto, path.join(policyRoot, 'AGENTS.md')), 'never');
  assert.equal(c.instructionEditPolicy(auto, path.join(policyRoot, 'docs', 'CLAUDE.md')), 'never', 'nested instruction files count');
  assert.equal(c.instructionEditPolicy(auto, path.join(policyRoot, 'src', 'readme.md')), undefined, 'other files are not governed');
  assert.equal(c.instructionEditPolicy(auto, path.join(outside, 'AGENTS.md')), undefined, 'files outside the project are not governed');
  project.instructionFilePolicy = 'ask';
  assert.equal(c.instructionEditPolicy(auto, path.join(policyRoot, 'CLAUDE.md')), 'ask');
  project.instructionFilePolicy = 'ask'; // restore the fixture default for later checks
  assert.equal(risk.instructionEditDecision('never', 'Edit', { file_path: path.join(policyRoot, 'AGENTS.md') }), 'deny');
  assert.equal(risk.instructionEditDecision('ask', 'Write', { file_path: path.join(policyRoot, 'CLAUDE.md') }), 'ask');
  assert.equal(risk.instructionEditDecision('allow', 'Edit', { file_path: path.join(policyRoot, 'AGENTS.md') }), undefined);
  assert.equal(risk.instructionEditDecision('never', 'Read', { file_path: path.join(policyRoot, 'AGENTS.md') }), undefined, 'reading is not editing');
  assert.equal(risk.instructionEditDecision('never', 'Bash', { command: 'sed -i s/a/b/ AGENTS.md' }), 'deny');
  assert.equal(risk.instructionEditDecision('ask', 'Bash', { command: 'echo rules > CLAUDE.md' }), 'ask');
  assert.equal(risk.instructionEditDecision('never', 'Bash', { command: 'cat AGENTS.md' }), undefined, 'reading by shell is not editing');
  assert.equal(risk.instructionEditDecision('never', 'Bash', { command: 'echo hi > readme.md' }), undefined);
  // Boundary: a tampered workspace outside Relay's store fails closed.
  const rogue = agent('Rogue', 'auto');
  await c.startProjectTask(project.id, rogue.id);
  await capture(rogue);
  fs.mkdirSync(path.join(outside, 'elsewhere'));
  task(rogue).workspace = { ...task(rogue).workspace, worktreePath: path.join(outside, 'elsewhere'), executionPath: path.join(outside, 'elsewhere') };
  await assert.rejects(capture(rogue), /worktree|workspace|boundary/i);

  // Remote (SSH) project tasks: scheduled on the project without folder trust or a worktree, gated by the
  // per-agent SSH grant, steered to ssh_exec, and serialized by the SSH writer lease.
  const sshConn = await c.connections.save({ name: 'Remote app', transport: 'ssh', ssh: { host: 'example.test', username: 'josh' }, enabled: true });
  const remoteProject = await c.projects.save({ name: 'RemoteProj', path: '/srv/app', instructions: 'Run the checks.', instructionFilePolicy: 'ask', location: { type: 'ssh', connectionId: sshConn.id } });
  assert.equal(c.projects.resourceKey(remoteProject).includes('example.test'), true, 'remote lease identity is server + folder');
  const remoteAgent = agent('RemoteWorker', 'auto');
  await assert.rejects(c.startProjectTask(remoteProject.id, remoteAgent.id), /doesn't have access/, 'an ungranted agent cannot start a remote task');
  c.connections.setAccess(remoteAgent.id, sshConn.id, true);
  c.setMcp({ urlFor: () => 'http://127.0.0.1/mcp/test' }); // Relay's MCP endpoint, as in the running app, so relay instructions reach the runtime.
  const remoteStarted = await c.startProjectTask(remoteProject.id, remoteAgent.id);
  assert.equal(task(remoteAgent).id, remoteStarted.sessionId);
  assert.equal(task(remoteAgent).projectId, remoteProject.id, 'remote task is scheduled on its project');
  assert.equal(task(remoteAgent).trustedProjectId, undefined, 'remote task has no local folder trust');
  assert.equal(task(remoteAgent).workspaceMode, undefined, 'remote task has no worktree');
  const remoteCtx = await capture(remoteAgent);
  const remoteInstructions = remoteCtx.relay?.instructions ?? remoteCtx.bot.instructions;
  assert.match(remoteInstructions, /ssh_exec/, 'remote task instructions steer the agent to ssh_exec');
  assert.match(remoteInstructions, /\/srv\/app/, 'remote task instructions name the remote folder');
  assert.equal(task(remoteAgent).workspace, undefined, 'remote run creates no local workspace');
  assert.ok(!Object.values(c.state.projectLeases ?? {}).length, 'remote lease released when the run ends');
  // Revoking the grant fails the next run closed, before any runtime starts.
  c.connections.setAccess(remoteAgent.id, sshConn.id, false);
  await assert.rejects(capture(remoteAgent), /doesn't have access/, 'a revoked grant stops a remote run');
  c.connections.setAccess(remoteAgent.id, sshConn.id, true);
  // Writer lease: a second granted writer waits for the first; both claim the whole remote project.
  const remoteSecond = agent('RemoteSecond', 'auto');
  c.connections.setAccess(remoteSecond.id, sshConn.id, true);
  await c.startProjectTask(remoteProject.id, remoteSecond.id);
  let releaseRemoteHold;
  globalThis.__hold = new Promise(resolve => { releaseRemoteHold = resolve; });
  const remoteBefore = globalThis.__captured.length;
  const rp1 = c.execute(remoteAgent.id, 'remote first', { initiation: 'user' });
  await poll(() => globalThis.__captured.length === remoteBefore + 1);
  assert.equal(Object.values(c.state.projectLeases ?? {}).length, 1, 'the running remote writer holds the lease');
  const rp2 = c.execute(remoteSecond.id, 'remote second', { initiation: 'user' });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(globalThis.__captured.length, remoteBefore + 1, 'second remote writer waits for the lease');
  globalThis.__hold = null; releaseRemoteHold();
  await rp1; await rp2;
  assert.equal(globalThis.__captured.length, remoteBefore + 2, 'second remote writer runs after the first finishes');
  assert.ok(!Object.values(c.state.projectLeases ?? {}).length, 'remote leases released');
  // Area claims and worktree delegation refuse remote tasks explicitly.
  const remoteRun = { id: 'remote-run', taskSessionId: task(remoteAgent).id, abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map(), uiDrafts: [], notifications: 0, memoryWrites: 0, sends: 0, mentioned: new Set(), collaboration: c.collaboration.root(remoteAgent, task(remoteAgent), c.writableFolders(remoteAgent)) };
  c.runs.set(remoteAgent.id, remoteRun);
  assert.throws(() => c.claimAreas(remoteAgent.id, ['src']), /remote project task claims the whole project/i);
  await assert.rejects(c.delegateTask(remoteAgent.id, { agent: 'RemoteSecond', objective: 'Split this' }), /remote work can't be split/);
  c.runs.delete(remoteAgent.id);
  // Composer binding: setTaskProject binds and unbinds a remote project without folder trust.
  const remoteBound = agent('RemoteBound', 'auto');
  c.startTask(remoteBound.id, false);
  await assert.rejects(c.setTaskProject(remoteBound.id, remoteProject.id), /doesn't have access/);
  c.connections.setAccess(remoteBound.id, sshConn.id, true);
  await c.setTaskProject(remoteBound.id, remoteProject.id);
  assert.equal(task(remoteBound).projectId, remoteProject.id, 'composer binding schedules a remote task');
  assert.equal(task(remoteBound).trustedProjectId, undefined);
  await c.setTaskProject(remoteBound.id, null);
  assert.equal(task(remoteBound).projectId, undefined, 'unbinding clears remote scheduling');

  // Restart reconciliation: leases saved with no live run are dropped by a new Coordinator.
  c.state.projectLeases = { stale: { projectId: project.id, resourceKey: 'stale', botId: auto.id, sessionId: task(auto).id, acquiredAt: Date.now(), expiresAt: Date.now() + 600000 } };
  c.projects.touch(project.id); // persists state, as a crash after a state save would leave it
  const restarted = new Coordinator(async () => ({ response: 1 }));
  assert.deepEqual(restarted.state.projectLeases ?? {}, {}, 'startup drops leases with no live run');
  restarted.closeMemory?.();

  console.log('project-execution: all checks passed');
} finally {
  c.closeMemory?.();
  for (const b of c.state.bots) for (const s of b.sessions ?? []) if (s.workspace?.mode === 'git-worktree') await c.projects.removeWorktree(s.workspace).catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
}
