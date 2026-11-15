// Relay's skill library. Everything lives under %APPDATA%\Relay\relay\skills; nothing is written into
// Claude Code's or Codex's own folders. Layout:
//   skills/index.json            SkillInfo[] (installed + drafts)
//   skills/sources.json          SkillSource[]
//   skills/library/<id>/         one folder per skill (SKILL.md + resources)
//   skills/sources/<sourceId>/   shallow git clone of each catalog source
import { app } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CatalogEntry, SkillDetail, SkillInfo, SkillSource } from '../../shared/types';

const root = () => path.join(app.getPath('userData'), 'relay', 'skills');
const libraryDir = () => path.join(root(), 'library');
const sourcesDir = () => path.join(root(), 'sources');
const indexPath = () => path.join(root(), 'index.json');
const sourcesPath = () => path.join(root(), 'sources.json');

const BUILT_IN_SOURCES: SkillSource[] = [
  { id: 'anthropic', label: 'Anthropic', repo: 'anthropics/skills', path: 'skills', trusted: true, builtIn: true },
  { id: 'openai', label: 'OpenAI', repo: 'openai/skills', path: 'skills/.curated', trusted: true, builtIn: true },
];

const SCRIPT_EXT = /\.(py|sh|bash|js|mjs|cjs|ts|ps1|bat|cmd|rb|pl)$/i;
const MAX_LISTED_FILES = 300;

// ---------- SKILL.md parsing ----------

export interface Frontmatter { name?: string; description?: string; license?: string; [k: string]: string | undefined }

/** Parses the YAML frontmatter fields Relay needs (scalars, quoted strings, and `>`/`|` blocks). */
export function parseSkillMd(text: string): { meta: Frontmatter; body: string } {
  const m = text.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta: Frontmatter = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value === '>' || value === '|' || value === '>-' || value === '|-') {
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) block.push(lines[++i].trim());
      value = value.startsWith('>') ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n').trim();
    } else if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    meta[kv[1]] = value;
  }
  return { meta, body: m[2] };
}

export function buildSkillMd(name: string, description: string, body: string, extra: Record<string, string> = {}) {
  const esc = (s: string) => (/[:#\n"']/.test(s) ? JSON.stringify(s) : s);
  const fm = [`name: ${esc(name)}`, `description: ${esc(description.replace(/\s+/g, ' ').trim())}`, ...Object.entries(extra).map(([k, v]) => `${k}: ${esc(v)}`)];
  return `---\n${fm.join('\n')}\n---\n\n${body.trim()}\n`;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'skill';

// ---------- index ----------

function readJson<T>(p: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) as T; } catch { return fallback; }
}
function writeJson(p: string, value: unknown) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, p);
}

export function loadSkills(): SkillInfo[] {
  // Drop index entries whose folder was removed by hand.
  return readJson<SkillInfo[]>(indexPath(), []).filter(s => fs.existsSync(path.join(libraryDir(), s.id, 'SKILL.md')));
}
export function saveSkills(skills: SkillInfo[]) { writeJson(indexPath(), skills); }

export function loadSources(): SkillSource[] {
  const saved = readJson<SkillSource[]>(sourcesPath(), []);
  const custom = saved.filter(s => !s.builtIn);
  const builtIn = BUILT_IN_SOURCES.map(b => ({ ...b, ...pick(saved.find(s => s.id === b.id), ['syncedAt', 'commit', 'error']) }));
  return [...builtIn, ...custom];
}
export function saveSources(sources: SkillSource[]) { writeJson(sourcesPath(), sources); }

function pick<T extends object, K extends keyof T>(o: T | undefined, keys: K[]): Partial<T> {
  const out: Partial<T> = {};
  if (o) for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

// ---------- library operations ----------

export const skillDir = (id: string) => path.join(libraryDir(), id);
export const skillExists = (id: string) => fs.existsSync(path.join(skillDir(id), 'SKILL.md'));

function requireSkillFiles(info: SkillInfo) {
  if (!skillExists(info.id)) throw new Error(`"${info.name}" is unavailable: its files are missing from Relay's library. Continue without it and tell the user if it affects the result.`);
}

function uniqueId(base: string, taken: Set<string>) {
  let id = slug(base), n = 2;
  while (taken.has(id) || fs.existsSync(skillDir(id))) id = `${slug(base)}-${n++}`;
  return id;
}

function listFiles(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name === '.git') continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, r)); else out.push(r);
    if (out.length >= MAX_LISTED_FILES) break;
  }
  return out;
}

