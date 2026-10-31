// Area claims for project execution: writing tasks claim project-relative areas, atomically.
// Disjoint claims (in separate worktrees) run in parallel; an overlapping claim waits. A task
// with no areas claims the whole project (exclusive), and shared-folder tasks always do.
// Claims describe logical work ownership; they are not filesystem locks (docs/projects.md).
// Claims are persisted in AppState so a crash cannot silently hand an area to another writer;
// startup reconciliation drops every claim with no live run behind it.
import type { AppState, ProjectWriterLease } from '../shared/types';

/** How long a claim may outlive its holder's last renewal before another writer may take it. */
export const PROJECT_LEASE_TTL_MS = 5 * 60_000;

export interface LeaseClaim { projectId: string; resourceKey: string; botId: string; sessionId: string; now?: number; areas?: string[] }

export const leaseKey = (resourceKey: string, sessionId: string) => `${resourceKey}\u0000${sessionId}`;

/**
 * Normalizes claim areas to project-relative prefixes ("src/auth"). Rejects anything that
 * would escape the project (absolute paths, `..`); an empty result means the whole project.
 */
export function normalizeClaimAreas(areas?: string[]): string[] {
  if (!areas?.length) return [];
  const out: string[] = [];
  for (const raw of areas) {
    if (typeof raw !== 'string') throw new Error('Claim areas must be project-relative paths.');
    const area = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!area || area === '.') continue;
    if (/^[a-zA-Z]:/.test(area) || area.split('/').includes('..') || area.length > 200) throw new Error(`"${raw}" is not inside the project. Claim project-relative paths such as "src/auth".`);
    if (!out.includes(area)) out.push(area);
  }
  if (out.length > 20) throw new Error('Claim at most 20 areas.');
  return out;
}

/** Path-like areas from free contract text ("src/auth, docs/login.md; the API design"). */
export function claimAreasFromText(text?: string): string[] {
  if (!text) return [];
  const tokens = text.split(/[,;\n]/).map(t => t.trim().replace(/^[-*•\s]+/, '').replace(/["'`]+/g, '').replace(/\.+$/, ''));
  const paths = tokens.filter(t => t && !/\s/.test(t) && (t.includes('/') || /\.[a-z0-9]{1,10}$/i.test(t)));
  try { return normalizeClaimAreas(paths); } catch { return []; }
}

/** Whether two area sets overlap: the root (empty set) overlaps everything; prefixes overlap by segment. */
export function areasOverlap(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return true;
  const within = (x: string, y: string) => x === y || x.startsWith(y + '/');
  return a.some(x => b.some(y => within(x, y) || within(y, x)));
}

function leases(state: Pick<AppState, 'projectLeases'>): Record<string, ProjectWriterLease> {
  return state.projectLeases ??= {};
}

function conflict(state: Pick<AppState, 'projectLeases' | 'bots'>, claim: LeaseClaim, areas: string[]): ProjectWriterLease | undefined {
  return Object.values(state.projectLeases ?? {}).find(held =>
    held.resourceKey === claim.resourceKey
    && !(held.botId === claim.botId && held.sessionId === claim.sessionId)
    && areasOverlap(held.areas ?? [], areas));
}

/**
 * Takes (or renews, for the same task) the claim atomically: the overlap check and the write
 * happen in one synchronous step, so two tasks can never both hold overlapping areas.
 */
export function acquireProjectLease(state: Pick<AppState, 'projectLeases' | 'bots'>, claim: LeaseClaim): ProjectWriterLease {
  const now = claim.now ?? Date.now();
  const areas = normalizeClaimAreas(claim.areas);
  const held = conflict(state, claim, areas);
  if (held) {
    const holder = state.bots?.find(b => b.id === held.botId);
    const where = (held.areas?.length ? held.areas : areas).join(', ') || 'this project';
    throw new Error(`${holder?.name ?? 'Another agent'} is already writing in ${where} in this project. Wait for that task to finish.`);
  }
  const key = leaseKey(claim.resourceKey, claim.sessionId);
  const previous = leases(state)[key];
  const lease: ProjectWriterLease = { key, projectId: claim.projectId, resourceKey: claim.resourceKey, botId: claim.botId, sessionId: claim.sessionId,
    ...(areas.length ? { areas } : {}), acquiredAt: previous?.acquiredAt ?? now, expiresAt: now + PROJECT_LEASE_TTL_MS };
  leases(state)[key] = lease;
  return lease;
}

/** Whether this task may write now: its claim overlaps no live claim by another task. */
export function leaseAvailable(state: Pick<AppState, 'projectLeases' | 'bots'>, claim: LeaseClaim): boolean {
  let areas: string[];
  try { areas = normalizeClaimAreas(claim.areas); } catch { return false; }
  const held = conflict(state, claim, areas);
  if (!held) return true;
  return held.expiresAt <= (claim.now ?? Date.now()) && !leaseHolderLive(state, held);
}

function leaseHolderLive(state: Pick<AppState, 'bots'>, lease: ProjectWriterLease): boolean {
  const bot = state.bots?.find(b => b.id === lease.botId);
  return !!bot?.sessions?.some(s => s.id === lease.sessionId);
}

/** Releases only the caller's own claim; another task's claim is left untouched. */
export function releaseProjectLease(state: Pick<AppState, 'projectLeases'>, key: string, botId: string, sessionId: string): void {
  const held = state.projectLeases?.[key];
  if (held && held.botId === botId && held.sessionId === sessionId) delete state.projectLeases![key];
}

/** Renews claims whose holder still exists (called periodically while runs are live). */
export function renewProjectLeases(state: Pick<AppState, 'projectLeases' | 'bots'>, now = Date.now()): void {
  for (const lease of Object.values(state.projectLeases ?? {})) {
    if (leaseHolderLive(state, lease)) lease.expiresAt = now + PROJECT_LEASE_TTL_MS;
  }
}

/**
 * Drops claims that cannot belong to a live writer: holder bot/session gone, or expired with
 * no live holder. At startup every claim is orphaned (no run survives a restart), so callers
 * pass `dropAll` before any run exists; worktrees themselves are always kept.
 */
export function reconcileProjectLeases(state: Pick<AppState, 'projectLeases' | 'bots'>, now = Date.now(), dropAll = false): void {
  const all = state.projectLeases;
  if (!all) return;
  for (const [key, lease] of Object.entries(all)) {
    if (dropAll || !leaseHolderLive(state, lease) && lease.expiresAt <= now) delete all[key];
  }
}
