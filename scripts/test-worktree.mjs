// Task worktrees: creation on the first run, execution folder and folder limits, review, merge, conflicts, discard,
// continuation and handoff. Real Coordinator, real Git in a temporary repository, real Claude Code adapter callback
// (vendor SDK and runtime registry mocked).
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'worktree-'));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-worktree-'));
globalThis.__rolesProfile = dir;
globalThis.__captured = [];
globalThis.__sdkOptions = [];
const stub = `const adapter={run:async ctx=>{globalThis.__captured.push(ctx)}};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {claudeCodeAdapter as realClaude} from './src/main/adapters/claude-code';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: 'sdk', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, a => a.importer.endsWith('coordinator.ts') ? { path: 'adapters', namespace: 'offline' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'offline' }, a => ({ loader: 'js', contents: a.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : a.path === 'sdk' ? 'export function query({options}){globalThis.__sdkOptions.push(options);return (async function*(){yield {type:"result",subtype:"success"}})()}' : stub }));
  } }],
});
const { Coordinator, realClaude } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const repo = path.join(outside, 'repo'); fs.mkdirSync(repo);
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Relay Test'); git(repo, 'config', 'core.autocrlf', 'false');
fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'initial');
const plain = path.join(outside, 'plain'); fs.mkdirSync(plain);

const c = new Coordinator(async () => ({ response: 1 }));
c.state.skillSources = [];
const project = await c.projects.save({ name: 'Repo', path: repo, instructions: '', instructionFilePolicy: 'ask' });
const plainProject = await c.projects.save({ name: 'Plain', path: plain, instructions: '', instructionFilePolicy: 'ask' });
await c.projectTrust.confirm(project.id); await c.projectTrust.confirm(plainProject.id);
const agent = (name, permissions) => {
  const { id } = c.createBot({ name, runtime: 'claude-code' });
  const b = c.state.bots.find(x => x.id === id); b.permissions = permissions; return b;
};
const task = b => b.sessions.find(s => s.id === b.activeSessionId);
const capture = async b => { globalThis.__captured.length = 0; await c.execute(b.id, 'work', { initiation: 'user' }); return globalThis.__captured.at(-1); };
const lastEvent = b => c.state.messages[b.id].filter(m => m.role === 'event').at(-1).text;
async function decide(ctx, tool, input) {
  let asked = false;
  await realClaude.run({ ...ctx, signal: new AbortController().signal, emit() {}, relay: undefined, requestApproval: async () => { asked = true; return false; } });
  const r = await globalThis.__sdkOptions.at(-1).canUseTool(tool, input);
  return asked ? 'ask' : r.behavior;
}
const branchExists = branch => { try { git(repo, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`); return true; } catch { return false; } };

