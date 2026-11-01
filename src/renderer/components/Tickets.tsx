// Tickets (docs/tickets.md): the rows shared by the project page and the Tickets page, the Tickets page itself,
// and quick capture. Agents keep tickets with the Relay tools; the user edits everything here.
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AppState, Attachment, Bot, Project, Settings, Ticket, TicketInput, TicketPriority, TicketStatus, TicketType } from '../../shared/types';
import { TICKET_PRIORITIES, TICKET_TYPES } from '../../shared/types';
import { ATTACHMENT_ACCEPT, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_TOTAL, MAX_ATTACHMENTS } from '../../shared/attachments';
import { ticketsShared } from '../../shared/projectModules';
import { projectIcon } from '../lib/icons';
import { api, Icon, inkColor, type IconName } from '../lib/ui';
import { Attachments } from './Attachments';
import { BotAvatar } from './BotAvatar';
import { Select, type SelectOption } from './controls';
import { UserAvatar } from './UserAvatar';
import { Menu } from './Menu';
import { Modal } from './Modal';
import { ProjectSectionHeader } from './ProjectSectionHeader';
import { ago } from './ProjectPanels';
import { WorkBoard } from './WorkBoard';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export const TICKET_STATUS_TEXT: Record<TicketStatus, string> = {
  inbox: 'Inbox', backlog: 'Backlog', todo: 'Todo', doing: 'In Progress', review: 'In Review', blocked: 'Blocked', done: 'Done', canceled: 'Canceled',
};
/** Statuses a person can set. The Inbox is left by triaging (Accept), not by picking it here. */
const SETTABLE_STATUSES: TicketStatus[] = ['backlog', 'todo', 'doing', 'review', 'blocked', 'done', 'canceled'];
function statusGlyph(status: TicketStatus) {
  if (status === 'done') return <Icon name="check" size={11} strokeWidth={2.5} />;
  if (status === 'canceled') return <Icon name="close" size={9} strokeWidth={2.5} />;
  return null;
}
function StatusMark({ status }: { status: TicketStatus }) {
  return <span className={'todo-status is-' + status}>{statusGlyph(status)}</span>;
}
const STATUS_OPTIONS: SelectOption<TicketStatus>[] = SETTABLE_STATUSES.map(value => ({ value, label: TICKET_STATUS_TEXT[value], leading: <StatusMark status={value} /> }));
const TYPE_TEXT: Record<TicketType, string> = { story: 'Story', bug: 'Bug', task: 'Task', spike: 'Spike' };
const TYPE_ICON: Record<TicketType, IconName> = { story: 'book-open', bug: 'bug', task: 'circle-check', spike: 'lightbulb' };
const TYPE_OPTIONS: SelectOption<TicketType>[] = TICKET_TYPES.map(value => ({ value, label: TYPE_TEXT[value], leading: <span className={'ticket-type is-' + value}><Icon name={TYPE_ICON[value]} size={14} /></span> }));
const PRIORITY_TEXT: Record<TicketPriority, string> = { urgent: 'Urgent', high: 'High', normal: 'Medium', low: 'Low' };
/** One to three bars, shortest first, like a signal. Urgent and high fill all three. */
function PriorityMark({ priority }: { priority: TicketPriority }) {
  const on = priority === 'low' ? 1 : priority === 'normal' ? 2 : 3;
  return <span className={'ticket-priority-icon is-' + priority} aria-hidden>{[0, 1, 2].map(i => <span key={i} className={i < on ? 'is-on' : ''} />)}</span>;
}
const PRIORITY_OPTIONS: SelectOption<TicketPriority>[] = TICKET_PRIORITIES.map(value => ({ value, label: PRIORITY_TEXT[value], leading: <PriorityMark priority={value} /> }));
const UNASSIGNED = '';
const NO_PROJECT = '';
const ANY = '*';
const UP_NEXT_SHOWN = 10;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_LABELS = 10;

function shortDate(ts: number): string {
  const date = new Date(ts);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}

function commitLabels(labels: string[], draft: string): string[] {
  const extra = draft.split(',').map(label => label.trim().toLowerCase()).filter(Boolean);
  return [...new Set([...labels, ...extra])].slice(0, MAX_LABELS);
}

function who(state: AppState, id: string): string {
  return id === 'user' ? (state.settings.userName || 'You') : state.bots.find(b => b.id === id)?.name ?? 'a removed agent';
}

