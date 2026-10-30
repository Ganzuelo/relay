import type { Bot, Message, WorkLifecycle } from './types';

export const routineWorkTransition = (w: WorkLifecycle) =>
  (w.cause === 'approval-wait' && w.state === 'waiting') || (w.cause === 'approval-resume' && w.state === 'running');

/** Read-only projection. Raw revision events remain in state.messages for diagnostics and reload. */
function classify(messages: Message[], bots: Bot[], history: Record<string, Message[]>): Map<Message, WorkLifecycle> {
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
    if (m.role !== 'event' || m.fromAgent || m.peer || m.exchange || m.approval || m.audio || m.ui || m.table || m.form || m.tool || m.question || m.setup || m.memory || m.skill || m.attachments?.length || m.workIndicator) continue;
    if (m.workLifecycle) {
      const w = m.workLifecycle;
      if (m.sessionId === w.targetSessionId && m.id === `work:${w.assignmentId}:${w.revision}:${m.botId}`
        && Number.isSafeInteger(w.revision) && w.revision > 0
        && ['approval-wait', 'approval-resume', 'explicit-report', 'lifecycle'].includes(w.cause)) found.set(m, w);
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
    const waiting = m.text === prefix + 'waiting. Waiting for user approval';
    if (!waiting && m.text !== prefix + 'running') {
      // A corroborated latest substantive event can update the indicator, but is never hidden.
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

export function projectWorkMessages(messages: Message[], bots: Bot[], history: Record<string, Message[]>): Message[] {
  const classified = classify(messages, bots, history);
  const groups = new Map<string, { latest: Message; transitions: Message[] }>();
  const key = (m: Message, w: WorkLifecycle) => JSON.stringify([w.assignmentId, w.ownerId, w.ownerSessionId, m.botId, w.targetSessionId]);
  for (const [m, w] of classified) {
    const k = key(m, w), group = groups.get(k);
    if (!group) groups.set(k, { latest: m, transitions: [m] });
    else { group.transitions.push(m); if (w.revision > classified.get(group.latest)!.revision) group.latest = m; }
  }
  const out: Message[] = [];
  const emitted = new Set<string>();
  for (const m of messages) {
    if (m.internal) continue;
    const w = classified.get(m);
    if (!w || !routineWorkTransition(w)) { out.push(m); continue; }
    const k = key(m, w), group = groups.get(k)!;
    if (emitted.has(k)) continue;
    emitted.add(k);
    const latest = group.latest;
    out.push({ ...latest, id: `work-status:${k}`, role: 'event', workLifecycle: classified.get(latest),
      workIndicator: { transitions: group.transitions.slice().sort((a, b) => classified.get(a)!.revision - classified.get(b)!.revision)
        .map(row => ({ text: row.text, createdAt: row.createdAt, revision: classified.get(row)!.revision })) } });
  }
  return out;
}
