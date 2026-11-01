// Generated images: Relay's local copies of connector images and the chat cards that show them
// (see shared/image.ts). The retrieval boundary mirrors generated audio (src/main/audio.ts):
// HTTPS only on the default port, no userinfo, at most 3 redirects, every resolved address public
// (checked in the socket's own DNS lookup), no credentials sent, bounded at 25 MB / 60 s, and the
// bytes must sniff as a known raster image format. SVG is refused: it can carry script.
// Files are written atomically to <userData>/relay/images/<uuid> and served as relay-image://file/<uuid>,
// so images survive restarts and expired source links.
import { app, protocol } from 'electron';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LookupFunction } from 'node:net';
import type { Message } from '../shared/types';
import { imageCardStatus, mergeImages, observeImage, type GeneratedImage, type ImageCard, type ObservedImage } from '../shared/image';
import { isPrivateAddress, publicLookup } from './audio';

export { isPrivateAddress, publicLookup };

export const IMAGE_SCHEME = 'relay-image';
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 3;
/** Signed provider links are short-lived; retrying an older one is pointless. */
const URL_LIFETIME_MS = 2 * 60 * 60 * 1000;

const directory = () => path.join(app.getPath('userData'), 'relay', 'images');
const validId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id);
export function imageFilePath(id: string) {
  if (!validId(id)) throw new Error('Invalid image file.');
  return path.join(directory(), id);
}

/** Must run before app 'ready'. */
export function imageSchemePrivileges() {
  return { scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } };
}

/** Throws the user-facing reason a URL may not be fetched. */
export function checkImageUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('The image link is not a valid URL.'); }
  if (url.protocol !== 'https:') throw new Error('Relay only downloads images over HTTPS.');
  if (url.username || url.password) throw new Error('Relay does not download image links that contain credentials.');
  if (url.port && url.port !== '443') throw new Error('Relay only downloads images from the standard HTTPS port.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isPrivateAddress(host)) throw new Error('Relay does not download images from local or private network addresses.');
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new Error('Relay does not download images from local or private network addresses.');
  return url;
}

// ---- Content checks ----

/** The raster image format the bytes start with, or undefined. SVG and other markup never match. */
export function sniffImage(b: Uint8Array): string | undefined {
  const ascii = (from: number, to: number) => Buffer.from(b.subarray(from, to)).toString('latin1');
  if (b.length < 12) return undefined;
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(4, 8) === 'ftyp' && ['avif', 'avis'].includes(ascii(8, 12))) return 'image/avif';
  if (ascii(0, 2) === 'BM') return 'image/bmp';
  return undefined;
}

/** Pixel dimensions from the image header, when the format carries them cheaply. */
export function imageDimensions(b: Uint8Array, mime: string): { width: number; height: number } | undefined {
  const buf = Buffer.from(b);
  try {
    if (mime === 'image/png' && buf.length >= 24) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (mime === 'image/gif' && buf.length >= 10) return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if (mime === 'image/webp' && buf.length >= 30) {
      const kind = buf.toString('latin1', 12, 16);
      if (kind === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (kind === 'VP8L' && buf.length >= 25) { const bits = buf.readUInt32LE(21); return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }; }
      if (kind === 'VP8 ' && buf.length >= 30) return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (mime === 'image/jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        const len = buf.readUInt16BE(i + 2);
        // SOF0-SOF15 except DHT, JPG and DAC carry the frame size.
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        i += 2 + len;
      }
    }
  } catch { /* a truncated header is still a displayable image elsewhere */ }
  return undefined;
}

export interface ImageFetchOptions { signal?: AbortSignal; maxBytes?: number; timeoutMs?: number; lookup?: LookupFunction; checkUrl?: (url: string) => URL }

