import { Button } from '../../components/ui/button';
// A task's conversation: the log and the composer. Used by the Agents page (the agent's current task) and by
// Projects (any task). Not a rail feature. Messages are stored per agent; this view shows one task's share of them.
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { agentPhase } from '../../../shared/agentPhase';
import type { Bot, Message } from '../../../shared/types';
import { primaryWorkMessages } from '../../../shared/workLifecycle';
import { relay } from '../../bridge';
import { ghostButton, solidButton } from '../../components/controls';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { Composer } from './Composer';
import { errorText } from './errors';
import { buildLog } from './log';
import { PairConversation, type PairTarget } from './PairConversation';
import { MessageRow, PeerGroupRow, PeerRunRow, Separator, StatusLine, ToolRun, type RowContext } from './Rows';

const NONE: Message[] = [];
/** Where the reader was in each task ("agentId:taskId"), for the life of the window. */
const readerPlaces = new Map<string, { top: number; pinned: boolean }>();

/** Keeps the log at the bottom while it grows, unless the reader scrolled up; remembers each task's place. */
function useFollow(place: string, lastUserId: string | undefined) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);
  const toBottom = () => { pinned.current = true; setAway(false); const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; };

  // Streaming text, cards opening and window resizes all change the height; follow them while pinned.
  useLayoutEffect(() => {
    const el = scroller.current, inner = content.current;
    if (!el || !inner) return;
    const observer = new ResizeObserver(() => { if (pinned.current) el.scrollTop = el.scrollHeight; });
    observer.observe(inner); observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Coming back to a task restores where the reader was, or the bottom if they were following along.
  useLayoutEffect(() => {
    const saved = readerPlaces.get(place), el = scroller.current;
    if (!saved || saved.pinned || !el) { toBottom(); return; }
    pinned.current = false; setAway(true);
    el.scrollTop = saved.top;
    lastTop.current = el.scrollTop;
  }, [place]);
  // Sending a message always returns to the bottom.
  const previousUser = useRef({ place, id: lastUserId });
  useLayoutEffect(() => {
    if (previousUser.current.place === place && lastUserId && previousUser.current.id !== lastUserId) toBottom();
    previousUser.current = { place, id: lastUserId };
  }, [place, lastUserId]);

  // Only an upward scroll unpins: content growing between our write and the next scroll event is not the reader leaving.
  const onScroll = () => {
    const el = scroller.current; if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) pinned.current = true;
    else if (el.scrollTop < lastTop.current - 1) pinned.current = false;
    lastTop.current = el.scrollTop;
    setAway(!pinned.current);
    readerPlaces.set(place, { top: el.scrollTop, pinned: pinned.current });
  };
  return { scroller, content, onScroll, away, toBottom };
}

