import { useState } from 'react';
import type { AppState, Bot, TaskSession, WorkState } from '../../shared/types';
import { api } from '../lib/ui';

export const workLabels: Record<WorkState, string> = {
  queued: 'Queued', running: 'Running', waiting: 'Waiting', blocked: 'Blocked', error: 'Error',
  'idle-unfinished': 'Unfinished', review: 'Ready for review', complete: 'Complete',
};

/** Shared assignment view: lifecycle is independent of whether an agent happens to be running. */
export function WorkBoard({ state, onOpenAgent }: { state: AppState; onOpenAgent(id: string): void }) {
  const rows = state.bots.flatMap(owner => (owner.sessions ?? []).filter(s => s.contract?.progress).map(session => ({ owner, session })));
  const [showComplete, setShowComplete] = useState(false);
  if (!rows.length) return null;
  const visible = rows.filter(row => showComplete || row.session.contract!.progress!.state !== 'complete');
  return <section className="work-board" aria-label="Delegated work">
    <div className="work-board__header"><h2>Delegated work</h2><label><input type="checkbox" checked={showComplete} onChange={e => setShowComplete(e.target.checked)} /> Show complete</label></div>
    {!visible.length && <p className="text-tertiary">No unfinished assignments.</p>}
    {visible.map(({ owner, session }) => <WorkRow key={session.contract!.progress!.id} owner={owner} session={session} state={state} onOpen={() => onOpenAgent(owner.id)} />)}
  </section>;
}

function WorkRow({ owner, session, state, onOpen }: { owner: Bot; session: TaskSession; state: AppState; onOpen(): void }) {
  const c = session.contract!, p = c.progress!;
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const review = async (accept: boolean) => {
    setBusy(true); setError('');
    try { await api().reviewWork(owner.id, session.id, accept, reason); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const supervisor = c.coordinatorId === 'user' ? state.settings.userName || 'You' : state.bots.find(b => b.id === c.coordinatorId)?.name || 'No coordinator';
  return <details className="work-board__row">
    <summary><span>{c.deliverable}</span><strong>{workLabels[p.state]}</strong><span>{owner.name} · Coordinator: {supervisor}</span></summary>
    <div className="work-board__detail">
      <p>{c.scope}</p>
      {p.reason && <p>{p.reason}</p>}
      {c.acceptance && <p><b>Acceptance:</b> {c.acceptance}</p>}
      {p.result && <p><b>Result:</b> {p.result}</p>}
      {p.evidence && <p><b>Verification:</b> {p.evidence}</p>}
      {p.gaps && <p><b>Remaining gaps:</b> {p.gaps}</p>}
      {p.escalated && <p role="status">Needs your attention. Automatic follow-up has stopped.</p>}
      <button className="pill-button" onClick={onOpen}>{owner.status === 'waiting' ? 'Review approval in chat' : `Open ${owner.name}`}</button>
      {p.state === 'review' && <div className="work-board__review">
        <button className="pill-button pill-button--primary" disabled={busy} onClick={() => void review(true)}>Accept as complete</button>
        <textarea className="field field--area" aria-label="Changes required" placeholder="Changes required" value={reason} maxLength={4000} onChange={e => setReason(e.target.value)} />
        <button className="pill-button" disabled={busy || !reason.trim()} onClick={() => void review(false)}>Request changes</button>
      </div>}
      {error && <p role="alert">{error}</p>}
    </div>
  </details>;
}
