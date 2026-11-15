import { useState } from 'react';
import type { AppState, Bot, TaskSession, WorkState } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { Toggle } from './controls';
import { workClosed, workStatus } from '../../shared/workLifecycle';

export const workLabels: Record<WorkState, string> = {
  queued: 'Queued', running: 'Running', waiting: 'Waiting', blocked: 'Blocked', error: 'Error',
  'idle-unfinished': 'Unfinished', review: 'Ready for review', complete: 'Complete', superseded: 'Superseded', canceled: 'Canceled',
};

/** Pill colour per state; the same tones tickets use for attention, progress and done. */
const workTone: Record<WorkState, string> = {
  queued: 'neutral', running: 'progress', waiting: 'warn', blocked: 'danger', error: 'danger',
  'idle-unfinished': 'warn', review: 'accent', complete: 'done', superseded: 'done', canceled: 'done',
};

/** Work that needs the user sorts first, finished work last. */
const workOrder: Record<WorkState, number> = {
  review: 0, blocked: 1, error: 1, waiting: 2, 'idle-unfinished': 3, running: 4, queued: 5, complete: 6, superseded: 6, canceled: 6,
};

/** Shared assignment view: lifecycle is independent of whether an agent happens to be running. */
export function WorkBoard({ state, onOpenAgent, matches }: {
  state: AppState;
  onOpenAgent(id: string): void;
  /** The Tickets page filters: the owner is the assignee, the linked ticket (or session) gives the project. */
  matches?(projectId: string | undefined, ownerId: string): boolean;
}) {
  const [showComplete, setShowComplete] = useState(false);
  const rows = state.bots.flatMap(owner => (owner.sessions ?? []).filter(s => s.contract?.progress).map(session => ({ owner, session })))
    .filter(({ owner, session }) => !matches || matches(projectOf(state, session), owner.id));
  if (!rows.length) return null;
  const visible = rows
    .filter(row => showComplete || !workClosed(row.session.contract!.progress!.state))
    .sort((a, b) => rank(a.session) - rank(b.session) || b.session.contract!.progress!.updatedAt - a.session.contract!.progress!.updatedAt);
  return <section className="settings-section work-board" aria-label="Delegated work">
    <div className="project-page__section-head">
      <div className="project-section-heading">
        <h2 className="settings-section__title">Delegated work</h2>
        {visible.length > 0 && <span className="text-tertiary project-todos__count">{visible.length}</span>}
      </div>
      <span className="work-board__complete">
        <span aria-hidden>Show closed</span>
        <Toggle checked={showComplete} ariaLabel="Show closed" onChange={setShowComplete} />
      </span>
    </div>
    {visible.length > 0 && <p className="settings-section__note">Work agents handed to other agents, and who’s checking it.</p>}
    <div className="settings-card work-board__list">
      {!visible.length && <div className="settings-row text-tertiary">No unfinished assignments.</div>}
      {visible.map(({ owner, session }) => <WorkRow key={session.contract!.progress!.id} owner={owner} session={session} state={state} onOpen={() => onOpenAgent(owner.id)} />)}
    </div>
  </section>;
}

function rank(session: TaskSession) {
  const p = session.contract!.progress!;
  return p.escalated && !workClosed(p.state) ? -1 : workOrder[p.state];
}

