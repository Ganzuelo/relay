// Generated audio: Relay's local copies of connector audio and the chat cards that play them (see shared/audio.ts).
//
// Retrieval boundary (remote URLs come from external tool results, so they are untrusted):
// - HTTPS only on the default port, no userinfo; at most 3 redirects, each checked the same way
// - every address the hostname resolves to must be public: the check runs in the socket's own DNS lookup, so a
//   rebinding answer can't slip between check and connect; IP-literal hosts are checked before connecting
// - no credentials: the connector's headers/tokens are never sent, and Node keeps no cookies
// - bounded: 25 MB (declared and streamed), 60 s overall; the bytes must sniff as a known audio container
// Files are written atomically to <userData>/relay/audio/<uuid> and served to the window as relay-audio://file/<uuid>
// with byte ranges, so seeking works and playback survives restarts and expired source links.
import { app, protocol } from 'electron';
import dns from 'node:dns';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LookupFunction } from 'node:net';
import type { Message } from '../shared/types';
import { audioCardStatus, mergeTakes, observeAudio, type AudioCard, type AudioTake, type ObservedTake } from '../shared/audio';

export const AUDIO_SCHEME = 'relay-audio';
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 3;
/** Signed provider links are short-lived (ElevenLabs: 2 hours); retrying an older one is pointless. */
const URL_LIFETIME_MS = 2 * 60 * 60 * 1000;

const directory = () => path.join(app.getPath('userData'), 'relay', 'audio');
const validId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id);
export function audioFilePath(id: string) {
  if (!validId(id)) throw new Error('Invalid audio file.');
  return path.join(directory(), id);
}

/** Must run before app 'ready'. `stream` lets <audio> seek with range requests. */
export function audioSchemePrivileges() {
  return { scheme: AUDIO_SCHEME, privileges: { standard: true, secure: true, stream: true } };
}

// ---- Address policy ----

const v4 = (ip: string) => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0);
const V4_BLOCKED: [string, number][] = [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]];

/** Loopback, private, link-local, shared, documentation, multicast and reserved addresses (v4 and v6). */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) { const n = v4(ip); return V4_BLOCKED.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4(base) / 2 ** (32 - bits))); }
  if (!net.isIPv6(ip)) return true;
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = /^(?:::ffff:(?:0:)?|64:ff9b::|::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isPrivateAddress(mapped[1]);
  const words = expandV6(lower);
  if (!words) return true;
  const [a, b] = words;
  // Only global unicast (2000::/3) is public; this excludes ::, ::1, hex-written mapped/NAT64 forms, ULA, link-local,
  // deprecated site-local (fec0::/10), multicast and every unassigned range.
  if ((a & 0xe000) !== 0x2000) return true;
  // Special-purpose ranges inside 2000::/3: IETF protocol assignments incl. Teredo/benchmarking/ORCHID (2001::/23),
  // documentation (2001:db8::/32, 3fff::/20) and 6to4 (2002::/16), which can embed private IPv4.
  return (a === 0x2001 && b < 0x0200) || (a === 0x2001 && b === 0x0db8) || a === 0x2002 || (a === 0x3fff && b < 0x1000);
}
function expandV6(ip: string): number[] | undefined {
  const [head, tail, extra] = ip.split('::');
  if (extra !== undefined) return undefined;
  const part = (s: string) => (s ? s.split(':') : []);
  const h = part(head), t = part(tail ?? '');
  const fill = tail === undefined ? 0 : 8 - h.length - t.length;
  const all = [...h, ...Array(Math.max(0, fill)).fill('0'), ...t];
  if (all.length !== 8 || all.some(w => !/^[0-9a-f]{1,4}$/.test(w))) return undefined;
  return all.map(w => parseInt(w, 16));
}

/** Throws the user-facing reason a URL may not be fetched. */
export function checkAudioUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('The audio link is not a valid URL.'); }
  if (url.protocol !== 'https:') throw new Error('Relay only downloads audio over HTTPS.');
  if (url.username || url.password) throw new Error('Relay does not download audio links that contain credentials.');
  if (url.port && url.port !== '443') throw new Error('Relay only downloads audio from the standard HTTPS port.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isPrivateAddress(host)) throw new Error('Relay does not download audio from local or private network addresses.');
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new Error('Relay does not download audio from local or private network addresses.');
  return url;
}

