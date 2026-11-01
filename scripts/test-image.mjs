// Generated images in chat: normalization of MCP / connector image results, the retrieval boundary,
// local persistence and restart recovery, markdown fallback helpers, and the full coordinator path. Offline.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch', 'image-'));
globalThis.__imageProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: `export * from './src/shared/image'; export * from './src/main/image'; export {Coordinator, MEDIA_INSTRUCTIONS} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export {loadState,saveState} from './src/main/store';`, resolveDir: process.cwd() },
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

/** A real 3x2 PNG (red pixels), built with zlib so decoders and dimension parsing see valid data. */
function png(width = 3, height = 2) {
  const crcTable = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 200)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.alloc(14), Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 4, 0, 5]), Buffer.alloc(10), Buffer.from([0xff, 0xd9])]);
const envelope = o => ({ content: [{ type: 'text', text: JSON.stringify(o, null, 2) }], structuredContent: o, isError: false });

// ---- 1. Normalization ----
{
  // Generic MCP content: inline image, image resource link, embedded resource blob.
  const blocks = A.observeImage('conn', { prompt: 'a red kite' }, { content: [
    { type: 'image', data: png().toString('base64'), mimeType: 'image/png' },
    { type: 'resource_link', uri: 'https://cdn.example/kite.jpg', name: 'kite.jpg', mimeType: 'image/jpeg' },
    { type: 'resource', resource: { uri: 'file:///x.webp', mimeType: 'image/webp', blob: png().toString('base64') } },
  ] }, 'call-1');
  assert.equal(blocks.key, 'call-1'); assert.equal(blocks.prompt, 'a red kite');
  assert.deepEqual(blocks.images.map(i => [i.state, !!i.data, i.url]), [['completed', true, undefined], ['completed', false, 'https://cdn.example/kite.jpg'], ['completed', true, undefined]]);

  // ElevenLabs-style generation lifecycle, grouped by flow_id (image modality).
  const gen = A.observeImage('conn', {}, envelope({ flow_id: 'F1', pending: [{ generation_id: 'g1', kind: 'image' }] }), 'f');
  assert.equal(gen.key, 'conn:flow:F1'); assert.deepEqual(gen.images.map(i => [i.id, i.state]), [['g1', 'pending']]);
  const done = A.observeImage('conn', { flow_id: 'F1' }, envelope({ flow_id: 'F1', all_completed: true,
    generations: [{ id: 'g1', status: 'completed', modality: 'image', model_id: 'img-1', content_url: 'https://cdn.example/g1.png' }],
    media: [{ generation_id: 'g1', kind: 'image', url: 'https://cdn.example/g1.png', prompt: 'a red kite', width: 640, height: 480 }] }), 'f');
  assert.deepEqual(done.images.map(i => [i.id, i.state, i.width, i.height]), [['g1', 'completed', 640, 480]]);
  assert.equal(done.prompt, 'a red kite');

  // OpenAI-style payload: data[] with b64_json and url entries.
  const oai = A.observeImage('conn', { prompt: 'a red kite' }, envelope({ data: [{ b64_json: png().toString('base64'), revised_prompt: 'a red kite over a field' }, { url: 'https://cdn.example/k2.png' }] }), 'call-2');
  assert.equal(oai.images.length, 2); assert.equal(oai.images[0].data.mime, 'image/png'); assert.match(oai.images[0].alt, /red kite/); assert.equal(oai.images[1].url, 'https://cdn.example/k2.png');

  // Not images: audio media, video pending, ordinary results, errors, and a bare non-image link payload are ignored.
  for (const r of [envelope({ media: [{ kind: 'audio', url: 'https://x/a.mp3' }] }), envelope({ pending: [{ generation_id: 'a', kind: 'video' }] }),
    envelope({ foo: 1 }), envelope({ url: 'https://elevenlabs.io/app/flows/F1' }), { content: [{ type: 'text', text: 'done' }] }, { ...envelope({ media: [{ kind: 'image', url: 'https://x/y.png' }] }), isError: true }])
    assert.equal(A.observeImage('conn', {}, r, 'f'), undefined, JSON.stringify(r).slice(0, 80));

  // Merge: ready never regresses; completed + source -> saving; cap.
  let { images, toSave } = A.mergeImages([], gen.images);
  assert.equal(A.imageCardStatus(images), 'generating'); assert.equal(toSave.length, 0);
  ({ images, toSave } = A.mergeImages(images, done.images));
  assert.deepEqual(images.map(i => i.status), ['saving']); assert.equal(toSave.length, 1);
  images[0].status = 'ready';
  ({ images, toSave } = A.mergeImages(images, gen.images));
  assert.deepEqual([images.map(i => i.status), toSave.length], [['ready'], 0], 'a late pending result never regresses a saved image');
  assert.equal(A.mergeImages([], Array.from({ length: 20 }, (_, i) => ({ id: 't' + i, state: 'pending' }))).images.length, A.MAX_IMAGES);
  assert.equal(A.imageCardStatus([{ id: 'a', status: 'failed' }]), 'failed');
  console.log('ok - normalization: MCP image blocks/links/resources, generation lifecycle, OpenAI data[], non-images ignored, merge rules, cap');
}

