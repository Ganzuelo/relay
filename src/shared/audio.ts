// Generated audio in chat: turns connector tool results into one provider-neutral audio card per generation.
// Recognized results (anything else is ignored, so ordinary tool output never becomes a card):
// - MCP `audio` content blocks (inline base64) and `resource_link` blocks with an audio MIME type
// - JSON results (structuredContent, or a JSON text block) with media[] entries of kind "audio"
// - generation lifecycles: generations[] with modality "audio" and a status, pending[] entries of kind "audio",
//   all_completed / has_failures flags, grouped by flow_id (ElevenLabs' creative flows)
// Remote URLs are only carried to the main process, which downloads them with its own bounded, public-only fetcher;
// the renderer only ever plays Relay's local copy.

export type AudioCardStatus = 'generating' | 'completed' | 'partial' | 'failed';
/** pending: the provider is still generating; saving: Relay is downloading its copy; ready: playable from Relay. */
export type AudioTakeStatus = 'pending' | 'saving' | 'ready' | 'failed';

export interface AudioTake {
  id: string;
  status: AudioTakeStatus;
  durationSecs?: number;
  voice?: string;
  model?: string;
  /** Relay's local copy (relay-audio://file/<fileId>). */
  fileId?: string;
  mime?: string;
  size?: number;
  error?: string;
}

/** role 'audio': one generation's takes, updated in place as the agent checks its status. */
export interface AudioCard {
  /** Groups results of one generation: connection id + flow id, or the tool call. */
  key: string;
  connectionId: string;
  /** The connector's display name, e.g. "ElevenLabs". */
  source: string;
  title: string;
  /** What is spoken, when the result says. */
  text?: string;
  status: AudioCardStatus;
  takes: AudioTake[];
}

/** One take as read from a result. `url`/`data` never reach the renderer or saved state. */
export interface ObservedTake {
  id: string;
  state: 'pending' | 'completed' | 'failed';
  url?: string;
  data?: { base64: string; mime: string };
  durationSecs?: number;
  voice?: string;
  model?: string;
  error?: string;
}
export interface AudioObservation { key: string; text?: string; takes: ObservedTake[] }

export const MAX_AUDIO_TAKES = 12;
const MAX_TEXT = 600;
const MAX_JSON_TEXT = 512 * 1024;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 86_400 ? Math.round(v * 100) / 100 : undefined);
const id = (v: unknown) => (typeof v === 'string' || typeof v === 'number') && /^[\w.:-]{1,120}$/.test(String(v)) ? String(v) : undefined;
const audioMime = (v: unknown) => typeof v === 'string' && /^audio\/[\w.+-]{1,40}$/i.test(v) ? v.toLowerCase() : undefined;
const FAILED = /^(failed|failure|error|errored|cancell?ed|rejected|timed?_?out)$/i;
const DONE = /^(completed?|succeeded|success|done|ready|finished)$/i;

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

function voiceName(v: unknown) { return isObject(v) ? str(v.name, 120) ?? str(v.voice_id, 120) : str(v, 120); }

/**
 * Reads the audio in one tool result, or undefined when it has none. `fallbackKey` groups results that carry no
 * generation id (each such call is its own card).
 */
