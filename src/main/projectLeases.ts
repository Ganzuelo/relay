// Writer leases for project execution: one writing task per repository (resourceKey) at a time.
// Leases are persisted in AppState so a crash cannot silently hand the repository to another
// writer; startup reconciliation drops every lease with no live run behind it.
import type { AppState, ProjectWriterLease } from '../shared/types';

/** How long a lease may outlive its holder's last renewal before another writer may take it. */
export const PROJECT_LEASE_TTL_MS = 5 * 60_000;

export interface LeaseClaim { projectId: string; resourceKey: string; botId: string; sessionId: string; now?: number }

function leases(state: Pick<AppState, 'projectLeases'>): Record<string, ProjectWriterLease> {
  return state.projectLeases ??= {};
}

/** Takes (or renews, for the same task) the writer lease for a repository. Throws naming the holder when taken. */
export function acquireProjectLease(state: Pick<AppState, 'projectLeases' | 'bots'>, claim: LeaseClaim): ProjectWriterLease {
  const now = claim.now ?? Date.now();
  const all = leases(state);
  const held = all[claim.resourceKey];
  if (held && (held.botId !== claim.botId || held.sessionId !== claim.sessionId)) {
    const holder = state.bots?.find(b => b.id === held.botId);
    throw new Error(`${holder?.name ?? 'Another agent'} is already writing in this project. Wait for that task to finish.`);
  }
  const lease: ProjectWriterLease = { projectId: claim.projectId, resourceKey: claim.resourceKey, botId: claim.botId, sessionId: claim.sessionId, acquiredAt: held?.acquiredAt ?? now, expiresAt: now + PROJECT_LEASE_TTL_MS };
  all[claim.resourceKey] = lease;
  return lease;
}

/** Whether this task may write now: it holds the lease, or the lease is free/expired. */
export function leaseAvailable(state: Pick<AppState, 'projectLeases'>, claim: LeaseClaim): boolean {
  const held = state.projectLeases?.[claim.resourceKey];
  if (!held) return true;
  if (held.botId === claim.botId && held.sessionId === claim.sessionId) return true;
  return held.expiresAt <= (claim.now ?? Date.now()) && !leaseHolderLive(state as Pick<AppState, 'projectLeases' | 'bots'>, held);
}

function leaseHolderLive(state: Pick<AppState, 'bots'>, lease: ProjectWriterLease): boolean {
  const bot = state.bots?.find(b => b.id === lease.botId);
  return !!bot?.sessions?.some(s => s.id === lease.sessionId);
}

/** Releases only the caller's own lease; another task's lease is left untouched. */
export function releaseProjectLease(state: Pick<AppState, 'projectLeases'>, resourceKey: string, botId: string, sessionId: string): void {
  const held = state.projectLeases?.[resourceKey];
  if (held && held.botId === botId && held.sessionId === sessionId) delete state.projectLeases![resourceKey];
}

/** Renews leases whose holder still exists (called periodically while runs are live). */
export function renewProjectLeases(state: Pick<AppState, 'projectLeases' | 'bots'>, now = Date.now()): void {
  for (const lease of Object.values(state.projectLeases ?? {})) {
    if (leaseHolderLive(state, lease)) lease.expiresAt = now + PROJECT_LEASE_TTL_MS;
  }
}

/**
 * Drops leases that cannot belong to a live writer: holder bot/session gone, or expired with
 * no live holder. At startup every lease is orphaned (no run survives a restart), so callers
 * pass `dropAll` before any run exists; worktrees themselves are always kept.
 */
export function reconcileProjectLeases(state: Pick<AppState, 'projectLeases' | 'bots'>, now = Date.now(), dropAll = false): void {
  const all = state.projectLeases;
  if (!all) return;
  for (const [key, lease] of Object.entries(all)) {
    if (dropAll || !leaseHolderLive(state, lease) && lease.expiresAt <= now) delete all[key];
  }
}