/** `taskId` defaults to the agent's current task. Another task is shown read-only, with a way to switch to it. */
export function Conversation({ agent, taskId }: { agent: Bot; taskId?: string }) {
  const task = taskId ?? agent.activeSessionId;
  const current = task === agent.activeSessionId;
  const stored = useApp(s => s.messages[agent.id]) ?? NONE;
  const history = useApp(s => s.messages);
  const agents = useApp(s => s.bots);

  const messages = useMemo(() => {
    // Messages from before tasks existed carry no task; they belong to whichever task is current, as before.
    const mine = stored.filter(m => (m.sessionId ? m.sessionId === task : current));
    return primaryWorkMessages(mine, agents, history);
  }, [stored, task, current, agents, history]);
  const others = useMemo(() => agents.filter(b => b.id !== agent.id), [agents, agent.id]);
  // Agent-to-agent messages are read in their own panel; the log only shows that they happened.
  const [pair, setPair] = useState<PairTarget | null>(null);
  // The panel has no trigger of its own, so focus goes back to the indicator that opened it.
  const opener = useRef<HTMLElement | null>(null);
  const openPair = useCallback((target: PairTarget) => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setPair(target); }, []);
  const closePair = useCallback(() => {
    setPair(null);
    requestAnimationFrame(() => { if (opener.current?.isConnected) opener.current.focus(); opener.current = null; });
  }, []);
  const ctx = useMemo<RowContext>(() => ({ agent, agents, messages, openPair }), [agent, agents, messages, openPair]);

  const streaming = messages.some(m => m.streaming);
  const phase = current ? agentPhase(agent, agents, streaming) : null;
  const finished = !current || (agent.status !== 'working' && agent.status !== 'waiting');
  const { entries, activeRun } = useMemo(() => buildLog(messages, finished), [messages, finished]);
  // A peer run shows its own "working…" on its line.
  const status = phase?.kind === 'working' && !activeRun ? 'Working…' : phase?.kind === 'checking' ? phase.label : '';

  const last = messages.at(-1);
  const lastUserId = last?.role === 'user' && !last.fromAgent ? last.id : undefined;
  const place = `${agent.id}:${task ?? ''}`;
  const { scroller, content, onScroll, away, toBottom } = useFollow(place, lastUserId);

  const render = (m: Message) => <MessageRow message={m} ctx={ctx} />;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="relative min-h-0 min-w-0 flex-1">
        <div ref={scroller} onScroll={onScroll} tabIndex={0} role="region" aria-label={`Conversation with ${agent.name}`}
          className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pb-10 pt-6 [scrollbar-gutter:stable] sm:px-6[mask-image:linear-gradient(to_bottom,#000_calc(100%-40px),transparent)]">
          <div ref={content} role="log" aria-label="Messages" aria-relevant="additions" className="mx-auto flex min-w-0 max-w-180 flex-col gap-8 [overflow-wrap:anywhere] [&>*]:min-w-0">
            {!entries.length && !status && (
              <p className="py-16 text-center text-sm text-muted-foreground">{current ? `Nothing here yet. Write to ${agent.name} below to start this task.` : 'This task has no messages.'}</p>
            )}
            {entries.map(entry => {
              switch (entry.kind) {
                case 'separator': return <Separator key={entry.key}>{entry.label}</Separator>;
                case 'tools': return <ToolRun key={entry.key} messages={entry.messages} />;
                case 'peer-run': return <PeerRunRow key={entry.key} run={entry.run} active={entry.run === activeRun} ctx={ctx} renderMessage={m => render(m)} />;
                case 'peer-group': return <PeerGroupRow key={entry.key} messages={entry.messages} ctx={ctx} />;
                case 'message': return <MessageRow key={entry.key} message={entry.message} ctx={ctx} />;
              }
            })}
            {status && <StatusLine label={status} />}
          </div>
        </div>
        {away && (
          <Button variant="outline" size="default" type="button" onClick={toBottom} className={cn(ghostButton, 'absolute bottom-3 left-1/2 h-8 -translate-x-1/2 rounded-full shadow-sm')}>
            <ArrowDown aria-hidden className="size-3.5" />Jump to latest
          </Button>
        )}
      </div>
      <PairConversation agent={agent} target={pair} onClose={closePair} />
      {current ? <Composer key={`${agent.id}:${task ?? ''}`} agent={agent} agents={others} /> : <SwitchTask agent={agent} taskId={task!} />}
    </div>
  );
}

/** In place of the composer on a task that is not the agent's current one: messages always go to the current task. */
function SwitchTask({ agent, taskId }: { agent: Bot; taskId: string }) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const busy = agent.status === 'working' || agent.status === 'waiting';
  const go = () => {
    setPending(true); setError('');
    relay().switchTask(agent.id, taskId).catch(e => setError(errorText(e))).finally(() => setPending(false));
  };
  return (
    <div className="shrink-0 px-6 pb-5 pt-3">
      <div className="mx-auto flex max-w-190 flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3 text-[13px]">
        <p className="min-w-0 flex-1 text-muted-foreground">
          {busy ? `${agent.name} is busy with another task. Stop it or wait, then continue this one.` : `${agent.name} is on another task. Continue this one to write here.`}
        </p>
        <Button variant="default" size="default" type="button" className={solidButton} disabled={busy || pending} onClick={go}>Continue this task</Button>
        {error && <p role="alert" className="w-full text-danger">{error}</p>}
      </div>
    </div>
  );
}