/** Copies a skill folder into the library. The caller adds the returned info to the index. */
export function installFromDir(src: string, extra: Partial<SkillInfo>, taken: Set<string>): SkillInfo {
  const mdPath = path.join(src, 'SKILL.md');
  if (!fs.existsSync(mdPath)) throw new Error('That folder has no SKILL.md, so it is not a skill.');
  const { meta } = parseSkillMd(fs.readFileSync(mdPath, 'utf8'));
  const name = meta.name || path.basename(src);
  if (!meta.description) throw new Error(`${name} has no description in its SKILL.md.`);
  const id = uniqueId(name, taken);
  fs.cpSync(src, skillDir(id), { recursive: true, filter: s => !s.split(path.sep).includes('.git') });
  const files = listFiles(skillDir(id));
  return {
    id, name, description: meta.description, origin: 'folder', status: 'active', license: meta.license,
    hasScripts: files.some(f => SCRIPT_EXT.test(f)), installedAt: Date.now(), version: 1, ...extra,
  };
}

export function removeSkillFolder(id: string) {
  fs.rmSync(skillDir(id), { recursive: true, force: true });
}

export function readSkill(info: SkillInfo): SkillDetail {
  const dir = skillDir(info.id);
  try { return { info, content: fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), files: listFiles(dir), dir }; }
  catch {
    requireSkillFiles(info);
    throw new Error(`Couldn't read the "${info.name}" skill.`);
  }
}

/** Reads a file inside a skill folder; refuses paths that escape it. */
export function readSkillFile(info: SkillInfo, rel: string, maxBytes = 200_000): string {
  const dir = skillDir(info.id);
  const target = path.resolve(dir, rel);
  if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error('Path is outside the skill folder.');
  requireSkillFiles(info);
  let buf: Buffer;
  try {
    if (!fs.statSync(target).isFile()) throw new Error();
    buf = fs.readFileSync(target);
  } catch {
    requireSkillFiles(info);
    throw new Error(`No file "${path.relative(dir, target)}" in the "${info.name}" skill.`);
  }
  if (buf.includes(0)) return `(binary file, ${buf.length} bytes; use it from ${target})`;
  return buf.length > maxBytes ? buf.subarray(0, maxBytes).toString('utf8') + `\n…(truncated; full file at ${target})` : buf.toString('utf8');
}

/** Writes an agent-authored draft. `updatesSkillId` marks it as a proposed edit of an existing skill. */
export function writeDraft(p: { name: string; description: string; body: string; author: string; ownerAgentId: string; updatesSkillId?: string }, taken: Set<string>): SkillInfo {
  const id = uniqueId(p.updatesSkillId ? `${p.updatesSkillId}-draft` : p.name, taken);
  fs.mkdirSync(skillDir(id), { recursive: true });
  fs.writeFileSync(path.join(skillDir(id), 'SKILL.md'), buildSkillMd(p.name, p.description, p.body));
  return {
    id, name: p.name, description: p.description, origin: 'agent', status: 'draft', author: p.author, ownerAgentId: p.ownerAgentId,
    updatesSkillId: p.updatesSkillId, hasScripts: false, installedAt: Date.now(), version: 1,
  };
}

/** Applies an approved edit draft onto its target skill's SKILL.md. */
export function applyDraftOnto(draft: SkillInfo, target: SkillInfo) {
  fs.copyFileSync(path.join(skillDir(draft.id), 'SKILL.md'), path.join(skillDir(target.id), 'SKILL.md'));
  removeSkillFolder(draft.id);
}

// ---------- sources & catalog ----------