/** DNS lookup for the download socket: every answer must be public. */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return (callback as (e: Error) => void)(err);
    const list = addresses as dns.LookupAddress[];
    if (!list.length || list.some(a => isPrivateAddress(a.address))) {
      return (callback as (e: Error) => void)(Object.assign(new Error('Relay does not download audio from local or private network addresses.'), { code: 'ERELAYPRIVATE' }));
    }
    if ((options as dns.LookupOptions).all) (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    else callback(null, list[0].address, list[0].family);
  });
};

// ---- Content checks ----

/** The audio container the bytes start with, or undefined. */
export function sniffAudio(b: Uint8Array): string | undefined {
  const ascii = (from: number, to: number) => Buffer.from(b.subarray(from, to)).toString('latin1');
  if (b.length < 12) return undefined;
  if (ascii(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return 'audio/mpeg';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(0, 4) === 'fLaC') return 'audio/flac';
  if (ascii(4, 8) === 'ftyp') return 'audio/mp4';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm';
  return undefined;
}

export interface FetchOptions { signal?: AbortSignal; maxBytes?: number; timeoutMs?: number; lookup?: LookupFunction; checkUrl?: (url: string) => URL }

/** Downloads one audio file under the retrieval boundary above. */
export async function fetchAudio(raw: string, opts: FetchOptions = {}): Promise<{ bytes: Buffer; mime: string }> {
  const maxBytes = opts.maxBytes ?? MAX_AUDIO_BYTES, check = opts.checkUrl ?? checkAudioUrl;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? FETCH_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let url = check(raw);
  for (let hop = 0; ; hop++) {
    const res = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      const req = https.get(url, { lookup: opts.lookup ?? publicLookup, signal, agent: false, headers: { Accept: 'audio/*', 'User-Agent': 'Relay' } }, resolve);
      req.on('error', reject);
    }).catch(e => { throw new Error(signal.aborted ? (timeout.aborted ? 'The audio download timed out.' : 'The audio download was stopped.') : (e as Error).message || 'The audio download failed.'); });
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.destroy(); // don't read a body that maxBytes doesn't bound
      if (hop >= MAX_REDIRECTS) throw new Error('The audio link redirected too many times.');
      url = check(new URL(res.headers.location, url).toString());
      continue;
    }
    if (status !== 200) { res.destroy(); throw new Error(status === 403 || status === 410 ? 'The audio link has expired or is no longer accessible.' : `The audio server answered ${status}.`); }
    const declared = Number(res.headers['content-length']);
    if (declared > maxBytes) { res.destroy(); throw new Error(`The audio file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`); }
    const type = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type && !type.startsWith('audio/') && type !== 'application/octet-stream' && type !== 'binary/octet-stream') { res.destroy(); throw new Error('The link did not return audio.'); }
    const chunks: Buffer[] = []; let size = 0;
    try {
      for await (const chunk of res) {
        size += (chunk as Buffer).length;
        if (size > maxBytes) { res.destroy(); throw new Error(`The audio file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`); }
        chunks.push(chunk as Buffer);
      }
    } catch (e) { throw signal.aborted ? new Error(timeout.aborted ? 'The audio download timed out.' : 'The audio download was stopped.') : e; }
    const bytes = Buffer.concat(chunks);
    const mime = sniffAudio(bytes);
    if (!mime) throw new Error('The downloaded file is not a supported audio format.');
    return { bytes, mime };
  }
}

