// Isolated storage/queue integration, plus actual provider serialization against loopback HTTP.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

fs.mkdirSync('scratch', { recursive: true });
const profile = fs.mkdtempSync(path.resolve('scratch', 'attachments-'));
globalThis.__attachmentProfile = profile;
await build({ stdin: { contents: `export * from './src/main/attachments'; export {Coordinator} from './src/main/coordinator'; export {openaiAdapter,museAdapter} from './src/main/adapters/openai-compatible'; export {anthropicAdapter} from './src/main/adapters/anthropic'; export {boundedHistory} from './src/main/sessions';`, resolveDir: process.cwd() }, outfile: path.join(profile, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', plugins: [{ name: 'electron-fixture', setup(b) {
  b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
  b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `export const app={getPath:()=>globalThis.__attachmentProfile};export const protocol={};export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};` }));
} }] });
const { importAttachments, resolveAttachments, attachmentPath, attachmentPreview, anthropicContent, boundedHistory, Coordinator, openaiAdapter, museAdapter, anthropicAdapter } = createRequire(import.meta.url)(path.join(profile, 'test.cjs'));
const upload = (name, bytes) => ({ name, bytes: Buffer.from(bytes) });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const files = importAttachments([upload('notes.md', 'ATTACHMENT_CONTENT_123'), upload('photo.png', png), upload('report.pdf', '%PDF-1.7\nfixture')]);
assert.deepEqual(resolveAttachments(files.map(f => f.id)), files);
assert.equal(fs.readFileSync(attachmentPath(files[0].id), 'utf8'), 'ATTACHMENT_CONTENT_123');
assert.match(attachmentPreview(files[1].id), /^data:image\/png;base64,/);
for (const input of [[upload('bad.exe', 'binary')], [upload('fake.png', 'nope')], [upload('fake.pdf', 'nope')], [upload('empty.txt', '')], [upload('binary.txt', [0, 1])], [upload('big.txt', 'a'.repeat(48001))]]) assert.throws(() => importAttachments(input));
assert.throws(() => resolveAttachments(['../state.json']));
assert.throws(() => resolveAttachments([files[0].id, files[0].id]));
const content = anthropicContent('Review these', files);
assert.match(content[0].text, /ATTACHMENT_CONTENT_123/);
assert.equal(content[1].type, 'image'); assert.equal(content[2].type, 'document');
const history = [{ id: 'u', role: 'user', text: '', attachments: [files[1]] }, { id: 'a', role: 'assistant', text: 'answer' }];
assert.equal(boundedHistory(history, 5000).history.length, 2);
assert.equal(boundedHistory(history, 100).history.length, 0);
console.log('ok - durable copies, previews, type/size validation, traversal, multimodal content, history budgeting');

const requests = [];
const server = http.createServer(async (req, res) => {
  let raw = ''; for await (const part of req) raw += part;
  requests.push(JSON.parse(raw));
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if (req.url.includes('responses')) res.end('data: {"type":"response.output_text.delta","delta":"OK"}\n\ndata: {"type":"response.completed","response":{"id":"fixture"}}\n\n');
  else if (req.url.includes('messages')) res.end('event: message_start\ndata: {"type":"message_start","message":{"id":"fixture","type":"message","role":"assistant","content":[],"model":"fixture","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":0}}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
  else res.end('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
const ctx = { bot: { runtime: 'openai', model: 'fixture' }, provider: { kind: 'openai', baseUrl }, apiKey: 'offline-fixture', history: [], prompt: '', attachments: files, signal: new AbortController().signal, emit() {}, requestApproval: async () => false };
let c;
try {
  await openaiAdapter.run(ctx);
  assert.deepEqual(requests.at(-1).input[0].content.map(c => c.type), ['input_text', 'input_image', 'input_file']);
  assert.match(requests.at(-1).input[0].content[0].text, /ATTACHMENT_CONTENT_123/);
  await anthropicAdapter.run({ ...ctx, provider: { kind: 'anthropic', baseUrl } });
  assert.deepEqual(requests.at(-1).messages[0].content.map(c => c.type), ['text', 'image', 'document']);
  const chat = { ...ctx, provider: { kind: 'muse', protocol: 'openai-chat', baseUrl } };
  await assert.rejects(() => museAdapter.run(chat), /does not support PDF/);
  await museAdapter.run({ ...chat, attachments: files.slice(0, 2) });
  assert.deepEqual(requests.at(-1).messages[0].content.map(c => c.type), ['text', 'image_url']);
  await openaiAdapter.run({ ...ctx, attachments: [], prompt: 'Follow up', history: [{ role: 'user', text: '', attachments: files }] });
  assert.equal(requests.at(-1).input[0].content[1].type, 'input_image');
  console.log('ok - actual OpenAI Responses, Chat Completions, and Anthropic requests; attachment-only history');

  c = new Coordinator(); c.state.settings.memory = false;
  const bot = c.createBot({ name: 'Attachment test', runtime: 'openai' });
  const current = () => c.state.bots.find(b => b.id === bot.id);
  current().queuePaused = { reason: 'fixture', at: Date.now() };
  c.submitPrompt(bot.id, '', [], undefined, files.map(f => f.id));
  assert.deepEqual(current().queue[0].attachments, files);
  const queued = current().queue[0];
  c.queueCommand(bot.id, { action: 'hold', id: queued.id, token: 'test' });
  c.queueCommand(bot.id, { action: 'edit', id: queued.id, token: 'test', text: '', mentions: [] });
  assert.deepEqual(current().queue[0].attachments, files);
  const delivered = [];
  c.adapterFor = () => ({ run: async context => { delivered.push(context); context.emit({ type: 'text-delta', text: 'OK' }); } });
  c.queueCommand(bot.id, { action: 'resume' });
  for (let i = 0; i < 200 && !delivered.length; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(delivered.length, 1);
  assert.deepEqual(delivered[0].attachments, files);
  assert.deepEqual(c.state.messages[bot.id].find(m => m.role === 'user').attachments, files);
  assert.equal(current().queue.length, 0);
  assert.throws(() => c.submitPrompt(bot.id, '', [], undefined, ['../bad']), /Invalid attachment/);
  console.log('ok - attachment-only queue, edit preserves files, delivery and transcript persistence');
} finally { c?.closeMemory(); server.close(); }
console.log('Attachment integration passed; zero vendor calls.');
