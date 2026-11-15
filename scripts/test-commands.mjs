// Slash commands: parsing, and the coordinator paths that file tickets, start tasks, and invoke skills.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'commands-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export * from './src/shared/commands';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, RelayMcp, commandsFor, slashQuery, rankCommands, parseSlashCommand, leadingCommandToken, skillInvocationNote, TICKET_USAGE, TASK_USAGE } = require(path.join(dir, 'test.cjs'));

const skills = [
  { id: 'ticket', name: 'ticket', description: 'Must not replace the built-in' },
  { id: 'pdf', name: 'pdf', description: 'Read PDFs' },
];
const commands = commandsFor(skills);
const names = commands.map(command => command.name);
assert.deepEqual(names, ['ticket', 'task', 'handoff', 'attach', 'pdf']);
assert.equal(commands.find(command => command.name === 'ticket').kind, 'local');
assert.equal(commands.find(command => command.name === 'pdf').kind, 'skill');

assert.deepEqual(slashQuery('/ti', 3), { start: 0, query: 'ti' });
assert.deepEqual(slashQuery('  /pdf', 6), { start: 2, query: 'pdf' });
assert.deepEqual(slashQuery('/ticket', 7), { start: 0, query: 'ticket' });
assert.equal(slashQuery('/ticket fix', 11), null, 'a space ends the command query');
assert.equal(slashQuery('see /bin/bash', 13), null, 'a slash after other text is not a command');
assert.equal(slashQuery('hello\n/ticket', 13), null, 'a slash on a later line is not a command');
assert.equal(slashQuery('/bin/bash', 9), null, 'a second slash closes the query');
assert.deepEqual(slashQuery('/bin/bash', 4), { start: 0, query: 'bin' });

assert.deepEqual(rankCommands(commands, '').map(command => command.name), names);
assert.deepEqual(rankCommands(commands, 't').map(command => command.name), ['ticket', 'task', 'attach']);
assert.deepEqual(rankCommands(commands, 'inbox').map(command => command.name), ['ticket']);
assert.deepEqual(rankCommands(commands, 'pdf').map(command => command.name), ['pdf']);

const ticket = parseSlashCommand('/Ticket Fix the sidebar', commands);
assert.equal(ticket.command.name, 'ticket');
assert.equal(ticket.arg, 'Fix the sidebar');
assert.equal(parseSlashCommand('/ticket\nFix the sidebar', commands).arg, 'Fix the sidebar');
assert.equal(parseSlashCommand('/bin/bash -lc echo hi', commands), null);
assert.equal(parseSlashCommand('/foo', commands), null);
assert.equal(parseSlashCommand('/pdf review this', commands).command.kind, 'skill');
assert.equal(parseSlashCommand('/task', commands).arg, '');
assert.deepEqual(leadingCommandToken('  /task now', commands), { start: 2, end: 7 });
assert.equal(leadingCommandToken('/bin/bash', commands), null);
assert.match(skillInvocationNote('pdf'), /load_skill/);
assert.match(skillInvocationNote('pdf'), /`pdf`/);
console.log('ok - parsing');

