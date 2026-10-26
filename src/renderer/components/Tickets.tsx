// Tickets (docs/tickets.md): the rows shared by the project page and the Tickets page, the Tickets page itself,
// and quick capture. Agents keep tickets with the Relay tools; the user edits everything here.
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { AppState, Bot, Project, Settings, Ticket, TicketInput, TicketPriority, TicketStatus, TicketType } from '../../shared/types';
import { TICKET_PRIORITIES, TICKET_TYPES } from '../../shared/types';
import { ticketsShared } from '../../shared/projectModules';
import { api, Icon, type IconName } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { Select, type SelectOption } from './controls';
import { Menu } from './Menu';
import { Modal } from './Modal';
import { ProjectSectionHeader } from './ProjectSectionHeader';
import { ago } from './ProjectPanels';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export const TICKET_STATUS_TEXT: Record<TicketStatus, string> = { inbox: 'Inbox', todo: 'To do', doing: 'In progress', blocked: 'Blocked', done: 'Done' };
/** The Inbox is left by triaging (Accept), not by picking a status. */
const STATUS_OPTIONS: SelectOption<TicketStatus>[] = (['todo', 'doing', 'blocked', 'done'] as TicketStatus[]).map(value => ({ value, label: TICKET_STATUS_TEXT[value] }));
const TYPE_TEXT: Record<TicketType, string> = { story: 'Story', bug: 'Bug', task: 'Task' };
const TYPE_ICON: Record<TicketType, IconName> = { story: 'book-open', bug: 'bug', task: 'circle-check' };
const TYPE_OPTIONS: SelectOption<TicketType>[] = TICKET_TYPES.map(value => ({ value, label: TYPE_TEXT[value], leading: <Icon name={TYPE_ICON[value]} size={14} /> }));
const PRIORITY_TEXT: Record<TicketPriority, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };
const PRIORITY_OPTIONS: SelectOption<TicketPriority>[] = TICKET_PRIORITIES.map(value => ({ value, label: PRIORITY_TEXT[value] }));
const UNASSIGNED = '';
const NO_PROJECT = '';
const ANY = '*';
const UP_NEXT_SHOWN = 10;
const WEEK = 7 * 24 * 60 * 60 * 1000;

function who(state: AppState, id: string): string {
  return id === 'user' ? (state.settings.userName || 'You') : state.bots.find(b => b.id === id)?.name ?? 'a removed agent';
}

/** Most urgent first, then oldest. */
const byPriority = (a: Ticket, b: Ticket) => TICKET_PRIORITIES.indexOf(a.priority) - TICKET_PRIORITIES.indexOf(b.priority) || a.createdAt - b.createdAt;
const byRecent = (a: Ticket, b: Ticket) => b.updatedAt - a.updatedAt;

/** What the assignee is doing about this ticket right now, if anything. */
export function ticketLive(bot: Bot | undefined, ticket: Ticket): { kind: 'queued' | 'paused' | 'working' | 'waiting'; text: string } | null {
  if (!bot || ticket.status === 'done' || ticket.status === 'inbox') return null;
  if (bot.queue?.some(q => q.todo?.todoId === ticket.id))
    return bot.queuePaused ? { kind: 'paused', text: `Queued for ${bot.name}, paused` } : { kind: 'queued', text: bot.status === 'idle' ? `Sending to ${bot.name}…` : `Queued for ${bot.name}` };
  if (ticket.status !== 'doing') return null;
  if (bot.status === 'working') return { kind: 'working', text: `${bot.name} is working` };
  if (bot.status === 'waiting') return { kind: 'waiting', text: `${bot.name} needs you` };
  return null;
}

/** Blocked tickets and tickets whose agent waits on an approval. */
function needsYou(state: AppState, t: Ticket) {
  if (t.status === 'blocked') return true;
  return t.status === 'doing' && !!t.assigneeId && state.bots.find(b => b.id === t.assigneeId)?.status === 'waiting';
}

/** The Tickets button's badge: what needs you plus what waits in the Inbox. */
export function ticketsBadge(state: AppState): number {
  return state.tickets.filter(t => t.status === 'inbox' || needsYou(state, t)).length;
}

