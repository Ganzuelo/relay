// Generated images in chat: turns connector tool results into one provider-neutral image card per generation.
// Recognized results (anything else is ignored, so ordinary tool output never becomes a card):
// - MCP `image` content blocks (inline base64), `resource_link` blocks with an image MIME type, and
//   embedded `resource` blocks carrying a blob or URI with an image MIME type
// - JSON results (structuredContent, or a JSON text block) with media[] / generations[] entries of kind
//   or modality "image", pending[] entries of kind "image", and OpenAI-style data[] / images[] entries
//   carrying b64_json/base64 or an image URL (with a revised prompt or an image file extension)
// Remote URLs are only carried to the main process, which downloads them with its own bounded, public-only
// fetcher; the renderer only ever shows Relay's local copy. SVG is never accepted (it can carry script).

export type ImageCardStatus = 'generating' | 'completed' | 'partial' | 'failed';
/** pending: the provider is still generating; saving: Relay is downloading its copy; ready: shown from Relay. */
export type GeneratedImageStatus = 'pending' | 'saving' | 'ready' | 'failed';

export interface GeneratedImage {
  id: string;
  status: GeneratedImageStatus;
  /** Relay's local copy (relay-image://file/<fileId>). */
  fileId?: string;
  mime?: string;
  size?: number;
  width?: number;
  height?: number;
  /** Description of this image (revised prompt / alt text from the result), when it says. */
  alt?: string;
  model?: string;
  error?: string;
}

/** role 'image': one generation's images, updated in place as the agent checks its status. */
export interface ImageCard {
  /** Groups results of one generation: connection id + flow id, or the tool call. */
  key: string;
  connectionId: string;
  /** The connector's display name, e.g. "ImageGen". */
  source: string;
  /** The service that actually carried the request, e.g. "ChatGPT (Codex)" or "OpenAI API". */
  service?: string;
  /** The image (generation) model, distinct from the chat model, when known. */
  model?: string;
  /** The chat model that asked for the image, when Relay routed the generation. */
  chatModel?: string;
  title: string;
  /** The prompt that was generated from, when the result says. */
  prompt?: string;
  status: ImageCardStatus;
  images: GeneratedImage[];
}

/** One image as read from a result. `url`/`data` never reach the renderer or saved state. */
export interface ObservedImage {
  id: string;
  state: 'pending' | 'completed' | 'failed';
  url?: string;
  data?: { base64: string; mime: string };
  width?: number;
  height?: number;
  alt?: string;
  model?: string;
  error?: string;
}
export interface ImageObservation { key: string; prompt?: string; images: ObservedImage[] }