// ---- 2. Sniffing, dimensions, URL policy ----
{
  assert.equal(A.sniffImage(png()), 'image/png');
  assert.equal(A.sniffImage(jpeg()), 'image/jpeg');
  assert.equal(A.sniffImage(Buffer.from('GIF89a\x03\x00\x02\x00\x00\x00\x00', 'latin1')), 'image/gif');
  assert.equal(A.sniffImage(Buffer.from('<html>not an image</html>')), undefined);
  assert.equal(A.sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), undefined, 'SVG is not accepted as a generated image');
  assert.deepEqual(A.imageDimensions(png(3, 2), 'image/png'), { width: 3, height: 2 });
  assert.deepEqual(A.imageDimensions(jpeg(), 'image/jpeg'), { width: 5, height: 4 });
  for (const [url, why] of [['http://cdn.example/a.png', /HTTPS/], ['https://user:pw@cdn.example/a.png', /credentials/], ['https://cdn.example:8443/a.png', /standard HTTPS port/],
    ['https://localhost/a.png', /private/], ['https://10.0.0.5/a.png', /private/], ['https://169.254.169.254/latest', /private/], ['file:///C:/a.png', /HTTPS/], ['not a url', /valid URL/]])
    assert.throws(() => A.checkImageUrl(url), why, url);
  assert.equal(A.checkImageUrl('https://cdn.example/a.png?sig=abc').hostname, 'cdn.example');
  console.log('ok - sniffing (png/jpeg/gif, HTML and SVG refused), PNG/JPEG dimensions, URL policy');
}

