
export interface TranscriptMessageInput { id: string; botId: string; botName?: string; sessionId: string; sessionTitle?: string; role: string; text: string; createdAt: number }
export interface TranscriptHit { messageId: string; botId: string; botName?: string; sessionId: string; sessionTitle?: string; role: string; snippet: string; createdAt: number }
export interface TranscriptSessionSummary { sessionId: string; sessionTitle?: string; botId: string; botName?: string; messages: number; lastAt: number }
// Relay Memory: durable facts agents save and recall across chats, tasks and runtimes. One local SQLite file
// (memory.db next to state.json) with full-text search, entity links and trust scores, modeled on Hermes Agent's
// holographic provider minus its HRR vectors (bag-of-words HRR adds little over FTS5 with stemming).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { MEMORY_CATEGORIES, type MemoryCategory, type MemoryFact } from '../shared/types';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS facts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  content     TEXT NOT NULL,
  norm        TEXT NOT NULL UNIQUE,
  category    TEXT NOT NULL DEFAULT 'general',
  trust       REAL NOT NULL DEFAULT 0.5,
  uses        INTEGER NOT NULL DEFAULT 0,
  helpful     INTEGER NOT NULL DEFAULT 0,
  unhelpful   INTEGER NOT NULL DEFAULT 0,
  author_id   TEXT,
  author_name TEXT,
  private     INTEGER NOT NULL DEFAULT 0,
  pinned      INTEGER NOT NULL DEFAULT 0,
  user_edited INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  used_at     INTEGER
);
CREATE TABLE IF NOT EXISTS entities (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key  TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS fact_entities (
  fact_id   INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
  entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  PRIMARY KEY (fact_id, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_facts_pinned ON facts(pinned);
CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(content, entities, tokenize = 'porter unicode61');
CREATE TABLE IF NOT EXISTS transcript_messages (
  message_id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  bot_name TEXT,
  session_id TEXT NOT NULL,
  session_title TEXT,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_transcript_session ON transcript_messages(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_transcript_bot ON transcript_messages(bot_id, created_at);
CREATE VIRTUAL TABLE IF NOT EXISTS transcript_fts USING fts5(text, tokenize = 'porter unicode61');

`;

/** Trust moves like Hermes: slow to earn, quicker to lose. Facts the user writes start fully trusted. */
const HELPFUL_DELTA = 0.05, UNHELPFUL_DELTA = -0.1, DEFAULT_TRUST = 0.5, USER_TRUST = 1;
export const MAX_MEMORY_CHARS = 500;
const MIN_AGENT_TRUST = 0.2;

const STOPWORDS = new Set('a an and are as at be but by for from has have he her his i in is it its me my of on or our she so that the their them they this to was we were what when where which who will with you your'.split(' '));

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').replace(/[\s.!?;:,]+$/, '').trim();
const tokens = (s: string) => [...new Set((s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_'-]*/gu) ?? []).filter(t => t.length > 1 && !STOPWORDS.has(t)))];
function jaccard(a: string[], b: string[]) {
  if (!a.length || !b.length) return 0;
  const set = new Set(a); let shared = 0;
  for (const t of b) if (set.has(t)) shared++;
  return shared / (a.length + b.length - shared);
}

/** Credentials never belong in memory: key-like strings and "password: x" style content are refused. */
const SECRET_PATTERNS = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/, /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:password|passwd|passphrase|api[_ -]?key|secret|token)\b\s*(?:is|=|:)\s*\S{6,}/i,
];
export const looksSecret = (s: string) => SECRET_PATTERNS.some(p => p.test(s));

/** Names a fact is about: "Quoted terms", Capitalized Multi Word names, plus whatever the agent passed. */
function extractEntities(content: string, extra: string[] = []): string[] {
  const found = [...extra];
  // Quoted terms count only when they look like names ("Relay Agent", "Q3 Launch"), not quoted words ("agents").
  for (const m of content.matchAll(/"([^"]{2,40})"|“([^”]{2,40})”/g)) if (/\p{Lu}/u.test(m[1] ?? m[2])) found.push(m[1] ?? m[2]);
  for (const m of content.matchAll(/\b([A-Z][\p{L}\d]+(?:\s+[A-Z][\p{L}\d]+)+)\b/gu)) found.push(m[1]);
  const seen = new Map<string, string>();
  for (const e of found) { const name = e.trim().replace(/\s+/g, ' ').slice(0, 60); if (name.length > 1 && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name); }
  return [...seen.values()].slice(0, 8);
}

/** FTS5 query: each meaningful word as a quoted prefix term, OR-ed, so phrasing differences still match. */
const ftsQuery = (q: string) => tokens(q).slice(0, 16).map(t => `"${t.replace(/"/g, '')}"*`).join(' OR ');

interface Row {
  id: number; content: string; category: string; trust: number; uses: number; helpful: number; unhelpful: number;
  author_id: string | null; author_name: string | null; private: number; pinned: number; user_edited: number; created_at: number; updated_at: number; used_at: number | null;
}

export interface NewFact { content: string; category?: MemoryCategory; about?: string[]; authorId?: string; authorName?: string; private?: boolean; pinned?: boolean }
export interface FactPatch { content?: string; category?: MemoryCategory; pinned?: boolean; private?: boolean; about?: string[] }

export class MemoryStore {
  private db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA);
  }

  close() { try { this.db.close(); } catch { /* already closed */ } }

  // ---- Transcript search (FTS5 over conversation history) ----

  /** Indexes one conversational message for session search. Only user/assistant text is searchable. */
  indexTranscriptMessage(m: TranscriptMessageInput): void {
    if ((m.role !== 'user' && m.role !== 'assistant') || !m.text?.trim()) return;
    this.tx(() => {
      const old = this.db.prepare('SELECT rowid FROM transcript_messages WHERE message_id = ?').get(m.id) as { rowid: number } | undefined;
      if (old) this.db.prepare('DELETE FROM transcript_fts WHERE rowid = ?').run(old.rowid);
      this.db.prepare(`INSERT OR REPLACE INTO transcript_messages(message_id, bot_id, bot_name, session_id, session_title, role, text, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(m.id, m.botId, m.botName ?? null, m.sessionId, m.sessionTitle ?? null, m.role, m.text, m.createdAt);
      const row = this.db.prepare('SELECT rowid FROM transcript_messages WHERE message_id = ?').get(m.id) as { rowid: number };
      this.db.prepare('INSERT INTO transcript_fts(rowid, text) VALUES (?, ?)').run(row.rowid, m.text);
    });
  }

  /** Ranked full-text hits over indexed transcripts, newest-relevant first (FTS5 bm25). */
  searchTranscript(query: string, opts: { botId?: string; limit?: number } = {}): TranscriptHit[] {
    const match = ftsQuery(query ?? '');
    if (!match) return [];
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
    const rows = this.db.prepare(`SELECT t.message_id, t.bot_id, t.bot_name, t.session_id, t.session_title, t.role, t.created_at,
        snippet(transcript_fts, 0, '', '', '…', 28) AS snippet
      FROM transcript_fts JOIN transcript_messages t ON t.rowid = transcript_fts.rowid
      WHERE transcript_fts MATCH ? ${opts.botId ? 'AND t.bot_id = ?' : ''}
      ORDER BY bm25(transcript_fts) LIMIT ?`).all(...(opts.botId ? [match, opts.botId, limit] : [match, limit])) as Record<string, unknown>[];
    return rows.map(r => ({ messageId: r.message_id as string, botId: r.bot_id as string, botName: (r.bot_name as string) ?? undefined,
      sessionId: r.session_id as string, sessionTitle: (r.session_title as string) ?? undefined, role: r.role as string,
      snippet: (r.snippet as string).replace(/\s+/g, ' ').trim(), createdAt: r.created_at as number }));
  }

  /** Every indexed message of one session, oldest first. */
  readTranscriptSession(sessionId: string, opts: { botId?: string } = {}): { id: string; role: string; text: string; createdAt: number }[] {
    const rows = this.db.prepare(`SELECT message_id, role, text, created_at FROM transcript_messages
      WHERE session_id = ? ${opts.botId ? 'AND bot_id = ?' : ''} ORDER BY created_at, message_id`).all(...(opts.botId ? [sessionId, opts.botId] : [sessionId])) as Record<string, unknown>[];
    return rows.map(r => ({ id: r.message_id as string, role: r.role as string, text: r.text as string, createdAt: r.created_at as number }));
  }

  /** Sessions with indexed history, most recently active first. */
  browseTranscriptSessions(opts: { botId?: string; limit?: number } = {}): TranscriptSessionSummary[] {
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
    const rows = this.db.prepare(`SELECT session_id, MAX(session_title) AS session_title, bot_id, MAX(bot_name) AS bot_name,
        COUNT(*) AS messages, MAX(created_at) AS last_at FROM transcript_messages
      ${opts.botId ? 'WHERE bot_id = ?' : ''} GROUP BY session_id, bot_id ORDER BY last_at DESC LIMIT ?`).all(...(opts.botId ? [opts.botId, limit] : [limit])) as Record<string, unknown>[];
    return rows.map(r => ({ sessionId: r.session_id as string, sessionTitle: (r.session_title as string) ?? undefined, botId: r.bot_id as string,
      botName: (r.bot_name as string) ?? undefined, messages: r.messages as number, lastAt: r.last_at as number }));
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  private entitiesOf(id: number): string[] {
    return (this.db.prepare('SELECT e.name FROM entities e JOIN fact_entities fe ON fe.entity_id = e.id WHERE fe.fact_id = ? ORDER BY e.name').all(id) as { name: string }[]).map(r => r.name);
  }

  private toFact(r: Row): MemoryFact {
    return {
      id: r.id, content: r.content, category: r.category as MemoryCategory, trust: Math.round(r.trust * 100) / 100,
      uses: r.uses, helpful: r.helpful, unhelpful: r.unhelpful, authorId: r.author_id ?? undefined, authorName: r.author_name ?? undefined,
      private: !!r.private, pinned: !!r.pinned, userEdited: !!r.user_edited, createdAt: r.created_at, updatedAt: r.updated_at, usedAt: r.used_at ?? undefined, about: this.entitiesOf(r.id),
    };
  }

  private row(id: number) { return this.db.prepare('SELECT * FROM facts WHERE id = ?').get(id) as Row | undefined; }
  get(id: number): MemoryFact | undefined { const r = this.row(id); return r && this.toFact(r); }

  private validate(content: string, category?: string) {
    const text = content.replace(/\s+/g, ' ').trim();
    if (!text) throw new Error('Write the memory as one short, self-contained sentence.');
    if (text.length > MAX_MEMORY_CHARS) throw new Error(`Keep a memory under ${MAX_MEMORY_CHARS} characters. Save one fact at a time.`);
    if (looksSecret(text)) throw new Error("That looks like a password, key or token. Credentials can't be saved to memory.");
    if (category !== undefined && !(MEMORY_CATEGORIES as readonly string[]).includes(category)) throw new Error(`Category must be one of: ${MEMORY_CATEGORIES.join(', ')}.`);
    return text;
  }

  private link(id: number, content: string, about: string[]) {
    const names = extractEntities(content, about);
    this.db.prepare('DELETE FROM fact_entities WHERE fact_id = ?').run(id);
    for (const name of names) {
      const key = name.toLowerCase();
      this.db.prepare('INSERT INTO entities (name, key) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').run(name, key);
      const entity = this.db.prepare('SELECT id FROM entities WHERE key = ?').get(key) as { id: number };
      this.db.prepare('INSERT OR IGNORE INTO fact_entities (fact_id, entity_id) VALUES (?, ?)').run(id, entity.id);
    }
    this.db.prepare('DELETE FROM facts_fts WHERE rowid = ?').run(id);
    this.db.prepare('INSERT INTO facts_fts (rowid, content, entities) VALUES (?, ?, ?)').run(id, content, names.join(' '));
    this.db.exec('DELETE FROM entities WHERE id NOT IN (SELECT entity_id FROM fact_entities)');
  }

  /** An identical or near-identical fact the caller can see, so agents update instead of piling up duplicates. */
  private duplicateOf(text: string, viewerId?: string, exceptId?: number): MemoryFact | undefined {
    const exact = this.db.prepare('SELECT * FROM facts WHERE norm = ?').get(normalize(text)) as Row | undefined;
    if (exact && exact.id !== exceptId) return this.toFact(exact);
    const words = tokens(text);
    return this.search(text, { viewerId, limit: 5, minTrust: 0 }).find(f => f.id !== exceptId && jaccard(words, tokens(f.content)) >= 0.8);
  }

  /** Saves a fact. Returns the existing fact instead when the same thing is already remembered. */
  add(input: NewFact): { fact: MemoryFact; duplicate: boolean } {
    const text = this.validate(input.content, input.category);
    const dup = this.duplicateOf(text, input.authorId);
    if (dup) return { fact: dup, duplicate: true };
    const now = Date.now();
    const id = this.tx(() => {
      const r = this.db.prepare(`INSERT INTO facts (content, norm, category, trust, author_id, author_name, private, pinned, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(text, normalize(text), input.category ?? 'general', input.authorId ? DEFAULT_TRUST : USER_TRUST,
        input.authorId ?? null, input.authorName ?? null, input.private ? 1 : 0, input.pinned ? 1 : 0, now, now);
      const id = Number(r.lastInsertRowid);
      this.link(id, text, input.about ?? []);
      return id;
    });
    return { fact: this.get(id)!, duplicate: false };
  }

  /** Edits a fact. `byUser` edits make it fully trusted (the user vouched for it). */
  update(id: number, patch: FactPatch, byUser = false): MemoryFact {
    const current = this.row(id);
    if (!current) throw new Error(`There's no memory #${id}.`);
    const text = patch.content !== undefined ? this.validate(patch.content, patch.category) : current.content;
    if (patch.category !== undefined) this.validate(text, patch.category);
    if (patch.content !== undefined && normalize(text) !== normalize(current.content)) {
      const dup = this.db.prepare('SELECT id FROM facts WHERE norm = ? AND id != ?').get(normalize(text), id) as { id: number } | undefined;
      if (dup) throw new Error(`Memory #${dup.id} already says that.`);
    }
    this.tx(() => {
      const edited = byUser && patch.content !== undefined && normalize(text) !== normalize(current.content);
      this.db.prepare(`UPDATE facts SET content = ?, norm = ?, category = ?, pinned = ?, private = ?, trust = ?, user_edited = ?, updated_at = ? WHERE id = ?`).run(
        text, normalize(text), patch.category ?? current.category, patch.pinned === undefined ? current.pinned : patch.pinned ? 1 : 0,
        patch.private === undefined ? current.private : patch.private ? 1 : 0,
        edited ? USER_TRUST : current.trust, edited ? 1 : current.user_edited, Date.now(), id);
      if (patch.content !== undefined || patch.about) this.link(id, text, patch.about ?? this.entitiesOf(id));
    });
    return this.get(id)!;
  }

  /** Restores a deleted fact exactly (Undo on a "Forgot" card). */
  restore(f: MemoryFact): MemoryFact {
    if (this.row(f.id)) return this.get(f.id)!;
    const clash = this.db.prepare('SELECT id FROM facts WHERE norm = ?').get(normalize(f.content)) as { id: number } | undefined;
    if (clash) return this.get(clash.id)!;
    this.tx(() => {
      this.db.prepare(`INSERT INTO facts (id, content, norm, category, trust, uses, helpful, unhelpful, author_id, author_name, private, pinned, user_edited, created_at, updated_at, used_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(f.id, f.content, normalize(f.content), f.category, f.trust, f.uses, f.helpful, f.unhelpful,
        f.authorId ?? null, f.authorName ?? null, f.private ? 1 : 0, f.pinned ? 1 : 0, f.userEdited ? 1 : 0, f.createdAt, Date.now(), f.usedAt ?? null);
      this.link(f.id, f.content, f.about);
    });
    return this.get(f.id)!;
  }

  remove(id: number): MemoryFact | undefined {
    const fact = this.get(id);
    if (!fact) return undefined;
    this.tx(() => {
      this.db.prepare('DELETE FROM facts WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM facts_fts WHERE rowid = ?').run(id);
      this.db.exec('DELETE FROM entities WHERE id NOT IN (SELECT entity_id FROM fact_entities)');
    });
    return fact;
  }

  clear() { this.tx(() => { this.db.exec('DELETE FROM fact_entities; DELETE FROM facts; DELETE FROM entities; DELETE FROM facts_fts;'); }); }

  count(): number { return (this.db.prepare('SELECT COUNT(*) AS n FROM facts').get() as { n: number }).n; }

  feedback(id: number, helpful: boolean): MemoryFact {
    const r = this.row(id);
    if (!r) throw new Error(`There's no memory #${id}.`);
    const trust = Math.max(0, Math.min(1, r.trust + (helpful ? HELPFUL_DELTA : UNHELPFUL_DELTA)));
    this.db.prepare(`UPDATE facts SET trust = ?, ${helpful ? 'helpful = helpful + 1' : 'unhelpful = unhelpful + 1'} WHERE id = ?`).run(trust, id);
    return this.get(id)!;
  }

  markUsed(ids: number[]) {
    const now = Date.now();
    for (const id of ids) this.db.prepare('UPDATE facts SET uses = uses + 1, used_at = ? WHERE id = ?').run(now, id);
  }

  /** Private facts are visible only to the agent that saved them; the user (no viewer) sees everything. */
  private visible(viewerId: string | undefined) { return viewerId ? { sql: '(f.private = 0 OR f.author_id = ?)', args: [viewerId] } : { sql: '1 = 1', args: [] as string[] }; }

  /**
   * Full-text candidates (stemmed, OR-ed prefix terms) re-ranked by word overlap, scaled by trust, with pinned
   * facts lifted. Empty query lists the most recently useful facts.
   */
  search(query: string, opts: { viewerId?: string; limit?: number; minTrust?: number; category?: MemoryCategory } = {}): (MemoryFact & { score: number })[] {
    const limit = Math.max(1, Math.min(opts.limit ?? 10, 50));
    const minTrust = opts.minTrust ?? (opts.viewerId ? MIN_AGENT_TRUST : 0);
    const vis = this.visible(opts.viewerId);
    const where = `${vis.sql} AND f.trust >= ?${opts.category ? ' AND f.category = ?' : ''}`;
    const args = [...vis.args, minTrust, ...(opts.category ? [opts.category] : [])];
    const match = ftsQuery(query);
    if (!match) {
      const rows = this.db.prepare(`SELECT f.* FROM facts f WHERE ${where} ORDER BY f.pinned DESC, COALESCE(f.used_at, f.updated_at) DESC LIMIT ?`).all(...args, limit) as unknown as Row[];
      return rows.map(r => ({ ...this.toFact(r), score: r.trust }));
    }
    const rows = this.db.prepare(`SELECT f.*, -bm25(facts_fts) AS rank FROM facts_fts JOIN facts f ON f.id = facts_fts.rowid
      WHERE facts_fts MATCH ? AND ${where} ORDER BY rank DESC LIMIT ?`).all(match, ...args, limit * 3) as unknown as (Row & { rank: number })[];
    const top = Math.max(...rows.map(r => r.rank), 1e-9);
    const words = tokens(query);
    return rows.map(r => {
      const fact = this.toFact(r);
      const relevance = 0.6 * (r.rank / top) + 0.4 * jaccard(words, tokens(`${r.content} ${fact.about.join(' ')}`));
      return { ...fact, score: relevance * (0.5 + r.trust / 2) + (r.pinned ? 0.25 : 0) };
    }).sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** Every fact linked to a name (person, project, tool), best first. */
  about(entity: string, opts: { viewerId?: string; limit?: number } = {}): MemoryFact[] {
    const vis = this.visible(opts.viewerId);
    const rows = this.db.prepare(`SELECT f.* FROM facts f JOIN fact_entities fe ON fe.fact_id = f.id JOIN entities e ON e.id = fe.entity_id
      WHERE e.key = ? AND ${vis.sql} AND f.trust >= ? ORDER BY f.pinned DESC, f.trust DESC, f.updated_at DESC LIMIT ?`)
      .all(entity.trim().toLowerCase(), ...vis.args, opts.viewerId ? MIN_AGENT_TRUST : 0, Math.min(opts.limit ?? 20, 50)) as unknown as Row[];
    return rows.map(r => this.toFact(r));
  }

  /** All facts for the review screen, newest first; filtered by full-text query when one is given. */
  list(query = ''): MemoryFact[] {
    if (query.trim()) return this.search(query, { limit: 50, minTrust: 0 }).map(({ score: _score, ...f }) => f);
    return (this.db.prepare('SELECT * FROM facts ORDER BY pinned DESC, updated_at DESC LIMIT 1000').all() as unknown as Row[]).map(r => this.toFact(r));
  }

  /**
   * What an agent sees at the start of a turn: pinned facts, then the facts most relevant to the prompt, within
   * a character budget. Counts as a use for each fact included.
   */
  relevant(prompt: string, viewerId: string, maxChars = 2000, maxFacts = 12): MemoryFact[] {
    const pinned = this.search('', { viewerId, limit: 50 }).filter(f => f.pinned);
    const matches = this.search(prompt, { viewerId, limit: 50 }).filter(f => f.score >= 0.15);
    const picked: MemoryFact[] = [];
    let used = 0;
    const add = (f: MemoryFact, chars: number, count: number) => {
      if (picked.length >= count || picked.some(p => p.id === f.id)) return;
      const cost = f.content.length + 24;
      if (used + cost > chars) return;
      picked.push(f); used += cost;
    };
    // Reserve half the slots and characters for prompt matches before filling with pins.
    for (const f of matches) add(f, Math.floor(maxChars / 2), Math.ceil(maxFacts / 2));
    for (const f of [...pinned, ...matches]) add(f, maxChars, maxFacts);
    picked.sort((a, b) => Number(b.pinned) - Number(a.pinned));
    this.markUsed(picked.map(f => f.id));
    return picked;
  }
}