/** Most urgent first, then oldest. */
const byPriority = (a: Ticket, b: Ticket) => TICKET_PRIORITIES.indexOf(a.priority) - TICKET_PRIORITIES.indexOf(b.priority) || a.createdAt - b.createdAt;
const byRecent = (a: Ticket, b: Ticket) => b.updatedAt - a.updatedAt;

/** What the assignee is doing about this ticket right now, if anything. */
export function ticketLive(bot: Bot | undefined, ticket: Ticket): { kind: 'queued' | 'paused' | 'working' | 'waiting'; text: string } | null {
  if (!bot || ticket.status === 'done' || ticket.status === 'canceled' || ticket.status === 'inbox') return null;
  if (bot.queue?.some(q => q.todo?.todoId === ticket.id))
    return bot.queuePaused ? { kind: 'paused', text: `Queued for ${bot.name}, paused` } : { kind: 'queued', text: bot.status === 'idle' ? `Sending to ${bot.name}…` : `Queued for ${bot.name}` };
  if (ticket.status !== 'doing' && ticket.status !== 'review') return null;
  if (bot.status === 'working') return { kind: 'working', text: `${bot.name} is working` };
  if (bot.status === 'waiting') return { kind: 'waiting', text: `${bot.name} needs you` };
  return null;
}

/** Blocked tickets and tickets whose agent waits on an approval. */
function needsYou(state: AppState, t: Ticket) {
  if (t.status === 'blocked') return true;
  return (t.status === 'doing' || t.status === 'review') && !!t.assigneeId && state.bots.find(b => b.id === t.assigneeId)?.status === 'waiting';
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
    { value: 'user', label: state.settings.userName || 'You', leading: <UserAvatar settings={state.settings} size={20} /> },
    ...state.bots.map(b => ({ value: b.id, label: b.name, sub: b.label || undefined, leading: <BotAvatar bot={b} messages={state.messages[b.id]} size={20} /> })),
  ], [state.bots, state.messages, state.settings]);
}

function ProjectMark({ project }: { project: Pick<Project, 'icon' | 'color'> }) {
  return <span className="ticket-project-icon" style={{ color: inkColor(project.color) }} aria-hidden><Icon name={projectIcon(project.icon)} size={14} /></span>;
}

function projectOptions(state: AppState): SelectOption[] {
  return [{ value: NO_PROJECT, label: 'No project' }, ...state.projects.map(p => ({ value: p.id, label: p.name, leading: <ProjectMark project={p} /> }))];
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

function LabelField({ labels, draft, onDraft, onChange }: { labels: string[]; draft: string; onDraft(value: string): void; onChange(labels: string[]): void }) {
  const add = (raw: string) => { onChange(commitLabels(labels, raw)); onDraft(''); };
  return (
    <span className="ticket-labels">
      {labels.map(label => (
        <button type="button" key={label} className="chip ticket-labels__chip" aria-label={`Remove ${label}`} onClick={() => onChange(labels.filter(item => item !== label))}>#{label}</button>
      ))}
      <input className="field ticket-labels__input" value={draft} placeholder={labels.length ? 'Add a label' : 'Labels'} aria-label="Labels"
        onChange={e => onDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(draft); }
          else if (e.key === 'Backspace' && !draft && labels.length) onChange(labels.slice(0, -1));
        }} />
    </span>
  );
}

