// Tickets module: a project's board of stories, bugs, tasks and spikes. Rows open the editor; giving an
// open ticket to an agent sends it to them. Behaviour follows the old renderer's ProjectTickets/TicketEditor.
import { useMemo, useState } from 'react';
import { Plus, Send } from 'lucide-react';
import type { Project, Ticket, TicketInput, TicketPriority, TicketStatus, TicketType } from '../../../shared/types';
import { TICKET_PRIORITIES, TICKET_TYPES, ticketClosed } from '../../../shared/types';
import { projectModules } from '../../../shared/projectModules';
import { relay } from '../../bridge';
import { ghostButton, solidButton, textField } from '../../components/controls';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { SelectField } from '../../components/ui/select';
import { Collapsible, CollapsibleContent, CollapsibleToggle } from '../../components/ui/collapsible';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { errorText } from '../conversation/errors';
import { ModuleShell } from './modules';

export const STATUS_TEXT: Record<TicketStatus, string> = {
  inbox: 'Inbox', backlog: 'Backlog', todo: 'To do', doing: 'In progress', review: 'In review', blocked: 'Blocked', done: 'Done', canceled: 'Canceled',
};
/** Statuses a person can set. The Inbox is left by triaging, not by picking it here. */
const SETTABLE: TicketStatus[] = ['backlog', 'todo', 'doing', 'review', 'blocked', 'done', 'canceled'];
export const PRIORITY_TEXT: Record<TicketPriority, string> = { urgent: 'Urgent', high: 'High', normal: 'Medium', low: 'Low' };

const byPriority = (a: Ticket, b: Ticket) => TICKET_PRIORITIES.indexOf(a.priority) - TICKET_PRIORITIES.indexOf(b.priority) || a.createdAt - b.createdAt;

export function TicketsModule({ project }: { project: Project }) {
  const tickets = useApp(s => s.tickets);
  const modules = projectModules(project);
  const index = modules.findIndex(m => m.kind === 'tickets');
  const [editing, setEditing] = useState<Ticket | 'new' | null>(null);
  const [error, setError] = useState('');
  const mine = useMemo(() => tickets.filter(t => t.projectId === project.id).sort(byPriority), [tickets, project.id]);
  const open = mine.filter(t => !ticketClosed(t.status));
  return (
    <ModuleShell project={project} modules={modules} index={index} extra={(
      <Button type="button" className={cn(ghostButton, 'h-7.5')} onClick={() => setEditing('new')}><Plus aria-hidden className="size-3.5" /> New ticket</Button>
    )}>
      {mine.length === 0 && <p className="p-4 text-[13px] text-muted-foreground">No tickets yet. Add one here, or ask an agent to file it.</p>}
      {mine.length > 0 && (
        <>
          <p className="border-b px-4 py-2 text-xs text-muted-foreground">{open.length} open · {mine.length} total</p>
          <ul className="divide-y">
            {mine.map(t => <TicketRow key={t.id} ticket={t} onOpen={() => setEditing(t)} />)}
          </ul>
        </>
      )}
      {error && <p role="alert" className="px-4 pb-3 text-[13px] text-danger">{error}</p>}
      {editing && (
        <TicketEditor project={project} ticket={editing === 'new' ? undefined : editing}
          onDone={() => setEditing(null)} onError={setError} />
      )}
    </ModuleShell>
  );
}

function TicketRow({ ticket: t, onOpen }: { ticket: Ticket; onOpen(): void }) {
  const agents = useApp(s => s.bots);
  const assignee = t.assigneeId === 'user' ? 'You' : agents.find(b => b.id === t.assigneeId)?.name;
  return (
    <li>
      <Button type="button" variant="ghost" className="flex h-auto w-full items-center justify-start gap-3 whitespace-normal px-4 py-2.5 text-left hover:bg-muted" onClick={onOpen} aria-label={`Open ${t.key} ${t.title}`}>
        <span className="shrink-0 font-mono text-xs text-muted-foreground">{t.key}</span>
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-[13px] font-medium', ticketClosed(t.status) && 'text-muted-foreground line-through')}>{t.title}</span>
          <span className="block truncate text-xs text-muted-foreground">{t.notes.split('\n')[0] || STATUS_TEXT[t.status]}</span>
        </span>
        <span className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium">{STATUS_TEXT[t.status]}</span>
        <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">{PRIORITY_TEXT[t.priority]}</span>
        {assignee && <span className="shrink-0 text-xs text-muted-foreground">{assignee}</span>}
      </Button>
    </li>
  );
}