/** Writes a copy atomically (temp file, then rename); a failed write leaves nothing behind. */
export function storeAudio(bytes: Buffer): { fileId: string; size: number; mime: string } {
  const mime = sniffAudio(bytes);
  if (!mime) throw new Error('The file is not a supported audio format.');
  if (!bytes.length || bytes.length > MAX_AUDIO_BYTES) throw new Error('The audio file is empty or too large.');
  const fileId = randomUUID(), file = audioFilePath(fileId), temp = `${file}.${randomUUID()}.part`;
  try {
    fs.mkdirSync(directory(), { recursive: true });
    fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (e) {
    fs.rmSync(temp, { force: true });
    throw new Error(`Relay couldn't save the audio: ${(e as NodeJS.ErrnoException).code === 'ENOSPC' ? 'the disk is full' : (e as Error).message}.`);
  }
  return { fileId, size: bytes.length, mime };
}

/** A response for relay-audio://file/<id>, honoring a single byte range. */
export function audioResponse(fileId: string, range: string | null): Response {
  let file: string;
  try { file = audioFilePath(fileId); } catch { return new Response('Not found', { status: 404 }); }
  let data: Buffer;
  try { data = fs.readFileSync(file); } catch { return new Response('Not found', { status: 404 }); }
  const headers = { 'Content-Type': sniffAudio(data) ?? 'application/octet-stream', 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!m || (!m[1] && !m[2])) return new Response(new Uint8Array(data), { headers: { ...headers, 'Content-Length': String(data.length) } });
  let start = m[1] ? Number(m[1]) : Math.max(0, data.length - Number(m[2]));
  let end = m[1] && m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
  if (start >= data.length || start > end) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${data.length}` } });
  start = Math.max(0, start); end = Math.max(start, end);
  return new Response(new Uint8Array(data.subarray(start, end + 1)), { status: 206, headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${data.length}` } });
}

export function handleAudioScheme() {
  protocol.handle(AUDIO_SCHEME, request => {
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.hostname !== 'file') return new Response('Not found', { status: 404 });
    return audioResponse(url.pathname.slice(1), request.headers.get('range'));
  });
}

// ---- Chat cards ----

interface Host {
  messages(botId: string): Message[];
  putMessage(m: Message): void;
  agentName(botId: string): string;
}

/** Turns audio tool results into cards and keeps Relay's local copies. */
export class AudioService {
  /** Source links for takes being saved or retryable this session (never persisted: they're short-lived and signed). */
  private sources = new Map<string, { take: ObservedTake; at: number }>();
  private saving = new Map<string, Promise<void>>();
  constructor(private host: Host, private fetcher: (url: string) => Promise<{ bytes: Buffer; mime: string }> = url => fetchAudio(url)) {}

  /** Takes left mid-download by a previous run of Relay can't finish; say so instead of spinning forever. */
  recover(all: Record<string, Message[]>) {
    for (const list of Object.values(all)) for (const m of list) {
      if (m.role !== 'audio' || !m.audio) continue;
      let changed = false;
      for (const t of m.audio.takes) {
        if (t.status === 'saving') { t.status = 'failed'; t.error = 'Relay closed before this take was saved. Ask the agent to check the generation status again for a fresh link.'; changed = true; }
        if (t.status === 'ready' && t.fileId && !fs.existsSync(audioFilePath(t.fileId))) { t.status = 'failed'; t.error = "Relay's saved copy of this take is missing."; t.fileId = undefined; changed = true; }
      }
      if (changed) m.audio.status = audioCardStatus(m.audio.takes);
    }
  }

  private find(botId: string, key: string) { return this.host.messages(botId).find(m => m.role === 'audio' && m.audio?.key === key); }
  private take(botId: string, messageId: string, takeId: string) {
    const m = this.host.messages(botId).find(x => x.id === messageId && x.role === 'audio' && x.audio);
    const t = m?.audio!.takes.find(x => x.id === takeId);
    if (!m || !t) throw new Error('That audio take is no longer in this chat.');
    return { m, t };
  }
  private update(m: Message, fn: (card: AudioCard) => void) {
    const card = structuredClone(m.audio!);
    fn(card); card.status = audioCardStatus(card.takes);
    this.host.putMessage({ ...m, audio: card });
  }

