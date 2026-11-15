// The conversation between two agents, in its own panel. The chat only carries an indicator that agents talked;
// what they said, and the task updates between them, are read here. Read-only: agents talk through send_message.
import { useLayoutEffect, useMemo, useRef } from 'react';
import { ArrowLeftRight, ChevronRight } from 'lucide-react';
import { pairFocus, pairHistory } from '../../../shared/agentPhase';
import type { AgentRef, Bot } from '../../../shared/types';
import { workHistory } from '../../../shared/workLifecycle';
import { AgentAvatar } from '../../components/identity';
import { Button } from '../../components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetTitle } from '../../components/ui/sheet';
import { cn } from '../../lib/cn';
import { clock, dayLabel } from '../../lib/time';
import { useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { Markdown } from './Markdown';

/** Which conversation to open, and where: an exact message (`key`), or the other agent's latest message by `at`. */
export interface PairTarget { peer: AgentRef; key?: string; at?: number }

export function PairConversation({ agent, target, onClose }: { agent: Bot; target: PairTarget | null; onClose(): void }) {
  return (
    <Sheet open={!!target} onOpenChange={open => { if (!open) onClose(); }}>
      {target && <PairPanel key={target.peer.id + (target.key ?? target.at ?? '')} agent={agent} target={target} onClose={onClose} />}
    </Sheet>
  );
}

function PairPanel({ agent, target, onClose }: { agent: Bot; target: PairTarget; onClose(): void }) {
  const agents = useApp(s => s.bots);
  const messages = useApp(s => s.messages);
  const other = agents.find(b => b.id === target.peer.id);
  const me: AgentRef = { id: agent.id, name: agent.name };
  const them: AgentRef = { id: target.peer.id, name: other?.name ?? target.peer.name };
  const history = useMemo(() => pairHistory(messages, me, them), [messages, me.id, me.name, them.id, them.name]);
  // Assignment updates between these two: who owns the work and who coordinates it.
  const updates = useMemo(() => workHistory(messages[agent.id] ?? [], agents, messages).filter(m => {
    const w = m.workLifecycle, owner = agents.find(b => b.id === w?.ownerId);
    const coordinator = owner?.sessions?.find(s => s.id === w?.ownerSessionId)?.contract?.coordinatorId;
    return (owner?.id === agent.id && coordinator === them.id) || (owner?.id === them.id && coordinator === agent.id);
  }), [messages, agents, agent.id, them.id]);
  const focus = target.key ?? (target.at !== undefined ? pairFocus(history, them.id, target.at) : undefined);
  const scroller = useRef<HTMLDivElement>(null);

  // Opens at the message whose indicator was clicked, else at the newest one.
  useLayoutEffect(() => {
    const el = scroller.current; if (!el) return;
    const at = focus ? el.querySelector<HTMLElement>(`[data-pair-key="${CSS.escape(focus)}"]`) : null;
    if (at) at.scrollIntoView({ block: 'center' }); else el.scrollTop = el.scrollHeight;
  }, []);

  const sender = (ref: AgentRef) => ref.id === agent.id ? agent : other;
  const nameOf = (ref: AgentRef) => sender(ref)?.name ?? ref.name;
  let previousDay = '';
  return (
    <SheetContent aria-describedby="pair-conversation-note">
      <header className="flex shrink-0 flex-col gap-1 border-b p-6 pr-14">
        <SheetTitle className="flex min-w-0 flex-wrap items-center gap-2 text-base font-semibold">
          <AgentAvatar avatar={agent.avatar} size={24} /><span className="truncate">{agent.name}</span>
          <ArrowLeftRight aria-label="and" className="size-3.5 shrink-0 text-muted-foreground" />
          {other && <AgentAvatar avatar={other.avatar} size={24} />}<span className="truncate">{them.name}</span>
        </SheetTitle>
        <SheetDescription id="pair-conversation-note" className="text-[13px] text-muted-foreground">
          What these two agents said to each other. Read-only{other ? '' : `; ${them.name} is no longer on the team`}.
        </SheetDescription>
      </header>
      <div ref={scroller} tabIndex={0} role="log" aria-label={`Messages between ${agent.name} and ${them.name}`}
        className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-6 [overflow-wrap:anywhere] [scrollbar-gutter:stable]">
        {!history.length && <p className="py-10 text-center text-sm text-muted-foreground">{agent.name} and {them.name} haven’t messaged each other yet.</p>}
        {history.map(p => {
          const day = new Date(p.at).toDateString(), newDay = day !== previousDay;
          previousDay = day;
          const from = sender(p.from), asked = p.from.id === agent.id ? them : me;
          return (
            <div key={p.key} className="flex flex-col gap-5">
              {newDay && <div className="text-center text-xs text-muted-foreground">{dayLabel(p.at)}</div>}
              <article data-pair-key={p.key} className={cn('flex min-w-0 flex-col gap-1.5', p.key === focus && '-mx-3 rounded-lg bg-muted px-3 py-2')}>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  {from ? <AgentAvatar avatar={from.avatar} size={20} /> : <span className="size-5" />}
                  <span className="font-medium text-foreground">{nameOf(p.from)}</span>
                  <time dateTime={new Date(p.at).toISOString()}>{clock(p.at)}</time>
                </div>
                <div className="min-w-0 pl-7 text-sm leading-relaxed"><Markdown text={p.text} /></div>
                {p.error && <p role="alert" className="pl-7 text-[13px] text-danger">{p.error}</p>}
              </article>
              {p.pending && <p role="status" className="shimmer pl-7 text-[13px] text-muted-foreground">{nameOf(asked)} is working on this…</p>}
            </div>
          );
        })}
        {!!updates.length && (
          <Collapsible className="text-[13px] text-muted-foreground">
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="default" type="button" className="group h-auto gap-1.5 py-0 pl-2 pr-1 text-[13px] text-muted-foreground">
                Task updates ({updates.length})<ChevronRight aria-hidden className="size-3.5 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ol aria-label="Task updates" className="mt-2 flex flex-col gap-1 pl-1">
                {updates.map(m => <li key={m.id}><time dateTime={new Date(m.createdAt).toISOString()} className="tabular-nums">{clock(m.createdAt)}</time> {m.text}</li>)}
              </ol>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
      {other && (
        <SheetFooter>
          <Button variant="outline" size="default" type="button" onClick={() => { onClose(); navigate({ feature: 'agents', id: other.id }); }}>Open {other.name}’s chat</Button>
        </SheetFooter>
      )}
    </SheetContent>
  );
}
