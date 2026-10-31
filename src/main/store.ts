// Local persistence: app state as JSON in userData; API keys encrypted with the OS keychain via safeStorage.
import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AppState, AvatarShape, ProviderKind, RelayNotification, Ticket } from '../shared/types';
import { AVATAR_SHAPES, DEFAULT_AVATAR_SHAPE, LEGACY_AVATAR_SHAPES } from '../shared/types';
import { starterRoles, roleTitleKey } from '../shared/roles';
import { initializeSessions, hasLegacyCodexHistory } from './sessions';
import { withProjectDefaults } from './projects';
import { normalizeSshConnections } from './sshConnections';
import { collaborationPolicy } from './collaboration';
import { randomUUID } from 'node:crypto';

const dir = () => path.join(app.getPath('userData'), 'relay');
const statePath = () => path.join(dir(), 'state.json');
const secretsPath = () => path.join(dir(), 'secrets.json');
const ticketsPath = () => path.join(dir(), 'tickets.json');

export function defaultState(): AppState {
  return {
    notifications: [],
    projects: [],
    tickets: [],
    routines: [],
    mcpConnections: [],
    sshConnections: [],
    roles: starterRoles(),
    bots: [],
    messages: {},
    providers: {
      anthropic: { kind: 'anthropic', hasKey: false, status: 'unconfigured', defaultModel: 'claude-opus-5-5' },
      openai: { kind: 'openai', hasKey: false, status: 'unconfigured' },
      xai: { kind: 'xai', hasKey: false, status: 'unconfigured', baseUrl: 'https://api.x.ai/v1' },
      muse: { kind: 'muse', hasKey: false, status: 'unconfigured' },
    },
    runtimes: { codex: { available: false }, claudeCode: { available: false } },
    accounts: { openai: { signedIn: false, detail: 'Checking…' }, anthropic: { signedIn: false, detail: 'Checking…' } },
    skills: [],
    skillSources: [],
    settings: { skillAutonomy: 'suggest', intelligentUi: true, accent: 'bot', spellcheck: true, userName: '', userOrg: '', userAvatar: { color: '#3a3a3a' }, onboarded: false, primaryDelegation: true, taskCollaboration: 'authorized-task', primaryIntroSeen: false, pinnedAgentIds: [], memory: true, notificationSound: true, captureShortcut: 'CommandOrControl+Shift+K' },
    memoryCount: 0,
  };
}

/** Builds Grok Bot's ordered pin list. A saved list wins; older profiles take the primary plus boolean pins. */
/** An approval request that is no longer pending: read, and out of the inbox (kept in history). */
export function resolveNotification(n: RelayNotification, at = Date.now()) {
  n.readAt ??= at; n.dismissedAt ??= at;
}

export function migratePinnedAgents(state: AppState, savedIds?: unknown): void {
  const known = new Set(state.bots.map(b => b.id));
  let ids: string[];
  if (Array.isArray(savedIds)) {
    const seen = new Set<string>();
    ids = [];
    for (const id of savedIds) {
      if (typeof id === 'string' && known.has(id) && !seen.has(id)) { seen.add(id); ids.push(id); }
    }
  } else {
    const primary = state.settings.primaryAgentId;
    ids = [
      ...(typeof primary === 'string' && known.has(primary) ? [primary] : []),
      ...state.bots.filter(b => b.pinned && b.id !== primary).map(b => b.id),
    ];
  }
  state.settings.pinnedAgentIds = ids;
  for (const bot of state.bots) bot.pinned = ids.includes(bot.id);
}