export const MAX_IMAGES = 12;
const MAX_TEXT = 600;
const MAX_JSON_TEXT = 512 * 1024;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const dim = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100_000 ? Math.round(v) : undefined);
const id = (v: unknown) => (typeof v === 'string' || typeof v === 'number') && /^[\w.:-]{1,120}$/.test(String(v)) ? String(v) : undefined;
const imageMime = (v: unknown) => typeof v === 'string' && /^image\/(?!svg)[\w.+-]{1,40}$/i.test(v) ? v.toLowerCase() : undefined;
const FAILED = /^(failed|failure|error|errored|cancell?ed|rejected|timed?_?out)$/i;
const DONE = /^(completed?|succeeded|success|done|ready|finished)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp)(?:[?#].*)?$/i;
export const isImageUrl = (v: unknown): v is string => typeof v === 'string' && /^https:\/\//i.test(v) && IMAGE_EXT.test(v);

/** The JSON object a result carries: structuredContent, or the first text block that is a JSON object. */
function payloadOf(result: Json): Json | undefined {
  if (isObject(result.structuredContent)) return result.structuredContent;
  for (const block of Array.isArray(result.content) ? result.content : []) {
    if (!isObject(block) || block.type !== 'text' || typeof block.text !== 'string') continue;
    const t = block.text.trim();
    if (!t.startsWith('{') || t.length > MAX_JSON_TEXT) continue;
    try { const parsed = JSON.parse(t); if (isObject(parsed)) return parsed; } catch { /* not JSON */ }
  }
  return undefined;
}

/**
 * Reads the images in one tool result, or undefined when it has none. `fallbackKey` groups results that
 * carry no generation id (each such call is its own card).
 */
export function observeImage(connectionId: string, args: Json, result: Json, fallbackKey: string): ImageObservation | undefined {
  if (result.isError === true) return undefined;
  const images = new Map<string, ObservedImage>();
  const put = (t: ObservedImage) => {
    const prev = images.get(t.id);
    // A completed entry wins over the same generation listed as pending; details merge.
    if (prev && prev.state === 'completed' && t.state !== 'completed') return;
    if (prev || images.size < MAX_IMAGES) images.set(t.id, { ...prev, ...Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined)) } as ObservedImage);
  };
  let prompt: string | undefined;

  // Standard MCP content blocks.
  (Array.isArray(result.content) ? result.content : []).forEach((block, i) => {
    if (!isObject(block)) return;
    const mime = imageMime(block.mimeType);
    if (block.type === 'image' && mime && typeof block.data === 'string') put({ id: `block-${i}`, state: 'completed', data: { base64: block.data, mime } });
    else if (block.type === 'resource_link' && mime && typeof block.uri === 'string') put({ id: id(block.name) ?? `link-${i}`, state: 'completed', url: block.uri });
    else if (block.type === 'resource' && isObject(block.resource)) {
      const r = block.resource, rm = imageMime(r.mimeType);
      if (rm && typeof r.blob === 'string') put({ id: `block-${i}`, state: 'completed', data: { base64: r.blob, mime: rm } });
      else if (rm && typeof r.uri === 'string' && /^https:/i.test(r.uri)) put({ id: `block-${i}`, state: 'completed', url: r.uri });
    }
  });

  const p = payloadOf(result);
  if (p) {
    const generations = Array.isArray(p.generations) ? p.generations.filter(isObject) : [];
    for (const g of generations) {
      const gid = id(g.id ?? g.generation_id);
      if (!gid || (g.modality !== 'image' && g.kind !== 'image')) continue;
      const status = str(g.status, 40) ?? '';
      put({ id: gid, state: FAILED.test(status) ? 'failed' : DONE.test(status) ? 'completed' : 'pending',
        width: dim(g.width), height: dim(g.height), model: str(g.model_id, 80),
        error: FAILED.test(status) ? str(g.error ?? g.message ?? g.failure_reason, 300) ?? 'The provider reported that this image failed.' : undefined,
        url: DONE.test(status) ? str(g.content_url, 4096) ?? str(g.image_url, 4096) ?? str(g.url, 4096) : undefined });
    }
    for (const pending of Array.isArray(p.pending) ? p.pending.filter(isObject) : []) {
      const gid = id(pending.generation_id ?? pending.id);
      if (gid && pending.kind === 'image') put({ id: gid, state: 'pending' });
    }
    (Array.isArray(p.media) ? p.media.filter(isObject) : []).forEach((m, i) => {
      if (m.kind !== 'image' && !imageMime(m.mime_type ?? m.mimeType)) return;
      const url = str(m.master_url, 4096) ?? str(m.url, 4096) ?? str(m.image_url, 4096);
      if (!url) return;
      put({ id: id(m.generation_id ?? m.id) ?? `media-${i}`, state: 'completed', url, width: dim(m.width), height: dim(m.height),
        alt: str(m.alt ?? m.alt_text, MAX_TEXT), model: str(m.model_id, 80) });
      prompt ??= str(m.prompt, MAX_TEXT);
    });
    // OpenAI-style image payloads: data[] / images[] with inline base64 or an image URL.
    for (const list of [p.data, p.images]) {
      (Array.isArray(list) ? list.filter(isObject) : []).forEach((m, i) => {
        const b64 = str(m.b64_json, 30 * 1024 * 1024) ?? str(m.base64, 30 * 1024 * 1024);
        const url = str(m.url, 4096) ?? str(m.image_url, 4096);
        const alt = str(m.revised_prompt, MAX_TEXT) ?? str(m.alt, MAX_TEXT);
        if (b64) put({ id: id(m.id ?? m.generation_id) ?? `data-${i}`, state: 'completed', data: { base64: b64, mime: imageMime(m.mime_type ?? m.mimeType) ?? 'image/png' }, alt, width: dim(m.width), height: dim(m.height) });
        else if (url && (alt || isImageUrl(url) || imageMime(m.mime_type ?? m.mimeType))) put({ id: id(m.id ?? m.generation_id) ?? `data-${i}`, state: 'completed', url, alt, width: dim(m.width), height: dim(m.height) });
        prompt ??= alt;
      });
    }
    if (typeof p.b64_json === 'string' && p.b64_json) put({ id: 'image-0', state: 'completed', data: { base64: p.b64_json, mime: 'image/png' }, alt: str(p.revised_prompt, MAX_TEXT) });
    prompt ??= generations.map(g => str(g.prompt, MAX_TEXT)).find(Boolean) ?? str(p.revised_prompt, MAX_TEXT);
  }
  if (!images.size) return undefined;
  // A run that reports failures is finished: polling stops there, so images still listed as pending won't arrive.
  if (p?.has_failures === true) for (const t of images.values()) if (t.state === 'pending') Object.assign(t, { state: 'failed', error: 'The generation reported a failure before this image finished.' });
  prompt ??= str(args.prompt ?? args.text, MAX_TEXT);
  const flow = id(p?.flow_id ?? args.flow_id);
  return { key: flow ? `${connectionId}:flow:${flow}` : fallbackKey, prompt, images: [...images.values()] };
}