function projectOf(state: AppState, session: TaskSession) {
  const ticketId = session.contract?.ticketId;
  return (ticketId ? state.tickets.find(t => t.id === ticketId)?.projectId : undefined) ?? session.projectId;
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
  // Closing without acceptance: superseded when another assignment on the same ticket carries the work, else canceled.
  const [closing, setClosing] = useState(false);
  const [replacedBy, setReplacedBy] = useState('');
  const closed = workClosed(p.state);
  const others = c.ticketId ? state.bots.flatMap(b => (b.sessions ?? []).filter(s => s !== session && s.contract?.ticketId === c.ticketId
    && s.contract?.progress && s.contract.progress.state !== 'superseded' && s.contract.progress.state !== 'canceled').map(s => ({ owner: b, session: s }))) : [];
  const close = async () => {
    setBusy(true); setError('');
    const other = others.find(o => o.session.id === replacedBy);
    try {
      await api().resolveWork(owner.id, session.id, other
        ? { resolution: 'superseded', reason, replacement: { ownerId: other.owner.id, sessionId: other.session.id } }
        : { resolution: 'canceled', reason });
      setClosing(false); setReason('');
    }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const closedBy = p.closure ? p.closure.by === 'user' ? 'you' : state.bots.find(b => b.id === p.closure!.by)?.name ?? 'an agent' : undefined;
  const supervisor = c.coordinatorId === 'user' ? 'you' : state.bots.find(b => b.id === c.coordinatorId)?.name;
  const ticket = c.ticketId ? state.tickets.find(t => t.id === c.ticketId) : undefined;
  const meta = [owner.name, supervisor ? `overseen by ${supervisor}` : 'No coordinator', ticket?.key].filter(Boolean).join(' · ');
  const details: [string, string | undefined][] = [
    ['Scope', c.scope],
    [p.state === 'blocked' || p.state === 'waiting' ? 'Waiting on' : 'Status note', p.reason],
    ['Closed by', closedBy],
    ['Done when', c.acceptance],
    ['Result', p.result],
    ['Verification', p.evidence],
    ['Remaining gaps', p.gaps],
  ];
  return <details className={'work-row' + (p.escalated && !closed ? ' is-escalated' : '')}>
    <summary className="work-row__summary">
      <BotAvatar bot={owner} messages={state.messages[owner.id]} size={24} />
      <span className="work-row__text">
        <span className="work-row__title" title={c.deliverable}>{c.deliverable}</span>
        <span className="work-row__meta">{meta}</span>
      </span>
      <span className={'work-pill is-' + workTone[p.state]}>{workStatus(p).label}</span>
      <Icon name="chevron-right" size={14} className="work-row__chevron" />
    </summary>
    <div className="work-row__detail">
      {p.escalated && !closed && <p className="work-row__alert" role="status"><Icon name="circle-alert" size={14} />Needs your attention. Automatic follow-up has stopped.</p>}
      <dl className="work-row__facts">
        {details.filter(([, value]) => value?.trim()).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <div className="work-row__actions">
        <button type="button" className={'pill-button pill-button--small' + (p.state === 'review' ? '' : ' pill-button--primary')} onClick={onOpen}>
          {owner.status === 'waiting' ? 'Review approval in chat' : `Open ${owner.name}`}
        </button>
        {!closed && !closing && <button type="button" className="pill-button pill-button--small" onClick={() => { setClosing(true); setError(''); }}>Close without accepting</button>}
      </div>
      {closing && !closed && <div className="work-row__review">
        <p className="settings-section__note">Closes this assignment without marking it done. Its result and verification are kept.</p>
        {others.length > 0 && <select className="field" aria-label="Replaced by" value={replacedBy} onChange={e => setReplacedBy(e.target.value)}>
          <option value="">Cancel it (nothing replaces it)</option>
          {others.map(o => <option key={o.session.id} value={o.session.id}>Replaced by {o.owner.name}: {o.session.contract!.deliverable.slice(0, 80)}</option>)}
        </select>}
        <textarea className="field field--area" aria-label="Reason for closing" placeholder="Why is this being closed?" value={reason} maxLength={4000} rows={2} onChange={e => setReason(e.target.value)} />
        <div className="work-row__actions">
          <button type="button" className="pill-button pill-button--small" disabled={busy} onClick={() => setClosing(false)}>Keep open</button>
          <button type="button" className="pill-button pill-button--small pill-button--primary" disabled={busy || !reason.trim()} onClick={() => void close()}>{replacedBy ? 'Close as superseded' : 'Close as canceled'}</button>
        </div>
      </div>}
      {p.state === 'review' && !closing && <div className="work-row__review">
        <textarea className="field field--area" aria-label="Changes required" placeholder="What needs to change?" value={reason} maxLength={4000} rows={2} onChange={e => setReason(e.target.value)} />
        <div className="work-row__actions">
          <button type="button" className="pill-button pill-button--small" disabled={busy || !reason.trim()} onClick={() => void review(false)}>Request changes</button>
          <button type="button" className="pill-button pill-button--small pill-button--primary" disabled={busy} onClick={() => void review(true)}>Accept as complete</button>
        </div>
      </div>}
      {error && <p className="confirm-dialog__error" role="alert">{error}</p>}
    </div>
  </details>;
}
