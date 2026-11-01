// Provider-aware image generation: capability registry, resolver policy, routed generate_image tool,
// approvals, no duplicate paid calls, and image cards carrying service + image model. Offline fixtures only.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch', 'cap-'));
globalThis.__imageProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: `export * from './src/shared/capabilities'; export * from './src/shared/image'; export * from './src/main/capabilities'; export {Coordinator, MEDIA_INSTRUCTIONS} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export {loadState,saveState} from './src/main/store'; export {setKey} from './src/main/store';`, resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const protocol={}; export const app={getPath:()=>globalThis.__imageProfile}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : adapterStub, loader: 'js' }));
  } }],
});
const A = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));

function png() {
  const table = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(3, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: 2 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(9, 200)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const b64 = png().toString('base64');

// ---- 1. Explicit provider parsing ----
{
  assert.equal(A.parseExplicitProvider('Use ChatGPT to generate a picture of a kite'), 'openai');
  assert.equal(A.parseExplicitProvider('Generate this with Claude please'), 'anthropic');
  assert.equal(A.parseExplicitProvider('via Grok, draw a rocket'), 'xai');
  assert.equal(A.parseExplicitProvider('Make it look like ChatGPT output'), undefined, 'a passing mention is not a provider request');
  assert.equal(A.parseExplicitProvider('Generate a picture of a kite'), undefined);
  console.log('ok - explicit provider parsing (verb-bound naming only)');
}

// ---- 2. Resolver policy ----
{
  const native = { id: 'native:codex', kind: 'image-generation', via: 'native-runtime', provider: 'openai', service: 'ChatGPT (Codex)', evidence: 'protocol' };
  const direct = { id: 'direct:openai', kind: 'image-generation', via: 'direct-integration', provider: 'openai', service: 'OpenAI API', imageModel: 'gpt-image-1', evidence: 'api' };
  const conn = { id: 'connector:c1:generate_image', kind: 'image-generation', via: 'connector', service: 'ImageGen', connectionId: 'c1', tool: 'generate_image', evidence: 'tool' };
  const R = (routes, req) => A.resolveCapability(routes, { kind: 'image-generation', ...req });
  // Explicit wins, and picks the best route of that provider only.
  assert.equal(R([direct, native], { explicitProvider: 'openai' }).route.id, 'native:codex');
  assert.equal(R([direct, conn], { explicitProvider: 'openai' }).route.id, 'direct:openai');
  // Explicit Claude with only OpenAI available: ask, never silently substitute.
  const askClaude = R([direct], { explicitProvider: 'anthropic' });
  assert.equal(askClaude.action, 'ask'); assert.match(askClaude.reason, /never silently substitute/); assert.equal(askClaude.candidates[0].id, 'direct:openai');
  assert.equal(R([], { explicitProvider: 'anthropic' }).action, 'unavailable');
  // No explicit: native first, then direct, then connector only with agreement.
  assert.equal(R([direct, native, conn], { preferredProvider: 'openai' }).route.id, 'native:codex');
  assert.equal(R([direct, conn], { preferredProvider: 'anthropic' }).action, 'ask', 'a direct integration for another provider is a fallback needing agreement');
  assert.equal(R([direct, conn], { preferredProvider: 'anthropic', approvedRouteId: 'direct:openai' }).route.id, 'direct:openai', 'once agreed, the direct route beats a connector');
  assert.equal(R([conn], { preferredProvider: 'anthropic' }).action, 'ask');
  assert.equal(R([conn], { preferredProvider: 'anthropic', approvedRouteId: 'connector:c1:generate_image' }).route.id, 'connector:c1:generate_image');
  assert.equal(R([conn], { approvedRouteId: 'connector:gone:generate_image' }).action, 'unavailable');
  assert.equal(R([], {}).action, 'unavailable');
  // Connector classification: generators yes; viewers/searchers no.
  assert.equal(A.classifyImageTool('generate_image'), true);
  assert.equal(A.classifyImageTool('text_to_image'), true);
  assert.equal(A.classifyImageTool('create_picture', ''), true);
  assert.equal(A.classifyImageTool('view_image'), false);
  assert.equal(A.classifyImageTool('search_images'), false);
  assert.equal(A.classifyImageTool('summarize', 'Generate an image from a prompt'), true);
  // Native runtime item mapping.
  assert.deepEqual(A.observeNativeImage({ id: 'i1', status: 'completed', result: b64, revisedPrompt: 'a kite' }), { id: 'i1', state: 'completed', data: { base64: b64, mime: 'image/png' }, alt: 'a kite' });
  assert.equal(A.observeNativeImage({ id: 'i2', status: 'inProgress' }).state, 'pending');
  assert.match(A.observeNativeImage({ id: 'i3', status: 'failed', failure: { type: 'usageLimitExceeded' } }).error, /usage limit/);
  assert.equal(A.observeNativeImage({ status: 'completed', result: b64 }), undefined);
  assert.equal(A.observeNativeImage({ id: 'i4', status: 'completed' }), undefined, 'completed without bytes shows nothing');
  console.log('ok - resolver: explicit win, no silent substitution, native > direct > agreed fallback, classification, native items');
}

// ---- 3. Registry from facts ----
{
  const facts = { runtime: 'codex', codexAvailable: true, providers: { openai: { hasKey: true, authMode: 'apiKey', defaultModel: 'gpt-5' }, anthropic: { hasKey: false }, xai: { hasKey: false }, muse: { hasKey: false } },
    connections: [{ id: 'c1', name: 'ImageGen', enabled: true, tools: [{ name: 'generate_image' }, { name: 'view_image' }] }], agentConnectionIds: ['c1'] };
  const routes = A.buildImageRoutes(facts);
  assert.deepEqual(routes.map(r => r.id), ['native:codex', 'direct:openai', 'connector:c1:generate_image']);
  assert.equal(routes[1].imageModel, 'gpt-image-1', 'a chat model name is not treated as an image model');
  // Claude runtime: no native route is ever declared.
  assert.equal(A.buildImageRoutes({ ...facts, runtime: 'claude-code' }).some(r => r.via === 'native-runtime'), false);
  // ChatGPT account without an API key declares native only, never a direct API route.
  const accountOnly = A.buildImageRoutes({ ...facts, providers: { ...facts.providers, openai: { hasKey: false, authMode: 'account' } } });
  assert.equal(accountOnly.some(r => r.via === 'direct-integration'), false);
  console.log('ok - registry: evidence-based declarations, no model-name inference, Anthropic never declared');
}

// ---- 4. Routed tool through coordinator + Relay MCP (fake direct client) ----
{
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  let directCalls = 0, directFail = false, directDelay = false;
  globalThis.__relayImageClientFactory = () => ({ images: { generate: async () => { directCalls++; if (directDelay) await new Promise(r => setTimeout(r, 60)); if (directFail) throw new Error('provider exploded'); return { data: [{ b64_json: b64, revised_prompt: 'a red kite' }] }; } } });
  const c = new A.Coordinator(); c.state.skillSources = []; c.state.settings.memory = false;
  const mcp = new A.RelayMcp(c.skills, c.connections, undefined, c); await mcp.start(); c.setMcp(mcp);
  const bot = c.createBot({ name: 'Bandit', runtime: 'claude-code', model: 'claude-chat-fixture' });
  c.state.providers.openai.hasKey = true; c.state.providers.openai.authMode = 'apiKey';
  A.setKey('openai', 'sk-fixture');
  c.state.runtimes.codex.available = false;
  let approve = true, result;
  c.onEvent(e => { if (e.type === 'message' && e.message.approval?.status === 'pending') queueMicrotask(() => c.respondApproval(bot.id, e.message.approval.requestId, approve, false)); });
  const bridge = new Client({ name: 'runtime', version: '1.0.0' });
  await bridge.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(bot.id))));
  const cards = () => (c.state.messages[bot.id] ?? []).filter(m => m.role === 'image');
  const run = async args => { globalThis.__modelRun = async ctx => { result = await bridge.callTool({ name: 'generate_image', arguments: args }); }; await c.sendPrompt(bot.id, 'generate'); const text = result.content.at(-1).text; if (result.isError) throw new Error(text); return JSON.parse(text); };
  try {
    // Denied spending approval: no paid call, no card.
    approve = false;
    await assert.rejects(run({ prompt: 'a red kite', provider: 'openai' }), /declined/);
    assert.equal(directCalls, 0); assert.equal(cards().length, 0);
    // Explicit ChatGPT with a configured direct key: one call, card shows service + image model + chat model.
    approve = true;
    const made = await run({ prompt: 'a red kite', provider: 'openai' });
    assert.equal(made.status, 'generated'); assert.equal(made.service, 'OpenAI API'); assert.equal(made.imageModel, 'gpt-image-1'); assert.equal(made.chatModel, 'claude-chat-fixture');
    assert.equal(directCalls, 1);
    for (let i = 0; i < 100 && cards()[0]?.image.images.some(x => x.status === 'saving'); i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(cards().length, 1); assert.equal(cards()[0].image.status, 'completed');
    assert.equal(cards()[0].image.service, 'OpenAI API'); assert.equal(cards()[0].image.model, 'gpt-image-1'); assert.equal(cards()[0].image.chatModel, 'claude-chat-fixture');
    assert.doesNotMatch(JSON.stringify(c.state.messages), new RegExp(b64.slice(0, 40)), 'image bytes stay out of chat state');
    // Explicit Claude: unavailable provider is explained, nothing is generated through OpenAI.
    const ask = await run({ prompt: 'a boat', provider: 'anthropic' });
    assert.equal(ask.status, 'needs_user_agreement'); assert.equal(ask.candidates[0].routeId, 'direct:openai'); assert.equal(directCalls, 1);
    // After the user agrees to that exact fallback route, it runs once.
    const agreed = await run({ prompt: 'a boat', approvedRouteId: 'direct:openai' });
    assert.equal(agreed.status, 'generated'); assert.equal(directCalls, 2);
    // Provider failure: surfaced once, never retried silently.
    directFail = true;
    await assert.rejects(run({ prompt: 'a storm', provider: 'openai' }), /provider exploded/);
    assert.equal(directCalls, 3, 'exactly one attempt for the failed generation');
    directFail = false;
    // Missing configuration: no key, no native, no connector -> unavailable, zero calls.
    c.state.providers.openai.hasKey = false;
    const none = await run({ prompt: 'a hill', provider: 'openai' });
    assert.equal(none.status, 'needs_user_agreement'.length ? 'unavailable' : '', 'expected unavailable'); assert.equal(directCalls, 3);
    c.state.providers.openai.hasKey = true;
    // Duplicate concurrent call for the same prompt: the second is refused, paid calls stay at one.
    const beforeDup = directCalls; directDelay = true;
    globalThis.__modelRun = async ctx => { const [r1, r2] = await Promise.all([bridge.callTool({ name: 'generate_image', arguments: { prompt: 'twin peaks', provider: 'openai' } }), bridge.callTool({ name: 'generate_image', arguments: { prompt: 'twin peaks', provider: 'openai' } })]); result = r2; globalThis.__dupStatuses = [r1, r2].map(r => JSON.parse(r.content.at(-1).text).status).sort(); };
    await c.sendPrompt(bot.id, 'generate');
    assert.deepEqual(globalThis.__dupStatuses, ['already_generating', 'generated']);
    assert.equal(directCalls, beforeDup + 1, 'two concurrent identical calls make exactly one paid generation'); directDelay = false;
    // Native preference: a Codex-runtime agent is told to use its built-in generation; Relay calls nothing.
    const codexBot = c.createBot({ name: 'Coder', runtime: 'codex' });
    c.state.runtimes.codex.available = true;
    globalThis.__modelRun = async ctx => { result = await bridge2(codexBot.id, { prompt: 'a fox' }); };
    async function bridge2(id, args) { const cl = new Client({ name: 'runtime', version: '1.0.0' }); await cl.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(id)))); const r = await cl.callTool({ name: 'generate_image', arguments: args }); await cl.close(); return r; }
    await c.sendPrompt(codexBot.id, 'generate');
    assert.equal(JSON.parse(result.content.at(-1).text).status, 'native_runtime');
    assert.equal(directCalls, 4, 'native routing makes no direct paid call');
    assert.match(A.MEDIA_INSTRUCTIONS, /generate_image/);
    assert.match(A.MEDIA_INSTRUCTIONS, /never substitute another provider silently/);
    console.log('ok - routed tool: approval gate, explicit provider, agreed fallback, single failed attempt, unavailable, native preference, card provenance');
  } finally { await bridge.close(); await c.connections.close(); await mcp.close(); c.closeMemory(); }
}
console.log('Capability tests passed; zero live vendor calls.');
