import type { Bot, Message, WorkDetail, WorkLifecycle, WorkProgress, WorkState } from './types';

/** Finished for good: accepted, or closed without acceptance. Nothing reopens it. */
export const workClosed = (state: WorkState | undefined) => state === 'complete' || state === 'superseded' || state === 'canceled';

/** Reasons Relay itself wrote before `detail` existed. Exact generated text only, never a guess at authored wording. */
const LEGACY_DETAIL: Record<string, WorkDetail> = {
  'Waiting for user approval': 'approval', 'Waiting for another agent': 'agent',
  'The user stopped this run; resume only when asked': 'stopped',
  'The user declined approval; do not retry': 'declined', 'Approval was declined or stopped; do not retry': 'declined',
  'Task collaboration was revoked; ask the user to renew authority before resuming': 'revoked',
  'Relay restarted before this assignment finished. Review before resuming; no worker command was replayed.': 'interrupted',
};
export const workDetail = (p: Pick<WorkProgress, 'detail' | 'reason'>): WorkDetail | undefined => p.detail ?? (p.reason ? LEGACY_DETAIL[p.reason] : undefined);

/** A hold only the user, or the owner saying so, releases. Another agent's message is not a go-ahead. */
export function heldForUser(p: Pick<WorkProgress, 'state' | 'cause' | 'detail' | 'reason'>): boolean {
  const detail = workDetail(p);
  if (p.state === 'waiting') return p.cause === 'explicit-report' && detail !== 'agent';
  if (p.state === 'blocked') return p.cause !== 'review-decision' && detail !== 'changes-requested' && detail !== 'agent';
  return false;
}

/** One plain status for an assignment, and whether it is the user's move. Runtime activity is not part of it. */
export function workStatus(p: Pick<WorkProgress, 'state' | 'cause' | 'detail' | 'reason' | 'escalated'>): { label: string; needsUser: boolean } {
  const detail = workDetail(p);
  switch (p.state) {
    case 'queued': return { label: 'Queued', needsUser: false };
    case 'running': return { label: 'Working', needsUser: false };
    case 'waiting':
      if (detail === 'approval') return { label: 'Waiting for your approval', needsUser: true };
      if (detail === 'user') return { label: 'Waiting for you', needsUser: true };
      if (detail === 'agent') return { label: 'Waiting for an agent', needsUser: false };
      return { label: 'Waiting', needsUser: !!p.escalated };
    case 'blocked':
      if (detail === 'stopped') return { label: 'Stopped', needsUser: true };
      if (detail === 'declined') return { label: 'Approval declined', needsUser: true };
      if (detail === 'revoked') return { label: 'Authority revoked', needsUser: true };
      if (detail === 'changes-requested' || p.cause === 'review-decision') return { label: 'Changes requested', needsUser: false };
      if (detail === 'agent') return { label: 'Blocked on an agent', needsUser: false };
      return { label: 'Blocked', needsUser: true };
    case 'error': return { label: 'Error', needsUser: true };
    case 'idle-unfinished': return { label: detail === 'interrupted' ? 'Interrupted' : 'Unfinished', needsUser: !!p.escalated };
    case 'review': return { label: 'Ready for review', needsUser: false };
    case 'complete': return { label: 'Complete', needsUser: false };
    case 'superseded': return { label: 'Superseded', needsUser: false };
    case 'canceled': return { label: 'Canceled', needsUser: false };
  }
}

export const routineWorkTransition = (w: WorkLifecycle) =>
  (w.cause === 'approval-wait' && w.state === 'waiting') || (w.cause === 'approval-resume' && w.state === 'running')
  || ['queued', 'running', 'review', 'complete', 'idle-unfinished', 'superseded', 'canceled'].includes(w.state)
  || (w.state === 'waiting' && w.cause !== 'explicit-report');

