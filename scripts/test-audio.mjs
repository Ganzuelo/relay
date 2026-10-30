// Generated audio cards: normalization of real ElevenLabs result envelopes, the retrieval boundary against loopback
// HTTPS, local persistence and restart recovery, and the full coordinator + Relay MCP + connector path. Offline.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import dns from 'node:dns';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch', 'audio-'));
globalThis.__audioProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: `export * from './src/shared/audio'; export * from './src/main/audio'; export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export {loadState,saveState} from './src/main/store';`, resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const protocol={}; export const app={getPath:()=>globalThis.__audioProfile}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : adapterStub, loader: 'js' }));
  } }],
});
const A = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));

// ---- Fixtures: Bandit's real ElevenLabs envelopes (URL queries redacted at source; hosts rewritten per test). ----
const FLOW = 'WgqpRLeel6NwIsunAu3J', G1 = 'JxgvyNgOTAuyehlK8lHd', G2 = 'feWkHDAKavxS5FQKvsVe';
const PROMPT = "Hey Josh, it's Bandit. Here's a quick voice narration test from Relay. A small idea becomes a conversation. That conversation becomes a plan. And with the right team, the plan becomes something you can hear, see, and use. Let's build something good.";
const envelope = o => ({ content: [{ type: 'text', text: JSON.stringify(o, null, 2) }], structuredContent: o, isError: false });
const generated = () => envelope({ flow_id: FLOW, flow_created: true, node_id: '29BR5gwa67aS2N6sdwW9', url: `https://elevenlabs.io/app/flows/${FLOW}?REDACTED`,
  results: [{ success: true, node_id: '29BR5gwa67aS2N6sdwW9', session_id: 'gb1gOjok97KyEvP5PFe9', credit_costs: { [G1]: 248.9751 } }, { success: true, node_id: '29BR5gwa67aS2N6sdwW9', session_id: 'MDUHui9VKwxvEhz5Mna8', credit_costs: { [G2]: 248.9751 } }],
  summary: { nodes_run: 1, generations_started: 2, failed: 0 }, session_ids: ['gb1gOjok97KyEvP5PFe9', 'MDUHui9VKwxvEhz5Mna8'],
  pending: [{ generation_id: G1, kind: 'audio' }, { generation_id: G2, kind: 'audio' }], poll_after_seconds: 3, view_kind: 'speech_generation' });
const voice = { voice_id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George - Warm, Captivating Storyteller', orb_url: 'https://storage.googleapis.com/x/thumbnail_64.webp?REDACTED' };
const gen = (id, status, secs) => ({ id, status, model_id: 'eleven_v4', modality: 'audio', prompt: PROMPT.slice(0, 200), duration_secs: secs, created_at_unix_ms: 1793235162154 });
const media = (id, secs, base) => ({ generation_id: id, kind: 'audio', url: `${base}/${id}/content.mp3?REDACTED`, master_url: `${base}/${id}/content.mp3?REDACTED`, prompt: PROMPT, duration_secs: secs, model_id: 'eleven_v4', voice,
  product_link: { product: 'text_to_speech', url: 'https://elevenlabs.io/app/speech-synthesis/text-to-speech?REDACTED' } });
const statusResult = (base = 'https://storage.googleapis.com/xi-backend/database/workspace/w/content_generation/s', opts = {}) => envelope({ flow_id: FLOW, flow_created: false,
  generations: opts.generations ?? [gen(G1, 'completed', 16.96), gen(G2, 'completed', 17.12)], all_completed: opts.all ?? true, has_failures: opts.failures ?? false,
  session_ids: ['gb1gOjok97KyEvP5PFe9', 'MDUHui9VKwxvEhz5Mna8'], media: opts.media ?? [media(G1, 16.96, base), media(G2, 17.12, base)] });
// A real MPEG frame header (0xFFFB) and an ID3 tag; bodies are padding.
const mp3 = (n = 4096, seed = 0) => Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'latin1'), Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(n, seed)]);

