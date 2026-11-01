// Task binding to a trusted project folder, peer-run authority and the resulting approval decisions.
// Real Coordinator and real Claude Code adapter callback; the vendor SDK and runtime registry are mocked.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'task-trust-'));
globalThis.__rolesProfile = dir;
globalThis.__captured = [];
globalThis.__sdkOptions = [];
const stub = `const adapter={run:async ctx=>{globalThis.__captured.push(ctx)}};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {saveState} from './src/main/store'; export {claudeCodeAdapter as realClaude} from './src/main/adapters/claude-code'; export {RELAY_TOOLS} from './src/main/adapters/types';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: 'sdk', namespace: 'offline' }));
    // Only the coordinator's runtime registry is stubbed; the exported Claude adapter is the real one.
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, a => a.importer.endsWith('coordinator.ts') ? { path: 'adapters', namespace: 'offline' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'offline' }, a => ({ loader: 'js', contents: a.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : a.path === 'sdk' ? 'export function query({options}){globalThis.__sdkOptions.push(options);return (async function*(){yield {type:"result",subtype:"success"}})()}' : stub }));
  } }],
});
const { Coordinator, saveState, realClaude, RELAY_TOOLS } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));

let c = new Coordinator(async () => ({ response: 1 }));
c.state.skillSources = [];
// Project folders live outside this repository: inside it, Git projects would get task worktrees, which Relay refuses to nest in the repo.
const fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-task-trust-'));
const projectPath = path.join(fixtures, 'project'); fs.mkdirSync(path.join(projectPath, 'src'), { recursive: true });
const file = path.join(projectPath, 'src', 'a.ts'); fs.writeFileSync(file, 'x');
const outside = path.join(fixtures, 'outside'); fs.mkdirSync(outside);
const otherPath = path.join(fixtures, 'other'); fs.mkdirSync(otherPath);
const project = await c.projects.save({ name: 'Trusted', path: projectPath, instructions: '', instructionFilePolicy: 'ask' });
const other = await c.projects.save({ name: 'Other', path: otherPath, instructions: '', instructionFilePolicy: 'ask' });
const agent = (name, permissions, runtime = 'claude-code') => {
  const { id } = c.createBot({ name, runtime });
  const b = c.state.bots.find(x => x.id === id); b.permissions = permissions; return b;
};
const task = b => b.sessions.find(s => s.id === b.activeSessionId);
const capture = async b => { globalThis.__captured.length = 0; await c.execute(b.id, 'work', { initiation: 'user' }); return globalThis.__captured.at(-1); };
async function decisions(ctx, calls) {
  let prompts = 0;
  await realClaude.run({ ...ctx, signal: new AbortController().signal, emit() {}, relay: undefined, requestApproval: async () => { prompts++; return false; } });
  const options = globalThis.__sdkOptions.at(-1), out = {};
  for (const [label, tool, input] of calls) {
    const before = prompts, r = await options.canUseTool(tool, input);
    out[label] = prompts > before ? 'ask' : r.behavior;
  }
  return out;
}
const calls = [
  ['read', 'Read', { file_path: file }],
  ['grep', 'Grep', { path: projectPath, pattern: 'x' }],
  ['edit', 'Edit', { file_path: file, old_string: 'x', new_string: 'y' }],
  ['edit outside', 'Edit', { file_path: path.join(outside, 'b.ts'), old_string: 'x', new_string: 'y' }],
  ['test', 'Bash', { command: 'npm test' }],
  ['push', 'Bash', { command: 'git push' }],
  ['rm', 'Bash', { command: 'rm -rf dist' }],
];

try {
  // Binding needs valid, user-given trust on a local project.
  const auto = agent('AutoAgent', 'auto');
  await assert.rejects(c.setTaskProject(auto.id, project.id), /Trust the Trusted folder first/);
  await c.projectTrust.confirm(project.id);
  await assert.rejects(c.setTaskProject(auto.id, 'missing'), /Project not found/);

  // A plain user task gets nothing from trust until the user binds it.
  let ctx = await capture(auto);
  assert.equal(ctx.projectReadAllowed(file), false, 'unbound task does not use project trust');
  await c.setTaskProject(auto.id, project.id);
  assert.equal(task(auto).trustedProjectId, project.id);
  assert.match(c.state.messages[auto.id].at(-1).text, /works in the trusted Trusted folder/);
  ctx = await capture(auto);
  assert.equal(ctx.projectReadAllowed(file), true, 'bound task reads the trusted folder');
  assert.ok(ctx.writableFolders().includes(project.folderTrust.root), 'Auto may edit inside the trusted root');
  assert.deepEqual(await decisions(ctx, calls), { read: 'allow', grep: 'allow', edit: 'allow', 'edit outside': 'ask', test: 'allow', push: 'ask', rm: 'ask' });

  // Standard: reads are free, edits and commands ask; the instructions no longer tell the agent to ask itself.
  const standard = agent('StandardAgent', 'standard');
  await c.setTaskProject(standard.id, project.id);
  ctx = await capture(standard);
  assert.doesNotMatch(ctx.bot.instructions, /Ask before/);
  assert.match(ctx.bot.instructions, /Relay asks the user for you/);
  assert.deepEqual(await decisions(ctx, calls), { read: 'allow', grep: 'allow', edit: 'ask', 'edit outside': 'ask', test: 'ask', push: 'ask', rm: 'ask' });

  // Read-only stays read-only.
  const reader = agent('Reader', 'read-only');
  await c.setTaskProject(reader.id, project.id);
  ctx = await capture(reader);
  const ro = await decisions(ctx, calls);
  assert.equal(ro.read, 'allow');
  for (const k of ['edit', 'test', 'push']) assert.equal(ro[k], 'deny');

  // A ticket from another project makes the binding ambiguous, so trust does not apply.
  const ticket = c.tickets.add({ title: 'Elsewhere', projectId: other.id, assigneeId: standard.id }, 'user');
  task(standard).contract = { ownerId: standard.id, deliverable: 'Elsewhere', ticketId: ticket.id, scope: 'x' };
  assert.equal(c.trustedProjectRead(standard, file), false, 'conflicting ticket project disables trust');
  delete task(standard).contract;

  // New tasks keep the binding; clearing it ends access.
  c.startTask(auto.id, false);
  assert.equal(task(auto).trustedProjectId, project.id, 'new task keeps the project');
  assert.equal(c.trustedProjectRead(auto, file), true);
  await c.setTaskProject(auto.id, null);
  assert.equal(c.trustedProjectRead(auto, file), false, 'clearing the binding ends access');
  await c.setTaskProject(auto.id, project.id);

  // Busy agents cannot be rebound.
  c.runs.set(auto.id, { id: 'busy', taskSessionId: task(auto).id, abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map() });
  await assert.rejects(c.setTaskProject(auto.id, null), /Stop this agent/);
  c.runs.delete(auto.id);

  // Revocation stops a running bound task, even with no ticket.
  const run = { id: 'r', taskSessionId: task(auto).id, abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map() };
  c.runs.set(auto.id, run);
  await c.projectTrust.revoke(project.id);
  assert.equal(run.abort.signal.aborted, true, 'revocation aborts bound runs');
  c.runs.delete(auto.id);
  assert.equal(c.trustedProjectRead(auto, file), false);
  await assert.rejects(c.setTaskProject(standard.id, project.id), /Trust the Trusted folder first/);
  await c.projectTrust.confirm(project.id);
  assert.equal(c.trustedProjectRead(auto, file), true, 'renewed trust applies to the still-bound task');

  // Peer runs: Auto sender -> Auto receiver keeps Auto; the receiver keeps its private workspace and gets the
  // project only when the sender's folders include it.
  const receiver = agent('Receiver', 'auto');
  await c.setTaskProject(receiver.id, project.id);
  const peer = (from, to) => {
    const ceiling = { permissions: c.executionBot(from).permissions, folders: c.writableFolders(from), connections: [] };
    c.runs.set(to.id, { id: 'p', taskSessionId: task(to).id, abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map(), ceiling });
    try { return { permissions: c.executionBot(to).permissions, writable: c.writableFolders(to), read: c.trustedProjectRead(to, file) }; }
    finally { c.runs.delete(to.id); }
  };
  let r = peer(auto, receiver);
  assert.equal(r.permissions, 'auto', 'Auto -> Auto stays Auto');
  assert.ok(r.writable.includes(c.workingFolder(receiver)), 'receiver keeps its own workspace');
  assert.ok(r.writable.includes(project.folderTrust.root) && r.read, 'same trusted project on both sides');
  const unbound = agent('UnboundSender', 'auto');
  r = peer(unbound, receiver);
  assert.equal(r.permissions, 'auto');
  assert.ok(!r.writable.includes(project.folderTrust.root) && !r.read, 'sender without the project cannot extend it');
  assert.equal(peer(standard, receiver).permissions, 'standard', 'Standard sender caps the receiver');
  assert.equal(peer(reader, receiver).permissions, 'read-only', 'read-only sender caps the receiver');
  receiver.cwd = outside;
  assert.equal(peer(auto, receiver).permissions, 'standard', 'a chosen working folder outside the sender ceiling still downgrades');
  delete receiver.cwd;

  // Restart: the binding is durable and trust is rechecked live.
  saveState(c.state, true); c.closeMemory();
  c = new Coordinator(async () => ({ response: 1 })); c.state.skillSources = [];
  const restored = c.state.bots.find(b => b.id === auto.id);
  assert.equal(task(restored).trustedProjectId, project.id);
  assert.equal(c.trustedProjectRead(restored, file), true, 'binding survives restart');

  // Coordination tools that read or report the agent's own work don't prompt, nor do tickets (Relay enforces their
  // rules itself; see test-ticket-permissions). Review acceptance and contract changes still ask.
  for (const tool of ['list_work', 'list_tickets', 'manage_ticket', 'report_work']) assert.ok(RELAY_TOOLS.includes(tool), tool);
  for (const tool of ['review_work', 'set_task_contract']) assert.ok(!RELAY_TOOLS.includes(tool), tool);

  console.log('task trust: all checks passed');
} finally {
  c.closeMemory?.();
  for (const d of [dir, fixtures]) fs.rmSync(d, { recursive: true, force: true });
}