/** "Ctrl+Shift+K" (or ⌘⇧K) from an Electron accelerator. */
export function shortcutLabel(accelerator: string): string {
  const mac = navigator.platform.toLowerCase().includes('mac');
  return accelerator.split('+').map(k => k === 'CommandOrControl' || k === 'CmdOrCtrl' ? (mac ? '⌘' : 'Ctrl') : k === 'Shift' && mac ? '⇧' : k === 'Alt' && mac ? '⌥' : k)
    .join(mac ? '' : '+');
}

/** Whether a key press is the Electron accelerator, for the in-window shortcut when the system-wide one isn't available. */
export function matchesShortcut(e: KeyboardEvent, accelerator: string): boolean {
  const parts = accelerator.split('+').map(p => p.toLowerCase());
  const key = parts.pop();
  if (!key) return false;
  const mac = navigator.platform.toLowerCase().includes('mac');
  const want = { ctrl: false, meta: false, shift: false, alt: false };
  for (const p of parts) {
    if (p === 'commandorcontrol' || p === 'cmdorctrl') want[mac ? 'meta' : 'ctrl'] = true;
    else if (p === 'control' || p === 'ctrl') want.ctrl = true;
    else if (p === 'command' || p === 'cmd' || p === 'super' || p === 'meta') want.meta = true;
    else if (p === 'shift') want.shift = true;
    else if (p === 'alt' || p === 'option') want.alt = true;
  }
  return e.key.toLowerCase() === key && e.ctrlKey === want.ctrl && e.metaKey === want.meta && e.shiftKey === want.shift && e.altKey === want.alt;
}

function useAgentOptions(state: AppState): SelectOption[] {
  return useMemo(() => [
    { value: UNASSIGNED, label: 'Unassigned', leading: <span className="todo-row__nobody" aria-hidden><Icon name="person-add" size={12} /></span> },
    ...state.bots.map(b => ({ value: b.id, label: b.name, sub: b.label || undefined, leading: <BotAvatar bot={b} messages={state.messages[b.id]} size={20} /> })),
  ], [state.bots, state.messages]);
}

function projectOptions(state: AppState): SelectOption[] {
  return [{ value: NO_PROJECT, label: 'No project' }, ...state.projects.map(p => ({ value: p.id, label: p.name }))];
}

function Group({ label, count, children, folded, onToggle }: { label: string; count: number; children: ReactNode; folded?: boolean; onToggle?(): void }) {
  if (!count) return null;
  return (
    <div className="todo-group" role="group" aria-label={label}>
      {onToggle ? (
        <button className="todo-group__head todo-group__toggle" aria-expanded={!folded} onClick={onToggle}>
          <Icon name={folded ? 'chevron-right' : 'chevron-down'} size={12} />{label} <span className="text-tertiary">{count}</span>
        </button>
      ) : <div className="todo-group__head">{label} <span className="text-tertiary">{count}</span></div>}
      {!folded && children}
    </div>
  );
}

interface RowProps {
  state: AppState;
  ticket: Ticket;
  agentOptions: SelectOption[];
  onError(message: string): void;
  onOpenAgent(botId: string): void;
  /** Tickets page: show which project the ticket is in. */
  onOpenProject?(projectId: string): void;
}