// ---- 1. Normalization ----
{
  const g = A.observeAudio('conn', { voice_id: 'x', prompt: 'short' }, generated(), 'fallback');
  assert.equal(g.key, `conn:flow:${FLOW}`);
  assert.deepEqual(g.takes.map(t => [t.id, t.state]), [[G1, 'pending'], [G2, 'pending']]);
  const s = A.observeAudio('conn', { flow_id: FLOW }, statusResult(), 'fallback');
  assert.equal(s.key, `conn:flow:${FLOW}`, 'status call groups with its generation');
  assert.equal(s.text, PROMPT, 'full line from media[].prompt, not the truncated generations[].prompt');
  assert.deepEqual(s.takes.map(t => [t.id, t.state, t.durationSecs, t.voice, t.model]), [[G1, 'completed', 16.96, voice.name, 'eleven_v4'], [G2, 'completed', 17.12, voice.name, 'eleven_v4']]);
  assert.match(s.takes[0].url, /content\.mp3/);
  // text-only envelope (no structuredContent) parses the same
  const textOnly = statusResult(); delete textOnly.structuredContent;
  assert.deepEqual(A.observeAudio('conn', {}, textOnly, 'f').takes.map(t => t.id), [G1, G2]);
  // partial: one failed generation, one completed
  const partial = A.observeAudio('conn', {}, statusResult(undefined, { generations: [gen(G1, 'completed', 1), { ...gen(G2, 'failed'), error: 'Voice unavailable' }], media: [media(G1, 1, 'https://cdn.example')], all: false, failures: true }), 'f');
  assert.deepEqual(partial.takes.map(t => [t.state, t.error]), [['completed', undefined], ['failed', 'Voice unavailable']]);
  // a run that reports failures ends: still-pending takes become failed (polling stops there)
  const stopped = A.observeAudio('conn', {}, statusResult(undefined, { generations: [{ ...gen(G1, 'failed') }, gen(G2, 'processing')], media: [], all: false, failures: true }), 'f');
  assert.deepEqual(stopped.takes.map(t => t.state), ['failed', 'failed']);
  // generic MCP content: inline audio and audio resource links
  const blocks = A.observeAudio('conn', { text: 'hello' }, { content: [{ type: 'audio', data: mp3(10).toString('base64'), mimeType: 'audio/mpeg' }, { type: 'resource_link', uri: 'https://cdn.example/a.wav', name: 'a.wav', mimeType: 'audio/wav' }] }, 'call-1');
  assert.equal(blocks.key, 'call-1'); assert.equal(blocks.text, 'hello');
  assert.deepEqual(blocks.takes.map(t => [t.state, !!t.data, t.url]), [['completed', true, undefined], ['completed', false, 'https://cdn.example/a.wav']]);
  // not audio: ordinary JSON, image media, pending non-audio work, errors
  for (const r of [envelope({ media: [{ kind: 'image', url: 'https://x/y.png' }] }), envelope({ pending: [{ generation_id: 'a', kind: 'video' }] }), envelope({ foo: 1 }), { content: [{ type: 'text', text: 'done' }] }, { ...statusResult(), isError: true }])
    assert.equal(A.observeAudio('conn', {}, r, 'f'), undefined);
  // merge: ready never regresses; completed + link -> saving; take cap
  let { takes, toSave } = A.mergeTakes([], g.takes);
  assert.equal(A.audioCardStatus(takes), 'generating'); assert.equal(toSave.length, 0);
  ({ takes, toSave } = A.mergeTakes(takes, s.takes));
  assert.deepEqual(takes.map(t => t.status), ['saving', 'saving']); assert.equal(toSave.length, 2);
  takes[0].status = 'ready'; takes[1].status = 'failed';
  assert.equal(A.audioCardStatus(takes), 'partial');
  ({ takes, toSave } = A.mergeTakes(takes, g.takes));
  assert.deepEqual(takes.map(t => t.status), ['ready', 'failed'], 'a late pending result never regresses a take');
  ({ takes, toSave } = A.mergeTakes(takes, s.takes));
  assert.deepEqual([takes.map(t => t.status), toSave.map(t => t.id)], [['ready', 'saving'], [G2]], 'a failed take recovers from a fresh status link');
  assert.equal(A.mergeTakes([], Array.from({ length: 20 }, (_, i) => ({ id: 't' + i, state: 'pending' }))).takes.length, A.MAX_AUDIO_TAKES);
  assert.equal(A.audioCardStatus([{ id: 'a', status: 'failed' }]), 'failed');
  assert.equal(A.formatDuration(16.96), '0:16'); assert.equal(A.formatDuration(125), '2:05');
  console.log('ok - normalization: real generate/status envelopes, text-only, partial, failed, MCP audio blocks/links, non-audio ignored, merge rules, take cap');
}