function git(args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile('git', args, { cwd, windowsHide: true, timeout: 120_000, maxBuffer: 8 << 20 }, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || err.message).trim().split('\n').pop())) : resolve(stdout.trim())));
}

const repoUrl = (repo: string) => (/^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}.git` : repo);
const sourceCache = (id: string) => path.join(sourcesDir(), id);

/** Shallow-clones or fast-forwards a source. Returns the commit it is pinned to. */
export async function syncSource(src: SkillSource): Promise<string> {
  const dir = sourceCache(src.id);
  if (fs.existsSync(path.join(dir, '.git'))) {
    await git(['fetch', '--depth', '1', 'origin', 'HEAD'], dir);
    await git(['reset', '--hard', 'FETCH_HEAD'], dir);
  } else {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(sourcesDir(), { recursive: true });
    await git(['clone', '--depth', '1', repoUrl(src.repo), dir]);
  }
  return git(['rev-parse', 'HEAD'], dir);
}

/** Category folders that hold unfinished or retired skills; a source doesn't list what's inside them. */
const SKIPPED_CATEGORIES = new Set(['deprecated', 'archive', 'archived', 'in-progress', 'wip', 'draft', 'drafts']);

const subfolders = (dir: string) => fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name);

/**
 * Lists a source's skills: each folder under the source's path that has a SKILL.md. A folder without one is
 * read as a category (skills/engineering/code-review), searched one level down, and its name kept on the entry.
 */
export function scanSource(src: SkillSource, installed: SkillInfo[]): CatalogEntry[] {
  const base = path.join(sourceCache(src.id), src.path);
  if (!fs.existsSync(base)) return [];
  const out: CatalogEntry[] = [];
  const add = (folder: string, category?: string) => {
    const md = path.join(base, folder, 'SKILL.md');
    if (!fs.existsSync(md)) return false;
    const { meta } = parseSkillMd(fs.readFileSync(md, 'utf8'));
    if (!meta.description) return true;
    out.push({
      key: `${src.id}/${folder}`, sourceId: src.id, sourceLabel: src.label, name: meta.name || path.basename(folder), description: meta.description,
      trusted: src.trusted, license: meta.license, category,
      installedId: installed.find(s => s.source?.repo === src.repo && s.source?.path === `${src.path}/${folder}`)?.id,
    });
    return true;
  };
  for (const name of subfolders(base)) {
    if (add(name) || SKIPPED_CATEGORIES.has(name.toLowerCase())) continue;
    for (const child of subfolders(path.join(base, name))) add(`${name}/${child}`, name);
  }
  return out.sort((a, b) => (a.category ?? '').localeCompare(b.category ?? '') || a.name.localeCompare(b.name));
}

/** A catalog skill's folder in the source's checkout. Folders come from catalog keys, so they must stay inside it. */
export function catalogEntryDir(src: SkillSource, folder: string) {
  const base = path.resolve(sourceCache(src.id), src.path);
  const dir = path.resolve(base, folder);
  if (!dir.startsWith(base + path.sep)) throw new Error('Unknown skill.');
  return dir;
}

export function readCatalogEntry(src: SkillSource, folder: string): { content: string; files: string[] } {
  const dir = catalogEntryDir(src, folder);
  return { content: fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), files: listFiles(dir) };
}

export function catalogEntryHasScripts(src: SkillSource, folder: string): boolean {
  return readCatalogEntry(src, folder).files.some(f => SCRIPT_EXT.test(f));
}

/** Skill folders found in the user's own CLI skill directories (imported as copies, never moved). */
export function localSkillDirs(): string[] {
  const roots = ['.claude/skills', '.codex/skills', '.agents/skills'].map(r => path.join(os.homedir(), r));
  const out: string[] = [];
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    for (const e of fs.readdirSync(r, { withFileTypes: true })) {
      const dir = path.join(r, e.name);
      if ((e.isDirectory() || e.isSymbolicLink()) && fs.existsSync(path.join(dir, 'SKILL.md'))) out.push(dir);
    }
  }
  return out;
}
