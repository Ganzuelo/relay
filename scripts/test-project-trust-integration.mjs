// Slash commands: parsing, and the coordinator paths that file tickets, start tasks, and invoke skills.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'project-trust-integration-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {saveState} from './src/main/store';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
  } }],
});

const { Coordinator, saveState } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));
let answer = 0, dialogs = 0, defer;
const confirm = async options => {
  dialogs++; assert.equal(options.defaultId, 0); assert.equal(options.cancelId, 0);
  if (defer) return new Promise(resolve => { defer.resolve = resolve; });
  return { response: answer };
};
let c = new Coordinator(confirm), restarted;
c.state.skillSources = [];
const projectPath = path.join(dir, 'project'); fs.mkdirSync(projectPath);
const file = path.join(projectPath, 'file.txt'); fs.writeFileSync(file, 'fixture');
const otherPath = path.join(dir, 'other'); fs.mkdirSync(otherPath);
const project = await c.projects.save({ name: 'Trust fixture', path: projectPath, instructions: '', instructionFilePolicy: 'ask' });
try {
  assert.equal(project.folderTrust, undefined, 'legacy/new project is not silently trusted');
  await c.projectTrust.confirm(project.id);
  assert.equal(project.folderTrust, undefined, 'cancel does not create consent');
  answer = 1; await c.projectTrust.confirm(project.id);
  assert.ok(c.projects.list().find(p => p.id === project.id).folderTrustValid);
  const generation = project.folderTrust.generation;
  await c.projects.update(project.id, { name: 'Renamed fixture' });
  assert.equal(project.folderTrust.generation, generation, 'metadata edits retain consent');
  const sourceRef = c.createBot({ name: 'Source', runtime: 'codex' });
  const targetRef = c.createBot({ name: 'Target', runtime: 'codex' });
  const source = c.state.bots.find(b => b.id === sourceRef.id);
  const target = c.state.bots.find(b => b.id === targetRef.id);
  c.setPrimaryAgent(source.id);
  const ticket = c.tickets.add({ title: 'Trusted work', projectId: project.id, assigneeId: source.id }, 'user');
  const task = source.sessions.find(s => s.id === source.activeSessionId);
  task.contract = { ownerId: source.id, deliverable: 'Trusted work', ticketId: ticket.id, scope: 'Read fixture files' };
  assert.equal(c.trustedProjectRead(source, file), true);
  assert.equal(c.trustedProjectRead(target, file), false, 'unrelated task gets no access');
  const run = { taskSessionId: task.id, abort: new AbortController(), toolAbort: new AbortController(), ceiling: { folders: [otherPath], permissions: 'standard' } };
  c.runs.set(source.id, run);
  assert.equal(c.trustedProjectRead(source, file), false, 'sender folder ceiling cannot amplify');
  run.ceiling.folders = [projectPath];
  assert.equal(c.trustedProjectRead(source, file), true);
  await c.projectTrust.revoke(project.id);
  assert.equal(run.abort.signal.aborted, true, 'active runtime interrupted');
  assert.equal(run.toolAbort.signal.aborted, true, 'active Relay tools interrupted');
  assert.equal(c.trustedProjectRead(source, file), false);
  c.runs.delete(source.id);
  await c.projectTrust.confirm(project.id);
  assert.notEqual(project.folderTrust.generation, generation, 'renewal has a new generation');
  assert.equal(c.trustedProjectRead(source, file), true);
  saveState(c.state, true); c.closeMemory();
  restarted = new Coordinator(confirm); restarted.state.skillSources = [];
  const persisted = restarted.projects.get(project.id);
  const restoredSource = restarted.state.bots.find(b => b.id === source.id);
  assert.equal(restarted.trustedProjectRead(restoredSource, file), true, 'trust reused after coordinator/store restart');
  await restarted.projectTrust.revoke(project.id);
  saveState(restarted.state, true); restarted.closeMemory();
  const third = new Coordinator(confirm);
  try { assert.equal(third.projects.get(project.id).folderTrust, undefined, 'revoked consent does not resurrect'); }
  finally { third.closeMemory(); }
  // Use the live service for location-change/stale-modal tests.
  c = restarted; answer = 1;
  await c.projectTrust.confirm(project.id);
  await c.projects.update(project.id, { path: otherPath });
  assert.equal(persisted.folderTrust, undefined, 'saving another location revokes old consent');
  await c.projects.update(project.id, { path: projectPath });
  defer = {};
  const first = c.projectTrust.confirm(project.id), same = c.projectTrust.confirm(project.id);
  assert.equal(first, same, 'duplicate trust dialogs coalesce');
  await c.projects.update(project.id, { path: otherPath });
  await c.projects.update(project.id, { path: projectPath });
  defer.resolve({ response: 1 });
  await assert.rejects(first, /changed while confirmation/);
  assert.equal(persisted.folderTrust, undefined, 'stale approval cannot create consent after location roundtrip');
  defer = undefined;

  await c.projectTrust.confirm(project.id);
  const ownerRef = c.createBot({ name: 'Handoff owner', runtime: 'codex' });
  const workerRef = c.createBot({ name: 'Handoff worker', runtime: 'codex' });
  const owner = c.state.bots.find(b => b.id === ownerRef.id), worker = c.state.bots.find(b => b.id === workerRef.id);
  c.setPrimaryAgent(owner.id); c.updateBot(worker.id, { permissions: 'auto' });
  const handoffTicket = c.tickets.add({ title: 'Project trust handoff', projectId: project.id, assigneeId: owner.id }, 'user');
  owner.sessions.find(s => s.id === owner.activeSessionId).contract = {
    ownerId: owner.id, deliverable: handoffTicket.title, scope: 'Read project files', ticketId: handoffTicket.id,
  };
  c.setMcp({ urlFor: () => 'http://127.0.0.1/offline-project-trust-test' });
  let workerRead = false, workerPermissions;
  globalThis.__modelRun = async ctx => {
    if (ctx.bot.id === owner.id) await c.handoffTask(owner.id, { agent: worker.id, ticket: handoffTicket.key, objective: 'Read the trusted project files' });
    if (ctx.bot.id === worker.id) {
      workerRead = ctx.projectReadAllowed(file); workerPermissions = ctx.bot.permissions;
      c.reportWork(worker.id, { state: 'waiting', reason: 'Test review checkpoint' });
    }
  };
  await c.sendPrompt(owner.id, 'Authorize this project handoff');
  for (let i = 0; i < 200 && !workerRead; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(workerRead, true, 'real delegated adapter receives trusted project reads');
  assert.equal(workerPermissions, 'standard', 'Auto recipient retains Standard sender ceiling');
  assert.ok(!(worker.sessions.find(s => s.id === worker.activeSessionId).folders ?? []).includes(projectPath), 'trust is not copied into durable task folder grants');
  await c.projectTrust.revoke(project.id);
  assert.equal(c.trustedProjectRead(worker, file), false, 'handoff consent invalidated on revoke');
  console.log('PASS: actual task handoff reuses project consent, preserves Standard sender ceiling and loses consent on revoke. Model adapter mocked.');
  console.log('PASS: real coordinator/store trust cancel, confirm, metadata save, task isolation, sender ceiling, active revoke, restart reuse, durable revoke, location changes, dialog coalescing and stale approval. Desktop confirmation mocked.');
} finally { c.closeMemory(); restarted?.closeMemory(); }