// ---- 2. Address and URL policy ----
{
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1',
    '::', '::1', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '::ffff:10.0.0.1', '2001:db8::1', 'not-an-ip',
    // Native v6 must be global unicast (2000::/3) outside special-purpose ranges.
    'fec0::1', 'fec0::', 'feff:ffff::1', 'febf::1', '::2', '100::1', '1fff::1', '4000::1', 'e000::1', '64:ff9b:1::a00:1',
    '2001::1', '2001:0:4136:e378::1', '2001:2::1', '2001:10::1', '2001:1ff:ffff::1', '2002:c0a8:101::1', '3fff::1', '3fff:fff::1'])
    assert.equal(A.isPrivateAddress(ip), true, ip);
  // Adjacent public controls just outside each blocked range.
  for (const ip of ['142.250.80.16', '8.8.8.8', '172.32.0.1', '2607:f8b0:4004:c07::80', '2a00:1450:4001:82b::2010',
    '2000::1', '2001:200::1', '2001:4860:4860::8888', '2001:db9::1', '2003::1', '3ffe::1', '3fff:1000::1', '2c0f:fb50:4002::1'])
    assert.equal(A.isPrivateAddress(ip), false, ip);
  assert.throws(() => A.checkAudioUrl('https://[fec0::1]/a.mp3'), /private/);
  // DNS answers: one site-local answer among public ones rejects the name; all-public answers pass through.
  const realLookup = dns.lookup;
  const answers = { 'site-local.test': [{ address: '2607:f8b0::1', family: 6 }, { address: 'fec0::1', family: 6 }], 'public.test': [{ address: '2607:f8b0::1', family: 6 }] };
  dns.lookup = (host, opts, cb) => answers[host] ? cb(null, answers[host]) : realLookup(host, opts, cb);
  const lookup = host => new Promise(resolve => A.publicLookup(host, { all: true }, (err, list) => resolve({ err, list })));
  try {
    assert.match((await lookup('site-local.test')).err?.message ?? '', /private/);
    assert.deepEqual((await lookup('public.test')).list, answers['public.test']);
  } finally { dns.lookup = realLookup; }
  for (const [url, why] of [['http://storage.googleapis.com/a.mp3', /HTTPS/], ['https://user:pw@cdn.example/a.mp3', /credentials/], ['https://cdn.example:8443/a.mp3', /standard HTTPS port/],
    ['https://localhost/a.mp3', /private/], ['https://printer.local/a.mp3', /private/], ['https://10.0.0.5/a.mp3', /private/], ['https://[::1]/a.mp3', /private/], ['https://[::ffff:127.0.0.1]/a.mp3', /private/],
    ['https://169.254.169.254/latest/meta-data', /private/], ['file:///C:/Windows/win.ini', /HTTPS/], ['not a url', /valid URL/]])
    assert.throws(() => A.checkAudioUrl(url), why, url);
  assert.equal(A.checkAudioUrl('https://storage.googleapis.com/xi-backend/a/content.mp3?X-Goog-Signature=abc').hostname, 'storage.googleapis.com');
  // The socket's own DNS lookup rejects names that resolve privately (no rebinding gap between check and connect).
  await new Promise((resolve, reject) => A.publicLookup('localhost', { all: true }, err => { try { assert.match(err.message, /private/); resolve(); } catch (e) { reject(e); } }));
  assert.equal(A.sniffAudio(mp3()), 'audio/mpeg');
  assert.equal(A.sniffAudio(Buffer.from('RIFF\0\0\0\0WAVEfmt ', 'latin1')), 'audio/wav');
  assert.equal(A.sniffAudio(Buffer.from('OggS\0\0\0\0\0\0\0\0', 'latin1')), 'audio/ogg');
  assert.equal(A.sniffAudio(Buffer.from('<html><body>signed url expired</body></html>')), undefined);
  console.log('ok - address policy (v4/v6/mapped/NAT64), URL policy (scheme, credentials, port, local names, metadata IP), DNS-time private rejection, content sniffing');
}

