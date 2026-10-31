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
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export * as leases from './src/main/projectLeases';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, a => a.importer.endsWith('coordinator.ts') ? { path: 'adapters', namespace: 'offline' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'offline' }, a => ({ loader: 'js', contents: a.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : stub }));
  } }],
});
const { Coordinator, leases } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));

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
  // Lease primitives: one writer per repository, release, orphan reconciliation.
  const state = { bots: [{ id: 'b1', sessions: [{ id: 's1' }] }], projectLeases: {} };
  const first = leases.acquireProjectLease(state, { projectId: project.id, resourceKey: 'repo-key', botId: 'b1', sessionId: 's1', now: 1000 });
  assert.equal(first.resourceKey, 'repo-key');
  assert.throws(() => leases.acquireProjectLease(state, { projectId: project.id, resourceKey: 'repo-key', botId: 'b2', sessionId: 's2', now: 1001 }), /already writing/);
  assert.equal(leases.acquireProjectLease(state, { projectId: project.id, resourceKey: 'repo-key', botId: 'b1', sessionId: 's1', now: 1002 }).botId, 'b1', 'the holder can renew');
  leases.releaseProjectLease(state, 'repo-key', 'b2', 's2');
  assert.ok(state.projectLeases['repo-key'], 'only the holder releases');
  leases.releaseProjectLease(state, 'repo-key', 'b1', 's1');
  assert.equal(state.projectLeases['repo-key'], undefined);
  state.projectLeases['repo-key'] = { projectId: project.id, resourceKey: 'repo-key', botId: 'gone', sessionId: 'nope', acquiredAt: 1, expiresAt: 2 };
  leases.reconcileProjectLeases(state, 5000);
  assert.deepEqual(state.projectLeases, {}, 'expired/missing-holder leases are reconciled away');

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
  const p2 = c.execute(second.id, 'second', { initiation: 'user' });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(globalThis.__captured.length, heldBefore + 1, 'second writer waits for the lease');
  globalThis.__hold = null; releaseHold();
  await p1; await p2;
  assert.equal(globalThis.__captured.length, heldBefore + 2, 'second writer runs after the first finishes');
  assert.ok(!Object.values(c.state.projectLeases ?? {}).length, 'all leases released');

  // Ticket tasks bind to their project and execute in a worktree.
  const worker = agent('Worker', 'auto');
  c.startTask(worker.id, false); // sync the fresh session with the permissions set above
  const ticket = c.tickets.add({ title: 'Fix login', projectId: project.id, status: 'todo', assigneeId: worker.id }, 'user');
  assert.equal(c.sendTicket(ticket.id), 'queued');
  await poll(() => globalThis.__captured.some(x => x.bot.id === worker.id));
  const ticketTask = worker.sessions.find(s => s.contract?.ticketId === ticket.id);
  assert.equal(ticketTask.projectId, project.id);
  assert.equal(ticketTask.workspace.mode, 'git-worktree');

  // Boundary: a tampered workspace outside Relay's store fails closed.
  const rogue = agent('Rogue', 'auto');
  await c.startProjectTask(project.id, rogue.id);
  await capture(rogue);
  fs.mkdirSync(path.join(outside, 'elsewhere'));
  task(rogue).workspace = { ...task(rogue).workspace, worktreePath: path.join(outside, 'elsewhere'), executionPath: path.join(outside, 'elsewhere') };
  await assert.rejects(capture(rogue), /worktree|workspace|boundary/i);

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