export function TicketRow({ state, ticket, agentOptions, onError, onOpenAgent, onOpenProject }: RowProps) {
  const [editing, setEditing] = useState(false);
  const bot: Bot | undefined = ticket.assigneeId ? state.bots.find(b => b.id === ticket.assigneeId) : undefined;
  const project = onOpenProject && state.projects.find(p => p.id === ticket.projectId);
  const update = (input: TicketInput) => api().updateTicket(ticket.id, input).then(() => { onError(''); return true; }, e => { onError(cleanError(e)); return false; });
  const toggleDone = () => update({ status: ticket.status === 'done' ? 'todo' : 'done' });
  const live = ticketLive(bot, ticket);
  // A private board is the user's alone: no assigning or sending.
  const home = state.projects.find(p => p.id === ticket.projectId);
  const solo = !!home && !ticketsShared(home);
  const canSend = !!bot && ticket.status !== 'done' && !live && !solo;
  const send = () => api().sendTicket(ticket.id).then(() => onError(''), e => onError(cleanError(e)));
  const meta = `${ticket.createdAt === ticket.updatedAt ? 'Added' : 'Updated'} ${ago(ticket.updatedAt)} by ${who(state, ticket.updatedBy)}`;

  if (editing) return <TicketEditor state={state} ticket={ticket} onDone={() => setEditing(false)} onError={onError} />;
  return (
    <div className={'settings-row todo-row is-' + ticket.status}>
      <button className={'todo-status is-' + ticket.status} onClick={toggleDone} aria-label={ticket.status === 'done' ? `Reopen ${ticket.key}` : `Mark ${ticket.key} done`} title={ticket.status === 'done' ? 'Reopen' : 'Mark done'}>
        {ticket.status === 'done' && <Icon name="check" size={11} strokeWidth={2.5} />}
      </button>
      <button className="todo-row__text" onClick={() => setEditing(true)} aria-label={`Edit ${ticket.key}: ${ticket.title}`}>
        <span className="todo-row__title">
          <span className={'ticket-type is-' + ticket.type} title={TYPE_TEXT[ticket.type]}><Icon name={TYPE_ICON[ticket.type]} size={13} /></span>
          <span className="ticket-key">{ticket.key}</span>
          <span className="ticket-title">{ticket.title}</span>
        </span>
        {ticket.notes && <span className="todo-row__notes">{ticket.notes}</span>}
        <span className="todo-row__meta">{meta}{ticket.labels.map(l => <span key={l} className="ticket-label">#{l}</span>)}</span>
      </button>
      {project && <span className="chip chip--project" role="link" tabIndex={-1} title={`Open ${project.name}`} onClick={() => onOpenProject!(project.id)}>{project.name}</span>}
      {ticket.priority !== 'normal' && <span className={'ticket-priority is-' + ticket.priority} title={`${PRIORITY_TEXT[ticket.priority]} priority`}>{PRIORITY_TEXT[ticket.priority]}</span>}
      {live && bot && <button className={'todo-live is-' + live.kind} onClick={() => onOpenAgent(bot.id)} title={`Open ${bot.name}'s chat`}>
        <span className="todo-live__dot" aria-hidden />{live.text}
      </button>}
      {canSend && <button className="icon-button icon-button--ghost icon-button--small todo-row__send" onClick={send}
        aria-label={`Send ${ticket.key} to ${bot!.name}`} title={ticket.status === 'todo' ? `Send to ${bot!.name}` : `Send to ${bot!.name} again`}>
        <Icon name="play" size={13} />
      </button>}
      {!solo && <span className="todo-row__assignee">
        {bot ? <button className="todo-row__avatar" onClick={() => onOpenAgent(bot.id)} aria-label={`Open ${bot.name}'s chat`} title={`Open ${bot.name}'s chat`}><BotAvatar bot={bot} messages={state.messages[bot.id]} size={20} /></button> : <span className="todo-row__nobody" aria-hidden><Icon name="person-add" size={12} /></span>}
        <Select ariaLabel={`Assignee for ${ticket.key}`} value={ticket.assigneeId ?? UNASSIGNED} options={agentOptions} menuClassName="assignee-menu"
          onChange={id => { update({ assigneeId: id || null }); }} />
      </span>}
      <Select ariaLabel={`Status of ${ticket.key}`} value={ticket.status} options={STATUS_OPTIONS} onChange={status => { update({ status }); }} />
    </div>
  );
}

/** Title, notes, type, priority, labels and project; moving to another project gives the ticket a new key. */
function TicketEditor({ state, ticket, onDone, onError }: { state: AppState; ticket: Ticket; onDone(): void; onError(m: string): void }) {
  const [title, setTitle] = useState(ticket.title);
  const [notes, setNotes] = useState(ticket.notes);
  const [type, setType] = useState(ticket.type);
  const [priority, setPriority] = useState(ticket.priority);
  const [labels, setLabels] = useState(ticket.labels.join(', '));
  const [projectId, setProjectId] = useState(ticket.projectId ?? NO_PROJECT);
  const save = (e: FormEvent) => {
    e.preventDefault();
    api().updateTicket(ticket.id, { title, notes, type, priority, labels: labels.split(',').map(l => l.trim()).filter(Boolean),
      ...(projectId !== (ticket.projectId ?? NO_PROJECT) ? { projectId: projectId || null } : {}) })
      .then(() => { onError(''); onDone(); }, err => onError(cleanError(err)));
  };
  return (
    <form className="settings-row todo-row is-editing" onSubmit={save} onKeyDown={e => { if (e.key === 'Escape' && !document.querySelector('.menu')) { e.preventDefault(); onDone(); } }}>
      <span className={'todo-status is-' + ticket.status} aria-hidden />
      <span className="todo-row__edit">
        <span className="ticket-edit__head"><span className="ticket-key">{ticket.key}</span>{ticket.aliases.length > 0 && <span className="text-tertiary">was {ticket.aliases.join(', ')}</span>}</span>
        <input className="field" autoFocus value={title} maxLength={200} aria-label="Ticket title" onChange={e => setTitle(e.target.value)} />
        <textarea className="field field--area" value={notes} maxLength={4000} rows={3} placeholder="Notes: where things stand, blockers, links" aria-label="Ticket notes" onChange={e => setNotes(e.target.value)} />
        <span className="ticket-edit__fields">
          <Select<TicketType> ariaLabel="Type" value={type} options={TYPE_OPTIONS} onChange={setType} />
          <Select<TicketPriority> ariaLabel="Priority" value={priority} options={PRIORITY_OPTIONS} onChange={setPriority} />
          <Select ariaLabel="Project" value={projectId} options={projectOptions(state)} onChange={setProjectId} menuClassName="assignee-menu" />
          <input className="field ticket-edit__labels" value={labels} placeholder="Labels, comma separated" aria-label="Labels" onChange={e => setLabels(e.target.value)} />
        </span>
        {projectId !== (ticket.projectId ?? NO_PROJECT) && <span className="text-tertiary ticket-edit__hint">Moving it gives it a new key; {ticket.key} keeps working.</span>}
        <span className="todo-row__edit-actions">
          <button type="button" className="pill-button pill-button--small pill-button--danger" onClick={() => api().removeTicket(ticket.id).catch(e => onError(cleanError(e)))}>Delete</button>
          <span className="todo-row__spacer" />
          <button type="button" className="pill-button pill-button--small" onClick={onDone}>Cancel</button>
          <button type="submit" className="pill-button pill-button--small pill-button--primary" disabled={!title.trim()}>Save</button>
        </span>
      </span>
    </form>
  );
}

/** An Inbox ticket: accept it into a project's backlog, merge it into another ticket, or dismiss it. */
function InboxRow({ state, ticket, onError, onOpenAgent }: { state: AppState; ticket: Ticket; onError(m: string): void; onOpenAgent(botId: string): void }) {
  const [accepting, setAccepting] = useState(false);
  const [projectId, setProjectId] = useState(ticket.projectId ?? NO_PROJECT);
  const [type, setType] = useState(ticket.type);
  const [priority, setPriority] = useState(ticket.priority);
  const [merging, setMerging] = useState<HTMLElement | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const from = ticket.links.find(l => l.kind === 'session');
  const fromBot = from && state.bots.find(b => b.id === from.botId);
  const meta = `${ticket.createdBy === 'user' ? 'Captured' : `Filed by ${who(state, ticket.createdBy)}`} ${ago(ticket.createdAt)}`;
  const accept = (e: FormEvent) => {
    e.preventDefault();
    api().updateTicket(ticket.id, { status: 'todo', type, priority, ...(projectId !== (ticket.projectId ?? NO_PROJECT) ? { projectId: projectId || null } : {}) })
      .then(() => onError(''), err => onError(cleanError(err)));
  };
  const targets = state.tickets.filter(t => t.id !== ticket.id && t.status !== 'done')
    .sort((a, b) => Number(b.projectId === ticket.projectId) - Number(a.projectId === ticket.projectId) || byRecent(a, b)).slice(0, 50);
  return (
    <div className={'settings-row todo-row is-inbox' + (accepting ? ' is-editing' : '')}>
      <span className={'ticket-type is-' + ticket.type} aria-hidden><Icon name={TYPE_ICON[ticket.type]} size={13} /></span>
      <span className="todo-row__text">
        <span className="todo-row__title"><span className="ticket-key">{ticket.key}</span><span className="ticket-title">{ticket.title}</span></span>
        {ticket.notes && <span className="todo-row__notes">{ticket.notes}</span>}
        <span className="todo-row__meta">{meta}{fromBot && <> from <button className="ticket-link" onClick={() => onOpenAgent(fromBot.id)}>{fromBot.name}'s chat</button></>}</span>
        {accepting && (
          <form className="ticket-accept" onSubmit={accept}>
            <Select ariaLabel="Project" value={projectId} options={projectOptions(state)} onChange={setProjectId} menuClassName="assignee-menu" />
            <Select<TicketType> ariaLabel="Type" value={type} options={TYPE_OPTIONS} onChange={setType} />
            <Select<TicketPriority> ariaLabel="Priority" value={priority} options={PRIORITY_OPTIONS} onChange={setPriority} />
            <span className="todo-row__spacer" />
            <button type="button" className="pill-button pill-button--small" onClick={() => setAccepting(false)}>Cancel</button>
            <button type="submit" className="pill-button pill-button--small pill-button--primary">Accept</button>
          </form>
        )}
      </span>
      {!accepting && <span className="ticket-inbox__actions">
        <button className="pill-button pill-button--small" onClick={() => setAccepting(true)}><Icon name="check" size={13} />Accept</button>
        <button className="pill-button pill-button--small" disabled={!targets.length} title={targets.length ? undefined : 'No other open tickets'} onClick={e => setMerging(e.currentTarget)}>Merge…</button>
        {dismissing
          ? <button className="pill-button pill-button--small pill-button--danger" autoFocus onBlur={() => setDismissing(false)}
              onClick={() => api().removeTicket(ticket.id).catch(e => onError(cleanError(e)))}>Delete it</button>
          : <button className="icon-button icon-button--ghost icon-button--small" aria-label={`Dismiss ${ticket.key}`} title="Dismiss" onClick={() => setDismissing(true)}><Icon name="close" size={14} /></button>}
      </span>}
      {merging && <Menu anchor={merging} placement="below-end" className="assignee-menu" onClose={() => setMerging(null)}
        items={targets.map(t => ({ label: `${t.key} ${t.title}`, sub: state.projects.find(p => p.id === t.projectId)?.name ?? 'No project',
          onSelect: () => { api().mergeTicket(ticket.id, t.id).then(() => onError(''), e => onError(cleanError(e))); } }))} />}
    </div>
  );
}

/** The project's prefix; editable until the project's first ticket. */
function PrefixChip({ state, project, onError }: { state: AppState; project: Project; onError(m: string): void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(project.ticketPrefix ?? '');
  const used = state.tickets.some(t => t.projectId === project.id || (project.ticketPrefix && t.aliases.some(a => a.startsWith(project.ticketPrefix + '-'))));
  if (editing) return (
    <form className="ticket-prefix" onSubmit={e => { e.preventDefault(); api().setTicketPrefix(project.id, value).then(() => { onError(''); setEditing(false); }, err => onError(cleanError(err))); }}>
      <input className="field ticket-prefix__field" autoFocus value={value} maxLength={5} aria-label="Ticket prefix" onChange={e => setValue(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
        onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setEditing(false); } }} />
      <button type="submit" className="pill-button pill-button--small">Save</button>
    </form>
  );
  if (used) return project.ticketPrefix ? <span className="chip" title="Ticket key prefix">{project.ticketPrefix}</span> : null;
  return <button className="chip ticket-prefix__chip" title="Ticket key prefix; you can change it until the first ticket" onClick={() => { setValue(project.ticketPrefix ?? ''); setEditing(true); }}>
    {project.ticketPrefix ?? 'Set prefix'}<Icon name="pencil" size={10} />
  </button>;
}

/** The project page's Tickets section. */
export function ProjectTickets({ state, project, onOpenAgent, menu }: { state: AppState; project: Project; onOpenAgent(botId: string): void; menu?: ReactNode }) {
  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState(UNASSIGNED);
  const [error, setError] = useState('');
  const [showDone, setShowDone] = useState(false);
  const primary = state.bots.find(b => b.id === state.settings.primaryAgentId);
  const agentOptions = useAgentOptions(state);
  const tickets = state.tickets.filter(t => t.projectId === project.id);
  const of = (status: TicketStatus, sort = byRecent) => tickets.filter(t => t.status === status).sort(sort);
  const done = of('done');
  const solo = !ticketsShared(project);
  useEffect(() => { setError(''); setTitle(''); }, [project.id]);

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    api().addTicket({ title, projectId: project.id, assigneeId: solo ? null : assignee || null }).then(() => { setTitle(''); setError(''); }, err => setError(cleanError(err)));
  };
  const row = (t: Ticket) => <TicketRow key={t.id} state={state} ticket={t} agentOptions={agentOptions} onError={setError} onOpenAgent={onOpenAgent} />;

  return (
    <div className="settings-section">
      <ProjectSectionHeader title="Tickets" menu={menu} meta={<><PrefixChip state={state} project={project} onError={setError} /><span className="text-tertiary project-todos__count">{tickets.length - done.length} open</span>{solo && <span className="project-module__private"><Icon name="lock" size={12} />Private</span>}</>} />
      <p className="settings-section__note">
        {solo ? 'Only you see this board. Agents can’t list, change or be sent these tickets; share it with agents from the module menu.' : primary ? `${primary.name} keeps these as your primary agent. Assigning a ticket sends it to that agent, who keeps it updated as they work.` : 'Assigning a ticket sends it to that agent, who keeps it updated as they work. Choose a primary agent to have one agent manage them.'}
      </p>
      <div className="settings-card project-todos">
        <form className="settings-row todo-add" onSubmit={add}>
          <span className="todo-status is-todo" aria-hidden />
          <input className="field todo-add__title" value={title} maxLength={200} placeholder="Add a ticket…" aria-label="New ticket title" onChange={e => { setTitle(e.target.value); setError(''); }} />
          {!solo && <Select ariaLabel="Assign new ticket to" value={assignee} options={agentOptions} onChange={setAssignee} menuClassName="assignee-menu" />}
          <button className="pill-button pill-button--small" type="submit" disabled={!title.trim()}><Icon name="plus" size={14} />Add</button>
        </form>
        {error && <div className="settings-row"><span className="confirm-dialog__error" role="alert">{error}</span></div>}
        <Group label="Inbox" count={of('inbox').length}>{of('inbox').map(t => <InboxRow key={t.id} state={state} ticket={t} onError={setError} onOpenAgent={onOpenAgent} />)}</Group>
        <Group label="In progress" count={of('doing').length}>{of('doing').map(row)}</Group>
        <Group label="Blocked" count={of('blocked').length}>{of('blocked').map(row)}</Group>
        <Group label="To do" count={of('todo').length}>{of('todo', byPriority).map(row)}</Group>
        {tickets.length === 0 && <div className="settings-row text-tertiary">{solo ? 'No tickets yet. Add one above.' : `No tickets yet. Add one above, or ask ${primary?.name ?? 'an agent'} to plan the work.`}</div>}
        <Group label="Done" count={done.length} folded={!showDone} onToggle={() => setShowDone(v => !v)}>{done.map(row)}</Group>
      </div>
    </div>
  );
}

/** The Tickets page, opened from the sidebar header: Now, Needs you, Inbox, Up next and the last week's done, across projects. */
export function TicketsPage({ state, onOpenAgent, onOpenProject, onCapture }: { state: AppState; onOpenAgent(botId: string): void; onOpenProject(id: string): void; onCapture(): void }) {
  const [error, setError] = useState('');
  const [project, setProject] = useState(ANY);
  const [assignee, setAssignee] = useState(ANY);
  const [type, setType] = useState(ANY);
  const [label, setLabel] = useState(ANY);
  const [showDone, setShowDone] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const agentOptions = useAgentOptions(state);
  const now = Date.now();

  const labels = [...new Set(state.tickets.flatMap(t => t.labels))].sort();
  const shown = state.tickets.filter(t => (project === ANY || (t.projectId ?? NO_PROJECT) === project) && (assignee === ANY || (t.assigneeId ?? UNASSIGNED) === assignee)
    && (type === ANY || t.type === type) && (label === ANY || t.labels.includes(label)));
  const needs = shown.filter(t => needsYou(state, t)).sort(byPriority);
  const current = shown.filter(t => t.status === 'doing' && !needsYou(state, t)).sort(byRecent);
  const inbox = shown.filter(t => t.status === 'inbox').sort((a, b) => b.createdAt - a.createdAt);
  const next = shown.filter(t => t.status === 'todo').sort(byPriority);
  const done = shown.filter(t => t.status === 'done' && now - t.updatedAt < WEEK).sort(byRecent);
  // Up next is grouped by project, in sidebar order, with tickets without a project last.
  const nextGroups = [...state.projects.map(p => ({ id: p.id, name: p.name })), { id: NO_PROJECT, name: 'No project' }]
    .map(g => ({ ...g, items: next.filter(t => (t.projectId ?? NO_PROJECT) === g.id) })).filter(g => g.items.length);
  const filtered = project !== ANY || assignee !== ANY || type !== ANY || label !== ANY;

  const row = (t: Ticket) => <TicketRow key={t.id} state={state} ticket={t} agentOptions={agentOptions} onError={setError} onOpenAgent={onOpenAgent} onOpenProject={onOpenProject} />;
  const any = (text: string) => ({ value: ANY, label: text });

  return (
    <section className="project-page tickets-page" aria-label="Tickets">
      <div className="project-page__content">
        <header className="project-page__header">
          <span className="tickets-page__icon" aria-hidden><Icon name="board" size={24} /></span>
          <div className="project-page__title">
            <h1 className="project-page__name">Tickets</h1>
            <span className="text-secondary">What's moving, what needs you, and what's next, across every project.</span>
          </div>
          <div className="project-page__actions">
            <button className="pill-button pill-button--small" onClick={onCapture} title={`New ticket (${shortcutLabel(state.settings.captureShortcut || 'CommandOrControl+Shift+K')})`}>
              <Icon name="plus" size={14} />New ticket
            </button>
          </div>
        </header>
        <div className="tickets-page__filters" role="group" aria-label="Filters">
          <Select ariaLabel="Project" value={project} options={[any('All projects'), ...projectOptions(state)]} onChange={setProject} menuClassName="assignee-menu" />
          <Select ariaLabel="Assignee" value={assignee} options={[any('Anyone'), ...agentOptions]} onChange={setAssignee} menuClassName="assignee-menu" />
          <Select ariaLabel="Type" value={type} options={[any('Any type'), ...TYPE_OPTIONS]} onChange={setType} />
          {labels.length > 0 && <Select ariaLabel="Label" value={label} options={[any('Any label'), ...labels.map(l => ({ value: l, label: `#${l}` }))]} onChange={setLabel} menuClassName="assignee-menu" />}
          {filtered && <button className="pill-button pill-button--small" onClick={() => { setProject(ANY); setAssignee(ANY); setType(ANY); setLabel(ANY); }}>Clear</button>}
        </div>
        {error && <div className="confirm-dialog__error" role="alert">{error}</div>}

        {state.tickets.length === 0 ? (
          <div className="settings-card"><div className="settings-row text-tertiary tickets-page__empty">
            Nothing tracked yet. Press {shortcutLabel(state.settings.captureShortcut || 'CommandOrControl+Shift+K')} anywhere, or type /ticket in a chat, to catch a thought without leaving what you're doing. It waits in the Inbox until you sort it.
          </div></div>
        ) : <>
          <TicketSection title="Now" note="Tickets in progress." empty={filtered ? 'Nothing matches.' : 'Nothing in progress.'} count={current.length}>{current.map(row)}</TicketSection>
          <TicketSection title="Needs you" note="Blocked, or waiting for your approval." count={needs.length}>{needs.map(row)}</TicketSection>
          <TicketSection title="Inbox" note="Sort these when you have a minute: accept into a project, merge, or dismiss." count={inbox.length}>
            {inbox.map(t => <InboxRow key={t.id} state={state} ticket={t} onError={setError} onOpenAgent={onOpenAgent} />)}
          </TicketSection>
          <TicketSection title="Up next" count={next.length}>
            {nextGroups.map(g => {
              const open = expanded.has(g.id);
              const items = open ? g.items : g.items.slice(0, UP_NEXT_SHOWN);
              return (
                <Group key={g.id} label={g.name} count={g.items.length}>
                  {/* Grouped by project already, so the rows leave out the project chip. */}
                  {items.map(t => <TicketRow key={t.id} state={state} ticket={t} agentOptions={agentOptions} onError={setError} onOpenAgent={onOpenAgent} />)}
                  {g.items.length > UP_NEXT_SHOWN && (
                    <button className="settings-row tickets-page__more" onClick={() => setExpanded(s => { const n = new Set(s); if (open) n.delete(g.id); else n.add(g.id); return n; })}>
                      {open ? 'Show fewer' : `Show ${g.items.length - UP_NEXT_SHOWN} more`}
                    </button>
                  )}
                </Group>
              );
            })}
          </TicketSection>
          {done.length > 0 && (
            <div className="settings-card project-todos">
              <Group label="Done this week" count={done.length} folded={!showDone} onToggle={() => setShowDone(v => !v)}>{done.map(row)}</Group>
            </div>
          )}
        </>}
      </div>
    </section>
  );
}

function TicketSection({ title, note, count, empty, children }: { title: string; note?: string; count: number; empty?: string; children: ReactNode }) {
  if (!count && !empty) return null;
  return (
    <div className="settings-section">
      <div className="project-page__section-head">
        <h2 className="settings-section__title">{title}</h2>
        {count > 0 && <span className="text-tertiary project-todos__count">{count}</span>}
      </div>
      {note && count > 0 && <p className="settings-section__note">{note}</p>}
      <div className="settings-card project-todos">{count ? children : <div className="settings-row text-tertiary">{empty}</div>}</div>
    </div>
  );
}

/** One line, straight to the Inbox. Defaults to the project on screen; the user can pick another or none. */
export function QuickCapture({ state, projectId, session, onClose }: { state: AppState; projectId?: string; session?: { botId: string; sessionId: string }; onClose(): void }) {
  const [title, setTitle] = useState('');
  const [project, setProject] = useState(projectId);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || saving) return;
    setSaving(true);
    api().captureTicket(title, project, session).then(onClose, err => { setError(cleanError(err)); setSaving(false); input.current?.focus(); });
  };
  return (
    <Modal className="quick-capture" onClose={onClose} ariaLabel="Capture a ticket">
      <form onSubmit={submit}>
        <div className="quick-capture__row">
          <Icon name="plus" size={16} />
          <input ref={input} className="quick-capture__field" autoFocus value={title} maxLength={200} placeholder="What's on your mind?" aria-label="Ticket title"
            onChange={e => { setTitle(e.target.value); setError(''); }} />
        </div>
        <div className="quick-capture__foot">
          <Select ariaLabel="Project" value={project ?? NO_PROJECT} options={projectOptions(state)} menuClassName="assignee-menu"
            onChange={id => { setProject(id || undefined); input.current?.focus(); }} />
          <span className="text-tertiary">Goes to the Inbox. Enter to save, Esc to cancel.</span>
        </div>
        {error && <div className="confirm-dialog__error" role="alert">{error}</div>}
      </form>
    </Modal>
  );
}

