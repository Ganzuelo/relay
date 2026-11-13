// One row of the log per message role. Roles with a real rendering here: user, assistant, event, error, tool,
// approval, question, table, peer, agent. The rest (skill, ui, form, memory, setup, audio, image) fall back to
// readable text in a plain card until they get their own design.
import { memo, useState, type ReactNode } from 'react';
import { AlertCircle, Check, ChevronRight, CircleX, FileText, Loader2, SquareTerminal } from 'lucide-react';
import { agentCommLabel, agentCommSummary, exchangeLine, reportOnExchange, type PeerRun } from '../../../shared/agentPhase';
import type { AgentRef, Attachment, Bot, Message } from '../../../shared/types';
import { relay } from '../../bridge';
import { solidButton } from '../../components/controls';
import { AgentAvatar } from '../../components/identity';
import { cn } from '../../lib/cn';
import { clock } from '../../lib/time';
import { ApprovalCard } from './Approval';
import { errorText } from './errors';
import { toolLine } from './log';
import { linkify, Markdown } from './Markdown';

/** What every row needs to know about the conversation it sits in. */
export interface RowContext { agent: Bot; agents: Bot[]; messages: Message[] }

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
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
      <span className="shimmer">{label}</span>
    </div>
  );
}

const markerRow = 'flex min-h-4 w-full items-center gap-2 text-left text-sm text-muted-foreground';

// ---- Tools ----

function ToolMarker({ message }: { message: Message }) {
  const line = toolLine(message.tool!);
  // Failures open with their output showing; everything else stays one quiet line until asked.
  const [open, setOpen] = useState(line.status === 'error');
  const Icon = line.status === 'running' ? Loader2 : line.status === 'error' ? CircleX : SquareTerminal;
  const label = <>
    <Icon aria-hidden className={cn('size-4 shrink-0', line.status === 'running' && 'motion-safe:animate-spin', line.status === 'error' && 'text-danger')} />
    <span className="min-w-0 truncate">
      <span className={cn(line.status === 'running' && 'shimmer')}>{line.verb}</span>
      {line.subject && <> <code className="font-mono text-[13px] text-foreground">{line.subject}</code></>}
      {line.status === 'error' && <span className="sr-only"> (failed)</span>}
    </span>
  </>;
  return (
    <div className="flex flex-col gap-2.5">
      {line.output ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className={cn(markerRow, 'rounded-sm hover:text-foreground')}>
          {label}
          <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
          <span className="sr-only">{open ? 'Hide output' : 'Show output'}</span>
        </button>
      ) : <div className={markerRow}>{label}</div>}
      {open && line.output && (
        <pre tabIndex={0} aria-label="Output" className="max-h-80 w-full overflow-auto whitespace-pre rounded-xl bg-muted p-3 font-mono text-[12px] leading-relaxed">{line.output}</pre>
      )}
    </div>
  );
}

