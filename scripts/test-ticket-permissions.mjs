// Ticket tools for delegated agents: approval decisions from the real Claude Code adapter, dispatched through the
// real Relay MCP server into the real Coordinator. Only the vendor SDK is stubbed: it applies allowedTools, then
// canUseTool, exactly as the Agent SDK does, and calls Relay tools over MCP when they are allowed.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'ticket-permissions-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async () => {};
globalThis.__sdkDrive = async () => {};
const stub = `const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export {claudeCodeAdapter as realClaude} from './src/main/adapters/claude-code';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: 'sdk', namespace: 'offline' }));
    // Only the coordinator's runtime registry is stubbed; the exported Claude adapter is the real one.
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, a => a.importer.endsWith('coordinator.ts') ? { path: 'adapters', namespace: 'offline' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'offline' }, a => ({ loader: 'js', contents: a.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : a.path === 'sdk' ? 'export function query({options}){return (async function*(){await globalThis.__sdkDrive(options);yield {type:"result",subtype:"success"}})()}' : stub }));
  } }],
});
const { Coordinator, RelayMcp, realClaude } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

const c = new Coordinator(async () => ({ response: 1 }));
c.state.skillSources = [];
const mcp = new RelayMcp(c.skills, c.connections, c.ui, c); await mcp.start(); c.setMcp(mcp);
c.updateSettings({ userName: 'Josh' });
// The project lives outside this repository, so Git worktree rules for in-repo projects don't apply to the fixture.
const fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-ticket-permissions-'));
const projectPath = path.join(fixtures, 'project'); fs.mkdirSync(projectPath);
const project = await c.projects.save({ name: 'Site', path: projectPath, instructions: '', instructionFilePolicy: 'ask' });
const agent = (name, permissions) => {
  const { id } = c.createBot({ name, runtime: 'claude-code' });
  c.updateBot(id, { permissions }); return c.state.bots.find(x => x.id === id);
};
const lead = agent('Lead', 'standard'), worker = agent('Worker', 'auto'), other = agent('Other', 'auto'), reader = agent('Reader', 'read-only');
c.setPrimaryAgent(lead.id);

// Every approval prompt is recorded and declined, so an 'ask' never lets the call through.
const prompts = [];
c.onEvent(e => {
  const a = e.type === 'message' && e.message.approval;
  if (a?.status === 'pending') { prompts.push(a.title); queueMicrotask(() => c.respondApproval(e.message.botId, a.requestId, false)); }
});

// Per-agent scripted tool calls, run inside the real adapter for each turn that agent takes.
const scripts = new Map(), results = new Map(), contexts = new Map();
globalThis.__modelRun = async ctx => {
  const steps = scripts.get(ctx.bot.id);
  if (!steps) return;
  scripts.delete(ctx.bot.id);
  contexts.set(ctx.bot.id, ctx);
  const out = {};
  globalThis.__sdkDrive = async options => {
    const client = new Client({ name: 'fake-claude', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(ctx.relay.mcpUrl)));
    try {
      for (const [label, tool, input] of steps) {
        const before = prompts.length;
        // Agent SDK order: allowedTools run without asking; everything else goes through canUseTool.
        const decision = options.allowedTools?.includes(tool) ? { behavior: 'allow' } : await options.canUseTool(tool, input);
        const asked = prompts.length > before;
        if (decision.behavior !== 'allow') { out[label] = { decision: asked ? 'ask' : 'deny' }; continue; }
        const r = tool.startsWith('mcp__relay__') ? await client.callTool({ name: tool.slice('mcp__relay__'.length), arguments: input }) : undefined;
        out[label] = { decision: asked ? 'ask' : 'allow', error: !!r?.isError, text: r?.content?.map(x => x.text).join('\n') ?? '' };
      }
    } finally { await client.close(); }
  };
  await realClaude.run(ctx);
  results.set(ctx.bot.id, out);
};
const until = async (cond, what) => { for (let i = 0; i < 400 && !cond(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(cond(), `timed out: ${what}`); };
const relay = name => `mcp__relay__${name}`;
const ticket = key => c.state.tickets.find(t => t.key === key);

try {
  const own = c.tickets.add({ title: 'Build pricing page', projectId: project.id, status: 'todo' }, 'user');
  const theirs = c.tickets.add({ title: 'Someone else\'s work', projectId: project.id, status: 'todo', assigneeId: other.id }, 'user');
  const triage = c.tickets.add({ title: 'Untriaged idea', status: 'inbox', assigneeId: worker.id }, 'user');
  const readerTicket = c.tickets.add({ title: 'Audit copy', projectId: project.id, status: 'todo', assigneeId: reader.id }, 'user');

  // 1. The primary agent, on Standard, assigns and dispatches through manage_ticket without a prompt.
  scripts.set(lead.id, [
    ['list', relay('list_tickets'), { project: 'Site' }],
    ['assign', relay('manage_ticket'), { action: 'update', id: own.key, assignee: 'Worker', dispatch: true }],
    ['edit', 'Edit', { file_path: path.join(projectPath, 'a.ts'), old_string: 'x', new_string: 'y' }],
  ]);
  // 2. The delegated worker runs under the lead's Standard ceiling and keeps its own ticket current.
  scripts.set(worker.id, [
    ['list', relay('list_tickets'), { assignee: 'Worker' }],
    ['legacy list', relay('list_project_tasks'), { project: 'Site' }],
    ['start', relay('manage_ticket'), { action: 'update', id: own.key, status: 'doing', notes: 'Layout started' }],
    ['legacy note', relay('manage_project_task'), { project: 'Site', action: 'update', id: own.key, notes: 'Layout half done' }],
    ['reprioritize', relay('manage_ticket'), { action: 'update', id: own.key, priority: 'urgent' }],
    ['reassign', relay('manage_ticket'), { action: 'update', id: own.key, assignee: 'Other' }],
    ['unrelated', relay('manage_ticket'), { action: 'update', id: theirs.key, notes: 'I took a look' }],
    ['triage', relay('manage_ticket'), { action: 'update', id: triage.key, status: 'todo' }],
    ['add', relay('manage_ticket'), { action: 'add', title: 'Sneaky', project: 'Site' }],
    ['remove', relay('manage_ticket'), { action: 'remove', id: theirs.key }],
    ['close', relay('manage_ticket'), { action: 'update', id: own.key, status: 'done' }],
    ['review', relay('review_work'), { accept: true, ownerId: worker.id, sessionId: 'x', reason: 'self-accept' }],
    ['contract', relay('set_task_contract'), { deliverable: 'x' }],
    ['connector', 'mcp__github__create_issue', { title: 'x' }],
    ['shell', 'Bash', { command: 'npm test' }],
    ['edit', 'Edit', { file_path: path.join(projectPath, 'a.ts'), old_string: 'x', new_string: 'y' }],
  ]);
  await c.sendPrompt(lead.id, 'Plan the pricing page');
  const lr = results.get(lead.id);
  assert.equal(lr.list.decision, 'allow'); assert.equal(lr.list.error, false, lr.list.text);
  assert.deepEqual([lr.assign.decision, lr.assign.error], ['allow', false], `primary assigns without a prompt: ${lr.assign.text}`);
  assert.match(lr.assign.text, /dispatched it to Worker/);
  assert.equal(lr.edit.decision, 'ask', 'Standard file edits still ask');

  await until(() => results.has(worker.id), 'delegated worker run');
  const ctx = contexts.get(worker.id);
  assert.equal(ctx.bot.permissions, 'standard', 'an Auto worker delegated by a Standard lead runs capped at Standard');
  const w = results.get(worker.id);
  const ok = label => { assert.equal(w[label].decision, 'allow', `${label}: no prompt`); assert.equal(w[label].error, false, `${label}: ${w[label].text}`); };
  const refused = (label, pattern) => { assert.equal(w[label].decision, 'allow', `${label}: reaches Relay's ticket rules without a prompt`); assert.equal(w[label].error, true, `${label} refused`); assert.match(w[label].text, pattern); };
  ok('list'); ok('legacy list'); ok('start'); ok('legacy note');
  assert.deepEqual(JSON.parse(w.list.text).tickets.map(t => t.key).sort(), [own.key, triage.key].sort());
  refused('reprioritize', /only update the status and notes of tickets assigned to you/);
  refused('reassign', /only update the status and notes of tickets assigned to you/);
  refused('unrelated', /only update the status and notes of tickets assigned to you/);
  refused('triage', /Inbox is Josh's to triage/);
  refused('add', /Lead \(the primary agent\) keeps the tickets/);
  refused('remove', /Only Lead \(the primary agent\) can remove/);
  refused('close', /accept its evidence with review_work/);
  for (const label of ['review', 'contract', 'connector', 'shell', 'edit']) assert.equal(w[label].decision, 'ask', `${label} still needs the user`);
  assert.deepEqual([ticket(own.key).status, ticket(own.key).notes, ticket(own.key).priority, ticket(own.key).assigneeId], ['doing', 'Layout half done', 'normal', worker.id]);
  assert.deepEqual([ticket(theirs.key).notes, ticket(triage.key).status], ['', 'inbox']);
  assert.equal(c.state.tickets.some(t => t.title === 'Sneaky'), false);
  assert.ok(!prompts.some(t => /_ticket|list_tickets|_project_task/.test(t)), `no ticket prompts: ${prompts.join('; ')}`);

  // 3. Read-only agents keep their own ticket current; workspace changes stay denied.
  scripts.set(reader.id, [
    ['note', relay('manage_ticket'), { action: 'update', id: readerTicket.key, status: 'doing', notes: 'Reviewing copy' }],
    ['unrelated', relay('manage_ticket'), { action: 'update', id: theirs.key, notes: 'x' }],
    ['shell', 'Bash', { command: 'npm test' }],
    ['edit', 'Edit', { file_path: path.join(projectPath, 'a.ts'), old_string: 'x', new_string: 'y' }],
  ]);
  await c.sendPrompt(reader.id, 'Audit the copy');
  const r = results.get(reader.id);
  assert.deepEqual([r.note.decision, r.note.error], ['allow', false], r.note.text);
  assert.deepEqual([r.unrelated.decision, r.unrelated.error], ['allow', true]);
  assert.deepEqual([r.shell.decision, r.edit.decision], ['deny', 'deny']);
  assert.equal(ticket(readerTicket.key).notes, 'Reviewing copy');

  console.log('ticket permissions: all checks passed');
} finally {
  await mcp.close();
  c.closeMemory?.();
  for (const d of [dir, fixtures]) fs.rmSync(d, { recursive: true, force: true });
}