// ---- 3. Bounded HTTPS retrieval against a loopback server ----
const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
const openssl = ['openssl', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'].find(bin => { try { execFileSync(bin, ['version'], { stdio: 'ignore' }); return true; } catch { return false; } });
if (!openssl) throw new Error('openssl is required to create a throwaway loopback certificate for this test.');
execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=audio.test'], { stdio: 'ignore' });
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // loopback test certificate only
const hits = [];
const routes = {
  '/ok.mp3': res => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(mp3(8192, 1)); },
  '/octet.mp3': res => { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); res.end(mp3(100, 2)); },
  '/html': res => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>login</html>'); },
  '/fake.mp3': res => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end('<Error>AccessDenied</Error>'); },
  '/expired.mp3': res => { res.writeHead(403); res.end('expired'); },
  '/declared-big': res => { res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(64 * 1024 * 1024) }); res.end(); },
  '/streamed-big': res => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); const chunk = mp3(64 * 1024); let n = 0; const push = () => { while (n++ < 40) if (!res.write(chunk)) return res.once('drain', push); res.end(); }; push(); },
  '/slow': res => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.write(mp3(10)); },
  '/redirect': res => { res.writeHead(302, { Location: '/ok.mp3' }); res.end(); },
  '/loop': res => { res.writeHead(302, { Location: '/loop' }); res.end(); },
  '/to-http': res => { res.writeHead(302, { Location: 'http://audio.test/ok.mp3' }); res.end(); },
  '/to-metadata': res => { res.writeHead(302, { Location: 'https://169.254.169.254/latest' }); res.end(); },
  '/to-site-local': res => { res.writeHead(302, { Location: 'https://[fec0::1]/a.mp3' }); res.end(); },
  '/to-site-local-name': res => { res.writeHead(302, { Location: 'https://site-local.test/a.mp3' }); res.end(); },
  // Endless bodies on a redirect or error status: the client must hang up rather than drain them.
  '/redirect-flood': res => flood(res, 302, { Location: '/ok.mp3' }),
  '/error-flood': res => flood(res, 500, {}),
};
const floods = [];
function flood(res, status, headers) {
  const state = { closed: false }; floods.push(state);
  res.writeHead(status, headers);
  const chunk = Buffer.alloc(64 * 1024);
  res.on('close', () => { state.closed = true; });
  const push = () => { while (!state.closed && res.write(chunk)); if (!state.closed) res.once('drain', push); };
  push();
  setTimeout(() => res.destroy(), 10_000).unref();
}
const hungUp = async state => { for (let i = 0; i < 50 && !state.closed; i++) await new Promise(r => setTimeout(r, 20)); return state.closed; };
const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => { hits.push({ url: req.url, headers: req.headers }); (routes[req.url.split('?')[0]] ?? (r => { r.writeHead(404); r.end(); }))(res); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `https://audio.test:${port}`;
// Test-only: allow the loopback port and resolve audio.test to it. Everything else uses the production checks.
const testCheck = raw => { const u = new URL(raw); if (u.hostname !== 'audio.test') return A.checkAudioUrl(raw); if (u.protocol !== 'https:') throw new Error('Relay only downloads audio over HTTPS.'); return u; };
const testLookup = (host, opts, cb) => host === 'audio.test' ? (opts.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) : A.publicLookup(host, opts, cb);
const testFetch = (url, extra = {}) => A.fetchAudio(url, { checkUrl: testCheck, lookup: testLookup, ...extra });
try {
  const ok = await testFetch(`${base}/ok.mp3?X-Signature=secret`);
  assert.equal(ok.mime, 'audio/mpeg'); assert.equal(ok.bytes.length, mp3(8192).length);
  const h = hits.at(-1).headers;
  assert.equal(h.authorization, undefined); assert.equal(h.cookie, undefined); assert.equal(h.accept, 'audio/*');
  assert.equal((await testFetch(`${base}/octet.mp3`)).mime, 'audio/mpeg', 'octet-stream accepted when the bytes are audio');
  assert.equal((await testFetch(`${base}/redirect`)).mime, 'audio/mpeg');
  await assert.rejects(testFetch(`${base}/html`), /did not return audio/);
  await assert.rejects(testFetch(`${base}/fake.mp3`), /not a supported audio format/);
  await assert.rejects(testFetch(`${base}/expired.mp3`), /expired/);
  await assert.rejects(testFetch(`${base}/declared-big`), /larger than 25 MB/);
  await assert.rejects(testFetch(`${base}/streamed-big`, { maxBytes: 1024 * 1024 }), /larger than 1 MB/);
  await assert.rejects(testFetch(`${base}/slow`, { timeoutMs: 300 }), /timed out/);
  await assert.rejects(testFetch(`${base}/loop`), /redirected too many times/);
  await assert.rejects(testFetch(`${base}/to-http`), /HTTPS/);
  await assert.rejects(testFetch(`${base}/to-metadata`), /private/);
  await assert.rejects(testFetch(`${base}/to-site-local`), /private/);
  {
    const realLookup = dns.lookup;
    dns.lookup = (host, opts, cb) => host === 'site-local.test' ? cb(null, [{ address: 'fec0::1', family: 6 }]) : realLookup(host, opts, cb);
    try { await assert.rejects(testFetch(`${base}/to-site-local-name`), /private/); } finally { dns.lookup = realLookup; }
  }
  assert.equal((await testFetch(`${base}/redirect-flood`)).mime, 'audio/mpeg');
  assert.ok(await hungUp(floods[0]), 'redirect body is not drained');
  await assert.rejects(testFetch(`${base}/error-flood`), /answered 500/);
  assert.ok(await hungUp(floods[1]), 'error body is not drained');
  const stop = new AbortController(); const pending = testFetch(`${base}/slow`, { signal: stop.signal }); setTimeout(() => stop.abort(), 50);
  await assert.rejects(pending, /stopped/);
  // Production policy end to end: the same loopback server is refused at DNS time, before any request is sent.
  const before = hits.length;
  await assert.rejects(A.fetchAudio(`https://localhost/ok.mp3`), /private/);
  await assert.rejects(A.fetchAudio(`${base}/ok.mp3`, { checkUrl: u => new URL(u) }), /private|ENOTFOUND|getaddrinfo/);
  await assert.rejects(A.fetchAudio(`https://127.0.0.1/ok.mp3`), /private/);
  assert.equal(hits.length, before, 'no request reached the private address');
  console.log('ok - bounded retrieval: no credentials sent, audio sniffing, content type, expired link, declared/streamed size caps, timeout, abort, redirects (limit, HTTPS-only, private target), private DNS refused before connect');

  // ---- 4. Storage, range serving, card lifecycle, restart recovery ----
  const stored = A.storeAudio(mp3(1000, 3));
  const file = A.audioFilePath(stored.fileId);
  assert.ok(fs.existsSync(file)); assert.equal(fs.readdirSync(path.dirname(file)).filter(f => f.endsWith('.part')).length, 0, 'no temp files left');
  assert.throws(() => A.storeAudio(Buffer.from('<html>')), /not a supported audio format/);
  assert.throws(() => A.audioFilePath('../state.json'), /Invalid/);
  const full = A.audioResponse(stored.fileId, null);
  assert.equal(full.status, 200); assert.equal(full.headers.get('content-type'), 'audio/mpeg'); assert.equal(full.headers.get('accept-ranges'), 'bytes');
  const part = A.audioResponse(stored.fileId, 'bytes=10-19');
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), `bytes 10-19/${stored.size}`); assert.equal((await part.arrayBuffer()).byteLength, 10);
  assert.equal(A.audioResponse(stored.fileId, 'bytes=-5').headers.get('content-range'), `bytes ${stored.size - 5}-${stored.size - 1}/${stored.size}`);
  assert.equal(A.audioResponse(stored.fileId, `bytes=${stored.size}-`).status, 416);
  assert.equal(A.audioResponse('../../secrets.json', null).status, 404);
  assert.equal(A.audioResponse('00000000-0000-0000-0000-000000000000', null).status, 404);

  const messages = { bot: [] }, puts = [];
  const host = { messages: id => messages[id] ??= [], putMessage: m => { const l = messages[m.botId] ??= []; const i = l.findIndex(x => x.id === m.id); if (i >= 0) l[i] = m; else l.push(m); puts.push(structuredClone(m)); }, agentName: () => 'Bandit' };
  let fails = new Set();
  const svc = new A.AudioService(host, url => { const id = /\/(\w+)\/content\.mp3/.exec(url)?.[1]; return fails.has(id) ? Promise.reject(new Error('The audio link has expired or is no longer accessible.')) : testFetch(`${base}/ok.mp3`); });
  const conn = { id: 'eleven', name: 'ElevenLabs' };
  const note1 = svc.observe('bot', conn, 'creative_generate_speech', { prompt: PROMPT }, generated(), 'c1');
  assert.match(note1, /inline player card/); assert.match(note1, /does not poll/); assert.match(note1, /Never start a new generation/);
  assert.equal(messages.bot.length, 1); const card = () => messages.bot[0].audio;
  assert.deepEqual([card().status, card().takes.map(t => t.status), card().source], ['generating', ['pending', 'pending'], 'ElevenLabs']);
  fails = new Set([G2]);
  svc.observe('bot', conn, 'creative_get_flow_run_status', { flow_id: FLOW }, statusResult(`${base}/x`), 'c2');
  assert.equal(messages.bot.length, 1, 'status updates the same card');
  assert.deepEqual(card().takes.map(t => t.status), ['saving', 'saving']);
  for (let i = 0; i < 100 && card().takes.some(t => t.status === 'saving'); i++) await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(card().takes.map(t => t.status), ['ready', 'failed']); assert.equal(card().status, 'partial');
  assert.match(card().takes[1].error, /expired/);
  assert.ok(fs.existsSync(A.audioFilePath(card().takes[0].fileId)));
  assert.doesNotMatch(JSON.stringify(messages), /content\.mp3|REDACTED|audio\.test/, 'no remote links in chat state');
  // Retry downloads again with this session's link; never calls the provider.
  fails = new Set();
  await svc.retry('bot', messages.bot[0].id, G2);
  assert.deepEqual(card().takes.map(t => t.status), ['ready', 'ready']); assert.equal(card().status, 'completed');
  // A repeated status check keeps the saved copies (no second download).
  const downloads = hits.length;
  svc.observe('bot', conn, 'creative_get_flow_run_status', { flow_id: FLOW }, statusResult(`${base}/x`), 'c3');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(hits.length, downloads); assert.equal(card().status, 'completed');
  // A different flow is its own card; non-audio results add nothing and return no note.
  svc.observe('bot', conn, 'creative_generate_speech', {}, envelope({ flow_id: 'OtherFlow', pending: [{ generation_id: 'g9', kind: 'audio' }] }), 'c4');
  assert.equal(messages.bot.length, 2);
  assert.equal(svc.observe('bot', conn, 'creative_list_voices', {}, envelope({ voices: [] }), 'c5'), undefined); assert.equal(messages.bot.length, 2);
  // Download names and paths come from Relay's copy.
  const dl = svc.file('bot', messages.bot[0].id, G1);
  assert.equal(dl.name, 'ElevenLabs take 1.mp3'); assert.equal(dl.path, A.audioFilePath(card().takes[0].fileId));
  assert.throws(() => svc.file('bot', messages.bot[1].id, 'g9'), /not saved yet/);

  // Restart: saved state reloads, ready takes still play after the source link is gone, interrupted saves say so.
  const saved = JSON.parse(JSON.stringify(messages));
  saved.bot[1].audio.takes.push({ id: 'interrupted', status: 'saving' });
  saved.bot[1].audio.status = 'generating';
  const ghost = { id: 'ghost', status: 'ready', fileId: '11111111-1111-1111-1111-111111111111', mime: 'audio/mpeg' };
  saved.bot[1].audio.takes.push(ghost);
  server.close(); // source links are now unreachable, like an expired signed URL
  const restarted = new A.AudioService({ ...host, messages: id => saved[id] ?? [] });
  restarted.recover(saved);
  assert.deepEqual(saved.bot[0].audio.takes.map(t => t.status), ['ready', 'ready']);
  for (const t of saved.bot[0].audio.takes) assert.equal(A.audioResponse(t.fileId, 'bytes=0-1').status, 206, 'plays from the local copy after restart');
  const after = saved.bot[1].audio.takes;
  assert.match(after.find(t => t.id === 'interrupted').error, /Relay closed before this take was saved/);
  assert.match(after.find(t => t.id === 'ghost').error, /missing/);
  await assert.rejects(restarted.retry('bot', saved.bot[1].id, 'interrupted'), /Ask Bandit to check the generation status again \(this doesn't start a new generation\)/);
  console.log('ok - storage (atomic, sniffed, traversal-safe), byte ranges, generating -> saving -> partial -> retry -> completed, one card per flow, no duplicate downloads, no links in state, downloads, restart with unreachable source, interrupted and missing copies');
} finally { server.close(); }

// ---- 5. Full path: coordinator + Relay MCP + approved connector call ----
{
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const z = (await import('zod')).z;
  const inline = mp3(500, 7).toString('base64');
  const calls = [];
  const mcpServer = () => {
    const s = new McpServer({ name: 'fake-elevenlabs', version: '1.0.0' });
    s.registerTool('creative_generate_speech', { inputSchema: { prompt: z.string() } }, async a => { calls.push('generate'); return generated(); });
    s.registerTool('creative_get_flow_run_status', { inputSchema: { flow_id: z.string() }, annotations: { readOnlyHint: true } }, async () => { calls.push('status');
      return { content: [{ type: 'text', text: '{"flow_id":"' + FLOW + '","all_completed":true}' }, { type: 'audio', data: inline, mimeType: 'audio/mpeg' }] }; });
    return s;
  };
  const fake = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const s = mcpServer(); res.on('close', () => { t.close(); s.close(); });
    await s.connect(t); await t.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const c = new A.Coordinator(); c.state.skillSources = []; c.state.settings.memory = false;
  const mcp = new A.RelayMcp(c.skills, c.connections); await mcp.start(); c.setMcp(mcp);
  const bot = c.createBot({ name: 'Bandit', runtime: 'codex' });
  let bridge;
  try {
    const connection = await c.connections.save({ name: 'ElevenLabs', transport: 'http', url: `http://127.0.0.1:${fake.address().port}/mcp`, enabled: true });
    c.connections.setAccess(bot.id, connection.id, true);
    let approvals = 0, approve = true, result;
    c.onEvent(e => { if (e.type === 'message' && e.message.approval?.status === 'pending') { approvals++; queueMicrotask(() => c.respondApproval(bot.id, e.message.approval.requestId, approve, false)); } });
    bridge = new Client({ name: 'runtime', version: '1.0.0' });
    await bridge.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(bot.id))));
    globalThis.__modelRun = async ctx => { const [tool, args] = JSON.parse(ctx.prompt); result = await bridge.callTool({ name: 'call_app_tool', arguments: { connectionId: connection.id, tool, arguments: args } }); };
    const cards = () => (c.state.messages[bot.id] ?? []).filter(m => m.role === 'audio');
    // Denied: nothing runs, no card.
    approve = false; await c.sendPrompt(bot.id, JSON.stringify(['creative_generate_speech', { prompt: 'Hi' }]));
    assert.equal(approvals, 1); assert.deepEqual(calls, []); assert.equal(cards().length, 0);
    // Approved generate: a generating card and the note for the agent.
    approve = true; await c.sendPrompt(bot.id, JSON.stringify(['creative_generate_speech', { prompt: 'Hi' }]));
    assert.equal(approvals, 2, 'every call still asks'); assert.deepEqual(calls, ['generate']);
    assert.equal(cards().length, 1); assert.equal(cards()[0].audio.status, 'generating');
    assert.match(result.content.at(-1).text, /^\[Relay\] The user can see this audio/);
    // Status (inline MCP audio): same flow card, new take saved locally from the result bytes.
    await c.sendPrompt(bot.id, JSON.stringify(['creative_get_flow_run_status', { flow_id: FLOW }]));
    assert.equal(approvals, 3); assert.deepEqual(calls, ['generate', 'status'], 'Relay never calls the provider on its own');
    for (let i = 0; i < 100 && cards()[0].audio.takes.some(t => t.status === 'saving'); i++) await new Promise(r => setTimeout(r, 20));
    const takes = cards()[0].audio.takes;
    assert.equal(cards().length, 1); assert.deepEqual(takes.map(t => t.status), ['pending', 'pending', 'ready']);
    assert.ok(fs.existsSync(A.audioFilePath(takes[2].fileId)));
    A.saveState(c.state, true);
    const reloaded = A.loadState();
    assert.deepEqual(reloaded.messages[bot.id].filter(m => m.role === 'audio')[0].audio.takes.map(t => t.status), ['pending', 'pending', 'ready'], 'cards persist in state.json');
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'relay', 'state.json'), 'utf8'), new RegExp(inline.slice(0, 40)), 'audio bytes are not stored in chat state');
    console.log('ok - full path: approval still required for every call (deny = no call, no card), card from approved result, note to agent, inline MCP audio saved, state persistence, no provider calls by Relay');
  } finally { await bridge?.close(); await c.connections.close(); await mcp.close(); c.closeMemory(); fake.close(); }
}
console.log('Audio tests passed; zero vendor calls.');