/** Downloads one image under the retrieval boundary above. */
export async function fetchImage(raw: string, opts: ImageFetchOptions = {}): Promise<{ bytes: Buffer; mime: string; width?: number; height?: number }> {
  const maxBytes = opts.maxBytes ?? MAX_IMAGE_BYTES, check = opts.checkUrl ?? checkImageUrl;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? FETCH_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let url = check(raw);
  for (let hop = 0; ; hop++) {
    const res = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      const req = https.get(url, { lookup: opts.lookup ?? publicLookup, signal, agent: false, headers: { Accept: 'image/*', 'User-Agent': 'Relay' } }, resolve);
      req.on('error', reject);
    }).catch(e => { throw new Error(signal.aborted ? (timeout.aborted ? 'The image download timed out.' : 'The image download was stopped.') : (e as Error).message || 'The image download failed.'); });
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.destroy();
      if (hop >= MAX_REDIRECTS) throw new Error('The image link redirected too many times.');
      url = check(new URL(res.headers.location, url).toString());
      continue;
    }
    if (status !== 200) { res.destroy(); throw new Error(status === 403 || status === 410 ? 'The image link has expired or is no longer accessible.' : `The image server answered ${status}.`); }
    const declared = Number(res.headers['content-length']);
    if (declared > maxBytes) { res.destroy(); throw new Error(`The image file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`); }
    const type = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type && !type.startsWith('image/') && type !== 'application/octet-stream' && type !== 'binary/octet-stream') { res.destroy(); throw new Error('The link did not return an image.'); }
    const chunks: Buffer[] = []; let size = 0;
    try {
      for await (const chunk of res) {
        size += (chunk as Buffer).length;
        if (size > maxBytes) { res.destroy(); throw new Error(`The image file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`); }
        chunks.push(chunk as Buffer);
      }
    } catch (e) { throw signal.aborted ? new Error(timeout.aborted ? 'The image download timed out.' : 'The image download was stopped.') : e; }
    const bytes = Buffer.concat(chunks);
    const mime = sniffImage(bytes);
    if (!mime) throw new Error('The downloaded file is not a supported image format.');
    return { bytes, mime, ...imageDimensions(bytes, mime) };
  }
}