try {
  const auto = agent('Builder', 'auto');
  await assert.rejects(c.setTaskProject(auto.id, plainProject.id, 'worktree'), /isn't a Git repository/);
  await c.setTaskProject(auto.id, project.id, 'worktree');
  assert.equal(task(auto).workspaceMode, 'worktree');
  assert.equal(task(auto).workspace, undefined, 'created lazily on the next run');
  await assert.rejects(c.taskWorkspaceChanges(auto.id), /no worktree yet/);

  // First run creates the worktree and runs the agent there.
  let ctx = await capture(auto);
  const ws = task(auto).workspace;
  assert.equal(ws.mode, 'git-worktree');
  assert.equal(ctx.bot.cwd, ws.executionPath, 'the runtime works in the worktree');
  assert.ok(ws.worktreePath.startsWith(path.join(dir, 'relay', 'project-workspaces')), 'worktrees live in Relay\'s store');
  assert.equal(git(ws.worktreePath, 'symbolic-ref', '--short', 'HEAD'), ws.branch);
  assert.match(lastEvent(auto), /Created a worktree for this task/);
  assert.ok(ctx.writableFolders().includes(ws.executionPath), 'Auto may edit its worktree');
  assert.ok(!ctx.writableFolders().includes(project.folderTrust.root), 'the shared checkout is not writable');
  assert.equal(ctx.projectReadAllowed(path.join(repo, 'a.txt')), true, 'the shared checkout stays readable');
  // Folder instructions travel with Relay's MCP tools, which this harness doesn't start.
  assert.match(c.folderInstructions(auto), /own Git worktree of Repo/);
  assert.match(c.folderInstructions(auto), /never push, merge or switch branches/);
  assert.equal(await decide(ctx, 'Edit', { file_path: path.join(ws.executionPath, 'a.txt'), old_string: 'one', new_string: 'two' }), 'allow');
  assert.equal(await decide(ctx, 'Edit', { file_path: path.join(repo, 'a.txt'), old_string: 'one', new_string: 'two' }), 'ask', 'edits to the shared checkout still ask');
  ctx = await capture(auto);
  assert.equal(task(auto).workspace.worktreePath, ws.worktreePath, 'later runs reuse the same worktree');

  // Review: committed and uncommitted changes plus new files.
  fs.writeFileSync(path.join(ws.worktreePath, 'a.txt'), 'two\n');
  fs.writeFileSync(path.join(ws.worktreePath, 'b.txt'), 'new\n');
  const changes = await c.taskWorkspaceChanges(auto.id);
  assert.deepEqual(changes.files, [{ status: 'M', path: 'a.txt' }]);
  assert.deepEqual(changes.untracked, ['b.txt']);
  assert.match(changes.diff, /-one\n\+two/);

  // A worktree must be merged or discarded before the task changes projects or modes.
  await assert.rejects(c.setTaskProject(auto.id, project.id, 'shared'), /Merge or discard/);
  await assert.rejects(c.setTaskProject(auto.id, null), /Merge or discard/);

  // Merge needs an idle agent, then lands in the checkout and removes the worktree.
  c.runs.set(auto.id, { id: 'busy', taskSessionId: task(auto).id, abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map() });
  await assert.rejects(c.mergeTaskWorkspace(auto.id), /Stop this agent/);
  c.runs.delete(auto.id);
  const merged = await c.mergeTaskWorkspace(auto.id);
  assert.match(merged, /Merged 1 commit from relay\/task\/[0-9a-f]+ into main/);
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'two\n');
  assert.equal(fs.readFileSync(path.join(repo, 'b.txt'), 'utf8'), 'new\n');
  assert.match(git(repo, 'log', '-1', '--format=%s'), /^Merge relay\/task\//);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.ok(!fs.existsSync(ws.worktreePath) && !branchExists(ws.branch), 'worktree and branch removed');
  assert.equal(task(auto).workspace, undefined);
  assert.equal(task(auto).workspaceMode, 'worktree', 'the task keeps working in worktrees');

  // The next run starts a fresh worktree from the merged commit.
  await capture(auto);
  const ws2 = task(auto).workspace;
  assert.notEqual(ws2.worktreePath, ws.worktreePath);
  assert.equal(ws2.baseCommit, git(repo, 'rev-parse', 'HEAD'));

  // Conflicts abort cleanly: checkout untouched, worktree kept for the agent to fix.
  fs.writeFileSync(path.join(repo, 'a.txt'), 'main side\n'); git(repo, 'commit', '-q', '-am', 'main change');
  const head = git(repo, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(ws2.worktreePath, 'a.txt'), 'task side\n');
  await assert.rejects(c.mergeTaskWorkspace(auto.id), /conflicts, so nothing was merged/);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
  assert.equal(git(repo, 'status', '--porcelain'), '', 'no half-finished merge left behind');
  assert.ok(fs.existsSync(ws2.worktreePath) && task(auto).workspace, 'worktree retained after a conflict');

  // Discard removes the worktree and branch without touching the checkout.
  assert.match(await c.discardTaskWorkspace(auto.id), /Discarded the worktree/);
  assert.ok(!fs.existsSync(ws2.worktreePath) && !branchExists(ws2.branch));
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head);

  // Removal never touches folders outside Relay's store.
  await assert.rejects(c.projects.removeWorktree({ ...ws2, worktreePath: path.join(outside, ws2.id) }), /outside Relay/);

  // A continuation takes the worktree over; a plain new task starts its own.
  await capture(auto);
  const ws3 = task(auto).workspace;
  const before = task(auto);
  c.startTask(auto.id, true);
  assert.equal(task(auto).workspace.worktreePath, ws3.worktreePath, 'continuation keeps the worktree');
  assert.equal(before.workspace, undefined, 'only one task owns it');
  c.startTask(auto.id, false);
  assert.equal(task(auto).workspaceMode, 'worktree');
  assert.equal(task(auto).workspace, undefined, 'a new task gets a fresh worktree on its next run');

  // A handoff moves the worktree with the work; the sender's next worktree never collides with it.
  const sender = agent('Sender', 'auto'), receiver = agent('Receiver', 'auto');
  c.setPrimaryAgent(sender.id);
  await c.setTaskProject(sender.id, project.id, 'worktree');
  await capture(sender);
  const handed = task(sender).workspace;
  await c.userHandoffTask(sender.id, receiver.id, { objective: 'Finish the change' });
  const received = receiver.sessions.find(s => s.workspace?.worktreePath === handed.worktreePath);
  assert.ok(received, 'recipient task owns the worktree');
  assert.equal(received.workspaceMode, 'worktree');
  assert.equal(task(sender).workspace, undefined);
  await capture(sender);
  assert.notEqual(task(sender).workspace.worktreePath, handed.worktreePath, 'sender gets a fresh worktree');

  // Peer-started runs keep the recipient's own worktree writable, and never the shared checkout.
  const peer = agent('Peer', 'auto');
  await c.setTaskProject(peer.id, project.id, 'worktree');
  await capture(peer);
  const ceiling = { permissions: 'auto', folders: c.writableFolders(sender), connections: [] };
  c.runs.set(peer.id, { id: 'p', taskSessionId: task(peer).id, abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map(), ceiling });
  assert.equal(c.executionBot(peer).permissions, 'auto');
  assert.deepEqual(c.writableFolders(peer), [task(peer).workspace.executionPath]);
  c.runs.delete(peer.id);

  // Read-only agents read the shared checkout; no worktree is created for them.
  const reader = agent('Reader', 'read-only');
  await c.setTaskProject(reader.id, project.id, 'worktree');
  ctx = await capture(reader);
  assert.equal(task(reader).workspace, undefined);
  assert.equal(ctx.projectReadAllowed(path.join(repo, 'a.txt')), true);

  // Revoked trust stops worktree work until the user trusts the folder again.
  await c.projectTrust.revoke(project.id);
  await assert.rejects(capture(auto), /no longer trusted/);

  console.log('worktree: all checks passed');
} finally {
  c.closeMemory?.();
  for (const b of c.state.bots) for (const s of b.sessions ?? []) if (s.workspace?.mode === 'git-worktree') await c.projects.removeWorktree(s.workspace).catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
}
