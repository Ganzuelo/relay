import { useState } from 'react';
import type { AppState, Bot, TaskCheckpoint, TaskSession } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { Modal } from './Modal';
import { workLabels } from './WorkBoard';

export function TaskSessions({ bot, state }: { bot: Bot; state: AppState }) {
  const [open, setOpen] = useState(false);
  const current = bot.sessions?.find(s => s.id === bot.activeSessionId);
  if (!current) return null;
  return <>
    <button className="task-trigger" aria-label="Task sessions" onClick={() => setOpen(true)}>
      <span>{current.title}</span><Icon name="chevron-down" size={12} />
      {current.historyLimited && <small>Recent context</small>}
      {current.compactedAt && <small>Compacted</small>}
      {current.inputTokens !== undefined && <small title="Last reported runtime context usage">{current.inputTokens.toLocaleString()}{current.contextWindow ? ` / ${current.contextWindow.toLocaleString()}` : ''} tokens</small>}
    </button>
    {open && <TaskDialog key={current.id} bot={bot} state={state} onClose={() => setOpen(false)} />}
  </>;
}

function TaskDialog({ bot, state, onClose }: { bot: Bot; state: AppState; onClose(): void }) {
  const current = bot.sessions!.find(s => s.id === bot.activeSessionId)!;
  const [title, setTitle] = useState(current.title);
  const [checkpoint, setCheckpoint] = useState(current.checkpoint);
  const [notes, setNotes] = useState(bot.memoryNotes ?? '');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const busy = pending || bot.status === 'working' || bot.status === 'waiting';
  const save = () => api().saveTaskContext(bot.id, title, checkpoint, notes);
  const act = async (action: () => Promise<void>) => {
    if (busy) return;
    setPending(true); setError('');
    try { await action(); onClose(); } catch (e) { setError((e as Error).message); } finally { setPending(false); }
  };
  const labels: Record<keyof TaskCheckpoint, string> = { objective: 'Objective', decisions: 'Decisions', files: 'Files and artifacts', completed: 'Completed work', remaining: 'Remaining work' };
  return <Modal className="task-dialog" ariaLabel="Task sessions" onClose={onClose}>
    <div className="role-dialog__head"><h2>Task sessions</h2><button className="icon-button icon-button--ghost" aria-label="Close task sessions" onClick={onClose}><Icon name="close" /></button></div>
    <p className="role-dialog__note">Each task has its own conversation. Continue carries your checkpoint and recent excerpts into a fresh session.</p>
    <div className="task-dialog__actions">
      <button className="pill-button" disabled={busy} onClick={() => void act(async () => { await save(); await api().startTask(bot.id, false); })}><Icon name="pencil-square" size={14} /> New task</button>
      <button className="pill-button" disabled={busy} onClick={() => void act(async () => { await save(); await api().startTask(bot.id, true); })}>Continue with checkpoint</button>
    </div>
    <div className="task-dialog__body">
      <nav className="task-list" aria-label="Saved tasks">{bot.sessions!.slice().reverse().map(session => <button key={session.id} className={session.id === current.id ? 'is-current' : ''}
        aria-current={session.id === current.id ? 'true' : undefined} disabled={busy || session.id === current.id}
        onClick={() => void act(async () => { await save(); await api().switchTask(bot.id, session.id); })}>
        <span>{session.title}</span><small>{session.parentId ? 'Continuation - ' : ''}{new Date(session.createdAt).toLocaleDateString()}</small>
      </button>)}</nav>
      <form className="task-editor" onSubmit={e => { e.preventDefault(); void act(save); }}>
        <TaskOwnership session={current} state={state} />
        <label className="role-field">Task title<input className="field" aria-label="Task title" maxLength={100} required value={title} onChange={e => setTitle(e.target.value)} /></label>
        {(Object.keys(labels) as (keyof TaskCheckpoint)[]).map(key => <label className="role-field" key={key}>{labels[key]}<textarea className="field field--area" aria-label={labels[key]} maxLength={2000} value={checkpoint[key]} onChange={e => setCheckpoint(p => ({ ...p, [key]: e.target.value }))} /></label>)}
        <label className="role-field">Agent notes - shared across tasks<textarea className="field field--area" aria-label="Agent notes" maxLength={4000} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Durable preferences and facts for this agent" /></label>
        {current.carryover && <details><summary>Carried transcript excerpts</summary><pre>{current.carryover}</pre></details>}
        <p className="role-dialog__note">Checkpoint fields are saved as written. Relay does not make a paid summarization call. Full transcripts remain available in their original tasks.</p>
        {error && <p role="alert" className="skills-tab__error">{error}</p>}
        <button className="pill-button pill-button--primary" disabled={busy || !title.trim()} type="submit">Save checkpoint</button>
      </form>
    </div>
  </Modal>;
}

/** The deliverable this task owns, from its work contract (set by handoffs, tickets and set_task_contract). Read-only. */
function TaskOwnership({ session, state }: { session: TaskSession; state: AppState }) {
  const c = session.contract;
  if (!c) return null;
  const name = (id: string) => id === 'user' ? (state.settings.userName || 'You') : state.bots.find(b => b.id === id)?.name ?? 'A removed agent';
  const ticket = c.ticketId ? state.tickets.find(t => t.id === c.ticketId) : undefined;
  return <dl className="ticket-ownership" aria-label="Task ownership">
    {c.progress && <div className="ticket-ownership__row"><dt>Status</dt><dd>{workLabels[c.progress.state]}{c.progress.reason ? `: ${c.progress.reason}` : ''}</dd></div>}
    <div className="ticket-ownership__row"><dt>Owns</dt><dd>{c.deliverable}{ticket ? ` (${ticket.key})` : ''}</dd></div>
    {c.coordinatorId && <div className="ticket-ownership__row"><dt>Coordinator</dt><dd>{name(c.coordinatorId)}</dd></div>}
    <div className="ticket-ownership__row"><dt>Scope</dt><dd>{c.scope}</dd></div>
    {c.retained && <div className="ticket-ownership__row"><dt>Kept by sender</dt><dd>{c.retained}</dd></div>}
    {c.acceptance && <div className="ticket-ownership__row"><dt>Acceptance</dt><dd>{c.acceptance}</dd></div>}
    {c.exception && <div className="ticket-ownership__row"><dt>Exception</dt><dd>{c.exception}</dd></div>}
  </dl>;
}