export function observeAudio(connectionId: string, args: Json, result: Json, fallbackKey: string): AudioObservation | undefined {
  if (result.isError === true) return undefined;
  const takes = new Map<string, ObservedTake>();
  const put = (t: ObservedTake) => {
    const prev = takes.get(t.id);
    // A completed media entry wins over the same generation listed as pending; details merge.
    if (prev && prev.state === 'completed' && t.state !== 'completed') return;
    if (prev || takes.size < MAX_AUDIO_TAKES) takes.set(t.id, { ...prev, ...Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined)) } as ObservedTake);
  };
  let text: string | undefined;

  // Standard MCP content blocks.
  (Array.isArray(result.content) ? result.content : []).forEach((block, i) => {
    if (!isObject(block)) return;
    const mime = audioMime(block.mimeType);
    if (block.type === 'audio' && mime && typeof block.data === 'string') put({ id: `block-${i}`, state: 'completed', data: { base64: block.data, mime } });
    else if (block.type === 'resource_link' && mime && typeof block.uri === 'string') put({ id: id(block.name) ?? `link-${i}`, state: 'completed', url: block.uri });
  });

  const p = payloadOf(result);
  if (p) {
    const generations = Array.isArray(p.generations) ? p.generations.filter(isObject) : [];
    for (const g of generations) {
      const gid = id(g.id ?? g.generation_id);
      if (!gid || (g.modality !== 'audio' && g.kind !== 'audio')) continue;
      const status = str(g.status, 40) ?? '';
      put({ id: gid, state: FAILED.test(status) ? 'failed' : DONE.test(status) ? 'completed' : 'pending',
        durationSecs: num(g.duration_secs), model: str(g.model_id, 80), error: FAILED.test(status) ? str(g.error ?? g.message ?? g.failure_reason, 300) ?? 'The provider reported that this take failed.' : undefined,
        url: DONE.test(status) ? str(g.content_url, 4096) : undefined });
    }
    for (const pending of Array.isArray(p.pending) ? p.pending.filter(isObject) : []) {
      const gid = id(pending.generation_id ?? pending.id);
      if (gid && pending.kind === 'audio') put({ id: gid, state: 'pending' });
    }
    (Array.isArray(p.media) ? p.media.filter(isObject) : []).forEach((m, i) => {
      if (m.kind !== 'audio' && !audioMime(m.mime_type ?? m.mimeType)) return;
      const url = str(m.master_url, 4096) ?? str(m.url, 4096);
      if (!url) return;
      put({ id: id(m.generation_id ?? m.id) ?? `media-${i}`, state: 'completed', url, durationSecs: num(m.duration_secs ?? m.duration),
        voice: voiceName(m.voice), model: str(m.model_id, 80) });
      text ??= str(m.prompt ?? m.text, MAX_TEXT);
    });
    text ??= generations.map(g => str(g.prompt, MAX_TEXT)).find(Boolean);
  }
  if (!takes.size) return undefined;
  // A run that reports failures is finished: polling stops there, so takes still listed as pending won't arrive.
  if (p?.has_failures === true) for (const t of takes.values()) if (t.state === 'pending') Object.assign(t, { state: 'failed', error: 'The generation reported a failure before this take finished.' });
  text ??= str(args.prompt ?? args.text, MAX_TEXT);
  const flow = id(p?.flow_id ?? args.flow_id);
  return { key: flow ? `${connectionId}:flow:${flow}` : fallbackKey, text, takes: [...takes.values()] };
}

/** Overall state: generating while any take is pending or saving; then completed, partial or failed. */
export function audioCardStatus(takes: AudioTake[]): AudioCardStatus {
  if (takes.some(t => t.status === 'pending' || t.status === 'saving')) return 'generating';
  const ready = takes.filter(t => t.status === 'ready').length;
  return ready && ready === takes.length ? 'completed' : ready ? 'partial' : 'failed';
}

/**
 * Applies an observation to a card's takes (new takes append in order). A take that is ready stays ready; a take
 * the result reports completed needs saving (the caller downloads it) unless Relay already has it.
 */
export function mergeTakes(existing: AudioTake[], observed: ObservedTake[]): { takes: AudioTake[]; toSave: ObservedTake[] } {
  const takes = existing.map(t => ({ ...t }));
  const toSave: ObservedTake[] = [];
  for (const o of observed) {
    let t = takes.find(x => x.id === o.id);
    if (!t) {
      if (takes.length >= MAX_AUDIO_TAKES) continue;
      t = { id: o.id, status: 'pending' }; takes.push(t);
    }
    if (o.durationSecs) t.durationSecs = o.durationSecs;
    if (o.voice) t.voice = o.voice;
    if (o.model) t.model = o.model;
    if (t.status === 'ready' || t.status === 'saving') continue;
    if (o.state === 'failed') { t.status = 'failed'; t.error = o.error; }
    else if (o.state === 'completed' && (o.url || o.data)) { t.status = 'saving'; t.error = undefined; toSave.push(o); }
    else if (o.state === 'pending' && t.status !== 'failed') t.status = 'pending';
  }
  return { takes, toSave };
}

export function formatDuration(secs?: number) {
  if (secs === undefined || !Number.isFinite(secs) || secs < 0) return '–:––';
  const s = Math.floor(secs);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
