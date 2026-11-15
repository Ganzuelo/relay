import { Button } from '../../components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible';
// One row of the log per message role. Roles with a real rendering here: user, assistant, event, error, tool,
// approval, question, table, ui, form, peer, agent, memory, skill, setup. The rest (audio, image) fall back to
// readable text in a plain card until they get their own design.
import { memo, useState, type ReactNode } from 'react';
import { AlertCircle, Brain, ChevronRight, CircleX, FileText, Loader2, SquareTerminal } from 'lucide-react';
import { agentCommLabel, agentCommSummary, exchangeLine, reportOnExchange, type PeerRun } from '../../../shared/agentPhase';
import type { AgentRef, Attachment, Bot, Message } from '../../../shared/types';
import { relay } from '../../bridge';
import { solidButton } from '../../components/controls';
import { cn } from '../../lib/cn';
import { clock } from '../../lib/time';
import { ApprovalCard } from './Approval';
import { errorText } from './errors';
import { memoryLabel, toolLine } from './log';
import { ActivityMarker, markerButton } from './ActivityMarker';
import { FormCardView, TableCardView, UiViewCard } from './AgentUi';
import { MultipleChoice } from './MultipleChoice';
import { SetupProposalCard } from './SetupProposal';
import { SkillProposalCard } from '../skills/library';
import { Badge } from '../../components/ui/badge';
import { linkify, Markdown } from './Markdown';
import type { PairTarget } from './PairConversation';

/** What every row needs to know about the conversation it sits in. */
export interface RowContext { agent: Bot; agents: Bot[]; messages: Message[]; /** Opens the conversation between this agent and another, in its own panel. */ openPair(target: PairTarget): void }

// ---- Separators and markers (the mock's `.marker`) ----