/** Overall state: generating while any image is pending or saving; then completed, partial or failed. */
export function imageCardStatus(images: GeneratedImage[]): ImageCardStatus {
  if (images.some(t => t.status === 'pending' || t.status === 'saving')) return 'generating';
  const ready = images.filter(t => t.status === 'ready').length;
  return ready && ready === images.length ? 'completed' : ready ? 'partial' : 'failed';
}

/**
 * Applies an observation to a card's images (new images append in order). An image that is ready stays
 * ready; one the result reports completed needs saving (the caller downloads it) unless Relay already has it.
 */
export function mergeImages(existing: GeneratedImage[], observed: ObservedImage[]): { images: GeneratedImage[]; toSave: ObservedImage[] } {
  const images = existing.map(t => ({ ...t }));
  const toSave: ObservedImage[] = [];
  for (const o of observed) {
    let t = images.find(x => x.id === o.id);
    if (!t) {
      if (images.length >= MAX_IMAGES) continue;
      t = { id: o.id, status: 'pending' }; images.push(t);
    }
    if (o.width) t.width = o.width;
    if (o.height) t.height = o.height;
    if (o.alt) t.alt = o.alt;
    if (o.model) t.model = o.model;
    if (t.status === 'ready' || t.status === 'saving') continue;
    if (o.state === 'failed') { t.status = 'failed'; t.error = o.error; }
    else if (o.state === 'completed' && (o.url || o.data)) { t.status = 'saving'; t.error = undefined; toSave.push(o); }
    else if (o.state === 'pending' && t.status !== 'failed') t.status = 'pending';
  }
  return { images, toSave };
}

/**
 * A native runtime image item as runtimes report it (Codex app-server `imageGeneration` ThreadItem:
 * id, status, base64 `result`, revisedPrompt, failure). Anything else is ignored.
 */
export function observeNativeImage(item: Record<string, unknown>): ObservedImage | undefined {
  const itemId = typeof item.id === 'string' && item.id ? item.id : undefined;
  if (!itemId) return undefined;
  const status = typeof item.status === 'string' ? item.status : '';
  const alt = typeof item.revisedPrompt === 'string' && item.revisedPrompt.trim() ? item.revisedPrompt.trim().slice(0, 600) : undefined;
  if (FAILED.test(status)) {
    const failure = (item.failure ?? undefined) as Record<string, unknown> | undefined;
    return { id: itemId, state: 'failed', alt, error: failure?.type === 'usageLimitExceeded' ? 'The image generation usage limit was reached.' : 'The runtime reported that this image failed.' };
  }
  if (typeof item.result === 'string' && item.result && (DONE.test(status) || status === '')) {
    return { id: itemId, state: 'completed', data: { base64: item.result, mime: 'image/png' }, alt };
  }
  if (DONE.test(status)) return undefined; // completed without bytes: nothing Relay can show or save
  return { id: itemId, state: 'pending', alt };
}

/** Human size for a saved image, e.g. "48 KB" / "1.2 MB". */
export function formatImageSize(bytes?: number) {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