/** Read-only projection. Raw revision events remain in state.messages for diagnostics and reload. */
function classify(messages: Message[], bots: Bot[], history: Record<string, Message[]>, privatePlacement = false): Map<Message, WorkLifecycle> {
  const found = new Map<Message, WorkLifecycle>();
  const assignments = new Map<string, { owner: Bot; session: NonNullable<Bot['sessions']>[number] } | null>();
  for (const owner of bots) for (const session of owner.sessions ?? []) {
    const id = session.contract?.progress?.id;
    if (id) assignments.set(id, assignments.has(id) ? null : { owner, session });
  }
  const ownerIndexes = new Map<string, Map<string, { message: Message; index: number }>>();
  const indexFor = (id: string) => {
    let index = ownerIndexes.get(id);
    if (!index) { index = new Map((history[id] ?? []).map((message, i) => [message.id, { message, index: i }])); ownerIndexes.set(id, index); }
    return index;
  };
  for (const m of messages) {
    // Cards, authored text and events with extra payloads cannot be historical lifecycle records.
    if (m.role !== 'event' || m.fromAgent || m.peer || m.exchange || m.approval || m.audio || m.image || m.ui || m.table || m.form || m.tool || m.question || m.setup || m.memory || m.skill || m.attachments?.length || m.workIndicator) continue;
    if (m.workLifecycle) {
      const w = m.workLifecycle;
      if (m.sessionId === w.targetSessionId && m.id === `work:${w.assignmentId}:${w.revision}:${m.botId}`
        && Number.isSafeInteger(w.revision) && w.revision > 0
        && ['approval-wait', 'approval-resume', 'explicit-report', 'lifecycle', 'review-decision'].includes(w.cause)) found.set(m, w);
      continue;
    }
    // Legacy rows have no cause. Only a proven automatic approval pair is folded. No text-only matching.
    const match = /^work:([^:]+):([1-9][0-9]*):([^:]+)$/.exec(m.id);
    if (!match || match[3] !== m.botId) continue;
    const assignment = assignments.get(match[1]);
    if (!assignment) continue;
    const { owner, session } = assignment, c = session.contract!, p = c.progress!;
    const targetSession = m.botId === owner.id ? session.id : m.botId === c.coordinatorId ? p.supervisorSessionId : undefined;
    if (!targetSession || m.sessionId !== targetSession) continue;
    const revision = Number(match[2]), prefix = `${owner.name}: ${c.deliverable} \u2014 `;
    // Older generated rows have reserved IDs plus a saved assignment/session and exact generated prefix.
    // Keep arbitrary events and authored lookalikes; placement does not alter adapter history policy.
    if (privatePlacement && revision <= p.revision && m.text.startsWith(prefix)) {
      const state = /^(queued|running|waiting|blocked|error|idle-unfinished|review|complete|superseded|canceled)(?:$|\. )/.exec(m.text.slice(prefix.length))?.[1] as WorkLifecycle['state'] | undefined;
      if (state) {
        found.set(m, { assignmentId: p.id, ownerId: owner.id, ownerSessionId: session.id, targetSessionId: targetSession,
          revision, state, cause: 'lifecycle' });
        continue;
      }
    }
    const waiting = m.text === prefix + 'waiting. Waiting for user approval';
    if (!waiting && m.text !== prefix + 'running') {
      // Corroborate the latest generated event against the saved contract. Blockers/errors remain visible.
      if (revision === p.revision && !['waiting', 'running'].includes(p.state)
        && m.text === prefix + p.state + (p.reason ? `. ${p.reason}` : '')) {
        found.set(m, { assignmentId: p.id, ownerId: owner.id, ownerSessionId: session.id, targetSessionId: targetSession,
          revision, state: p.state, cause: 'lifecycle' });
      }
      continue;
    }
    const waitRevision = waiting ? revision : revision - 1;
    if (waitRevision < 1 || waitRevision + 1 > p.revision) continue;
    const ownerIndex = indexFor(owner.id);
    const wait = ownerIndex.get(`work:${p.id}:${waitRevision}:${owner.id}`);
    const resume = ownerIndex.get(`work:${p.id}:${waitRevision + 1}:${owner.id}`);
    const card = wait && (history[owner.id] ?? [])[wait.index - 1];
    if (!wait || !resume || !card || card.role !== 'approval' || card.approval?.status !== 'approved'
      || !card.approval.requestId || card.sessionId !== session.id || card.botId !== owner.id
      || wait.message.workLifecycle || resume.message.workLifecycle
      || wait.message.role !== 'event' || resume.message.role !== 'event'
      || wait.message.sessionId !== session.id || resume.message.sessionId !== session.id
      || wait.message.text !== prefix + 'waiting. Waiting for user approval' || resume.message.text !== prefix + 'running'
      || resume.index !== wait.index + 1 || card.createdAt > wait.message.createdAt || wait.message.createdAt > resume.message.createdAt
      || !card.runId || wait.message.runId !== card.runId || resume.message.runId !== card.runId) continue;
    const mirror = waiting ? wait.message : resume.message;
    if (m.text !== mirror.text || m.createdAt !== mirror.createdAt) continue;
    found.set(m, { assignmentId: p.id, ownerId: owner.id, ownerSessionId: session.id, targetSessionId: targetSession,
      revision, state: waiting ? 'waiting' : 'running', cause: waiting ? 'approval-wait' : 'approval-resume' });
  }
  return found;
}