export function loadState(): AppState {
  const base = defaultState();
  try {
    const saved = JSON.parse(fs.readFileSync(statePath(), 'utf8')) as Partial<AppState>;
    // Runtime detection and account status are always read live, never trusted from disk.
    const state: AppState = { ...base, ...saved, tickets: [], runtimes: base.runtimes, accounts: base.accounts, providers: { ...base.providers, ...saved.providers }, settings: { ...base.settings, ...saved.settings } };
    state.settings.taskCollaboration = collaborationPolicy(saved.settings ?? {});
    state.projects = (state.projects ?? []).map(withProjectDefaults);
    if (!['light', 'dark', 'system'].includes(state.settings.theme ?? 'dark')) state.settings.theme = 'dark';
    if (typeof state.settings.fontFamily !== 'string' || state.settings.fontFamily.length > 100 || /[\x00-\x1f\x7f]/.test(state.settings.fontFamily)) state.settings.fontFamily = '';
    // Profiles from before onboarding existed already have their agents; don't walk them through it again.
    if (saved.settings?.onboarded === undefined && state.bots.length) state.settings.onboarded = true;
    // Built-in templates saved before role responsibilities existed take the current defaults. Agents' role snapshots are
    // left alone (they're part of the task fingerprint); roleScope reads the defaults for them.
    for (const role of state.roles) if (role.builtIn) {
      const starter = base.roles.find(r => r.id === role.id);
      if (starter && role.responsibilities === undefined) role.responsibilities = starter.responsibilities;
      if (starter && role.handsOff === undefined) role.handsOff = starter.handsOff;
    }
    // Legacy labels become ad-hoc templates without changing runtime, instructions, skills or permissions.
    for (const bot of state.bots) if (bot.label.trim() && !bot.role) {
      let role = state.roles.find(r => roleTitleKey(r.title) === roleTitleKey(bot.label));
      if (!role) {
        role = { id: randomUUID(), title: bot.label.trim(), instructions: '', defaultSkills: [], permissions: 'standard', handoffTargets: [], adHoc: true };
        state.roles.push(role);
      }
      bot.role = { ...role, instructions: '', defaultSkills: [], permissions: bot.permissions ?? 'standard' };
      bot.roleSkillIds = [];
    }
    for (const connection of state.mcpConnections) { connection.status = connection.enabled ? 'untested' : 'disabled'; connection.detail = undefined; }
    state.sshConnections = normalizeSshConnections(state.sshConnections);
    if (hasLegacyCodexHistory(state)) {
      const backup = statePath() + '.before-chatgpt-isolation';
      if (!fs.existsSync(backup)) fs.copyFileSync(statePath(), backup, fs.constants.COPYFILE_EXCL);
    }
    initializeSessions(state);
    // Avatars saved with a shape from the older set take the closest current shape.
    for (const bot of state.bots) if (!(AVATAR_SHAPES as readonly string[]).includes(bot.avatar?.shape)) {
      bot.avatar = { ...bot.avatar, shape: (LEGACY_AVATAR_SHAPES[bot.avatar?.shape] ?? DEFAULT_AVATAR_SHAPE) as AvatarShape };
    }
    state.routines = (state.routines ?? []).filter(r => state.bots.some(b => b.id === r.botId));
    for (const routine of state.routines) for (const run of routine.runs) if (run.status === 'running') {
      run.status = 'stopped'; run.finishedAt = Date.now(); run.detail = 'Relay closed during this run.';
    }
    // A restart ends every in-flight run; never show a stale "working" state.
    for (const bot of state.bots) { if (bot.status === 'working' || bot.status === 'waiting') bot.status = 'idle'; delete bot.waitingOn; delete bot.queueEditing; if (bot.queue?.length) bot.queuePaused = { reason: 'Relay restarted', at: Date.now() }; }
    for (const list of Object.values(state.messages)) for (const m of list) {
      if (m.streaming) m.streaming = false;
      if (m.tool?.status === 'running') m.tool.status = 'error';
      if (m.approval?.status === 'pending') m.approval.status = 'expired';
    }
    state.notifications ??= [];
    // Every answered or expired request leaves the inbox, including history saved before they cleared themselves.
    for (const n of state.notifications) if (n.approval) {
      if (n.approval.status === 'pending') n.approval.status = 'expired';
      resolveNotification(n);
    }
    migratePinnedAgents(state, saved.settings?.pinnedAgentIds);
    return state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return base;
    // Never turn a failed migration/read into an empty profile that can overwrite saved chats.
    throw new Error('Relay could not load its saved profile. The original files were preserved.', { cause: error });
  }
}

/** Renames a finished temp file into place, retrying briefly when Windows reports the destination busy (a scanner or reader holding it for a moment). */
function renameIntoPlace(tmp: string, dest: string) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(tmp, dest); return; }
    catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '') || attempt >= 12) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (attempt + 1));
    }
  }
}

let saveTimer: NodeJS.Timeout | undefined;
export function saveState(state: AppState, immediate = false) {
  const write = () => {
    fs.mkdirSync(dir(), { recursive: true });
    const tmp = statePath() + '.tmp';
    // Tickets live in tickets.json (saveTickets).
    fs.writeFileSync(tmp, JSON.stringify({ ...state, tickets: undefined }), { flush: true });
    renameIntoPlace(tmp, statePath());
  };
  clearTimeout(saveTimer);
  if (immediate) write(); else saveTimer = setTimeout(write, 400);
}

/** Copies state.json aside once before a one-way migration; does nothing when there is no profile or a copy exists. */
export function backupState(suffix: string) {
  try { fs.copyFileSync(statePath(), `${statePath()}.${suffix}`, fs.constants.COPYFILE_EXCL); }
  catch (e) { if (!['ENOENT', 'EEXIST'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e; }
}

/** What tickets.json holds: the tickets and, per key prefix, the last number used (numbers are never reused). */
export interface TicketFile { version: 1; counters: Record<string, number>; tickets: Ticket[] }

export function loadTickets(): TicketFile {
  let raw: string;
  try { raw = fs.readFileSync(ticketsPath(), 'utf8'); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, counters: {}, tickets: [] };
    throw e;
  }
  try {
    const saved = JSON.parse(raw) as Partial<TicketFile>;
    return { version: 1, counters: { ...saved.counters }, tickets: Array.isArray(saved.tickets) ? saved.tickets : [] };
  } catch (error) {
    // Like loadState: never let an unreadable file turn into an empty list that overwrites it.
    throw new Error('Relay could not read its saved tickets (tickets.json). The file was preserved.', { cause: error });
  }
}

/** Written whole and renamed into place, so a crash leaves the previous file intact. */
export function saveTickets(file: TicketFile) {
  fs.mkdirSync(dir(), { recursive: true });
  const tmp = ticketsPath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(file), { flush: true });
  renameIntoPlace(tmp, ticketsPath());
}

function readSecrets(): Record<string, string> {
  try { return JSON.parse(fs.readFileSync(secretsPath(), 'utf8')); } catch { return {}; }
}

export function getKey(kind: string): string | undefined {
  const enc = readSecrets()[kind];
  if (!enc) return undefined;
  try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return undefined; }
}

export function setKey(kind: string, key: string | null) {
  const secrets = readSecrets();
  if (key) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption is unavailable; refusing to store the key in plain text.');
    secrets[kind] = safeStorage.encryptString(key).toString('base64');
  } else delete secrets[kind];
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(secretsPath(), JSON.stringify(secrets));
}