export function Separator({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 text-[13px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      <span className="shrink-0 text-center">{children}</span>
    </div>
  );
}

/** Live status at the end of the log: a spinner and shimmering text. */
export function StatusLine({ label }: { label: string }) {
  return (
    <div role="status"><ActivityMarker icon={Loader2} label={label} running /></div>
  );
}

// ---- Tools ----

function ToolMarker({ message }: { message: Message }) {
  const line = toolLine(message.tool!);
  const Icon = line.status === 'running' ? Loader2 : line.status === 'error' ? CircleX : line.icon === 'memory' ? Brain : SquareTerminal;
  const label = <>
      <span>{line.verb}</span>
      {line.subject && <> <code className="font-mono text-[13px] text-foreground">{line.subject}</code></>}
      {line.status === 'error' && <span className="sr-only left-0 top-0"> (failed)</span>}
  </>;
  return (
    <ActivityMarker icon={Icon} label={label} running={line.status === 'running'} failed={line.status === 'error'}>
      {line.output && (
        <pre tabIndex={0} aria-label="Output" className="max-h-80 w-full overflow-auto whitespace-pre rounded-xl bg-muted p-3 font-mono text-[12px] leading-relaxed">{line.output}</pre>
      )}
    </ActivityMarker>
  );
}

function MemoryMarker({ message, agent }: { message: Message; agent: Bot }) {
  const note = message.memory!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const undo = async () => {
    setBusy(true); setError('');
    try { await relay().undoMemory(agent.id, message.id); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <ActivityMarker icon={Brain} label={memoryLabel(note)}>
    <div className="flex flex-col gap-3 pl-6 text-sm">
      <p className={cn('whitespace-pre-wrap break-words leading-relaxed', note.action === 'forgot' && !note.undone && 'line-through text-muted-foreground')}>{note.content}</p>
      {note.action === 'updated' && note.before && <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">Previously: {note.before.content}</p>}
      {note.reason && <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{note.reason}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Badge className="font-normal capitalize text-muted-foreground">{note.category}</Badge>
        {note.private && <Badge className="font-normal text-muted-foreground">Private to {agent.name}</Badge>}
        {!note.undone && <Button variant="outline" size="sm" disabled={busy} onClick={() => void undo()}>{busy ? 'Undoing…' : 'Undo'}</Button>}
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </div>
  </ActivityMarker>;
}

/** Adjacent tool calls of one run. Long finished runs fold into one line so the reply stays in view. */
export function ToolRun({ messages }: { messages: Message[] }) {
  const [expanded, setExpanded] = useState(false);
  const running = messages.filter(m => m.tool?.status === 'running');
  if (messages.length <= 3 || expanded) {
    return <div className="flex flex-col gap-3">
      {messages.map(m => <ToolMarker key={m.id} message={m} />)}
      {expanded && <Button variant="ghost" size="default" type="button" onClick={() => setExpanded(false)} className={cn(markerButton, 'w-fit')}>Show fewer</Button>}
    </div>;
  }
  return (
    <div className="flex flex-col gap-3">
      <Button variant="ghost" size="default" type="button" aria-expanded={false} onClick={() => setExpanded(true)} className={markerButton}>
        <SquareTerminal aria-hidden className="size-4 shrink-0" />
        <span>{messages.length - running.length} {messages.length - running.length === 1 ? 'action' : 'actions'}</span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0" />
      </Button>
      {running.map(m => <ToolMarker key={m.id} message={m} />)}
    </div>
  );
}

// ---- People and agents ----

export function AttachmentChips({ files, end }: { files: Attachment[]; end?: boolean }) {
  return (
    <ul aria-label="Attachments" className={cn('flex flex-wrap gap-1.5', end && 'justify-end')}>
      {files.map(f => (
        <li key={f.id} className="inline-flex h-7 max-w-60 items-center gap-1.5 rounded-sm border bg-card px-2 text-xs">
          <FileText aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{f.name}</span>
        </li>
      ))}
    </ul>
  );
}

function UserMessage({ message }: { message: Message }) {
  return (
    <div className="flex flex-col items-end gap-2.5">
      {!!message.attachments?.length && <AttachmentChips files={message.attachments} end />}
      {!!message.text && (
        <div className="max-w-[80%] whitespace-pre-wrap break-words rounded-xl bg-primary px-3 py-2 leading-relaxed text-primary-foreground [&_a]:underline">
          {linkify(message.text, message.id)}
        </div>
      )}
      <time dateTime={new Date(message.createdAt).toISOString()} className="px-3 text-xs font-medium text-muted-foreground">{clock(message.createdAt)}</time>
    </div>
  );
}

/** Replies use the full message width, aligned with activity and tool rows. */
function AgentSide({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-2.5">{children}</div>;
}

/**
 * A centred indicator that agents talked. What they said is not in this chat: the line opens the conversation
 * between the two agents in its own panel. With several agents involved, each name opens its own conversation.
 */
function PairLine({ label, status, attention, open }: { label: string; status?: string; attention?: boolean; open: { name: string; go(): void }[] }) {
  const cue = status && <span className={cn('font-medium', attention ? 'text-warn' : 'shimmer')}>· {status}</span>;
  const link = 'inline-flex h-auto shrink-0 items-center gap-1 rounded-sm px-1 py-0 text-[13px] font-normal text-muted-foreground hover:text-foreground';
  return (
    <div className="flex items-center gap-3 text-[13px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      {open.length === 1 ? (
        <Button variant="ghost" size="default" type="button" aria-haspopup="dialog" title={`Open the conversation with ${open[0].name}`} onClick={open[0].go} className={link}>
          <span>{label}</span>{cue}<ChevronRight aria-hidden className="size-3.5" />
        </Button>
      ) : (
        <span className="inline-flex min-w-0 flex-wrap items-center justify-center gap-x-1.5 gap-y-1">
          <span>{label}</span>{cue}
          {open.map(o => <Button key={o.name} variant="ghost" size="default" type="button" aria-haspopup="dialog" aria-label={`Open the conversation with ${o.name}`} onClick={o.go} className={cn(link, 'underline-offset-2 hover:underline')}>{o.name}<ChevronRight aria-hidden className="size-3.5" /></Button>)}
        </span>
      )}
    </div>
  );
}

/** A centred line for a folded run of this agent's own work; it opens below the line. */
function ExchangeLine({ label, status, attention, children }: { label: string; status?: string; attention?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3 text-[13px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
        <Button variant="ghost" size="default" type="button" disabled={!children} aria-expanded={children ? open : undefined} onClick={() => setOpen(o => !o)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-sm px-1 hover:text-foreground disabled:hover:text-muted-foreground">
          <span>{label}</span>
          {status && <span className={cn('font-medium', attention ? 'text-warn' : 'shimmer')}>· {status}</span>}
          {children && <ChevronRight aria-hidden className={cn('size-3.5 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />}
        </Button>
      </div>
      {open && children && <div className="flex flex-col gap-4 rounded-lg border p-4">{children}</div>}
    </div>
  );
}

const nameOf = (agents: Bot[], a: AgentRef) => agents.find(b => b.id === a.id)?.name ?? a.name;

/** A request from another agent and the run that answered it, folded behind one line. Pending approvals stay out. */
export function PeerRunRow({ run, active, ctx, renderMessage }: { run: PeerRun; active: boolean; ctx: RowContext; renderMessage(m: Message): ReactNode }) {
  const name = nameOf(ctx.agents, run.peer);
  const lead = run.outgoing ? 'Messaged' : run.anchor.peerHandoff ? 'Task from' : 'Message from';
  const approvals = run.messages.filter(m => m.approval?.status === 'pending');
  const working = active && (ctx.agent.status === 'working' || ctx.agent.status === 'waiting');
  const status = approvals.length ? 'needs your approval' : working ? 'working…' : '';
  return (
    <div className="flex flex-col gap-8">
      <ExchangeLine label={`${lead} ${name}`} status={status} attention={!!approvals.length}>
        {run.messages.length ? run.messages.filter(m => !approvals.includes(m)).map(m => <div key={m.id}>{renderMessage(m)}</div>) : null}
      </ExchangeLine>
      {approvals.map(m => <ApprovalCard key={m.id} message={m} agent={ctx.agent} />)}
    </div>
  );
}

/** Consecutive messages between this agent and others, as one line. */
export function PeerGroupRow({ messages, ctx }: { messages: Message[]; ctx: RowContext }) {
  const summary = agentCommSummary(messages);
  if (!summary) return null;
  const name = (a: AgentRef) => nameOf(ctx.agents, a);
  const handoff = messages.find(m => m.peer?.handoff);
  const label = summary.kind === 'single' && handoff ? `${summary.direction === 'in' ? 'Task from' : 'Handed off task to'} ${name(summary.peer)}` : agentCommLabel(summary, name);
  const failed = messages.filter(m => m.peer?.error);
  const peers = [...new Map(messages.map(m => [m.peer!.agent.id, m.peer!.agent] as const)).values()];
  // While this agent still waits on someone it messaged here, the line says what that agent is doing.
  const latest = ctx.messages.findLast(m => m.role === 'peer' && m.peer?.direction === 'out');
  const awaited = latest && messages.includes(latest) ? ctx.agents.filter(b => ctx.agent.waitingOn?.some(w => w.id === b.id) && peers.some(p => p.id === b.id)) : [];
  const needsYou = awaited.some(b => b.status === 'waiting');
  const status = needsYou ? 'needs your approval' : awaited.some(b => b.status === 'working') ? 'working…' : awaited.length ? 'waiting for a reply' : '';
  return (
    <div className="flex flex-col gap-2">
      <PairLine label={label} status={status} attention={needsYou} open={peers.map(peer => ({ name: name(peer), go: () => ctx.openPair({ peer, key: messages.find(m => m.peer!.agent.id === peer.id)!.peer!.messageId }) }))} />
      {failed.map(m => <p key={m.id} className="text-center text-[13px] text-danger">Couldn’t deliver to {name(m.peer!.agent)}: {m.peer!.error}</p>)}
    </div>
  );
}

function AgentExchangeRow({ message, ctx }: { message: Message; ctx: RowContext }) {
  const x = message.exchange!;
  const peer = ctx.agents.find(b => b.id === x.agent.id);
  const line = exchangeLine(x, peer);
  const label = line.failed ? `Couldn’t get an answer from ${line.name}` : `${x.handoff ? 'Handed off task to' : 'Messaged'} ${line.name}`;
  return (
    <PairLine label={label} status={line.failed ? '' : line.status} attention={line.needsYou} open={[{ name: line.name, go: () => ctx.openPair({ peer: x.agent, key: `${message.id}:request` }) }]} />
  );
}

// ---- Cards with a real rendering ----

function QuestionCard({ message, ctx }: { message: Message; ctx: RowContext }) {
  const q = message.question!;
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState('');
  // Answered once the user has written anything after it; that reply shows which options were chosen.
  const reply = ctx.messages.slice(ctx.messages.indexOf(message) + 1).find(m => m.role === 'user' && !m.fromAgent);
  const chosen = new Set(reply ? q.options.filter(o => reply.text === o || reply.text.split(', ').includes(o)) : picked);
  const busy = ctx.agent.status === 'working' || ctx.agent.status === 'waiting';
  const send = (text: string) => { setError(''); relay().sendPrompt(ctx.agent.id, text).catch(e => setError(errorText(e))); };
  return (
    <MultipleChoice question={q.question} options={q.options} chosen={chosen} answered={!!reply} disabled={busy} multi={q.multi}
      onPick={o => (q.multi ? setPicked(p => (p.includes(o) ? p.filter(x => x !== o) : [...p, o])) : send(o))}
      footer={(!reply || error) && (
        <div className="flex flex-col gap-2 border-t px-4 py-2.5">
          {!reply && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-muted-foreground">{q.multi ? 'Pick any that apply, or type your own answer.' : 'Or type your own answer.'}</span>
              {q.multi && <Button variant="default" size="default" type="button" className={solidButton} disabled={!picked.length || busy} onClick={() => send(picked.join(', '))}>Send</Button>}
            </div>
          )}
          {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
        </div>
      )} />
  );
}

// ---- Fallback ----

const FALLBACK_LABEL: Partial<Record<Message['role'], string>> = {
  skill: 'Skill proposal', ui: 'Interactive view', form: 'Form', setup: 'Setup proposal', audio: 'Audio', image: 'Image',
};

/** The readable gist of a card that has no design here yet. */
function fallbackText(m: Message): string {
  switch (m.role) {
    case 'skill': return m.skill ? `${m.skill.kind === 'new' ? 'New skill' : 'Skill update'}: ${m.skill.name} (${m.skill.status})` : m.text;
    case 'ui': return m.ui ? m.ui.title : m.text;
    case 'form': return m.form ? [m.form.title, m.form.intro, ...m.form.fields.map(f => `• ${f.label}`)].filter(Boolean).join('\n') : m.text;
    case 'setup': return m.setup ? `${m.setup.role}: ${m.setup.summary}` : m.text;
    case 'audio': return m.audio ? `${m.audio.title} · ${m.audio.source}` : m.text;
    case 'image': return m.image ? `${m.image.title} · ${m.image.source}` : m.text;
    default: return m.text;
  }
}

function FallbackCard({ message }: { message: Message }) {
  const text = fallbackText(message) || message.text;
  return (
    <div className="rounded-lg border border-dashed px-4 py-3">
      <div className="mb-1 text-xs font-medium text-muted-foreground">{FALLBACK_LABEL[message.role] ?? message.role}</div>
      {text && <p className="whitespace-pre-wrap break-words text-sm">{text}</p>}
      <p className="mt-2 text-xs text-muted-foreground">Open this in the current app to see or answer it.</p>
    </div>
  );
}

// ---- One message ----

export const MessageRow = memo(function MessageRow({ message: m, ctx }: { message: Message; ctx: RowContext }) {
  switch (m.role) {
    case 'user':
      if (m.fromAgent) {
        // A delivered report already reads as the reply on its exchange line.
        if (reportOnExchange(m, ctx.messages)) return null;
        const name = nameOf(ctx.agents, m.fromAgent);
        return <PairLine label={`${m.peerHandoff ? 'Task from' : 'Message from'} ${name}`} open={[{ name, go: () => ctx.openPair({ peer: m.fromAgent!, at: m.createdAt }) }]} />;
      }
      return <UserMessage message={m} />;
    case 'assistant':
      return <AgentSide><div className="min-w-0 break-words leading-relaxed" aria-busy={m.streaming || undefined}><Markdown text={m.text} /></div></AgentSide>;
    case 'event':
      if (m.workIndicator) {
        return (
          <Collapsible className="text-center text-[13px] text-muted-foreground">
            <CollapsibleTrigger asChild><Button variant="ghost" className="h-auto whitespace-normal py-0">{m.text}</Button></CollapsibleTrigger>
            <CollapsibleContent><ol className="mt-2 text-left">{m.workIndicator.transitions.map(t => <li key={t.revision}><time dateTime={new Date(t.createdAt).toISOString()}>{clock(t.createdAt)}</time> {t.text}</li>)}</ol></CollapsibleContent>
          </Collapsible>
        );
      }
      return <Separator>{m.text}</Separator>;
    case 'error':
      return <AgentSide><p role="alert" className="flex items-start gap-2 text-sm text-danger"><AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="whitespace-pre-wrap break-words">{m.text}</span></p></AgentSide>;
    case 'tool':
      return m.tool ? <ToolMarker message={m} /> : null;
    case 'memory':
      return m.memory ? <MemoryMarker message={m} agent={ctx.agent} /> : <FallbackCard message={m} />;
    case 'skill':
      return m.skill ? <SkillProposalCard message={m} /> : <FallbackCard message={m} />;
    case 'setup':
      return m.setup ? <SetupProposalCard message={m} agent={ctx.agent} /> : <FallbackCard message={m} />;
    case 'approval':
      return m.approval ? <ApprovalCard message={m} agent={ctx.agent} /> : <FallbackCard message={m} />;
    case 'question':
      return m.question ? <QuestionCard message={m} ctx={ctx} /> : <FallbackCard message={m} />;
    case 'ui':
      return m.ui ? <UiViewCard message={m} agent={ctx.agent} /> : <FallbackCard message={m} />;
    case 'form':
      return m.form ? <FormCardView message={m} agent={ctx.agent} messages={ctx.messages} /> : <FallbackCard message={m} />;
    case 'table':
      return m.table ? <TableCardView message={m} /> : <FallbackCard message={m} />;
    case 'agent':
      return m.exchange ? <AgentExchangeRow message={m} ctx={ctx} /> : null;
    case 'peer':
      return <PeerGroupRow messages={[m]} ctx={ctx} />;
    default:
      return <FallbackCard message={m} />;
  }
}, (a, b) => a.message === b.message && a.ctx.agent === b.ctx.agent && a.ctx.agents === b.ctx.agents
  // Streaming changes the message list on every token; only rows that read the list need to follow it.
  && (!readsList(a.message) || a.ctx.messages === b.ctx.messages));

const readsList = (m: Message) => m.role === 'question' || m.role === 'form' || m.role === 'peer' || (m.role === 'user' && !!m.fromAgent);
