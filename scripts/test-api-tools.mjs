// Real coordinator, MCP handlers and provider SDKs. Only the provider HTTP responses are scripted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

fs.mkdirSync('scratch', { recursive: true });
const profile = fs.mkdtempSync(path.resolve('scratch', 'api-tools-'));
globalThis.__apiToolsProfile = profile;
const bundle = path.join(profile, 'test.cjs');
await build({
  stdin: { contents: "export { Coordinator } from './src/main/coordinator'; export { RelayMcp } from './src/main/mcp'; export { RUNTIME_INFO } from './src/shared/types';", resolveDir: process.cwd() },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'electron-fixture', setup(builder) {
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
      export const app = { getPath: () => globalThis.__apiToolsProfile };
      export const protocol = {};
      export const safeStorage = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
    ` }));
  } }],
});
const { Coordinator, RelayMcp, RUNTIME_INFO } = createRequire(import.meta.url)(bundle);
// Exercise the Chat Completions adapter while Muse is hidden in the app.
RUNTIME_INFO.muse.comingSoon = false;
const c = new Coordinator();
c.state.settings.memory = true;
const mcp = new RelayMcp(c.skills, c.connections, c.ui, c, c.memoryTools, c.setupTools);
c.setMcp(mcp);
const create = (name, runtime, protocol) => {
  c.updateProvider(runtime, { baseUrl: 'https://api-tools.test/v1', authMode: 'apiKey', protocol, defaultModel: name });
  c.setProviderKey(runtime, 'fixture-key');
  return c.createBot({ name, runtime, model: name });
};
const openai = create('responses-fixture', 'openai');
const claude = create('claude-fixture', 'anthropic');
const muse = create('chat-fixture', 'muse', 'openai-chat');
const skillDir = path.join(profile, 'skill');
fs.mkdirSync(skillDir);
fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: fixture-skill\ndescription: Fixture instructions\n---\nUse fixture marker 794.\n');
const skill = c.skills.installFolder(skillDir, claude.id);

const frames = events => new Response(events.map(ev => `data: ${JSON.stringify(ev)}\n\n`).join(''), {
  headers: { 'Content-Type': 'text/event-stream' },
});
const responseCall = (id, name, args) => ({ type: 'function_call', id: `fc_${id}`, call_id: id, name, arguments: args, status: 'completed' });
const responses = (...output) => frames([{ type: 'response.completed', response: { output } }]);
const answer = text => frames([{ type: 'response.output_text.delta', delta: text }, { type: 'response.completed', response: { output: [] } }]);
function anthropic(block, stop_reason) {
  const events = [
    { type: 'message_start', message: { id: 'msg_fixture', type: 'message', role: 'assistant', content: [], model: 'claude-fixture', stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: block.type === 'tool_use'
      ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  return new Response(events.map(ev => `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
}
const chat = (...choices) => frames(choices.map(choice => ({ choices: [choice] })));
const requests = new Map();
const scripts = new Map();
const script = (bot, ...steps) => {
  requests.set(bot.model, []);
  scripts.set(bot.model, steps);
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  assert.equal(new URL(typeof url === 'string' ? url : url.url ?? url.href).hostname, 'api-tools.test');
  const body = JSON.parse(init.body);
  requests.get(body.model).push(body);
  const next = scripts.get(body.model).shift();
  assert.ok(next, `Unexpected request for ${body.model}`);
  return next;
};
const messages = bot => c.state.messages[bot.id];
const run = async (bot, prompt) => {
  await c.sendPrompt(bot.id, prompt);
  assert.equal(scripts.get(bot.model).length, 0, JSON.stringify(messages(bot).slice(-3)));
};
const replyTo = (body, id) => body.input.find(item => item.type === 'function_call_output' && item.call_id === id)?.output;
const routineInput = { action: 'save', input: { name: 'Fixture routine', prompt: 'Check progress', enabled: false, trigger: { type: 'interval', minutes: 120 } } };
let approvalMode = 'allow';
let approvals = 0;
const unlisten = c.onEvent(e => {
  if (e.type !== 'message' || e.message.approval?.status !== 'pending') return;
  approvals++;
  queueMicrotask(() => {
    if (approvalMode === 'stop') c.interrupt(e.message.botId);
    else c.respondApproval(e.message.botId, e.message.approval.requestId, approvalMode === 'allow');
  });
});

try {
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [], encrypted_content: 'fixture-reasoning' };
  script(openai, responses(reasoning,
    responseCall('bad', 'remember', '{bad json'), responseCall('unknown', 'environment_exec', '{}'),
    responseCall('memory', 'remember', '{"content":"The project uses the fixture color palette."}')),
  responses(responseCall('read', 'recall', '{"query":"color palette"}')), answer('Memory verified.'));
  await run(openai, 'Remember the fixture palette.');
  const [first, second, third] = requests.get(openai.model);
  assert.ok(['handoff_task', 'load_skill', 'remember', 'manage_routine'].every(name => first.tools.some(tool => tool.name === name)));
  assert.doesNotMatch(JSON.stringify(first), /127\.0\.0\.1|environment_exec/);
  assert.equal(first.store, false);
  assert.deepEqual(second.input.find(item => item.type === 'reasoning'), reasoning);
  assert.match(replyTo(second, 'bad'), /Relay tool error/);
  assert.match(replyTo(second, 'unknown'), /unavailable/);
  assert.match(replyTo(second, 'memory'), /Saved as memory/);
  assert.match(replyTo(third, 'read'), /fixture color palette/);
  assert.ok(messages(openai).some(message => message.memory?.action === 'saved'));
  assert.equal(messages(openai).at(-1).text, 'Memory verified.');
  console.log('ok - Responses: multiple rounds, ordered tool results, reasoning replay, and real memory');

  script(claude, anthropic({ type: 'tool_use', id: 'toolu_skill', name: 'load_skill', input: { name: skill.name } }, 'tool_use'),
    anthropic({ type: 'text', text: 'Skill loaded.' }, 'end_turn'));
  await run(claude, 'Load the fixture skill.');
  const [, continuation] = requests.get(claude.model);
  assert.equal(continuation.messages.at(-2).content[0].id, 'toolu_skill');
  assert.match(continuation.messages.at(-1).content[0].content, /fixture marker 794/);
  assert.equal(continuation.messages.at(-1).content[0].is_error, false);
  console.log('ok - Anthropic: streamed arguments and a real skill load');

  const routineCall = () => chat(
    { delta: { tool_calls: [{ index: 0, id: 'routine', type: 'function', function: { name: 'manage_routine', arguments: '{"action":' } }] } },
    { delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(routineInput).slice('{"action":'.length) } }] } },
    { delta: {}, finish_reason: 'tool_calls' },
  );
  for (const mode of ['decline', 'allow', 'stop']) {
    approvalMode = mode;
    script(muse, routineCall(), ...(mode === 'stop' ? [] : [chat({ delta: { content: 'Finished.' }, finish_reason: 'stop' })]));
    await run(muse, `Routine test: ${mode}`);
    const [, followup] = requests.get(muse.model);
    if (mode === 'stop') assert.equal(followup, undefined);
    else assert.match(followup.messages.at(-1).content, mode === 'allow' ? /Fixture routine/ : /declined/);
    assert.equal(c.state.routines.filter(routine => routine.name === 'Fixture routine').length, mode === 'decline' ? 0 : 1);
  }
  assert.equal(approvals, 3);
  console.log('ok - Chat Completions: split arguments, routine approval, denial, and Stop');

  c.state.settings.memory = false;
  c.updateBot(openai.id, { permissions: 'read-only' });
  script(openai, responses(responseCall('review', 'review_work', '{}'), responseCall('off', 'remember', '{}')), answer('Read-only.'));
  await run(openai, 'Check available tools.');
  const [readOnly, errors] = requests.get(openai.model);
  assert.ok(readOnly.tools.every(tool => !['review_work', 'remember'].includes(tool.name)));
  assert.match(replyTo(errors, 'review'), /unavailable/);
  assert.match(replyTo(errors, 'off'), /unavailable/);
  assert.equal(approvals, 3);
  console.log('ok - read-only enforcement and memory toggle');

  c.updateBot(openai.id, { permissions: 'standard' });
  approvalMode = 'allow';
  script(claude, anthropic({ type: 'tool_use', id: 'toolu_hold', name: 'report_work',
    input: { state: 'waiting', waitingOn: 'agent', reason: 'Waiting for the plan details.' } }, 'tool_use'),
  anthropic({ type: 'text', text: 'Handoff received.' }, 'end_turn'));
  script(openai, responses(responseCall('handoff', 'handoff_task', JSON.stringify({ agent: claude.id, objective: 'Review fixture plan' }))),
    answer('Handed off.'));
  await run(openai, 'Hand off the fixture plan.');
  for (let i = 0; i < 100 && !messages(claude).some(message => message.text === 'Handoff received.' && !message.streaming); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(scripts.get(claude.model).length, 0);
  assert.match(replyTo(requests.get(openai.model)[1], 'handoff'), /Handed off task/);
  const [handoffTurn, reportTurn] = requests.get(claude.model);
  assert.match(JSON.stringify(handoffTurn.messages), /Review fixture plan/);
  assert.equal(reportTurn.messages.at(-1).content[0].is_error, false);
  assert.ok(messages(claude).some(message => message.text === 'Handoff received.' && !message.streaming));
  console.log('ok - real handoff between API-key agents');
} finally {
  unlisten();
  globalThis.fetch = originalFetch;
  await c.routines.close();
  c.closeMemory();
}
