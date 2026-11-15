import type { WorkDetail, WorkProgress, WorkProgressInput, WorkState, WorkTransitionCause } from '../shared/types';

export const SUPERVISION_INTERVAL = 60_000;
export const MAX_FOLLOWUPS = 3;

export function newProgress(id: string, state: WorkState, supervisorSessionId?: string, now = Date.now()): WorkProgress {
  return { id, state, supervisorSessionId, revision: 0, followups: 0, nextCheckAt: now + SUPERVISION_INTERVAL, updatedAt: now };
}

export function progressInput(input: WorkProgressInput): WorkProgressInput {
  if (!['running', 'waiting', 'blocked', 'review'].includes(input.state)) throw new Error('Choose running, waiting, blocked or review.');
  const out: WorkProgressInput = { state: input.state, ...(input.reopenReview === true ? { reopenReview: true } : {}) };
  if (input.waitingOn !== undefined) {
    if (input.waitingOn !== 'user' && input.waitingOn !== 'agent') throw new Error('waitingOn must be user or agent.');
    if (out.state === 'waiting' || out.state === 'blocked') out.waitingOn = input.waitingOn;
  }
  for (const key of ['reason', 'result', 'evidence', 'gaps'] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 4000) throw new Error(`${key} must be text of 4,000 characters or fewer.`);
    out[key] = value.trim();
  }
  if ((out.state === 'waiting' || out.state === 'blocked') && !out.reason) throw new Error('Explain what you are waiting for or what blocks the work.');
  if (out.state === 'review' && (!out.result || !out.evidence || !out.gaps))
    throw new Error('Review requires a result, verification evidence, and remaining gaps (say "none" when there are none).');
  return out;
}

export function transitionProgress(progress: WorkProgress, state: WorkState, reason?: string, now = Date.now(), cause: WorkTransitionCause = 'lifecycle', detail?: WorkDetail): boolean {
  if (progress.state === state && progress.reason === reason && progress.detail === detail && (cause !== 'explicit-report' || progress.cause === cause)) return false;
  Object.assign(progress, { state, reason, cause, revision: progress.revision + 1, updatedAt: now, nextCheckAt: now + SUPERVISION_INTERVAL });
  if (detail) progress.detail = detail; else delete progress.detail;
  delete progress.reviewWait;
  if (state === 'review' && cause === 'explicit-report') {
    progress.followups = 0;
    delete progress.escalated;
  }
  return true;
}