/** The quick-capture shortcut: press a new one to record it, or turn the system-wide one off. */
export function CaptureShortcutSetting({ settings }: { settings: Settings }) {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState('');
  const current = settings.captureShortcut ?? 'CommandOrControl+Shift+K';
  const save = (captureShortcut: string) => api().updateSettings({ captureShortcut }).then(() => setError(''), e => setError(cleanError(e)));
  const record = (e: React.KeyboardEvent) => {
    e.preventDefault();
    if (e.key === 'Escape') { setRecording(false); return; }
    if (['Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) return;
    const mac = navigator.platform.toLowerCase().includes('mac');
    const primary = mac ? e.metaKey : e.ctrlKey;
    if (!primary && !e.altKey) { setError('Include Ctrl (⌘ on a Mac) or Alt, so it doesn\'t get in the way of typing.'); return; }
    const key = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : /^F\d{1,2}$/.test(e.key) ? e.key : '';
    if (!key) { setError('Use a letter, number or function key.'); return; }
    setRecording(false);
    void save([primary && 'CommandOrControl', e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+'));
  };
  return (
    <div className="settings-row">
      <span className="settings-row__stack">
        <span>Quick capture shortcut</span>
        <span className="text-secondary">Works from any app: Relay comes forward with a box to note a thought, which waits in the Inbox on the Tickets page.</span>
        {error && <span className="text-danger">{error}</span>}
      </span>
      <span className="settings-row__controls">
        {current && !recording && <button className="text-button" onClick={() => save('')}>Turn off</button>}
        <button className={'pill-button pill-button--small' + (recording ? ' is-recording' : '')} onClick={() => { setError(''); setRecording(true); }}
          onKeyDown={recording ? record : undefined} onBlur={() => setRecording(false)} aria-label="Change the quick capture shortcut">
          {recording ? 'Press keys…' : current ? shortcutLabel(current) : 'Off'}
        </button>
      </span>
    </div>
  );
}