function TicketEditor({ project, ticket, onDone, onError }: { project: Project; ticket?: Ticket; onDone(): void; onError(message: string): void }) {
  const agents = useApp(s => s.bots);
  const [title, setTitle] = useState(ticket?.title ?? '');
  const [notes, setNotes] = useState(ticket?.notes ?? '');
  const [status, setStatus] = useState<TicketStatus>(ticket?.status ?? 'backlog');
  const [type, setType] = useState<TicketType>(ticket?.type ?? 'task');
  const [priority, setPriority] = useState<TicketPriority>(ticket?.priority ?? 'normal');
  const [labels, setLabels] = useState((ticket?.labels ?? []).join(', '));
  const [assigneeId, setAssigneeId] = useState(ticket?.assigneeId ?? '');
  const [scope, setScope] = useState(ticket?.scope ?? '');
  const [interfaces, setInterfaces] = useState(ticket?.interfaces ?? '');
  const [acceptance, setAcceptance] = useState(ticket?.acceptance ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');

  const input = (): TicketInput => ({
    title: title.trim(), notes, status, type, priority,
    labels: labels.split(',').map(l => l.trim()).filter(Boolean),
    assigneeId: assigneeId || null, scope: scope || undefined, interfaces: interfaces || undefined, acceptance: acceptance || undefined,
  });
  const save = async () => {
    setSaving(true); setError('');
    try {
      if (ticket) await relay().updateTicket(ticket.id, input());
      else await relay().addTicket({ ...input(), title: title.trim(), projectId: project.id });
      onError(''); onDone();
    } catch (e) { setError(errorText(e)); }
    finally { setSaving(false); }
  };
  const send = async () => {
    if (!ticket) return;
    setSaving(true); setError(''); setSent('');
    try {
      const result = await relay().sendTicket(ticket.id);
      setSent(result === 'queued' ? 'Queued for the assignee.' : 'They already have it.');
    } catch (e) { setError(errorText(e)); }
    finally { setSaving(false); }
  };
  const canSend = !!ticket && !!ticket.assigneeId && ticket.assigneeId !== 'user' && !ticketClosed(ticket.status) && ticket.status !== 'inbox';
  const statusOptions = (SETTABLE.includes(status) ? SETTABLE : [status, ...SETTABLE]).map(v => ({ value: v, label: STATUS_TEXT[v] }));

  return (
    <Modal title={ticket ? ticket.key : 'New ticket'} subtitle={project.name} onClose={() => { if (!saving) onDone(); }}
      footer={<>
        {ticket && (
          <Button type="button" className={ghostButton} disabled={saving || !canSend} title={canSend ? 'Message the assignee with this ticket' : 'Assign it to an agent first'} onClick={() => void send()}>
            <Send aria-hidden className="size-3.5" /> Send to assignee
          </Button>
        )}
        <span className="flex-1" />
        <Button type="button" className={ghostButton} disabled={saving} onClick={onDone}>Cancel</Button>
        <Button type="button" className={solidButton} disabled={saving || !title.trim()} onClick={() => void save()}>{saving ? 'Saving…' : ticket ? 'Save' : 'Add ticket'}</Button>
      </>}>
      <form className="flex flex-col gap-4" onSubmit={e => { e.preventDefault(); if (!saving && title.trim()) void save(); }}>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="tk-title" className="text-[13px] font-medium">Title</label>
          <Input id="tk-title" className={textField} required maxLength={200} value={title} disabled={saving} autoFocus={!ticket} onChange={e => setTitle(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="tk-notes" className="text-[13px] font-medium">Notes</label>
          <Textarea id="tk-notes" className={cn(textField, 'min-h-20 resize-y leading-normal')} rows={4} value={notes} disabled={saving} onChange={e => setNotes(e.target.value)} placeholder="Where things stand, progress, blockers, links" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium" id="tk-status-label">Status</span>
            <SelectField aria-label="Ticket status" value={status} disabled={saving} options={statusOptions} onValueChange={v => setStatus(v as TicketStatus)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium">Type</span>
            <SelectField aria-label="Ticket type" value={type} disabled={saving} options={TICKET_TYPES.map(v => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }))} onValueChange={v => setType(v as TicketType)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium">Priority</span>
            <SelectField aria-label="Ticket priority" value={priority} disabled={saving} options={TICKET_PRIORITIES.map(v => ({ value: v, label: PRIORITY_TEXT[v] }))} onValueChange={v => setPriority(v as TicketPriority)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium">Assignee</span>
            <SelectField aria-label="Ticket assignee" value={assigneeId} disabled={saving} placeholder="Unassigned"
              options={[{ value: '', label: 'Unassigned' }, { value: 'user', label: 'You' }, ...agents.map(b => ({ value: b.id, label: b.name }))]}
              onValueChange={setAssigneeId} />
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="tk-labels" className="text-[13px] font-medium">Labels (comma-separated)</label>
          <Input id="tk-labels" className={textField} value={labels} disabled={saving} onChange={e => setLabels(e.target.value)} />
        </div>
        <Collapsible>
          <CollapsibleToggle className="text-[13px] font-medium">Scope, interfaces, acceptance</CollapsibleToggle>
          <CollapsibleContent>
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="tk-scope" className="text-[13px] font-medium">Scope</label>
              <Textarea id="tk-scope" className={cn(textField, 'min-h-14 resize-y leading-normal')} rows={2} value={scope} disabled={saving} onChange={e => setScope(e.target.value)} placeholder="The owner's work, so it doesn't overlap with other parts" />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="tk-interfaces" className="text-[13px] font-medium">Interfaces</label>
              <Textarea id="tk-interfaces" className={cn(textField, 'min-h-14 resize-y leading-normal')} rows={2} value={interfaces} disabled={saving} onChange={e => setInterfaces(e.target.value)} placeholder="Files, components or APIs the work touches or must respect" />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="tk-acceptance" className="text-[13px] font-medium">Acceptance</label>
              <Textarea id="tk-acceptance" className={cn(textField, 'min-h-14 resize-y leading-normal')} rows={2} value={acceptance} disabled={saving} onChange={e => setAcceptance(e.target.value)} placeholder="How the result will be checked" />
            </div>
          </div>
          </CollapsibleContent>
        </Collapsible>
        {sent && <p className="text-[13px] text-muted-foreground">{sent}</p>}
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      </form>
    </Modal>
  );
}