  /**
   * Called with each successful connector result. Returns a note for the agent when the result held audio, or
   * undefined (the result is then untouched). Never starts a provider call of its own.
   */
  observe(botId: string, connection: { id: string; name: string }, tool: string, args: Record<string, unknown>, result: Record<string, unknown>, callId: string): string | undefined {
    const seen = observeAudio(connection.id, args, result, `${connection.id}:call:${callId}`);
    if (!seen) return undefined;
    const existing = this.find(botId, seen.key);
    const { takes, toSave } = mergeTakes(existing?.audio?.takes ?? [], seen.takes);
    const card: AudioCard = { key: seen.key, connectionId: connection.id, source: connection.name, title: existing?.audio?.title ?? 'Generated audio',
      text: existing?.audio?.text ?? seen.text, takes, status: audioCardStatus(takes) };
    const message: Message = existing ? { ...existing, audio: card, text: card.title } : { id: randomUUID(), botId, role: 'audio', text: card.title, createdAt: Date.now(), audio: card };
    this.host.putMessage(message);
    for (const o of toSave) { this.sources.set(`${message.id}:${o.id}`, { take: o, at: Date.now() }); this.save(botId, message.id, o); }
    const pending = takes.filter(t => t.status === 'pending').length;
    return `[Relay] The user can see this audio in an inline player card in their chat (${takes.length} take${takes.length === 1 ? '' : 's'}${pending ? `, ${pending} still generating` : ''}); Relay saves completed takes locally. Don't paste the audio links or describe the player.` +
      (pending ? ' Relay does not poll by itself: check the status as the tool describes until it finishes, and the same card updates.' : '') +
      ' Never start a new generation to fix a failed or expired take unless the user asks for one.';
  }

  private save(botId: string, messageId: string, o: ObservedTake) {
    const key = `${messageId}:${o.id}`;
    if (this.saving.has(key)) return this.saving.get(key)!;
    const job = (async () => {
      let patch: Partial<AudioTake>;
      try {
        const got = o.data ? { bytes: Buffer.from(o.data.base64, 'base64') } : await this.fetcher(o.url!);
        if (got.bytes.length > MAX_AUDIO_BYTES) throw new Error('The audio file is larger than 25 MB.');
        const stored = storeAudio(got.bytes);
        patch = { status: 'ready', fileId: stored.fileId, mime: stored.mime, size: stored.size, error: undefined };
        this.sources.delete(key);
      } catch (e) { patch = { status: 'failed', error: (e as Error).message.slice(0, 300) }; }
      const m = this.host.messages(botId).find(x => x.id === messageId && x.audio);
      if (m) this.update(m, card => { const t = card.takes.find(x => x.id === o.id); if (t) Object.assign(t, patch); });
    })().finally(() => this.saving.delete(key));
    this.saving.set(key, job);
    return job;
  }

  /** Tries the download again with the link from this session, if it can still be valid; never calls the provider. */
  async retry(botId: string, messageId: string, takeId: string) {
    const { m, t } = this.take(botId, messageId, takeId);
    if (t.status !== 'failed') return;
    const source = this.sources.get(`${messageId}:${takeId}`);
    if (!source || Date.now() - source.at > URL_LIFETIME_MS) {
      throw new Error(`Relay no longer has a valid link for this take. Ask ${this.host.agentName(botId)} to check the generation status again (this doesn't start a new generation).`);
    }
    this.update(m, card => { const x = card.takes.find(y => y.id === takeId)!; x.status = 'saving'; x.error = undefined; });
    await this.save(botId, messageId, source.take);
  }

  /** The saved file for a take, for "Download". */
  file(botId: string, messageId: string, takeId: string) {
    const { m, t } = this.take(botId, messageId, takeId);
    if (t.status !== 'ready' || !t.fileId) throw new Error('This take is not saved yet.');
    const ext = { 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/aac': 'aac' }[t.mime ?? ''] ?? 'audio';
    const index = m.audio!.takes.indexOf(t) + 1;
    return { path: audioFilePath(t.fileId), name: `${m.audio!.source.replace(/[^\w -]+/g, '').trim() || 'Audio'} take ${index}.${ext}` };
  }
}