const poll = async fn => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('Timed out'); };
const calls = [];
globalThis.__modelRun = async ctx => { calls.push(ctx.prompt); ctx.emit({ type: 'text-delta', text: 'OK' }); };
const c = new Coordinator();
c.state.settings.memory = false;
c.state.skillSources = [];
const mcp = new RelayMcp(c.skills, c.connections, c.ui, c);
try {
  await mcp.start();
  c.setMcp(mcp);
  const skill = (id, name, description) => ({ id, name, description, origin: 'folder', status: 'active', hasScripts: false, installedAt: 1, version: 1 });
  c.state.skills = [skill('pdf', 'pdf', 'Read PDFs'), skill('ticket-skill', 'ticket', 'Should stay a skill')];
  const agent = c.createBot({ name: 'Ada', runtime: 'codex' });
  agent.skills = ['pdf', 'ticket-skill'];
  // A skill is offered as a command only while its files exist.
  for (const id of agent.skills) { const folder = path.join(dir, 'relay', 'skills', 'library', id); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: ${id}\ndescription: test\n---\n\nBody\n`); }
  const bot = () => c.state.bots.find(item => item.id === agent.id);
  const users = () => c.state.messages[agent.id].filter(message => message.role === 'user');
  const tickets = () => c.state.tickets.filter(item => item.title.includes('sidebar') || item.title.startsWith('From') || item.title.startsWith('Dispatched') || item.title.startsWith('Case'));

  const beforeUsers = users().length;
  c.submitPrompt(agent.id, '/Ticket Case sensitive title');
  assert.equal(users().length, beforeUsers, 'a ticket command is not sent to the agent');
  assert.equal(bot().queue?.length ?? 0, 0);
  assert.equal(c.state.tickets.at(-1).title, 'Case sensitive title');
  assert.match(c.state.messages[agent.id].at(-1).text, /Captured .+ in the Inbox/);

  assert.throws(() => c.submitPrompt(agent.id, '/ticket'), new RegExp(TICKET_USAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.throws(() => c.submitPrompt(agent.id, '/task extra'), new RegExp(TASK_USAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.throws(() => c.submitPrompt(agent.id, '/handoff Ada'), /chat composer/);
  assert.throws(() => c.submitPrompt(agent.id, '/attach'), /chat composer/);

  const sessions = bot().sessions.length;
  c.submitPrompt(agent.id, '/task');
  assert.equal(bot().sessions.length, sessions + 1);
  assert.equal(bot().queue?.length ?? 0, 0);
  assert.match(c.state.messages[agent.id].at(-1).text, /New task started/);

  c.submitPrompt(agent.id, '/bin/bash -lc echo hi');
  await poll(() => calls.includes('/bin/bash -lc echo hi'));
  assert.equal(users().at(-1).text, '/bin/bash -lc echo hi');

  c.submitPrompt(agent.id, '/pdf review this');
  await poll(() => calls.some(prompt => prompt.includes('load_skill')));
  const prompt = calls.find(item => item.includes('load_skill'));
  assert.match(prompt, /^\/pdf review this\n\n\[Relay: the user invoked the skill `pdf`\./);
  assert.match(prompt, /Call load_skill with that name before answering/);
  assert.equal(users().at(-1).text, '/pdf review this');

  let release;
  globalThis.__modelRun = async ctx => { calls.push(ctx.prompt); await new Promise(r => { release = r; }); ctx.emit({ type: 'text-delta', text: 'OK' }); };
  c.submitPrompt(agent.id, 'busy');
  await poll(() => calls.at(-1) === 'busy');
  assert.throws(() => c.submitPrompt(agent.id, '/task'), /Stop this agent/);
  globalThis.__modelRun = async ctx => { calls.push(ctx.prompt); ctx.emit({ type: 'text-delta', text: 'OK' }); };
  release();
  await poll(() => !c.runs.has(agent.id) && !bot().queue?.length);

  bot().queuePaused = { reason: 'Fixture pause', at: Date.now() };
  c.submitPrompt(agent.id, 'queued text');
  const item = bot().queue[0];
  c.queueCommand(agent.id, { action: 'hold', id: item.id, token: 'edit' });
  c.queueCommand(agent.id, { action: 'edit', id: item.id, token: 'edit', text: '/ticket From the queue', mentions: [] });
  assert.equal(bot().queue?.length ?? 0, 0);
  assert.equal(c.state.tickets.at(-1).title, 'From the queue');

  bot().queuePaused = { reason: 'Fixture pause', at: Date.now() };
  c.submitPrompt(agent.id, 'plain');
  bot().queue[0].text = '/ticket Dispatched later';
  const callCount = calls.length;
  c.queueCommand(agent.id, { action: 'resume' });
  await poll(() => c.state.tickets.some(entry => entry.title === 'Dispatched later'));
  assert.equal(bot().queue?.length ?? 0, 0);
  assert.equal(calls.length, callCount, 'a queued slash ticket is not sent to the model');
  console.log('ok - coordinator');
  console.log('PASS');
} finally {
  await mcp.close();
}