/** Writes a copy atomically (temp file, then rename); a failed write leaves nothing behind. */
export function storeImage(bytes: Buffer): { fileId: string; size: number; mime: string; width?: number; height?: number } {
  const mime = sniffImage(bytes);
  if (!mime) throw new Error('The file is not a supported image format.');
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error('The image file is empty or too large.');
  const fileId = randomUUID(), file = imageFilePath(fileId), temp = `${file}.${randomUUID()}.part`;
  try {
    fs.mkdirSync(directory(), { recursive: true });
    fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (e) {
    fs.rmSync(temp, { force: true });
    throw new Error(`Relay couldn't save the image: ${(e as NodeJS.ErrnoException).code === 'ENOSPC' ? 'the disk is full' : (e as Error).message}.`);
  }
  return { fileId, size: bytes.length, mime, ...imageDimensions(bytes, mime) };
}

/** A response for relay-image://file/<id>. */
export function imageResponse(fileId: string): Response {
  let file: string;
  try { file = imageFilePath(fileId); } catch { return new Response('Not found', { status: 404 }); }
  let data: Buffer;
  try { data = fs.readFileSync(file); } catch { return new Response('Not found', { status: 404 }); }
  const mime = sniffImage(data);
  if (!mime) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(data), { headers: { 'Content-Type': mime, 'Content-Length': String(data.length), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
}

export function handleImageScheme() {
  protocol.handle(IMAGE_SCHEME, request => {
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.hostname !== 'file') return new Response('Not found', { status: 404 });
    return imageResponse(url.pathname.slice(1));
  });
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/bmp': 'bmp' };

// ---- Chat cards ----

interface Host {
  messages(botId: string): Message[];
  putMessage(m: Message): void;
  agentName(botId: string): string;
}

/** Turns image tool results into cards and keeps Relay's local copies. */
export class ImageService {
  /** Source links for images being saved or retryable this session (never persisted: they're short-lived and signed). */
  private sources = new Map<string, { take: ObservedImage; at: number }>();
  private saving = new Map<string, Promise<void>>();
  constructor(private host: Host, private fetcher: (url: string) => Promise<{ bytes: Buffer; mime: string; width?: number; height?: number }> = url => fetchImage(url)) {}

  /** Images left mid-download by a previous run of Relay can't finish; say so instead of spinning forever. */
  recover(all: Record<string, Message[]>) {
    for (const list of Object.values(all)) for (const m of list) {
      if (m.role !== 'image' || !m.image) continue;
      let changed = false;
      for (const t of m.image.images) {
        if (t.status === 'saving') { t.status = 'failed'; t.error = 'Relay closed before this image was saved. Ask the agent to check the generation status again for a fresh link.'; changed = true; }
        if (t.status === 'ready' && t.fileId && !fs.existsSync(imageFilePath(t.fileId))) { t.status = 'failed'; t.error = "Relay's saved copy of this image is missing."; t.fileId = undefined; changed = true; }
      }
      if (changed) m.image.status = imageCardStatus(m.image.images);
    }
  }

  private find(botId: string, key: string) { return this.host.messages(botId).find(m => m.role === 'image' && m.image?.key === key); }
  private item(botId: string, messageId: string, imageId: string) {
    const m = this.host.messages(botId).find(x => x.id === messageId && x.role === 'image' && x.image);
    const t = m?.image!.images.find(x => x.id === imageId);
    if (!m || !t) throw new Error('That image is no longer in this chat.');
    return { m, t };
  }
  private update(m: Message, fn: (card: ImageCard) => void) {
    const card = structuredClone(m.image!);
    fn(card); card.status = imageCardStatus(card.images);
    this.host.putMessage({ ...m, image: card });
  }

  /**
   * Called with each successful connector result. Returns a note for the agent when the result held an
   * image, or undefined (the result is then untouched). Never starts a provider call of its own.
   * `meta` records the service / generation model / chat model when Relay routed the call.
   */
  observe(botId: string, connection: { id: string; name: string }, tool: string, args: Record<string, unknown>, result: Record<string, unknown>, callId: string,
    meta?: { service?: string; model?: string; chatModel?: string }): string | undefined {
    const seen = observeImage(connection.id, args, result, `${connection.id}:call:${callId}`);
    if (!seen) return undefined;
    return this.apply(botId, connection, seen, meta);
  }

  /** A native runtime image (e.g. a Codex `imageGeneration` item), shown through the same cards. */
  observeNative(botId: string, connection: { id: string; name: string }, seen: { key: string; prompt?: string; images: ObservedImage[] },
    meta?: { service?: string; model?: string; chatModel?: string }): string {
    return this.apply(botId, connection, seen, meta)!;
  }

  private apply(botId: string, connection: { id: string; name: string }, seen: { key: string; prompt?: string; images: ObservedImage[] },
    meta?: { service?: string; model?: string; chatModel?: string }): string | undefined {
    const existing = this.find(botId, seen.key);
    const { images, toSave } = mergeImages(existing?.image?.images ?? [], seen.images);
    const card: ImageCard = { key: seen.key, connectionId: connection.id, source: connection.name, title: existing?.image?.title ?? 'Generated image',
      ...(meta?.service ?? existing?.image?.service ? { service: meta?.service ?? existing?.image?.service } : {}),
      ...(meta?.model ?? existing?.image?.model ?? images.find(t => t.model)?.model ? { model: meta?.model ?? existing?.image?.model ?? images.find(t => t.model)?.model } : {}),
      ...(meta?.chatModel ?? existing?.image?.chatModel ? { chatModel: meta?.chatModel ?? existing?.image?.chatModel } : {}),
      prompt: existing?.image?.prompt ?? seen.prompt, images, status: imageCardStatus(images) };
    const message: Message = existing ? { ...existing, image: card, text: card.title } : { id: randomUUID(), botId, role: 'image', text: card.title, createdAt: Date.now(), image: card };
    this.host.putMessage(message);
    for (const o of toSave) { this.sources.set(`${message.id}:${o.id}`, { take: o, at: Date.now() }); this.save(botId, message.id, o); }
    const pending = images.filter(t => t.status === 'pending').length;
    return `[Relay] The user can see this image in an inline image card in their chat (${images.length} image${images.length === 1 ? '' : 's'}${pending ? `, ${pending} still generating` : ''}); Relay saves completed images locally and the card has a Download button. Don't paste the image links or describe the card.` +
      (pending ? ' Relay does not poll by itself: check the status as the tool describes until it finishes, and the same card updates.' : '') +
      ' Never start a new generation to fix a failed or expired image unless the user asks for one.';
  }

  private save(botId: string, messageId: string, o: ObservedImage) {
    const key = `${messageId}:${o.id}`;
    if (this.saving.has(key)) return this.saving.get(key)!;
    const job = (async () => {
      let patch: Partial<GeneratedImage>;
      try {
        const got = o.data ? { bytes: Buffer.from(o.data.base64, 'base64') } : await this.fetcher(o.url!);
        if (got.bytes.length > MAX_IMAGE_BYTES) throw new Error('The image file is larger than 25 MB.');
        const stored = storeImage(got.bytes);
        patch = { status: 'ready', fileId: stored.fileId, mime: stored.mime, size: stored.size, width: stored.width ?? o.width, height: stored.height ?? o.height, error: undefined };
        this.sources.delete(key);
      } catch (e) { patch = { status: 'failed', error: (e as Error).message.slice(0, 300) }; }
      const m = this.host.messages(botId).find(x => x.id === messageId && x.image);
      if (m) this.update(m, card => { const t = card.images.find(x => x.id === o.id); if (t) Object.assign(t, patch); });
    })().finally(() => this.saving.delete(key));
    this.saving.set(key, job);
    return job;
  }

  /** Tries the download again with the link from this session, if it can still be valid; never calls the provider. */
  async retry(botId: string, messageId: string, imageId: string) {
    const { m, t } = this.item(botId, messageId, imageId);
    if (t.status !== 'failed') return;
    const source = this.sources.get(`${messageId}:${imageId}`);
    if (!source || Date.now() - source.at > URL_LIFETIME_MS) {
      throw new Error(`Relay no longer has a valid link for this image. Ask ${this.host.agentName(botId)} to check the generation status again (this doesn't start a new generation).`);
    }
    this.update(m, card => { const x = card.images.find(y => y.id === imageId)!; x.status = 'saving'; x.error = undefined; });
    await this.save(botId, messageId, source.take);
  }

  /** The saved file for an image, for "Download". */
  file(botId: string, messageId: string, imageId: string) {
    const { m, t } = this.item(botId, messageId, imageId);
    if (t.status !== 'ready' || !t.fileId) throw new Error('This image is not saved yet.');
    const index = m.image!.images.indexOf(t) + 1;
    return { path: imageFilePath(t.fileId), name: `${m.image!.source.replace(/[^\w -]+/g, '').trim() || 'Image'} image ${index}.${EXT[t.mime ?? ''] ?? 'png'}` };
  }

  /** Validates and downloads a linked image (the markdown fallback), for saving where the user chooses. */
  async remoteFile(raw: string): Promise<{ bytes: Buffer; mime: string; name: string }> {
    // The fetcher enforces the URL policy and sniffs the bytes before anything is saved.
    const url = new URL(raw);
    const got = await this.fetcher(url.toString());
    const base = path.basename(url.pathname).replace(/[^\w.-]+/g, '').slice(0, 80);
    return { bytes: got.bytes, mime: got.mime, name: /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(base) ? base : `image.${EXT[got.mime] ?? 'png'}` };
  }
}