/** Exclude automatic state from adapter input, including stateful adapters' recovery history. */
export function workConversation(messages: Message[], bots: Bot[], history: Record<string, Message[]>): Message[] {
  const classified = classify(messages, bots, history);
  return messages.filter(m => !m.internal && !m.workIndicator && !(classified.has(m) && routineWorkTransition(classified.get(m)!)));
}

/** Presentation only: lifecycle records belong to the private task/pair history. */
export function workHistory(messages: Message[], bots: Bot[], history: Record<string, Message[]>): Message[] {
  return [...classify(messages, bots, history, true)].map(([m, workLifecycle]) => ({ ...m, workLifecycle }));
}

export function primaryWorkMessages(messages: Message[], bots: Bot[], history: Record<string, Message[]>): Message[] {
  const classified = classify(messages, bots, history, true);
  return messages.filter(m => !m.internal && !m.workIndicator && !classified.has(m));
}

export function projectWorkMessages(messages: Message[], bots: Bot[], history: Record<string, Message[]>): Message[] {
  const classified = classify(messages, bots, history);
  const groups = new Map<string, { latest: Message; anchor?: Message; transitions: Message[] }>();
  const key = (m: Message, w: WorkLifecycle) => JSON.stringify([w.assignmentId, w.ownerId, w.ownerSessionId, m.botId, w.targetSessionId]);
  for (const [m, w] of classified) {
    const k = key(m, w), group = groups.get(k);
    if (!group) groups.set(k, { latest: m, anchor: routineWorkTransition(w) ? m : undefined, transitions: [m] });
    else {
      group.transitions.push(m);
      if (w.revision > classified.get(group.latest)!.revision) group.latest = m;
      if (routineWorkTransition(w) && (!group.anchor || w.revision > classified.get(group.anchor)!.revision)) group.anchor = m;
    }
  }
  const out: Message[] = [];
  for (const m of messages) {
    if (m.internal) continue;
    const w = classified.get(m);
    if (!w || !routineWorkTransition(w)) { out.push(m); continue; }
    const k = key(m, w), group = groups.get(k)!;
    if (m !== group.anchor) continue;
    const latest = group.latest;
    out.push({ ...latest, id: `work-status:${k}`, role: 'event', workLifecycle: classified.get(latest),
      workIndicator: { transitions: group.transitions.slice().sort((a, b) => classified.get(a)!.revision - classified.get(b)!.revision)
        .map(row => ({ text: row.text, createdAt: row.createdAt, revision: classified.get(row)!.revision })) } });
  }
  return out;
}
