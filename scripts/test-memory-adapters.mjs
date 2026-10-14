// Actual Claude adapters + Coordinator + HTTP MCP, with only the vendor SDK replaced.
// Enforce the SDK allowlist so missing permissions cannot be hidden by a scripted model.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const dir = fs.mkdtempSync(path.resolve('scratch', 'memory-adapters-'));
globalThis.__rolesProfile = dir;
const required = ['remember', 'recall', 'update_memory', 'forget_memory', 'rate_memory'];
let current;
globalThis.__memoryQuery = ({ options }) => (async function* () {
  const client = new Client({ name: 'permission-aware-fixture', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(options.mcpServers.relay.url)));
  try {
    const listed = (await client.listTools()).tools.map(t => t.name);
    for (const name of required) {
      assert.equal(listed.includes(name), current.enabled, `${name}: server toggle`);
      assert.ok(options.allowedTools.includes(`mcp__relay__${name}`), `${name}: SDK permission missing`);
    }
    const instructions = typeof options.systemPrompt === 'string' ? options.systemPrompt : options.systemPrompt.append;
    if (!current.enabled) {
      assert.doesNotMatch(instructions, /Relay memory is shared/);
      return;
    }
    assert.match(instructions, /Before finishing each reply/);
    if (current.saved) {
      assert.match(instructions, new RegExp(current.content));
      assert.ok(options.resume, 'second turn resumes the vendor session');
    }
    // Also exercise the permission callback, independently of the SDK allowlist.
    for (const name of required) {
      assert.equal((await options.canUseTool(`mcp__relay__${name}`, {})).behavior, 'allow');
    }
    if (current.permissions === 'read-only') {
      assert.equal((await options.canUseTool('Write', { file_path: 'outside.txt' })).behavior, 'deny');
      assert.equal((await options.canUseTool('mcp__external__write', {})).behavior, 'deny');
    }
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, JSON.stringify(result));
      return result.content.map(c => c.text ?? '').join('');
    };
    const saved = await call('remember', { content: current.content, category: 'preference' });
    assert.match(saved, current.saved ? /Already remembered/ : /Saved as memory/);
    const id = Number(saved.match(/#(\d+)/)[1]);
    assert.match(await call('recall', { query: current.content }), /\[preference\]/);
    await call('rate_memory', { id, helpful: true });
    await call('update_memory', { id, content: current.content, reason: 'Confirm wording' });
    if (current.saved) await call('forget_memory', { id, reason: 'End regression test' });
    yield { type: 'system', subtype: 'init', session_id: 'memory-test-session' };
    yield { type: 'result', subtype: 'success' };
  } finally { await client.close(); }
})();

await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
  plugins: [{ name: 'vendor-fixture', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
    b.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: 'sdk', namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ contents: a.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : 'export const query=arg=>globalThis.__memoryQuery(arg);', loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, RelayMcp } = require(path.join(dir, 'test.cjs'));
const c = new Coordinator();
c.state.skillSources = [];
const mcp = new RelayMcp(c.skills, c.connections, c.ui, c, c.memoryTools);
await mcp.start(); c.setMcp(mcp);
// Fail unexpected approvals promptly instead of leaving the test waiting.
c.onEvent(e => { if (e.type === 'message' && e.message.role === 'approval' && e.message.approval.status === 'pending') setImmediate(() => c.respondApproval(e.message.botId, e.message.approval.requestId, false)); });
try {
  for (const runtime of ['claude-code', 'anthropic']) {
    for (const permissions of ['standard', 'auto', 'read-only']) {
      const bot = c.createBot({ name: `${runtime} ${permissions}`, runtime });
      c.updateBot(bot.id, { permissions });
      current = { permissions, enabled: true, content: `The user prefers ${runtime} ${permissions} summaries in amber.` };
      await c.sendPrompt(bot.id, 'Remember my preference.');
      assert.equal(c.state.messages[bot.id].filter(m => m.role === 'error').length, 0, JSON.stringify(c.state.messages[bot.id]));
      assert.equal(c.memory.count(), 1);
      assert.ok(c.state.messages[bot.id].some(m => m.role === 'memory' && m.memory.action === 'saved'));
      current.saved = true;
      await c.sendPrompt(bot.id, current.content);
      assert.equal(c.memory.count(), 0, JSON.stringify(c.state.messages[bot.id]));
      c.updateSettings({ memory: false }); current.enabled = false;
      await c.sendPrompt(bot.id, 'Memory is disabled.');
      assert.equal(c.state.messages[bot.id].filter(m => m.role === 'error').length, 0, JSON.stringify(c.state.messages[bot.id]));
      assert.ok(!c.state.messages[bot.id].some(m => m.role === 'approval'), 'memory needs no approval');
      c.updateSettings({ memory: true });
      console.log(`ok - actual ${runtime} adapter: ${permissions}, save/recall/update/rate/forget, resumed turn, toggle`);
    }
  }
} finally { await mcp.close(); c.closeMemory(); }
fs.rmSync(dir, { recursive: true, force: true });