// ---- 3. Bounded retrieval + storage + service lifecycle ----
const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
const openssl = ['openssl', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'].find(bin => { try { execFileSync(bin, ['version'], { stdio: 'ignore' }); return true; } catch { return false; } });
if (!openssl) throw new Error('openssl is required for the loopback certificate.');
execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=image.test'], { stdio: 'ignore' });
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const routes = {
  '/ok.png': res => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png(3, 2)); },
  '/html': res => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>login</html>'); },
  '/fake.png': res => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end('<Error>no</Error>'); },
  '/expired.png': res => { res.writeHead(403); res.end('expired'); },
  '/big.png': res => { res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(64 * 1024 * 1024) }); res.end(); },
  '/to-private': res => { res.writeHead(302, { Location: 'https://169.254.169.254/latest' }); res.end(); },
};
const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => (routes[req.url.split('?')[0]] ?? (r => { r.writeHead(404); r.end(); }))(res));
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `https://image.test:${server.address().port}`;
const testCheck = raw => { const u = new URL(raw); if (u.hostname !== 'image.test') return A.checkImageUrl(raw); if (u.protocol !== 'https:') throw new Error('Relay only downloads images over HTTPS.'); return u; };
const testLookup = (host, opts, cb) => host === 'image.test' ? (opts.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) : A.publicLookup(host, opts, cb);
const testFetch = (url, extra = {}) => A.fetchImage(url, { checkUrl: testCheck, lookup: testLookup, ...extra });
try {
  const ok = await testFetch(`${base}/ok.png?sig=secret`);
  assert.equal(ok.mime, 'image/png'); assert.deepEqual([ok.width, ok.height], [3, 2]);
  await assert.rejects(testFetch(`${base}/html`), /did not return an image/);
  await assert.rejects(testFetch(`${base}/fake.png`), /not a supported image format/);
  await assert.rejects(testFetch(`${base}/expired.png`), /expired/);
  await assert.rejects(testFetch(`${base}/big.png`), /larger than 25 MB/);
  await assert.rejects(testFetch(`${base}/to-private`), /private/);
  await assert.rejects(A.fetchImage('https://127.0.0.1/ok.png'), /private/);

  const stored = A.storeImage(png(3, 2));
  assert.ok(fs.existsSync(A.imageFilePath(stored.fileId)));
  assert.throws(() => A.storeImage(Buffer.from('<html>')), /not a supported image format/);
  assert.throws(() => A.imageFilePath('../state.json'), /Invalid/);
  const served = A.imageResponse(stored.fileId);
  assert.equal(served.status, 200); assert.equal(served.headers.get('content-type'), 'image/png');
  assert.equal(A.imageResponse('../../secrets.json').status, 404);

  const messages = { bot: [] };
  const host = { messages: id => messages[id] ??= [], putMessage: m => { const l = messages[m.botId] ??= []; const i = l.findIndex(x => x.id === m.id); if (i >= 0) l[i] = m; else l.push(m); }, agentName: () => 'Bandit' };
  const svc = new A.ImageService(host, url => testFetch(url.replace('https://cdn.example', base)));
  const conn = { id: 'imgconn', name: 'ImageGen' };
  const note = svc.observe('bot', conn, 'generate_image', { prompt: 'a red kite' }, envelope({ media: [{ generation_id: 'g1', kind: 'image', url: 'https://cdn.example/ok.png', prompt: 'a red kite' }] }), 'c1');
  assert.match(note, /inline image card/); assert.match(note, /Don't paste the image links/);
  assert.equal(messages.bot.length, 1);
  const card = () => messages.bot[0].image;
  for (let i = 0; i < 100 && card().images.some(x => x.status === 'saving'); i++) await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(card().images.map(x => [x.status, x.width, x.height]), [['ready', 3, 2]]);
  assert.equal(card().status, 'completed');
  assert.ok(fs.existsSync(A.imageFilePath(card().images[0].fileId)));
  assert.doesNotMatch(JSON.stringify(messages), /cdn\.example|image\.test/, 'no remote links in chat state');
  const dl = svc.file('bot', messages.bot[0].id, 'g1');
  assert.equal(dl.name, 'ImageGen image 1.png'); assert.equal(dl.path, A.imageFilePath(card().images[0].fileId));
  // Downloading a linked image for the markdown fallback validates and sniffs it too.
  const remote = await svc.remoteFile(`${base}/ok.png`);
  assert.equal(remote.mime, 'image/png'); assert.equal(remote.name, 'ok.png');
  await assert.rejects(svc.remoteFile('https://127.0.0.1/ok.png'), /private/);

  // Restart recovery: ready copies survive, interrupted saves and missing files say so.
  const saved = JSON.parse(JSON.stringify(messages));
  saved.bot[0].image.images.push({ id: 'interrupted', status: 'saving' }, { id: 'ghost', status: 'ready', fileId: '11111111-1111-1111-1111-111111111111', mime: 'image/png' });
  const restarted = new A.ImageService({ ...host, messages: id => saved[id] ?? [] });
  restarted.recover(saved);
  const after = saved.bot[0].image.images;
  assert.equal(after[0].status, 'ready'); assert.equal(A.imageResponse(after[0].fileId).status, 200);
  assert.match(after.find(x => x.id === 'interrupted').error, /Relay closed/);
  assert.match(after.find(x => x.id === 'ghost').error, /missing/);
  console.log('ok - bounded retrieval, storage, serving, card lifecycle, download names, restart recovery');
} finally { server.close(); }

// ---- 4. Full path: coordinator + Relay MCP + approved connector call returns an image block ----
{
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const z = (await import('zod')).z;
  const calls = [];
  const fake = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const s = new McpServer({ name: 'fake-imagegen', version: '1.0.0' });
    s.registerTool('generate_image', { inputSchema: { prompt: z.string() } }, async () => { calls.push('generate'); return { content: [{ type: 'image', data: png().toString('base64'), mimeType: 'image/png' }] }; });
    res.on('close', () => { t.close(); s.close(); });
    await s.connect(t); await t.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const c = new A.Coordinator(); c.state.skillSources = []; c.state.settings.memory = false;
  const mcp = new A.RelayMcp(c.skills, c.connections); await mcp.start(); c.setMcp(mcp);
  const bot = c.createBot({ name: 'Bandit', runtime: 'codex' });
  let bridge, result;
  try {
    const connection = await c.connections.save({ name: 'ImageGen', transport: 'http', url: `http://127.0.0.1:${fake.address().port}/mcp`, enabled: true });
    c.connections.setAccess(bot.id, connection.id, true);
    let approve = true;
    c.onEvent(e => { if (e.type === 'message' && e.message.approval?.status === 'pending') queueMicrotask(() => c.respondApproval(bot.id, e.message.approval.requestId, approve, false)); });
    bridge = new Client({ name: 'runtime', version: '1.0.0' });
    await bridge.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(bot.id))));
    globalThis.__modelRun = async ctx => { globalThis.__relayInstructions = ctx.relay?.instructions ?? ''; const [tool, args] = JSON.parse(ctx.prompt); result = await bridge.callTool({ name: 'call_app_tool', arguments: { connectionId: connection.id, tool, arguments: args } }); };
    const cards = () => (c.state.messages[bot.id] ?? []).filter(m => m.role === 'image');
    approve = false; await c.sendPrompt(bot.id, JSON.stringify(['generate_image', { prompt: 'a red kite' }]));
    assert.deepEqual(calls, []); assert.equal(cards().length, 0, 'denied call makes no card');
    approve = true; await c.sendPrompt(bot.id, JSON.stringify(['generate_image', { prompt: 'a red kite' }]));
    assert.deepEqual(calls, ['generate']);
    for (let i = 0; i < 100 && cards()[0]?.image.images.some(x => x.status === 'saving'); i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(cards().length, 1); assert.equal(cards()[0].image.status, 'completed');
    assert.equal(cards()[0].image.images[0].status, 'ready');
    assert.match(result.content.at(-1).text, /^\[Relay\] The user can see this image/);
    // The agent is told up front how generated media should come back, and those instructions reach its prompt.
    assert.match(A.MEDIA_INSTRUCTIONS, /do not paste the media URL/);
    assert.match(A.MEDIA_INSTRUCTIONS, /!\[short description\]\(https:\/\/…\)/);
    assert.match(A.MEDIA_INSTRUCTIONS, /Do not use render_ui to show a generated image/);
    assert.match(globalThis.__relayInstructions, /## Generated images and audio \(Relay\)/, 'media instructions reach the agent');
    A.saveState(c.state, true);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'relay', 'state.json'), 'utf8'), new RegExp(png().toString('base64').slice(0, 40)), 'image bytes are not stored in chat state');
    console.log('ok - full path: approval required, image block becomes a completed card, note to agent, state persistence');
  } finally { await bridge?.close(); await c.connections.close(); await mcp.close(); c.closeMemory(); fake.close(); }
}
console.log('Image tests passed; zero vendor calls.');