/** Adjacent tool calls of one run. Long finished runs fold into one line so the reply stays in view. */
export function ToolRun({ messages }: { messages: Message[] }) {
  const [expanded, setExpanded] = useState(false);
  const running = messages.filter(m => m.tool?.status === 'running');
  if (messages.length <= 3 || expanded) {
    return <div className="flex flex-col gap-3">
      {messages.map(m => <ToolMarker key={m.id} message={m} />)}
      {expanded && <button type="button" onClick={() => setExpanded(false)} className={cn(markerRow, 'w-fit hover:text-foreground')}>Show fewer</button>}
    </div>;
  }
  return (
    <div className="flex flex-col gap-3">
      <button type="button" aria-expanded={false} onClick={() => setExpanded(true)} className={cn(markerRow, 'hover:text-foreground')}>
        <SquareTerminal aria-hidden className="size-4 shrink-0" />
        <span>{messages.length - running.length} {messages.length - running.length === 1 ? 'action' : 'actions'}</span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0" />
      </button>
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

/** The agent's side: its avatar and name on the first reply of a turn; later replies line up under it. */
function AgentSide({ agent, lead, children }: { agent: Bot; lead?: boolean; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2">
      {lead ? <span className="self-end"><AgentAvatar avatar={agent.avatar} /></span> : <span aria-hidden className="w-8 shrink-0" />}
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        {lead && <div className="text-xs font-medium text-muted-foreground">{agent.name}</div>}
        {children}
      </div>
    </div>
  );
}

/** A centred line for agent-to-agent traffic; its text opens below it. */
function ExchangeLine({ label, status, attention, children }: { label: string; status?: string; attention?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3 text-[13px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
        <button type="button" disabled={!children} aria-expanded={children ? open : undefined} onClick={() => setOpen(o => !o)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-sm px-1 hover:text-foreground disabled:hover:text-muted-foreground">
          <span>{label}</span>
          {status && <span className={cn('font-medium', attention ? 'text-warn' : 'shimmer')}>· {status}</span>}
          {children && <ChevronRight aria-hidden className={cn('size-3.5 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />}
        </button>
      </div>
      {open && children && <div className="flex flex-col gap-4 rounded-lg border p-4">{children}</div>}
    </div>
  );
}

const nameOf = (agents: Bot[], a: AgentRef) => agents.find(b => b.id === a.id)?.name ?? a.name;

function Quote({ who, text }: { who: string; text: string }) {
  return <div><div className="mb-1 text-xs font-medium text-muted-foreground">{who}</div><div className="text-sm leading-relaxed"><Markdown text={text} /></div></div>;
}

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
  return (
    <div className="flex flex-col gap-2">
      <ExchangeLine label={label}>
        {messages.map(m => <Quote key={m.id} who={m.peer!.direction === 'out' ? `${ctx.agent.name} to ${name(m.peer!.agent)}` : name(m.peer!.agent)} text={m.text} />)}
      </ExchangeLine>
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
    <ExchangeLine label={label} status={line.failed ? '' : line.status} attention={line.needsYou}>
      <Quote who={`${ctx.agent.name} to ${line.name}`} text={x.request} />
      {x.reply && <Quote who={line.name} text={x.reply} />}
      {x.error && <p className="text-[13px] text-danger">{x.error}</p>}
    </ExchangeLine>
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
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <p className="text-sm font-medium">{q.question}</p>
      <div role={q.multi ? 'group' : undefined} aria-label={q.question} className="flex flex-wrap gap-2">
        {q.options.map(o => (
          <button key={o} type="button" disabled={!!reply || busy} aria-pressed={q.multi || reply ? chosen.has(o) : undefined}
            onClick={() => (q.multi ? setPicked(p => (p.includes(o) ? p.filter(x => x !== o) : [...p, o])) : send(o))}
            className={cn('inline-flex min-h-9 items-center gap-1.5 rounded-sm border px-3 text-left text-[13px] hover:bg-accent disabled:pointer-events-none',
              chosen.has(o) ? 'border-primary bg-accent font-medium' : reply && 'opacity-50')}>
            {chosen.has(o) && <Check aria-hidden className="size-3.5" />}{o}
          </button>
        ))}
      </div>
      {!reply && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">{q.multi ? 'Pick any that apply, or type your own answer.' : 'Or type your own answer.'}</span>
          {q.multi && <button type="button" className={solidButton} disabled={!picked.length || busy} onClick={() => send(picked.join(', '))}>Send</button>}
        </div>
      )}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}

function TableCard({ message }: { message: Message }) {
  const t = message.table!;
  return (
    <figure className="overflow-hidden rounded-lg border bg-card">
      <figcaption className="border-b px-4 py-2.5 text-sm font-medium">{t.title}{t.source && <span className="ml-2 text-xs font-normal text-muted-foreground">{t.source}</span>}</figcaption>
      <div className="max-h-96 overflow-auto" tabIndex={0} role="region" aria-label={t.title}>
        <table className="w-full border-collapse text-[13px]">
          <thead><tr className="border-b text-left text-muted-foreground">{t.columns.map((c, i) => <th key={i} className="px-4 py-2 font-medium">{c}</th>)}</tr></thead>
          <tbody>{t.rows.map((r, i) => <tr key={i} className="border-b last:border-b-0">{r.map((cell, j) => <td key={j} className="px-4 py-2 align-top">{cell}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </figure>
  );
}

// ---- Fallback ----

const FALLBACK_LABEL: Partial<Record<Message['role'], string>> = {
  skill: 'Skill proposal', ui: 'Interactive view', form: 'Form', memory: 'Memory', setup: 'Setup proposal', audio: 'Audio', image: 'Image',
};

/** The readable gist of a card that has no design here yet. */
function fallbackText(m: Message): string {
  switch (m.role) {
    case 'skill': return m.skill ? `${m.skill.kind === 'new' ? 'New skill' : 'Skill update'}: ${m.skill.name} (${m.skill.status})` : m.text;
    case 'ui': return m.ui ? m.ui.title : m.text;
    case 'form': return m.form ? [m.form.title, m.form.intro, ...m.form.fields.map(f => `• ${f.label}`)].filter(Boolean).join('\n') : m.text;
    case 'memory': return m.memory ? `${m.memory.action === 'saved' ? 'Saved' : m.memory.action === 'updated' ? 'Updated' : 'Forgot'}: ${m.memory.content}` : m.text;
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

export const MessageRow = memo(function MessageRow({ message: m, lead, ctx }: { message: Message; lead?: boolean; ctx: RowContext }) {
  switch (m.role) {
    case 'user':
      if (m.fromAgent) {
        // A delivered report already reads as the reply on its exchange line.
        if (reportOnExchange(m, ctx.messages)) return null;
        const name = nameOf(ctx.agents, m.fromAgent);
        return <ExchangeLine label={`${m.peerHandoff ? 'Task from' : 'Message from'} ${name}`}><Quote who={name} text={m.text} /></ExchangeLine>;
      }
      return <UserMessage message={m} />;
    case 'assistant':
      return <AgentSide agent={ctx.agent} lead={lead}><div className="min-w-0 break-words leading-relaxed" aria-busy={m.streaming || undefined}><Markdown text={m.text} /></div></AgentSide>;
    case 'event':
      if (m.workIndicator) {
        return (
          <details className="text-center text-[13px] text-muted-foreground">
            <summary className="cursor-pointer">{m.text}</summary>
            <ol className="mt-2 text-left">{m.workIndicator.transitions.map(t => <li key={t.revision}><time dateTime={new Date(t.createdAt).toISOString()}>{clock(t.createdAt)}</time> {t.text}</li>)}</ol>
          </details>
        );
      }
      return <Separator>{m.text}</Separator>;
    case 'error':
      return <AgentSide agent={ctx.agent}><p role="alert" className="flex items-start gap-2 text-sm text-danger"><AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="whitespace-pre-wrap break-words">{m.text}</span></p></AgentSide>;
    case 'tool':
      return m.tool ? <ToolMarker message={m} /> : null;
    case 'approval':
      return m.approval ? <ApprovalCard message={m} agent={ctx.agent} /> : <FallbackCard message={m} />;
    case 'question':
      return m.question ? <QuestionCard message={m} ctx={ctx} /> : <FallbackCard message={m} />;
    case 'table':
      return m.table ? <TableCard message={m} /> : <FallbackCard message={m} />;
    case 'agent':
      return m.exchange ? <AgentExchangeRow message={m} ctx={ctx} /> : null;
    case 'peer':
      return <PeerGroupRow messages={[m]} ctx={ctx} />;
    default:
      return <FallbackCard message={m} />;
  }
}, (a, b) => a.message === b.message && a.lead === b.lead && a.ctx.agent === b.ctx.agent && a.ctx.agents === b.ctx.agents
  // Streaming changes the message list on every token; only rows that read the list need to follow it.
  && (!readsList(a.message) || a.ctx.messages === b.ctx.messages));

const readsList = (m: Message) => m.role === 'question' || (m.role === 'user' && !!m.fromAgent);