function TicketFiles({ files, onChange, onError }: { files: Attachment[]; onChange(files: Attachment[]): void; onError(message: string): void }) {
  const picker = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const add = async (incoming: File[]) => {
    if (!incoming.length || adding) return;
    setAdding(true);
    try {
      if (incoming.length + files.length > MAX_ATTACHMENTS) throw new Error(`Attach up to ${MAX_ATTACHMENTS} files.`);
      if (incoming.some(file => !file.size || file.size > MAX_ATTACHMENT_BYTES)) throw new Error('Files must be between 1 byte and 20 MB.');
      if (incoming.reduce((sum, file) => sum + file.size, files.reduce((sum, file) => sum + file.size, 0)) > MAX_ATTACHMENT_TOTAL) throw new Error('Attach at most 50 MB.');
      const uploads = await Promise.all(incoming.map(async file => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })));
      onChange([...files, ...await api().importAttachments(uploads)]);
    } catch (e) { onError(cleanError(e)); }
    finally { setAdding(false); }
  };
  return (
    <div className="ticket-files">
      <input ref={picker} type="file" multiple accept={ATTACHMENT_ACCEPT} hidden aria-label="Choose attachments" onChange={e => { void add(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
      <button type="button" className="pill-button pill-button--small" disabled={adding || files.length >= MAX_ATTACHMENTS} onClick={() => picker.current?.click()}>
        <Icon name="paperclip" size={14} />Attach
      </button>
      {files.length > 0 && <div className="ticket-files__list"><Attachments files={files} onRemove={id => onChange(files.filter(file => file.id !== id))} /></div>}
    </div>
  );
}

interface RowProps {
  state: AppState;
  ticket: Ticket;
  agentOptions: SelectOption[];
  onError(message: string): void;
}

/** Ticket number, status icon, the description (or the title when it has none), then the assignee's avatar and the date. */
export function TicketRow({ state, ticket, agentOptions, onError }: RowProps) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [statusMenu, setStatusMenu] = useState<HTMLElement | null>(null);
  const [assigneeMenu, setAssigneeMenu] = useState<HTMLElement | null>(null);
  const bot: Bot | undefined = ticket.assigneeId && ticket.assigneeId !== 'user' ? state.bots.find(b => b.id === ticket.assigneeId) : undefined;
  const assignedUser = ticket.assigneeId === 'user';
  const assigneeName = bot?.name ?? (assignedUser ? (state.settings.userName || 'You') : undefined);
  const update = (input: TicketInput) => api().updateTicket(ticket.id, input).then(() => { onError(''); return true; }, e => { onError(cleanError(e)); return false; });
  const live = ticketLive(bot, ticket);
  // A private board is the user's alone: no assigning.
  const home = state.projects.find(p => p.id === ticket.projectId);
  const solo = !!home && !ticketsShared(home);
  const meta = `${ticket.createdAt === ticket.updatedAt ? 'Added' : 'Updated'} ${ago(ticket.updatedAt)} by ${who(state, ticket.updatedBy)}`;
  const statusOptions = STATUS_OPTIONS.some(option => option.value === ticket.status) ? STATUS_OPTIONS
    : [{ value: ticket.status, label: TICKET_STATUS_TEXT[ticket.status], leading: <StatusMark status={ticket.status} /> }, ...STATUS_OPTIONS];

  const close = () => { setOpen(false); setEditing(false); };
  return (
    <div className={'settings-row todo-row is-' + ticket.status}>
      <span className="ticket-key">{ticket.key}</span>
      <button type="button" className={'todo-status is-' + ticket.status} aria-label={`Status of ${ticket.key}: ${TICKET_STATUS_TEXT[ticket.status]}`} title={TICKET_STATUS_TEXT[ticket.status]}
        onClick={e => setStatusMenu(e.currentTarget)}>
        {statusGlyph(ticket.status)}
      </button>
      <button type="button" className="todo-row__text" onClick={() => setOpen(true)} aria-label={`Open ${ticket.key}: ${ticket.title}`}>
        <span className="todo-row__title"><span className="ticket-title">{ticket.notes?.trim() || ticket.title}</span></span>
      </button>
      <span className="todo-row__end">
        {!solo && (
          <button type="button" className="todo-row__avatar" aria-label={assigneeName ?? `Assign ${ticket.key}`} title={bot ? (live?.text ?? bot.name) : (assigneeName ?? 'Assign')}
            onClick={e => { setAssigneeMenu(e.currentTarget); }}>
            {bot ? <BotAvatar bot={bot} messages={state.messages[bot.id]} size={20} /> : assignedUser ? <UserAvatar settings={state.settings} size={20} /> : <span className="todo-row__nobody" aria-hidden><Icon name="person-add" size={12} /></span>}
          </button>
        )}
        <time className="todo-row__date" dateTime={new Date(ticket.createdAt).toISOString()} title={meta}>{shortDate(ticket.createdAt)}</time>
      </span>
      {statusMenu && <Menu anchor={statusMenu} placement="below-start" className="assignee-menu" onClose={() => { setStatusMenu(null); statusMenu.focus(); }}
        items={statusOptions.map(option => ({ label: option.label, leading: option.leading, trailing: option.value === ticket.status ? '✓' : undefined,
          onSelect: () => { if (option.value !== ticket.status) update({ status: option.value }); } }))} />}
      {assigneeMenu && <Menu anchor={assigneeMenu} placement="below-end" className="assignee-menu" onClose={() => { setAssigneeMenu(null); assigneeMenu.focus(); }}
        items={agentOptions.map(option => ({ label: option.label, leading: option.leading, sub: option.sub, trailing: (ticket.assigneeId ?? UNASSIGNED) === option.value ? '✓' : undefined,
          onSelect: () => { if ((ticket.assigneeId ?? UNASSIGNED) !== option.value) update({ assigneeId: option.value || null }); } }))} />}
      {open && createPortal(
        <Modal className="ticket-dialog" ariaLabel={`${ticket.key}: ${ticket.title}`} onClose={close}>
          {editing
            ? <TicketEditor state={state} ticket={ticket} agentOptions={agentOptions} onDone={() => setEditing(false)} onError={onError} />
            : <TicketView state={state} ticket={ticket} onEdit={() => setEditing(true)} />}
        </Modal>,
        document.body,
      )}
    </div>
  );
}

/** A ticket, read-only, with a way into the editor. */
function TicketView({ state, ticket, onEdit }: { state: AppState; ticket: Ticket; onEdit(): void }) {
  const project = state.projects.find(p => p.id === ticket.projectId);
  const bot = ticket.assigneeId && ticket.assigneeId !== 'user' ? state.bots.find(b => b.id === ticket.assigneeId) : undefined;
  const assignedUser = ticket.assigneeId === 'user';
  const solo = !!project && !ticketsShared(project);
  const assigneeName = bot?.name ?? (assignedUser ? (state.settings.userName || 'You') : 'Unassigned');
  return (
    <div className="ticket-dialog__view">
      <div className="ticket-dialog__head">
        <div className="ticket-dialog__title-row">
          <h2 className="ticket-dialog__title">{ticket.title}</h2>
          <button type="button" className="pill-button pill-button--small pill-button--primary" aria-label={`Edit ${ticket.key}`} onClick={onEdit}>
            <Icon name="pencil" size={13} />Edit
          </button>
        </div>
        <div className="ticket-dialog__props">
          <span className="ticket-dialog__prop"><StatusMark status={ticket.status} />{TICKET_STATUS_TEXT[ticket.status]}</span>
          <span className="ticket-dialog__prop"><PriorityMark priority={ticket.priority} />{PRIORITY_TEXT[ticket.priority]}</span>
          {!solo && (
            <span className="ticket-dialog__prop">
              {bot ? <BotAvatar bot={bot} messages={state.messages[bot.id]} size={16} /> : assignedUser ? <UserAvatar settings={state.settings} size={16} /> : <span className="todo-row__nobody" aria-hidden><Icon name="person-add" size={12} /></span>}
              {assigneeName}
            </span>
          )}
        </div>
      </div>
      <div className="ticket-dialog__body">
        {ticket.notes.trim() && <p className="ticket-dialog__notes">{ticket.notes}</p>}
        <div className="ticket-dialog__props">
          <span className="ticket-dialog__prop">{project ? <><ProjectMark project={project} />{project.name}</> : 'No project'}</span>
          {ticket.labels.map(label => <span key={label} className="chip">#{label}</span>)}
        </div>
        {!!ticket.attachments?.length && <Attachments files={ticket.attachments} />}
        {!solo && <TicketOwnership state={state} ticket={ticket} />}
        {ticket.aliases.length > 0 && <p className="ticket-dialog__meta">Was {ticket.aliases.join(', ')}</p>}
      </div>
      <p className="ticket-dialog__foot">{ticket.createdAt === ticket.updatedAt ? 'Added' : 'Updated'} {ago(ticket.updatedAt)} by {who(state, ticket.updatedBy)}</p>
    </div>
  );
}

/** Who owns the deliverable, who coordinates it, how it fits with other parts, and what done means (docs/ownership.md). */
function TicketOwnership({ state, ticket }: { state: AppState; ticket: Ticket }) {
  const parent = ticket.parentId ? state.tickets.find(t => t.id === ticket.parentId) : undefined;
  const parts = state.tickets.filter(t => t.parentId === ticket.id);
  const name = (id?: string) => !id ? 'Unassigned' : id === 'user' ? (state.settings.userName || 'You') : state.bots.find(b => b.id === id)?.name ?? 'A removed agent';
  const rows: [string, string][] = [
    ['Owner', name(ticket.assigneeId)],
    ...(ticket.coordinatorId ? [['Coordinator', name(ticket.coordinatorId)] as [string, string]] : []),
    ...(parent ? [['Part of', `${parent.key} ${parent.title}`] as [string, string]] : []),
    ...(parts.length ? [['Parts', parts.map(t => `${t.key} (${name(t.assigneeId)})`).join(', ')] as [string, string]] : []),
    ...(ticket.scope ? [['Scope', ticket.scope] as [string, string]] : []),
    ...(ticket.interfaces ? [['Files and interfaces', ticket.interfaces] as [string, string]] : []),
    ...(ticket.acceptance ? [['Acceptance', ticket.acceptance] as [string, string]] : []),
  ];
  if (rows.length === 1 && !ticket.assigneeId) return null;
  return (
    <dl className="ticket-ownership" aria-label="Ownership">
      {rows.map(([label, value]) => <div key={label} className="ticket-ownership__row"><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

/** Title, description, type, status, priority, project, labels and attachments. Moving projects gives the ticket a new key. */
function TicketEditor({ state, ticket, agentOptions, onDone, onError }: { state: AppState; ticket: Ticket; agentOptions: SelectOption[]; onDone(): void; onError(m: string): void }) {
  const [title, setTitle] = useState(ticket.title);
  const [notes, setNotes] = useState(ticket.notes);
  const [type, setType] = useState(ticket.type);
  const [status, setStatus] = useState(ticket.status);
  const [priority, setPriority] = useState(ticket.priority);
  const [labels, setLabels] = useState(ticket.labels);
  const [labelDraft, setLabelDraft] = useState('');
  const [projectId, setProjectId] = useState(ticket.projectId ?? NO_PROJECT);
  const [assignee, setAssignee] = useState(ticket.assigneeId ?? UNASSIGNED);
  const [coordinator, setCoordinator] = useState(ticket.coordinatorId ?? UNASSIGNED);
  const [scope, setScope] = useState(ticket.scope ?? '');
  const [acceptance, setAcceptance] = useState(ticket.acceptance ?? '');
  const [files, setFiles] = useState<Attachment[]>(ticket.attachments ?? []);
  const [error, setError] = useState('');
  const home = state.projects.find(p => p.id === projectId);
  const solo = !!home && !ticketsShared(home);
  const statusOptions = STATUS_OPTIONS.some(option => option.value === status) ? STATUS_OPTIONS
    : [{ value: status, label: TICKET_STATUS_TEXT[status], leading: <StatusMark status={status} /> }, ...STATUS_OPTIONS];
  const coordinatorOptions = agentOptions.map(o => o.value === UNASSIGNED ? { ...o, label: 'No coordinator' } : o);
  const save = (e: FormEvent) => {
    e.preventDefault();
    api().updateTicket(ticket.id, { title, notes, type, status, priority, labels: commitLabels(labels, labelDraft), attachments: files,
      assigneeId: solo ? null : assignee || null,
      ...(solo ? {} : { coordinatorId: coordinator || null, scope, acceptance }),
      ...(projectId !== (ticket.projectId ?? NO_PROJECT) ? { projectId: projectId || null } : {}) })
      .then(() => { setError(''); onError(''); onDone(); }, err => { const message = cleanError(err); setError(message); onError(message); });
  };
  return (
    <form className="ticket-compose" onSubmit={save} onKeyDown={e => { if (e.key === 'Escape' && !document.querySelector('.menu')) { e.preventDefault(); onDone(); } }}>
      <div className="ticket-dialog__head">
        <input className="quick-capture__field ticket-dialog__title" autoFocus value={title} maxLength={200} aria-label="Ticket title" onChange={e => setTitle(e.target.value)} />
        <div className="ticket-dialog__props">
          <Select<TicketStatus> ariaLabel="Status" value={status} options={statusOptions} showLeading onChange={setStatus} />
          <Select<TicketPriority> ariaLabel="Priority" value={priority} options={PRIORITY_OPTIONS} showLeading onChange={setPriority} />
          {!solo && <Select ariaLabel="Assignee" value={assignee} options={agentOptions} onChange={setAssignee} menuClassName="assignee-menu" />}
        </div>
      </div>
      <div className="ticket-dialog__body">
        <textarea value={notes} maxLength={4000} rows={8} placeholder="Add a description…" aria-label="Description" onChange={e => setNotes(e.target.value)} />
        {!solo && <div className="ticket-ownership-edit">
          <Select ariaLabel="Coordinator" value={coordinator} options={coordinatorOptions} onChange={setCoordinator} menuClassName="assignee-menu" />
          <textarea value={scope} maxLength={2000} rows={2} placeholder="Owner's scope: what's theirs and what isn't" aria-label="Scope" onChange={e => setScope(e.target.value)} />
          <textarea value={acceptance} maxLength={2000} rows={2} placeholder="Acceptance criteria and expected verification" aria-label="Acceptance criteria" onChange={e => setAcceptance(e.target.value)} />
        </div>}
        <div className="ticket-compose__props">
          <Select<TicketType> ariaLabel="Type" value={type} options={TYPE_OPTIONS} showLeading onChange={setType} />
          <Select ariaLabel="Project" value={projectId} options={projectOptions(state)} showLeading onChange={setProjectId} menuClassName="assignee-menu" />
          <LabelField labels={labels} draft={labelDraft} onDraft={setLabelDraft} onChange={setLabels} />
          <TicketFiles files={files} onChange={setFiles} onError={message => { setError(message); onError(message); }} />
        </div>
        {projectId !== (ticket.projectId ?? NO_PROJECT) && <span className="text-tertiary ticket-edit__hint">Moving it gives it a new key; {ticket.key} keeps working.</span>}
      </div>
      <div className="ticket-compose__foot">
        <button type="button" className="pill-button pill-button--small pill-button--danger" onClick={() => api().removeTicket(ticket.id).catch(e => { const message = cleanError(e); setError(message); onError(message); })}>Delete</button>
        {error && <div className="confirm-dialog__error" role="alert">{error}</div>}
        <span className="todo-row__spacer" />
        <button type="button" className="pill-button pill-button--small" onClick={onDone}>Cancel</button>
        <button type="submit" className="pill-button pill-button--small pill-button--primary" disabled={!title.trim()}>Save</button>
      </div>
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
            <Select ariaLabel="Project" value={projectId} options={projectOptions(state)} showLeading onChange={setProjectId} menuClassName="assignee-menu" />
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
  const [showCanceled, setShowCanceled] = useState(false);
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
  const row = (t: Ticket) => <TicketRow key={t.id} state={state} ticket={t} agentOptions={agentOptions} onError={setError} />;

  return (
    <div className="settings-section">
      <ProjectSectionHeader title="Tickets" menu={menu} meta={<><PrefixChip state={state} project={project} onError={setError} /><span className="text-tertiary project-todos__count">{tickets.filter(t => t.status !== 'done' && t.status !== 'canceled').length} open</span>{solo && <span className="project-module__private"><Icon name="lock" size={12} />Private</span>}</>} />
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
        <Group label="In Progress" count={of('doing').length}>{of('doing').map(row)}</Group>
        <Group label="In Review" count={of('review').length}>{of('review').map(row)}</Group>
        <Group label="Blocked" count={of('blocked').length}>{of('blocked').map(row)}</Group>
        <Group label="Todo" count={of('todo').length}>{of('todo', byPriority).map(row)}</Group>
        <Group label="Backlog" count={of('backlog').length}>{of('backlog', byPriority).map(row)}</Group>
        {tickets.length === 0 && <div className="settings-row text-tertiary">{solo ? 'No tickets yet. Add one above.' : `No tickets yet. Add one above, or ask ${primary?.name ?? 'an agent'} to plan the work.`}</div>}
        <Group label="Done" count={done.length} folded={!showDone} onToggle={() => setShowDone(v => !v)}>{done.map(row)}</Group>
        <Group label="Canceled" count={of('canceled').length} folded={!showCanceled} onToggle={() => setShowCanceled(v => !v)}>{of('canceled').map(row)}</Group>
      </div>
    </div>
  );
}

/** The Tickets page, opened from the sidebar header: Now, Needs you, Inbox, Up next and the last week's done, across projects. */
export function TicketsPage({ state, onOpenAgent, onCapture }: { state: AppState; onOpenAgent(botId: string): void; onCapture(): void }) {
  const [error, setError] = useState('');
  const [project, setProject] = useState(ANY);
  const [assignee, setAssignee] = useState(ANY);
  const [type, setType] = useState(ANY);
  const [label, setLabel] = useState(ANY);
  const [showDone, setShowDone] = useState(false);
  const [showCanceled, setShowCanceled] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const agentOptions = useAgentOptions(state);
  const now = Date.now();

  const labels = [...new Set(state.tickets.flatMap(t => t.labels))].sort();
  const shown = state.tickets.filter(t => (project === ANY || (t.projectId ?? NO_PROJECT) === project) && (assignee === ANY || (t.assigneeId ?? UNASSIGNED) === assignee)
    && (type === ANY || t.type === type) && (label === ANY || t.labels.includes(label)));
  const needs = shown.filter(t => needsYou(state, t)).sort(byPriority);
  const current = shown.filter(t => t.status === 'doing' && !needsYou(state, t)).sort(byRecent);
  const review = shown.filter(t => t.status === 'review' && !needsYou(state, t)).sort(byRecent);
  const inbox = shown.filter(t => t.status === 'inbox').sort((a, b) => b.createdAt - a.createdAt);
  const next = shown.filter(t => t.status === 'todo').sort(byPriority);
  const backlog = shown.filter(t => t.status === 'backlog').sort(byPriority);
  const done = shown.filter(t => t.status === 'done' && now - t.updatedAt < WEEK).sort(byRecent);
  const canceled = shown.filter(t => t.status === 'canceled' && now - t.updatedAt < WEEK).sort(byRecent);
  // Up next is grouped by project, in sidebar order, with tickets without a project last.
  const nextGroups = [...state.projects.map(p => ({ id: p.id, name: p.name })), { id: NO_PROJECT, name: 'No project' }]
    .map(g => ({ ...g, items: next.filter(t => (t.projectId ?? NO_PROJECT) === g.id) })).filter(g => g.items.length);
  const filtered = project !== ANY || assignee !== ANY || type !== ANY || label !== ANY;

  const row = (t: Ticket) => <TicketRow key={t.id} state={state} ticket={t} agentOptions={agentOptions} onError={setError} />;
  const any = (text: string) => ({ value: ANY, label: text });

  return (
    <section className="project-page tickets-page" aria-label="Tickets">
      <div className="project-page__content">
        <header className="project-page__header">
          <span className="tickets-page__icon" aria-hidden><Icon name="board" size={24} /></span>
          <div className="project-page__title">
            <h1 className="project-page__name">Tickets</h1>
          </div>
          <div className="project-page__actions">
            <button className="pill-button pill-button--small" onClick={onCapture} title={`New ticket (${shortcutLabel(state.settings.captureShortcut || 'CommandOrControl+Shift+K')})`}>
              <Icon name="plus" size={14} />New ticket
            </button>
          </div>
        </header>
        <div className="tickets-page__filters" role="group" aria-label="Filters">
          <Select ariaLabel="Project" value={project} options={[any('All projects'), ...projectOptions(state)]} showLeading onChange={setProject} menuClassName="assignee-menu" />
          <Select ariaLabel="Assignee" value={assignee} options={[any('Anyone'), ...agentOptions]} onChange={setAssignee} menuClassName="assignee-menu" />
          <Select ariaLabel="Type" value={type} options={[any('Any type'), ...TYPE_OPTIONS]} onChange={setType} />
          {labels.length > 0 && <Select ariaLabel="Label" value={label} options={[any('Any label'), ...labels.map(l => ({ value: l, label: `#${l}` }))]} onChange={setLabel} menuClassName="assignee-menu" />}
          {filtered && <button className="pill-button pill-button--small" onClick={() => { setProject(ANY); setAssignee(ANY); setType(ANY); setLabel(ANY); }}>Clear</button>}
        </div>
        {error && <div className="confirm-dialog__error" role="alert">{error}</div>}

        <WorkBoard state={state} onOpenAgent={onOpenAgent}
          matches={(projectId, ownerId) => (project === ANY || (projectId ?? NO_PROJECT) === project) && (assignee === ANY || ownerId === assignee)} />
        {state.tickets.length === 0 ? (
          <div className="settings-card"><div className="settings-row text-tertiary tickets-page__empty">
            Nothing tracked yet. Press {shortcutLabel(state.settings.captureShortcut || 'CommandOrControl+Shift+K')} to write a ticket, or type /ticket in a chat to drop a thought in the Inbox.
          </div></div>
        ) : <>
          <TicketSection title="Now" note="Tickets in progress." empty={filtered ? 'Nothing matches.' : 'Nothing in progress.'} count={current.length}>{current.map(row)}</TicketSection>
          <TicketSection title="In Review" note="Waiting on a look before they're done." count={review.length}>{review.map(row)}</TicketSection>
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
                  {items.map(t => <TicketRow key={t.id} state={state} ticket={t} agentOptions={agentOptions} onError={setError} />)}
                  {g.items.length > UP_NEXT_SHOWN && (
                    <button className="settings-row tickets-page__more" onClick={() => setExpanded(s => { const n = new Set(s); if (open) n.delete(g.id); else n.add(g.id); return n; })}>
                      {open ? 'Show fewer' : `Show ${g.items.length - UP_NEXT_SHOWN} more`}
                    </button>
                  )}
                </Group>
              );
            })}
          </TicketSection>
          <TicketSection title="Backlog" count={backlog.length}>{backlog.map(row)}</TicketSection>
          {done.length > 0 && (
            <div className="settings-card project-todos">
              <Group label="Done this week" count={done.length} folded={!showDone} onToggle={() => setShowDone(v => !v)}>{done.map(row)}</Group>
            </div>
          )}
          {canceled.length > 0 && (
            <div className="settings-card project-todos">
              <Group label="Canceled" count={canceled.length} folded={!showCanceled} onToggle={() => setShowCanceled(v => !v)}>{canceled.map(row)}</Group>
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

/** New ticket: title, description, and the properties underneath. Defaults to the project on screen. */
export function QuickCapture({ state, projectId, session, onClose }: { state: AppState; projectId?: string; session?: { botId: string; sessionId: string }; onClose(): void }) {
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [type, setType] = useState<TicketType | ''>('');
  const [status, setStatus] = useState<TicketStatus | ''>('');
  const [priority, setPriority] = useState<TicketPriority | ''>('');
  const [project, setProject] = useState(projectId ?? NO_PROJECT);
  const [assignee, setAssignee] = useState(UNASSIGNED);
  const [labels, setLabels] = useState<string[]>([]);
  const [labelDraft, setLabelDraft] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const agentOptions = useAgentOptions(state);
  const home = state.projects.find(p => p.id === project);
  const solo = !!home && !ticketsShared(home);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || saving) return;
    setSaving(true);
    const input = { title, notes, type: type || 'task', status: status || 'backlog', priority: priority || 'normal', labels: commitLabels(labels, labelDraft), projectId: project || null,
      assigneeId: solo ? null : assignee || null, attachments: files };
    const save = session ? api().addTicket(input, session) : api().addTicket(input);
    save.then(onClose, err => { setError(cleanError(err)); setSaving(false); });
  };
  return (
    <Modal className="quick-capture" onClose={onClose} ariaLabel="New ticket">
      <form className="ticket-compose" onSubmit={submit}>
        <div className="ticket-compose__title">
          <input className="quick-capture__field" autoFocus value={title} maxLength={200} placeholder="Ticket title" aria-label="Ticket title"
            onChange={e => { setTitle(e.target.value); setError(''); }} />
        </div>
        <div className="ticket-compose__notes">
          <textarea value={notes} maxLength={4000} rows={4} placeholder="Add a description…" aria-label="Description" onChange={e => setNotes(e.target.value)} />
        </div>
        <div className="ticket-compose__props">
          <Select<TicketType | ''> ariaLabel="Type" value={type} options={TYPE_OPTIONS} placeholder="Type" showLeading onChange={setType} />
          <Select<TicketStatus | ''> ariaLabel="Status" value={status} options={STATUS_OPTIONS} placeholder="Status" showLeading onChange={setStatus} />
          <Select<TicketPriority | ''> ariaLabel="Priority" value={priority} options={PRIORITY_OPTIONS} placeholder="Priority" showLeading onChange={setPriority} />
          <Select ariaLabel="Project" value={project} options={projectOptions(state)} showLeading menuClassName="assignee-menu" onChange={setProject} />
          {!solo && <Select ariaLabel="Assignee" value={assignee} options={agentOptions} menuClassName="assignee-menu" onChange={setAssignee} />}
          <LabelField labels={labels} draft={labelDraft} onDraft={setLabelDraft} onChange={setLabels} />
          <TicketFiles files={files} onChange={setFiles} onError={setError} />
        </div>
        <div className="ticket-compose__foot">
          {error && <div className="confirm-dialog__error" role="alert">{error}</div>}
          <button type="submit" className="pill-button pill-button--small pill-button--primary" disabled={!title.trim() || saving}>Create ticket</button>
        </div>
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
        <span className="text-secondary">Works from any app: Relay comes forward so you can write a ticket.</span>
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
