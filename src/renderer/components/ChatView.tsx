import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import type { AgentRef, AppState, Attachment, Bot, CheckpointInfo, Message, Project, SkillInfo, TaskWorkspaceChanges } from '../../shared/types';
import { ATTACHMENT_ACCEPT, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_TOTAL } from '../../shared/attachments';
import { Attachments, ComposerAttachments } from './Attachments';
import { toolStacks, visibleTool } from '../../shared/toolStacks';
import { displayTool, ToolActivityLine, ToolOutline } from './ToolActivity';
import { MAX_MENTIONS, mentionedAgents, mentionedProjects, mentionQuery, mentionSegments, projectMentionSegments, rankMentions } from '../../shared/mentions';
import { ATTACH_USAGE, commandsFor, leadingCommandToken, parseSlashCommand, rankCommands, slashQuery, TASK_USAGE, TICKET_USAGE, type LocalSlashCommand, type SlashCommand } from '../../shared/commands';
import { SkillProposalCard } from './Skills';
import { UiViewCard } from './UiView';
import { FormCardView, TableCardView } from './DataCards';
import { AudioCardView } from './AudioCard';
import { ImageCardView } from './ImageCard';
import { MemoryCard, MemoryEditor } from './Memory';
import { Modal } from './Modal';
import { approvalSummary, RequestPanel } from './RequestPanel';
import { accentFill, accentText, api, dayLabel, Icon, inkColor, neutralAccent } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { linkify, Markdown } from '../lib/markdown';
import { TaskSessions } from './TaskSessions';
import { Menu, type MenuItem as MenuItemType } from './Menu';
import { AskCard, SetupProposalCard } from './SetupCards';
import { MessageQueue } from './MessageQueue';
import { agentCommLabel, agentCommSummary, agentPhase, exchangeLine, pairFocus, pairHistory, peerRuns, reportOnExchange, type PeerRun } from '../../shared/agentPhase';

import { primaryWorkMessages, workHistory } from '../../shared/workLifecycle';

const GAP_FOR_TIMESTAMP = 60 * 60 * 1000;
/** Where the reader was in each chat/task ("agentId:taskId"), for the life of the window. */
const readerPlaces = new Map<string, { top: number; pinned: boolean }>();

interface Props {
  bot: Bot;
  messages: Message[];
  accentMode: 'bot' | 'blue';
  spellcheck: boolean;
  detailsOpen: boolean;
  onToggleDetails(): void;
  state: AppState;
  onViewSkill(id: string): void;
  onOpenBot(id: string): void;
  onReviewMemory(): void;
}

export function ChatView({ bot, messages, accentMode, spellcheck, detailsOpen, onToggleDetails, state, onViewSkill, onOpenBot, onReviewMemory }: Props) {
  const taskMessages = messages.filter(m => !m.sessionId || m.sessionId === bot.activeSessionId);
  messages = primaryWorkMessages(taskMessages, state.bots, state.messages);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const accent = accentMode === 'blue' ? 'var(--sand-fill-accent-bubble-user)' : accentFill(bot.avatar.color);
  const neutral = accentMode === 'bot' && neutralAccent(bot.avatar.color);
  const accentFg = accentMode === 'bot' ? accentText(bot.avatar.color) : undefined;

  // Stay pinned to the bottom whenever content grows (streaming, cards, reflow) unless the user scrolled up.
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current, content = inner.current;
    if (!el || !content) return;
    const ro = new ResizeObserver(() => { if (pinned.current) el.scrollTop = el.scrollHeight; });
    ro.observe(content);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const toBottom = () => { pinned.current = true; const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; };
  // Each chat and task remembers where the reader was: coming back restores that spot, or the bottom if they were
  // following along. (This view is reused across agents, so the key, not a remount, marks the switch.)
  const place = `${bot.id}:${bot.activeSessionId ?? ''}`;
  const [outline, setOutline] = useState<{ place: string; focusId: string } | null>(null);
  useEffect(() => setOutline(null), [place]);
  const placeRef = useRef(place);
  placeRef.current = place;
  useLayoutEffect(() => {
    const saved = readerPlaces.get(place), el = scroller.current;
    if (!saved || saved.pinned || !el) { toBottom(); return; }
    pinned.current = false;
    el.scrollTop = saved.top;
    lastTop.current = el.scrollTop;
  }, [place]);
  // Sending a message always jumps back to the bottom, even if the user had scrolled up.
  const last = messages[messages.length - 1];
  const lastUserId = last?.role === 'user' && !last.fromAgent ? last.id : undefined;
  const previousUser = useRef({ place, id: lastUserId });
  useLayoutEffect(() => {
    if (previousUser.current.place === place && lastUserId && previousUser.current.id !== lastUserId) toBottom();
    previousUser.current = { place, id: lastUserId };
  }, [place, lastUserId]);
  // Only an upward scroll unpins. Content growing between our scrollTop write and its (next-frame) scroll
  // event must not count as "the user scrolled away", or a large reply would stop the follow.
  const lastTop = useRef(0);
  const onScroll = (el: HTMLDivElement) => {
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) pinned.current = true;
    else if (el.scrollTop < lastTop.current - 1) pinned.current = false;
    lastTop.current = el.scrollTop;
    readerPlaces.set(placeRef.current, { top: el.scrollTop, pinned: pinned.current });
  };
  const phase = agentPhase(bot, state.bots, messages.some(m => m.streaming));

  // The conversation between this agent and another (Grok Bot's bot-to-bot chat), opened from an exchange line.
  const [pairOpen, setPair] = useState<{ place: string; peer: AgentRef; focus?: string } | null>(null);
  const pair = pairOpen?.place === place ? pairOpen : null;
  useEffect(() => setPair(null), [place]);
  const openPair = (peer: AgentRef, focus?: string) => setPair({ place, peer, focus });
  const closePair = () => {
    setPair(null);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.chat .composer__input')?.focus());
  };

  // Right-click on a chat bubble (Grok Bot's message actions, trimmed to what Relay supports).
  const [menu, setMenu] = useState<{ message: Message; anchor: HTMLElement; point: { x: number; y: number }; selection: string } | null>(null);
  const [remember, setRemember] = useState<string | null>(null);
  const [handoffDraft, setHandoffDraft] = useState<{ message?: string; targetName?: string } | null>(null);
  const otherAgents = state.bots.filter(b => b.id !== bot.id);
  const openMessageMenu = (message: Message, e: MouseEvent<HTMLElement>) => {
    const sel = window.getSelection();
    const selection = sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode) ? sel.toString() : '';
    e.preventDefault();
    setMenu({ message, anchor: e.currentTarget, point: { x: e.clientX, y: e.clientY }, selection });
  };
  const retryable = retryTarget(bot, messages);
  const menuItems = (m: Message, selection: string): MenuItemType[] => {
    const busy = bot.status === 'working' || bot.status === 'waiting';
    const retry = m.role === 'assistant' && retryable && retryable.answerIds.has(m.id);
    return [
      { icon: 'copy' as const, label: selection ? 'Copy' : 'Copy message', onSelect: () => { navigator.clipboard.writeText(selection || m.text); } },
      ...(state.settings.memory !== false ? [{ icon: 'brain' as const, label: 'Remember this…', onSelect: () => setRemember(selection || m.text) }] : []),
      ...(otherAgents.length ? [{ icon: 'arrow-left-right' as const, label: 'Hand off task to…', onSelect: () => setHandoffDraft({ message: (selection || m.text).trim() }) }] : []),
      ...(retry ? [{ separator: true } as const, { icon: 'rotate-ccw' as const, label: 'Retry', disabled: busy, hint: busy ? `${bot.name} is still working.` : 'Send your last message again',
        onSelect: () => { api().sendPrompt(bot.id, retryable!.prompt.text, retryable!.prompt.mentions?.map(a => a.id), retryable!.prompt.attachments?.map(a => a.id)); } }] : []),
    ];
  };

  const items: ReactElement[] = [];
  const runs = peerRuns(messages);
  const hidden = new Set(runs.flatMap(r => r.messages.map(m => m.id)));
  const anchors = new Map(runs.map(r => [r.anchor.id, r]));
  const activePeerRun = runs.find(r => r.messages.some(m => m.id === last?.id));
  let prevTs = 0;
  // Each peer's task-history link sits where its first lifecycle record would have been, so it scrolls with the chat.
  const order = new Map(taskMessages.map((m, i) => [m.id, i]));
  const workLinks = workLinkAnchors(bot, taskMessages, state);
  const flushWorkLinks = (before: number) => {
    while (workLinks.length && workLinks[0].index < before) {
      const { peer } = workLinks.shift()!;
      items.push(<WorkLink key={`work:${place}:${peer.id}`} peer={peer} state={state} onOpenPair={openPair} onOpenBot={onOpenBot} />);
    }
  };
  const entries = toolStacks(messages.filter(m => !hidden.has(m.id) || anchors.has(m.id)), new Set(anchors.keys()));
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const m = entry.kind === 'stack' ? entry.messages[0] : entry.message;
    const peerRun = anchors.get(m.id);
    if (hidden.has(m.id) && !peerRun) continue;
    flushWorkLinks(order.get(m.id) ?? -1);
    if (m.createdAt - prevTs > GAP_FOR_TIMESTAMP) items.push(<div key={'t' + m.id} className="timestamp">{dayLabel(m.createdAt)}</div>);
    prevTs = entry.kind === 'stack' ? entry.messages.at(-1)!.createdAt : m.createdAt;
    // Consecutive agent messages are one row (Grok Bot's agent-comm group); the agent's own text is never in it.
    if (m.role === 'peer') {
      const group = [m];
      // A handoff keeps its own row; the report that answers it starts the next one.
      for (let next = entries[i + 1]; !m.peer?.handoff && next?.kind === 'message' && next.message.role === 'peer' && !next.message.peer?.handoff; next = entries[i + 1]) { group.push(next.message); i++; }
      prevTs = group.at(-1)!.createdAt;
      items.push(<AgentCommRow key={m.id} messages={group} bot={bot} state={state} onOpenBot={onOpenBot} onOpenPair={openPair} />);
      continue;
    }
    if (entry.kind === 'stack') {
      items.push(<ToolActivityLine key={m.id} messages={entry.messages} onOpen={() => setOutline({ place, focusId: entry.messages.at(-1)!.id })} />); continue;
    }
    items.push(peerRun
      ? <PeerLine key={m.id} message={m} bot={bot} state={state} onOpenPair={openPair} run={peerRun} active={peerRun === activePeerRun} />
      : <MessageItem key={m.id} message={m} bot={bot} accent={accent} neutral={neutral} state={state} onViewSkill={onViewSkill} onOpenBot={onOpenBot} onReviewMemory={onReviewMemory} onMenu={openMessageMenu} onOpenPair={openPair} />);
  }
  flushWorkLinks(Infinity);
  // Typing dots mean composing; checking with another agent shows on its exchange line instead.
  if (phase.kind === 'working' && !activePeerRun) items.push(<div key="typing" className="typing"><span /><span /><span /></div>);
  const headerStatus = phase.kind === 'checking' || phase.kind === 'approval' ? phase.label : '';

  return (
    <section className="chat" style={{ ['--chat-accent' as string]: accent, ...(accentFg ? { ['--chat-accent-fg' as string]: accentFg } : {}) }}>
      <button className={'header-pill' + (detailsOpen ? ' is-open' : '')} inert={!!pair} aria-label={`View conversation details${headerStatus ? `. ${headerStatus}` : ''}`} onClick={onToggleDetails}>
        {/* Keyed by agent: a different agent gets its own avatar actor (seed, pose, reactions). */}
        <BotAvatar key={bot.id} bot={bot} messages={messages} size={24} />
        <span className="header-pill__name">{bot.name}</span>
        {headerStatus && <span key={headerStatus} className="header-pill__status">{headerStatus}</span>}
        <span className="header-pill__chevron" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
      </button>
      <TaskSessions key={bot.id} bot={bot} state={state} />
      {/* Stays mounted under the pair view, so closing it returns to the same reading position and draft. */}
      <div className="transcript" role="log" aria-label="Conversation transcript" ref={scroller} inert={!!pair}
        onScroll={e => onScroll(e.currentTarget)}>
        <div className="transcript__inner" ref={inner}>{items}</div>
      </div>
      <div className="chat__composer" inert={!!pair}>
        {bot.runtime === 'openai' && state.providers.openai.authMode === 'apiKey' && <div className="chat__billing">Using API key · billed separately</div>}
        <Composer key={place} bot={bot} agents={otherAgents} skills={state.skills} providers={state.providers} projects={state.projects} spellcheck={spellcheck} neutral={neutral} onStartHandoff={otherAgents.length ? targetName => setHandoffDraft({ targetName }) : undefined} />
      </div>
      {outline?.place === place && !pair && <ToolOutline key={place} agentName={bot.name} focusId={outline.focusId}
        messages={messages.filter(m => !hidden.has(m.id) && !anchors.has(m.id) && visibleTool(m))} onClose={() => setOutline(null)} />}
      {pair && <PairView key={pair.peer.id + (pair.focus ?? '')} bot={bot} peer={pair.peer} focus={pair.focus} state={state} onClose={closePair} onOpenBot={onOpenBot} />}
      {menu && <Menu anchor={menu.anchor} point={menu.point} placement="below-start" className="context-menu" width={200}
        items={menuItems(menu.message, menu.selection)} onClose={() => setMenu(null)} />}
      {remember !== null && (
        <Modal className="confirm-dialog remember-dialog" onClose={() => setRemember(null)} ariaLabel="Remember this">
          <h2 className="confirm-dialog__title">Remember this</h2>
          <p className="confirm-dialog__text">Saved as your own memory: every agent gets it when it's relevant, and only you can change it. Trim it to the fact worth keeping.</p>
          <MemoryEditor initialContent={remember.trim()} onDone={() => setRemember(null)} />
        </Modal>
      )}
      {handoffDraft !== null && (
        <HandoffDialog
          bot={bot}
          agents={otherAgents}
          messages={messages}
          seedMessage={handoffDraft.message}
          seedTarget={handoffDraft.targetName}
          onClose={() => setHandoffDraft(null)}
          onHandedOff={targetId => { setHandoffDraft(null); onOpenBot(targetId); }}
        />
      )}
    </section>
  );
}

/** The latest exchange the user can retry: their last prompt and the agent's answer bubbles after it. */
function retryTarget(bot: Bot, messages: Message[]): { prompt: Message; answerIds: Set<string> } | null {
  const i = messages.findLastIndex(m => m.role === 'user');
  const prompt = messages[i];
  if (!prompt || prompt.fromAgent) return null;
  const answerIds = new Set(messages.slice(i + 1).filter(m => m.role === 'assistant').map(m => m.id));
  return answerIds.size && bot.status !== 'working' ? { prompt, answerIds } : null;
}

function MessageItem({ message: m, bot, accent, neutral, state, onViewSkill, onOpenBot, onReviewMemory, onMenu, onOpenPair }: { message: Message; bot: Bot; accent: string; neutral: boolean; state: AppState; onViewSkill(id: string): void; onOpenBot(id: string): void; onReviewMemory(): void; onMenu(m: Message, e: MouseEvent<HTMLElement>): void; onOpenPair(peer: AgentRef, focus?: string): void }) {
  switch (m.role) {
    case 'user':
      // The exchange line already reads "Report from ● X" for a delivered report; a second line would repeat it.
      if (m.fromAgent) return reportOnExchange(m, state.messages[bot.id] ?? []) ? null : <PeerLine message={m} bot={bot} state={state} onOpenPair={onOpenPair} />;
      return <div className="msg msg--user"><div className="user-message" onContextMenu={e => onMenu(m, e)}>
        {!!m.attachments?.length && <Attachments files={m.attachments} />}
        {!!m.text && <div className={'bubble bubble--user' + (neutral ? ' is-neutral' : '')} style={{ background: accent, color: 'var(--chat-accent-fg, var(--sand-text-on-primary))' }}><MentionText text={m.text} mentions={m.mentions} bot={bot} state={state} /></div>}
      </div></div>;
    case 'peer':
      return null; // drawn by AgentCommRow
    case 'agent':
      return m.exchange ? <ExchangeLine message={m} state={state} onOpenBot={onOpenBot} onOpenPair={onOpenPair} /> : null;
    case 'assistant':
      return <div className="msg msg--bot" role="article"><div onContextMenu={e => { if (!m.streaming) onMenu(m, e); }} className={'bubble bubble--bot' + (m.streaming ? ' is-streaming' : '')}><Markdown text={m.text} /></div></div>;
    case 'event':
      if (m.workIndicator) return <details className="event-line work-status" data-assignment-id={m.workLifecycle?.assignmentId}>
        <summary aria-label={`Assignment status: ${m.text}`}>{m.text}</summary>
        <ol aria-label="Assignment transition diagnostics">{m.workIndicator.transitions.map(t => <li key={t.revision}>
          <time dateTime={new Date(t.createdAt).toISOString()}>{new Date(t.createdAt).toLocaleTimeString()}</time> {t.text}
        </li>)}</ol>
      </details>;
      return <div className="event-line">{m.text}</div>;
    case 'error':
      return <div className="msg msg--bot"><div className="bubble bubble--error"><Icon name="close" size={12} /> {m.text}</div></div>;
    case 'tool':
      if (!visibleTool(m)) return null;
      return <ToolCard message={m} />;
    case 'approval':
      return <ApprovalCard message={m} bot={bot} />;
    case 'skill':
      return <SkillProposalCard state={state} message={m} onView={onViewSkill} />;
    case 'ui':
      return m.ui ? <UiViewCard message={m} bot={bot} /> : null;
    case 'table':
      return m.table ? <TableCardView message={m} /> : null;
    case 'form':
      return m.form ? <FormCardView message={m} bot={bot} messages={state.messages[bot.id] ?? []} /> : null;
    case 'memory':
      return m.memory ? <MemoryCard message={m} bot={bot} onReview={onReviewMemory} /> : null;
    case 'question':
      return m.question ? <AskCard message={m} bot={bot} messages={state.messages[bot.id] ?? []} /> : null;
    case 'setup':
      return m.setup ? <SetupProposalCard message={m} bot={bot} /> : null;
    case 'audio':
      return m.audio ? <AudioCardView message={m} bot={bot} /> : null;
    case 'image':
      return m.image ? <ImageCardView message={m} bot={bot} /> : null;
  }
}

function ToolCard({ message: m }: { message: Message }) {
  const [open, setOpen] = useState(false);
  const t = displayTool(m.tool!);
  return (
    <div className="msg msg--bot">
      <div className={'tool-card is-' + t.status}>
        <button className="tool-card__head" onClick={() => setOpen(o => !o)} disabled={!t.output} aria-expanded={open}>
          <span className="tool-card__status">{t.status === 'running' ? <span className="spinner" /> : <Icon name={t.status === 'done' ? 'check' : 'close'} size={12} />}</span>
          <span className="tool-card__name">{t.name}</span>
          <span className="tool-card__detail">{t.detail}</span>
          {t.output && <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />}
        </button>
        {open && t.output && <pre className="tool-card__output">{t.output}</pre>}
      </div>
    </div>
  );
}

/**
 * The color a mention of `peer` is drawn in (Grok Bot: the mentioned agent's accent). On a bubble in the same
 * color, the name keeps the bubble's text color and stands out by weight alone.
 */
function mentionInk(peer: Bot | undefined, on?: Bot): string | undefined {
  if (!peer || (on && peer.avatar.color === on.avatar.color)) return undefined;
  return peer.avatar.color === 'gray' ? 'var(--sand-text-secondary)' : inkColor(peer.avatar.color);
}

/** A mention chip: the agent's avatar in place of the "@", then its name in its accent color. */
function MentionChip({ agent, state, on, text }: { agent: AgentRef; state: AppState; on?: Bot; text: string }) {
  const peer = state.bots.find(b => b.id === agent.id);
  return (
    <span className="mention" style={{ color: mentionInk(peer, on) }}>
      {/* The "@" stays in the text (invisible), for copying and screen readers. */}
      <span className="mention__avatar" aria-hidden><PeerAvatar state={state} agent={agent} size={14} /></span><span className="mention__at">@</span>{text.slice(1)}
    </span>
  );
}

/** User text with @mentions of agents drawn as chips, as in Grok Bot. Project mentions get a folder chip; URLs become links. */
function MentionText({ text, mentions, bot, state }: { text: string; mentions?: AgentRef[]; bot: Bot; state: AppState }) {
  const localProjects = state.projects.filter(p => !p.location);
  const plain = (value: string, key: string) => projectMentionSegments(value, localProjects).map((s, j) => s.project
    ? <span key={`${key}-${j}`} className="mention mention--project"><span className="mention__at">@</span>{s.text.slice(1)}</span> : linkify(s.text, `${key}-${j}`));
  if (!mentions?.length) return <>{plain(text, 'p')}</>;
  return <>{mentionSegments(text, mentions).map((s, i) => s.agent ? <MentionChip key={i} agent={s.agent} state={state} on={bot} text={s.text} /> : plain(s.text, `s${i}`))}</>;
}

/** A small avatar for another agent; an empty placeholder if that agent was deleted. */
function PeerAvatar({ state, agent, size }: { state: AppState; agent: AgentRef; size: number }) {
  const peer = state.bots.find(b => b.id === agent.id);
  return peer ? <BotAvatar bot={peer} messages={state.messages[peer.id]} size={size} /> : <span className="peer-avatar-missing" style={{ width: size, height: size }} />;
}

/** "● Bingo" inside an exchange line. */
function LineAgent({ state, agent }: { state: AppState; agent: AgentRef }) {
  const name = state.bots.find(b => b.id === agent.id)?.name ?? agent.name;
  return <span className="exchange-line__agent"><PeerAvatar state={state} agent={agent} size={16} /><b>{name}</b></span>;
}

/**
 * A message from another agent, in the chat of the agent it was sent to: one centred "Message from ● X" line
 * The whole answering run lives behind this line. Pending approval cards are reachable through Review.
 */
function PeerLine({ message: m, bot, state, onOpenPair, run, active = false }: { message: Message; bot: Bot; state: AppState; onOpenPair(peer: AgentRef, focus?: string): void; run?: PeerRun; active?: boolean }) {
  const [review, setReview] = useState(false);
  const from = run?.peer ?? m.fromAgent!;
  const name = state.bots.find(b => b.id === from.id)?.name ?? from.name;
  const approvals = run?.messages.filter(x => x.approval?.status === 'pending') ?? [];
  const working = active && (bot.status === 'working' || bot.status === 'waiting');
  const status = approvals.length ? 'needs your approval' : working ? 'working…' : '';
  const lead = run?.outgoing ? 'Messaged' : m.peerHandoff ? 'Task from' : 'Message from';
  const open = () => onOpenPair(from, run?.peer.exchangeId ? run.peer.exchangeId + (run.outgoing ? ':reply' : ':request')
    : pairFocus(pairHistory(state.messages, { id: bot.id, name: bot.name }, from), run?.outgoing ? bot.id : from.id, m.createdAt));
  return (
    <div className="exchange-line">
      <div className="exchange-line__group">
      <button className="exchange-line__row" onClick={open} aria-label={`${lead} ${name}${status ? ', ' + status : ''}. Open the conversation between ${bot.name} and ${name}`}>
        <span>{lead}</span><LineAgent state={state} agent={from} />
        {status && <span key={status} className={'exchange-line__status' + (approvals.length ? ' is-attention' : ' is-working')}>{status}</span>}
        <Icon name="chevron-right" size={12} className="exchange-line__chevron" />
      </button>
      {!!approvals.length && <button className="pill-button pill-button--small exchange-line__review" onClick={() => setReview(true)} aria-label={`Review ${bot.name}'s request`}>Review</button>}
      </div>
      {review && createPortal(<Modal className="confirm-dialog" ariaLabel={`Review ${bot.name}'s request`} onClose={() => setReview(false)}>
        <h2 className="confirm-dialog__title">{bot.name}'s requests</h2>
        {approvals.length ? approvals.map(x => <ApprovalCard key={x.id} message={x} bot={bot} />) : <p>No approvals waiting.</p>}
        <button className="pill-button" onClick={() => setReview(false)}>Close</button>
      </Modal>, document.body)}
    </div>
  );
}

/**
 * Consecutive messages between this agent and others, as one centred line (Grok Bot's agent-comm group). The text
 * opens in the pair view. A handoff is a line like any other ("Handed off task to ● X"); its checkpoint and ownership
 * are in the pair view and the receiving task. A sent message shows the other agent's state until it answers.
 */
function AgentCommRow({ messages, bot, state, onOpenBot, onOpenPair }: { messages: Message[]; bot: Bot; state: AppState; onOpenBot(id: string): void; onOpenPair(peer: AgentRef, focus?: string): void }) {
  const summary = agentCommSummary(messages);
  if (!summary) return null;
  const nameOf = (a: AgentRef) => state.bots.find(b => b.id === a.id)?.name ?? a.name;
  const lastMessage = messages.at(-1)!, target = lastMessage.peer!.agent;
  const handoff = messages.find(m => m.peer?.handoff);
  const failed = messages.filter(m => m.peer?.error);
  const label = summary.kind === 'single' && handoff
    ? `${summary.direction === 'in' ? 'Task from' : 'Handed off task to'} ${nameOf(summary.peer)}`
    : agentCommLabel(summary, nameOf);
  // Still waiting on the agent this one last wrote to: what it is doing now.
  const waited = lastMessage.peer!.direction === 'out' && bot.waitingOn?.some(a => a.id === target.id) ? state.bots.find(b => b.id === target.id) : undefined;
  const status = handoff?.peer?.handoff?.queued && handoff === lastMessage ? 'queued…'
    : waited?.status === 'waiting' ? 'needs your approval'
    : waited?.status === 'working' ? 'working…' : '';
  const [lead, ...rest] = label.split(` ${nameOf(target)}`);
  const peers = summary.kind === 'single' ? [summary.peer] : summary.peers;
  return (
    <div className={'exchange-line' + (failed.length ? ' is-error' : '')}>
      <div className="exchange-line__group">
        <button className="exchange-line__row" onClick={() => onOpenPair(target, messages[0].peer!.messageId)} aria-label={`${label}${status ? `, ${status}` : ''}. Open the conversation between ${bot.name} and ${nameOf(target)}`}>
          {summary.kind === 'single'
            ? <><span>{lead}</span><LineAgent state={state} agent={target} />{rest.join('')}</>
            : <><span>{label}</span>{peers.slice(0, 3).map(p => <span key={p.id} className="exchange-line__avatar"><PeerAvatar state={state} agent={p} size={16} /></span>)}</>}
          {status && <span key={status} className={'exchange-line__status' + (status === 'needs your approval' ? ' is-attention' : ' is-working')}>{status}</span>}
          <Icon name="chevron-right" size={12} className="exchange-line__chevron" />
        </button>
        {status === 'needs your approval' && waited && <button className="pill-button pill-button--small exchange-line__review" onClick={() => onOpenBot(waited.id)} aria-label={`Review ${waited.name}'s request`}>Review</button>}
      </div>
      {failed.map(m => <div key={m.id + ':error'} className="event-line pair-msg__error">Couldn’t deliver to {nameOf(m.peer!.agent)}: {m.peer!.error}</div>)}
    </div>
  );
}

function ExchangeLine({ message: m, state, onOpenBot, onOpenPair }: { message: Message; state: AppState; onOpenBot(id: string): void; onOpenPair(peer: AgentRef, focus?: string): void }) {
  const x = m.exchange!;
  const peer = state.bots.find(b => b.id === x.agent.id);
  const { name, status, working, needsYou, done, failed } = exchangeLine(x, peer);
  const asker = state.bots.find(b => b.id === m.botId)?.name ?? '';
  const label = (lead: string) => `${lead}. Open the conversation between ${asker} and ${name}`;
  const handoff = x.handoff;
  return (
    <div className={'exchange-line' + (failed ? ' is-error' : '')}>
      <div className="exchange-line__group">
        <button className="exchange-line__row" onClick={() => onOpenPair(x.agent, m.id + ':request')} aria-label={label(failed ? `Couldn't get an answer from ${name}` : `${handoff ? 'Handed off task to' : 'Messaged'} ${name}${status ? `, ${status}` : ''}`)}>
          <span>{failed ? 'Couldn’t get an answer from' : handoff ? 'Handed off task to' : 'Messaged'}</span><LineAgent state={state} agent={x.agent} />
          {/* Keyed by its text, so a status change fades in place. */}
          {status && !failed && <span key={status} className={'exchange-line__status' + (working ? ' is-working' : needsYou ? ' is-attention' : '')}>{status}</span>}
          <Icon name="chevron-right" size={12} className="exchange-line__chevron" />
        </button>
        {needsYou && peer && <button className="pill-button pill-button--small exchange-line__review" onClick={() => onOpenBot(peer.id)} aria-label={`Review ${name}'s request`}>Review</button>}
      </div>
      {done && (
        <button className="exchange-line__row is-reply" onClick={() => onOpenPair(x.agent, m.id + ':reply')} aria-label={label(`${handoff ? 'Report from' : 'Message from'} ${name}`)}>
          <span>{handoff ? 'Report from' : 'Message from'}</span><LineAgent state={state} agent={x.agent} />
          <Icon name="chevron-right" size={12} className="exchange-line__chevron" />
        </button>
      )}
    </div>
  );
}

/** One link per peer with private task history, placed at that peer's first lifecycle record (in transcript order). */
function workLinkAnchors(bot: Bot, messages: Message[], state: AppState): { peer: Bot; index: number }[] {
  const order = new Map(messages.map((m, i) => [m.id, i]));
  const first = new Map<string, { peer: Bot; index: number }>();
  for (const m of workHistory(messages, state.bots, state.messages)) {
    const owner = state.bots.find(b => b.id === m.workLifecycle?.ownerId);
    const session = owner?.sessions?.find(s => s.id === m.workLifecycle?.ownerSessionId);
    const peer = owner?.id === bot.id ? state.bots.find(b => b.id === session?.contract?.coordinatorId) : owner;
    const index = order.get(m.id) ?? Infinity;
    const seen = first.get(peer?.id ?? '');
    if (peer && peer.id !== bot.id && (!seen || index < seen.index)) first.set(peer.id, { peer, index });
  }
  return [...first.values()].sort((a, b) => a.index - b.index);
}

function WorkLink({ peer, state, onOpenPair, onOpenBot }: { peer: Bot; state: AppState; onOpenPair(peer: AgentRef): void; onOpenBot(id: string): void }) {
  const needsYou = (state.messages[peer.id] ?? []).some(m => m.role === 'approval' && m.approval?.status === 'pending' && (!m.sessionId || m.sessionId === peer.activeSessionId));
  return <nav className="exchange-line" aria-label={`Private task history with ${peer.name}`}><div className="exchange-line__group">
    <button className="exchange-line__row" onClick={() => onOpenPair(peer)}>Task history with {peer.name}<Icon name="chevron-right" size={12} /></button>
    {needsYou && <><span className="exchange-line__status is-attention">needs your approval</span><button className="pill-button pill-button--small exchange-line__review" onClick={() => onOpenBot(peer.id)}>Review</button></>}
  </div></nav>;
}

/**
 * The conversation between this agent and another (Grok Bot's "Bandit ⇄ Chilli" chat): read-only, every exchange
 * between the two, opened at the message whose line was clicked. Covers the chat until closed (Close chat or Esc).
 */
function PairView({ bot, peer, focus, state, onClose, onOpenBot }: { bot: Bot; peer: AgentRef; focus?: string; state: AppState; onClose(): void; onOpenBot(id: string): void }) {
  const other = state.bots.find(b => b.id === peer.id);
  const them: AgentRef = { id: peer.id, name: other?.name ?? peer.name };
  const me: AgentRef = { id: bot.id, name: bot.name };
  const history = pairHistory(state.messages, me, them);
  const updates = workHistory(state.messages[bot.id] ?? [], state.bots, state.messages).filter(m => {
    const w = m.workLifecycle;
    const owner = state.bots.find(b => b.id === w?.ownerId);
    const coordinator = owner?.sessions?.find(s => s.id === w?.ownerSessionId)?.contract?.coordinatorId;
    return (owner?.id === bot.id && coordinator === peer.id) || (owner?.id === peer.id && coordinator === bot.id);
  });
  const nameOf = (a: AgentRef) => state.bots.find(b => b.id === a.id)?.name ?? a.name;
  const view = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Opens at the clicked message (briefly highlighted), else at the newest one.
  useLayoutEffect(() => {
    const el = scroller.current; if (!el) return;
    const target = focus ? el.querySelector<HTMLElement>(`[data-pair-key="${CSS.escape(focus)}"]`) : null;
    if (target) { target.scrollIntoView({ block: 'center' }); target.classList.add('is-focused'); }
    else el.scrollTop = el.scrollHeight;
    view.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      // A dialog or menu on top handles its own Escape.
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.scrim, [role="menu"]')) return;
      e.preventDefault(); closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const items: ReactElement[] = [];
  let prevTs = 0;
  history.forEach((p, i) => {
    const gap = p.at - prevTs > GAP_FOR_TIMESTAMP;
    if (gap) items.push(<div key={'t' + p.key} className="timestamp">{dayLabel(p.at)}</div>);
    prevTs = p.at;
    const prev = history[i - 1], next = history[i + 1];
    // A group is one sender's run of messages: the name above the first, the avatar beside the last.
    const first = gap || prev?.from.id !== p.from.id || !!prev?.pending || !!prev?.error;
    const last = !next || next.from.id !== p.from.id || next.at - p.at > GAP_FOR_TIMESTAMP || !!p.pending || !!p.error;
    const sender = state.bots.find(b => b.id === p.from.id);
    if (first) items.push(<div key={'n' + p.key} className="pair-msg__name" style={{ color: sender && !neutralAccent(sender.avatar.color) ? inkColor(sender.avatar.color) : undefined }}>{nameOf(p.from)}</div>);
    items.push(
      <div key={p.key} className={'pair-msg' + (last ? ' is-last' : '')} data-pair-key={p.key}>
        <span className="pair-msg__avatar">{last && <PeerAvatar state={state} agent={p.from} size={20} />}</span>
        <div className="bubble bubble--bot"><Markdown text={p.text} /></div>
      </div>,
    );
    const asked = p.from.id === bot.id ? them : me;
    if (p.pending) items.push(
      <div key={p.key + ':pending'} className="pair-msg is-last pair-msg--pending">
        <span className="pair-msg__avatar"><PeerAvatar state={state} agent={asked} size={20} /></span>
        <div className="typing" role="status" aria-label={`${nameOf(asked)} is working`}><span /><span /><span /></div>
      </div>,
    );
    if (p.error) items.push(<div key={p.key + ':error'} className="event-line pair-msg__error">{p.error}</div>);
  });

  return (
    <div className="pair-view" ref={view} tabIndex={-1} role="dialog" aria-label={`Conversation between ${bot.name} and ${them.name}`}>
      <div className="header-pill header-pill--pair">
        <BotAvatar bot={bot} size={24} />
        <span className="header-pill__name">{bot.name}</span>
        <Icon name="arrow-left-right" size={14} className="header-pill__swap" />
        <button className="header-pill__peer" disabled={!other} onClick={() => other && onOpenBot(other.id)} title={other ? `Open ${them.name}'s chat` : `${them.name} is no longer on the team`}>
          <PeerAvatar state={state} agent={them} size={24} />
          <span className="header-pill__name">{them.name}</span>
        </button>
      </div>
      <div className="transcript pair-view__transcript" ref={scroller} role="log" aria-label={`Messages between ${bot.name} and ${them.name}`}>
        <div className="transcript__inner">
          {items.length ? items : <div className="event-line">{bot.name} and {them.name} haven’t messaged each other yet.</div>}
          {!!updates.length && <details className="event-line work-status"><summary>Task update history</summary><ol aria-label="Assignment transition diagnostics">{updates.map(m => <li key={m.id}><time dateTime={new Date(m.createdAt).toISOString()}>{new Date(m.createdAt).toLocaleTimeString()}</time> {m.text}</li>)}</ol></details>}
        </div>
      </div>
      <div className="pair-view__footer">
        <button className="pill-button" onClick={onClose}>Close chat</button>
      </div>
    </div>
  );
}

export function ApprovalCard({ message: m, bot }: { message: Message; bot: Pick<Bot, 'id' | 'name'> }) {
  const a = m.approval!;
  return (
    <div className="msg msg--bot">
      <RequestPanel className="request-panel--chat" agentId={bot.id} agentName={bot.name} summary={approvalSummary(bot.name, a.title)} approval={a} />
    </div>
  );
}

function ipcError(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
}

/** Codex, Claude Code, and account sign-in can call load_skill. API-key agents cannot. */
function canUseSkills(bot: Bot, providers: AppState['providers']): boolean {
  switch (bot.runtime) {
    case 'codex':
    case 'claude-code':
      return true;
    case 'openai':
    case 'anthropic':
      return providers[bot.runtime].authMode !== 'apiKey';
    case 'xai':
    case 'muse':
      return false;
    default: {
      const unknown: never = bot.runtime;
      return unknown;
    }
  }
}

/** Exact name, then a unique prefix. Several prefix matches let the dialog ask. */
function handoffTarget(agents: Bot[], arg: string): Bot | 'several' | undefined {
  const q = arg.trim().toLowerCase();
  const exact = agents.find(agent => agent.name.toLowerCase() === q);
  if (exact) return exact;
  const matches = agents.filter(agent => agent.name.toLowerCase().startsWith(q));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) return 'several';
  return undefined;
}

function Composer({ bot, agents, skills, providers, projects, spellcheck, neutral, onStartHandoff }: { bot: Bot; agents: Bot[]; skills: SkillInfo[]; providers: AppState['providers']; projects: AppState['projects']; spellcheck: boolean; neutral: boolean; onStartHandoff?(targetName?: string): void }) {
  const draftKey = `relay-draft:${bot.id}:${bot.activeSessionId ?? ''}`;
  const attachmentKey = draftKey + ':attachments';
  const readFiles = (): Attachment[] => {
    try { const value = JSON.parse(localStorage.getItem(attachmentKey) ?? '[]'); return Array.isArray(value) ? value : []; } catch { return []; }
  };
  const [files, setFiles] = useState<Attachment[]>(readFiles);
  const saveFiles = (value: Attachment[]) => {
    localStorage.setItem(attachmentKey, JSON.stringify(value));
    window.dispatchEvent(new CustomEvent('relay-attachments', { detail: attachmentKey }));
  };
  const [importing, setImporting] = useState(false);
  const importPending = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [dropTarget, setDropTarget] = useState<HTMLElement | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [text, setDraft] = useState(() => localStorage.getItem(draftKey) ?? '');
  const setText = (value: string) => { localStorage.setItem(draftKey, value); setDraft(value); };
  const sending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(''), 4000); return () => clearTimeout(t); }, [notice]);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  /** A mention or slash query the user dismissed (Escape or leaving the field). */
  const [dismissed, setDismissed] = useState<{ kind: 'mention' | 'slash'; at: number } | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const busy = bot.status === 'working' || bot.status === 'waiting';
  // Local projects the user trusted; the main process re-validates trust when binding and on every use.
  const trustedProjects = projects.filter(p => !p.location && p.folderTrust);
  const taskSession = bot.sessions?.find(s => s.id === bot.activeSessionId);
  const taskProject = projects.find(p => p.id === taskSession?.trustedProjectId);
  const worktreeMode = taskSession?.workspaceMode === 'worktree';
  const worktree = worktreeMode && taskSession?.workspace?.mode === 'git-worktree' ? taskSession.workspace : undefined;
  const [reviewing, setReviewing] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const setTaskProject = (projectId: string | null, mode: 'shared' | 'worktree' = 'shared') => { setError(''); api().setTaskProject(bot.id, projectId, mode).catch(e => setError(ipcError(e))); };

  const addFiles = async (incoming: File[]) => {
    if (!incoming.length || importPending.current) return;
    importPending.current = true; setImporting(true); setError('');
    try {
      const existing = readFiles();
      if (incoming.length + existing.length > MAX_ATTACHMENTS) throw new Error(`Attach up to ${MAX_ATTACHMENTS} files per message.`);
      if (incoming.some(file => !file.size || file.size > MAX_ATTACHMENT_BYTES)) throw new Error('Files must be between 1 byte and 20 MB. Folders are not supported.');
      if (incoming.reduce((n, f) => n + f.size, existing.reduce((n, f) => n + f.size, 0)) > MAX_ATTACHMENT_TOTAL) throw new Error('Attach at most 50 MB per message.');
      const uploads = await Promise.all(incoming.map(async file => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })));
      const added = await api().importAttachments(uploads);
      saveFiles([...readFiles(), ...added]);
      if (mounted.current) ref.current?.focus();
    } catch (e) { if (mounted.current) setError((e as Error).message); }
    finally { importPending.current = false; if (mounted.current) setImporting(false); }
  };

  useEffect(() => {
    const update = (e: Event) => { if ((e as CustomEvent<string>).detail === attachmentKey) setFiles(readFiles()); };
    window.addEventListener('relay-attachments', update);
    return () => window.removeEventListener('relay-attachments', update);
  }, [attachmentKey]);

  // Other parts of the chat can start a message for the user to finish (e.g. "Ask for changes" on a view).
  useEffect(() => {
    const compose = (e: Event) => {
      const { botId, text: start } = (e as CustomEvent<{ botId: string; text: string }>).detail;
      if (botId !== bot.id) return;
      setText(start);
      requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(start.length, start.length); } });
    };
    window.addEventListener('relay-compose', compose);
    return () => window.removeEventListener('relay-compose', compose);
  });

  // Listen on the whole conversation, including the transcript; normal text drags keep their browser behavior.
  useEffect(() => {
    const chat = ref.current?.closest<HTMLElement>('.chat');
    if (!chat) return;
    setDropTarget(chat);
    let depth = 0;
    const isFile = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const available = () => !chat.querySelector('.chat__composer[inert]');
    const reset = () => { depth = 0; setDragging(false); };
    const enter = (e: DragEvent) => { if (isFile(e) && available()) { e.preventDefault(); depth++; setDragging(true); } };
    const over = (e: DragEvent) => { if (isFile(e)) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = available() ? 'copy' : 'none'; } };
    const leave = (e: DragEvent) => { if (isFile(e) && --depth <= 0) reset(); };
    const drop = (e: DragEvent) => {
      if (!isFile(e)) return;
      e.preventDefault(); reset();
      if (!available()) return;
      if (Array.from(e.dataTransfer?.items ?? []).some(item => item.webkitGetAsEntry()?.isDirectory)) { setError('Folders are not supported. Attach individual files instead.'); return; }
      void addFiles(Array.from(e.dataTransfer?.files ?? []));
    };
    const escape = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') reset(); };
    chat.addEventListener('dragenter', enter); chat.addEventListener('dragover', over);
    chat.addEventListener('dragleave', leave); chat.addEventListener('drop', drop);
    window.addEventListener('dragend', reset); window.addEventListener('drop', reset); window.addEventListener('blur', reset); window.addEventListener('keydown', escape);
    return () => {
      chat.removeEventListener('dragenter', enter); chat.removeEventListener('dragover', over);
      chat.removeEventListener('dragleave', leave); chat.removeEventListener('drop', drop);
      window.removeEventListener('dragend', reset); window.removeEventListener('drop', reset); window.removeEventListener('blur', reset); window.removeEventListener('keydown', escape);
    };
  }, [attachmentKey]);

  useEffect(() => {
    const compose = (event: Event) => {
      const detail = (event as CustomEvent<{ botId: string; text: string }>).detail;
      if (detail.botId !== bot.id) return;
      setText(detail.text); setCaret(detail.text.length); setError('');
      requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(detail.text.length, detail.text.length); });
    };
    window.addEventListener('relay-compose', compose);
    return () => window.removeEventListener('relay-compose', compose);
  }, [bot.id]);

  const syncBackdrop = () => {
    const el = ref.current, bd = backdrop.current; if (!el || !bd) return;
    bd.style.width = el.clientWidth + 'px';
    bd.scrollTop = el.scrollTop;
  };
  useEffect(() => { ref.current?.focus(); }, [bot.id, bot.activeSessionId]);
  // Window or panel resizes change the textarea width without a text change; keep the backdrop in step.
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const observer = new ResizeObserver(syncBackdrop); observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    el.style.height = '20px';
    el.style.height = Math.min(el.scrollHeight, 200) + 'px';
    syncBackdrop();
  }, [text]);

  // ---- @mentions and /commands. "@" lists agents; "/" at the start of the draft lists commands. ----
  const commands = useMemo(() => commandsFor(canUseSkills(bot, providers) ? skills.filter(skill => skill.status === 'active' && (bot.skills ?? []).includes(skill.id)) : []), [skills, bot, providers]);
  const query = mentionQuery(text, caret);
  const slash = slashQuery(text, caret);
  const localProjects = useMemo(() => projects.filter(p => !p.location), [projects]);
  type MentionRow = { kind: 'agent'; agent: Bot } | { kind: 'project'; project: Project };
  const mentionCandidates = useMemo(() => [
    ...agents.map(a => ({ id: a.id, name: a.name, label: a.label, row: { kind: 'agent', agent: a } as MentionRow })),
    ...localProjects.map(p => ({ id: p.id, name: p.name, label: 'Project', row: { kind: 'project', project: p } as MentionRow })),
  ], [agents, localProjects]);
  const rows = useMemo(() => (query ? rankMentions(mentionCandidates, query.query).slice(0, 50).map(c => c.row) : []), [mentionCandidates, query?.query]);
  const slashRows = useMemo(() => (slash ? rankCommands(commands, slash.query).slice(0, 50) : []), [commands, slash?.query]);
  // Names can contain spaces, so the mention list stays open across spaces while something matches; "No matches" only for one word.
  const mentionOpen = !!query && !(dismissed?.kind === 'mention' && dismissed.at === query.start) && (rows.length > 0 || !/\s/.test(query.query));
  const slashOpen = !!slash && !(dismissed?.kind === 'slash' && dismissed.at === slash.start);
  const index = Math.min(active, Math.max(rows.length - 1, 0));
  const slashIndex = Math.min(active, Math.max(slashRows.length - 1, 0));
  const mentioned = useMemo(() => mentionedAgents(text, agents), [text, agents]);
  const projectMentions = useMemo(() => mentionedProjects(text, localProjects), [text, localProjects]);
  const commandToken = leadingCommandToken(text, commands);
  const commandBody = commandToken ? text.slice(commandToken.end) : text;
  useEffect(() => setActive(0), [query?.start, query?.query, slash?.start, slash?.query]);

  const trackCaret = () => { const el = ref.current; if (el) setCaret(el.selectionStart ?? el.value.length); };
  const pickName = (name: string) => {
    if (!query) return;
    const insert = `@${name} `;
    const next = text.slice(0, query.start) + insert + text.slice(caret).replace(/^ /, '');
    const at = query.start + insert.length;
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(at, at); } });
  };
  const pickRow = (row: MentionRow) => pickName(row.kind === 'agent' ? row.agent.name : row.project.name);
  const pickCommand = (command: SlashCommand) => {
    if (!slash) return;
    const insert = `/${command.name} `;
    const next = text.slice(0, slash.start) + insert + text.slice(caret).replace(/^ /, '');
    const at = slash.start + insert.length;
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(at, at); } });
  };

  /** "/ticket Fix the sidebar" files a ticket in the Inbox, linked to this chat, instead of messaging the agent. */
  const capture = (title: string) => {
    if (!title) { setError(TICKET_USAGE); return; }
    sending.current = true;
    const projectId = bot.sessions?.find(s => s.id === bot.activeSessionId)?.projectId;
    api().captureTicket(title, projectId, bot.activeSessionId ? { botId: bot.id, sessionId: bot.activeSessionId } : undefined)
      .then(t => { setText(''); setError(''); setNotice(`Captured ${t.key} in the Inbox.`); }, e => setError(ipcError(e)))
      .finally(() => { sending.current = false; });
  };

  const runLocal = (command: LocalSlashCommand, arg: string) => {
    switch (command.name) {
      case 'ticket':
        capture(arg);
        return;
      case 'task':
        if (arg) { setError(TASK_USAGE); return; }
        if (busy) { setError('Stop this agent before starting a new task.'); return; }
        sending.current = true;
        api().startTask(bot.id, false).then(() => { setText(''); setError(''); }, e => { if (mounted.current) setError(ipcError(e)); }).finally(() => { sending.current = false; });
        return;
      case 'handoff': {
        if (!onStartHandoff) { setError('No other agent to hand off to.'); return; }
        if (!arg) { onStartHandoff(); setText(''); setError(''); return; }
        const target = handoffTarget(agents, arg);
        if (!target) { setError(`No agent named ${arg}.`); return; }
        onStartHandoff(target === 'several' ? undefined : target.name);
        setText(''); setError('');
        return;
      }
      case 'attach':
        if (arg) { setError(ATTACH_USAGE); return; }
        if (importing) return;
        setText(''); setError('');
        picker.current?.click();
        return;
      default: {
        const unknown: never = command.name;
        setError(`Unknown command /${unknown}.`);
      }
    }
  };

  const send = () => {
    const parsed = parseSlashCommand(text, commands);
    if (parsed?.command.kind === 'local') {
      if (!sending.current) runLocal(parsed.command, parsed.arg);
      return;
    }
    const t = text.trim();
    if ((!t && !files.length) || sending.current || importPending.current) return;
    if (mentioned.length > MAX_MENTIONS) { setError(`Mention up to ${MAX_MENTIONS} agents in one message.`); return; }
    if (projectMentions.length > 1) { setError('Mention one project in one message.'); return; }
    // A @project mention binds this task to that project before the message is submitted,
    // so the run gets its worktree, area claim and boundary checks from the first turn.
    const projectMention = projectMentions[0];
    if (projectMention && taskSession?.projectId !== projectMention.id) {
      sending.current = true;
      api().setTaskProject(bot.id, projectMention.id).then(() => { sending.current = false; submit(); },
        e => { sending.current = false; if (mounted.current) setError(ipcError(e)); });
      return;
    }
    submit();
  };
  const submit = () => {
    const t = text.trim();
    if ((!t && !files.length) || sending.current || importPending.current) return;
    sending.current = true;
    const submitted = text;
    const submittedFiles = files;
    setText(''); saveFiles([]); setError(''); setDismissed(null);
    api().submitPrompt(bot.id, t, mentioned.map(a => a.id), files.map(f => f.id)).catch(e => {
      // A later draft must survive a failed submission, including when this composer has unmounted.
      const later = localStorage.getItem(draftKey) ?? '';
      const restored = submitted + (later ? '\n' + later : '');
      localStorage.setItem(draftKey, restored);
      const laterFiles = readFiles();
      saveFiles([...submittedFiles, ...laterFiles.filter(a => !submittedFiles.some(f => f.id === a.id))]);
      if (mounted.current) { setError((e as Error).message); setDraft(restored); }
    }).finally(() => { sending.current = false; });
  };
  const onKey = (e: KeyboardEvent) => {
    // Backspace at the end of a mention turns it back into "@" with the list open, rather than eating its name
    // one letter at a time (Grok Bot's mention pill).
    const el = ref.current;
    if (e.key === 'Backspace' && el && el.selectionStart === el.selectionEnd && !e.nativeEvent.isComposing && !e.ctrlKey && !e.altKey) {
      let at = 0;
      const chip = mentionSegments(text, agents).find(s => { at += s.text.length; return s.agent && at === el.selectionStart; });
      if (chip) {
        e.preventDefault();
        const start = el.selectionStart - chip.text.length;
        setText(text.slice(0, start) + '@' + text.slice(el.selectionStart));
        setCaret(start + 1); setDismissed(null);
        requestAnimationFrame(() => ref.current?.setSelectionRange(start + 1, start + 1));
        return;
      }
    }
    if (slashOpen && !e.nativeEvent.isComposing) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && slashRows.length) {
        e.preventDefault();
        setActive((slashIndex + (e.key === 'ArrowDown' ? 1 : -1) + slashRows.length) % slashRows.length);
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && slashRows.length && !e.shiftKey) { e.preventDefault(); pickCommand(slashRows[slashIndex]); return; }
      if (e.key === 'Escape' && slash) { e.preventDefault(); setDismissed({ kind: 'slash', at: slash.start }); return; }
    } else if (mentionOpen && !e.nativeEvent.isComposing) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
        e.preventDefault();
        setActive((index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && rows.length && !e.shiftKey) { e.preventDefault(); pickRow(rows[index]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setDismissed({ kind: 'mention', at: query!.start }); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
  };
  const listId = slashOpen ? `command-list-${bot.id}` : `mention-list-${bot.id}`;

  return (
    <div className="composer-wrap">
      <input ref={picker} type="file" multiple accept={ATTACHMENT_ACCEPT} hidden aria-label="Choose attachments" onChange={e => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
      {dragging && dropTarget && createPortal(<div className="chat-drop-overlay" role="status"><div><Icon name="paperclip" size={32} /><strong>Drop files to attach</strong><span>Images, PDFs, and text files</span></div></div>, dropTarget)}
      {error && <p role="alert" className="skills-tab__error">{error}</p>}
      {notice && <p role="status" className="attachment-status">{notice}</p>}
      {taskProject && <div className="task-project" role="status">
        <span className="chip" title={worktree?.worktreePath ?? taskProject.folderTrust?.root ?? taskProject.path}>
          <Icon name={worktreeMode ? 'git-branch' : 'folder'} size={12} />{taskProject.name}{taskProject.folderTrust ? ' · trusted' : ' · not trusted'}
          {worktreeMode && (worktree ? ` · worktree ${worktree.branch?.replace('relay/task/', '').slice(0, 7)}` : ' · worktree on next run')}
        </span>
        {worktree && <button className="text-button task-project__review" onClick={() => setReviewing(true)}>Review changes</button>}
        {taskProject.folderTrust && <button className="text-button task-project__checkpoints" onClick={() => setRollingBack(true)}>Checkpoints</button>}
        <button className="icon-button icon-button--ghost task-project__remove" disabled={busy} aria-label={`Stop working in ${taskProject.name} for this task`} title="Stop working in this project for this task" onClick={() => setTaskProject(null)}><Icon name="close" size={12} /></button>
      </div>}
      {importing && <p className="attachment-status" role="status">Adding files…</p>}
      {slashOpen && (
        <div className="mention-menu" role="listbox" id={listId} aria-label="Commands">
          {slashRows.length ? slashRows.map((command, i) => (
            <button type="button" key={command.kind + command.name} id={`${listId}-${i}`} role="option" aria-selected={i === slashIndex} tabIndex={-1}
              className={'mention-menu__row' + (i === slashIndex ? ' is-active' : '')}
              onMouseDown={e => e.preventDefault()} onMouseMove={() => i !== slashIndex && setActive(i)} onClick={() => pickCommand(command)}>
              <span className="mention-menu__name">/{command.name}</span>
              <span className="mention-menu__sub">{command.description}</span>
            </button>
          )) : (
            <div className="mention-menu__empty">{`No matches for \u201c${slash!.query}\u201d`}</div>
          )}
        </div>
      )}
      {mentionOpen && !slashOpen && (
        <div className="mention-menu" role="listbox" id={listId} aria-label="Mention">
          {rows.length ? rows.map((row, i) => row.kind === 'project' ? (
            <button type="button" key={row.project.id} id={`${listId}-${i}`} role="option" aria-selected={i === index} tabIndex={-1}
              className={'mention-menu__row' + (i === index ? ' is-active' : '')}
              onMouseDown={e => e.preventDefault()} onMouseMove={() => i !== index && setActive(i)} onClick={() => pickRow(row)}>
              <span className="mention-menu__project-icon"><Icon name="folder" size={14} /></span>
              <span className="mention-menu__name">{row.project.name}</span>
              <span className="mention-menu__sub">Project · {row.project.path}</span>
            </button>
          ) : (
            <button type="button" key={row.agent.id} id={`${listId}-${i}`} role="option" aria-selected={i === index} tabIndex={-1}
              className={'mention-menu__row' + (i === index ? ' is-active' : '')}
              onMouseDown={e => e.preventDefault()} onMouseMove={() => i !== index && setActive(i)} onClick={() => pickRow(row)}>
              <BotAvatar bot={row.agent} size={16} />
              <span className="mention-menu__name">{row.agent.name}</span>
              {row.agent.label && <span className="mention-menu__sub">{row.agent.label}</span>}
              {(row.agent.status === 'working' || row.agent.status === 'waiting') && <span className="mention-menu__busy">Busy</span>}
            </button>
          )) : (
            <div className="mention-menu__empty">{query!.query.trim() ? `No matches for \u201c${query!.query.trim()}\u201d` : 'Nothing to mention yet'}</div>
          )}
        </div>
      )}
      <div className="composer-stack">
      <MessageQueue bot={bot} agents={agents} />
      <div className={'composer' + (text.includes('\n') || text.length > 80 ? ' is-expanded' : '') + (files.length ? ' has-attachments' : '')}>
        {!!files.length && <ComposerAttachments files={files} onRemove={id => saveFiles(readFiles().filter(f => f.id !== id))} />}
        <button className="composer__plus" aria-label="Composer actions" onClick={e => setMenu(e.currentTarget)}><Icon name="plus" size={14} /></button>
        <div className="composer__field">
          {/* Draws the text, with mentions highlighted, under the textarea (whose own text is transparent). */}
          <div className="composer__backdrop" ref={backdrop} aria-hidden>
            {commandToken && <>{text.slice(0, commandToken.start)}<span className="composer__command">{text.slice(commandToken.start, commandToken.end)}</span></>}
            {mentionSegments(commandBody, agents).map((s, i) => {
              const peer = s.agent && agents.find(a => a.id === s.agent!.id);
              // The avatar is drawn over the "@", which keeps its width so the caret lines up with the textarea's text.
              return peer ? (
                <span key={i} className="mention composer__mention" style={{ color: mentionInk(peer) }}>
                  <span className="mention__avatar"><BotAvatar bot={peer} size={14} /></span><span className="mention__at">@</span>{s.text.slice(1)}
                </span>
              ) : projectMentionSegments(s.text, localProjects).map((p, j) => p.project
                ? <span key={`${i}-${j}`} className="mention mention--project composer__mention">{p.text}</span> : p.text);
            })}{'\u200b'}
          </div>
          <textarea ref={ref} className="composer__input" aria-label="Prompt" placeholder={`Message ${bot.name}`} rows={1}
            role="combobox" aria-expanded={slashOpen || mentionOpen} aria-controls={slashOpen || mentionOpen ? listId : undefined} aria-autocomplete="list"
            aria-activedescendant={slashOpen && slashRows.length ? `${listId}-${slashIndex}` : mentionOpen && rows.length ? `${listId}-${index}` : undefined}
            spellCheck={spellcheck} value={text}
            onChange={e => { setText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); }}
            onSelect={trackCaret} onKeyDown={onKey} onScroll={syncBackdrop}
            onPaste={e => { const pasted = Array.from(e.clipboardData.files); if (pasted.length) { e.preventDefault(); void addFiles(pasted); } }}
            onBlur={() => setDismissed(slash ? { kind: 'slash', at: slash.start } : query ? { kind: 'mention', at: query.start } : null)} onFocus={() => setDismissed(null)} />
        </div>
        <div className="composer__right">
          {busy && <button className="round-28 round-28--accent" aria-label="Stop" title="Stop" onClick={() => api().interrupt(bot.id)}><span className="stop-square" /></button>}
          {text.trim() || files.length ? (
            <button disabled={importing} className={'round-28 round-28--accent' + (neutral ? ' is-neutral' : '')} aria-label={busy || bot.queue?.length || bot.queuePaused ? "Queue message" : "Send message"} title={busy || bot.queue?.length || bot.queuePaused ? "Queue message" : "Send message"} onClick={send}><Icon name="arrow-up" size={14} /></button>
          ) : !busy ? (
            <>
              <button className="round-28 round-28--secondary" aria-label="Start voice input" title="Voice input isn't available in this build" disabled><Icon name="mic" size={14} /></button>
              <button className={'round-28 round-28--accent' + (neutral ? ' is-neutral' : '')} aria-label="Start voice chat" title="Voice chat isn't available in this build" disabled><Icon name="waveform" size={14} /></button>
            </>
          ) : null}
        </div>
      </div>
      </div>
      {reviewing && worktree && <WorktreeDialog bot={bot} busy={busy} onClose={() => setReviewing(false)} />}
      {rollingBack && <CheckpointsDialog bot={bot} busy={busy} onClose={() => setRollingBack(false)} />}
      {menu && (
        <Menu anchor={menu} placement="above-start" onClose={() => setMenu(null)} items={[
          { icon: 'paperclip', label: 'Attach files', disabled: importing, onSelect: () => picker.current?.click() },
          { icon: 'pencil-square', label: 'New task', onSelect: () => api().startTask(bot.id, false), disabled: busy },
          ...trustedProjects.flatMap(p => {
            const isolate = !p.location && p.isolateAgentTasks !== false;
            const here = p.id === taskProject?.id;
            const locked = busy || !!worktree;
            if (isolate) return [
              ...(!here || !worktreeMode ? [{ icon: 'git-branch' as const, label: `Work in ${p.name}`, disabled: locked, onSelect: () => setTaskProject(p.id, 'worktree') }] : []),
              ...(!here || worktreeMode ? [{ icon: 'folder' as const, label: `Work in the shared ${p.name} folder`, disabled: locked, onSelect: () => setTaskProject(p.id, 'shared') }] : []),
            ];
            return [
              ...(!here || worktreeMode ? [{ icon: 'folder' as const, label: `Work in ${p.name}`, disabled: locked, onSelect: () => setTaskProject(p.id, 'shared') }] : []),
              ...(!here || !worktreeMode ? [{ icon: 'git-branch' as const, label: `Work in a ${p.name} worktree`, disabled: locked, onSelect: () => setTaskProject(p.id, 'worktree') }] : []),
            ];
          }),
          ...(onStartHandoff ? [{ icon: 'arrow-left-right' as const, label: 'Hand off task to…', onSelect: onStartHandoff }] : []),
        ]} />
      )}
    </div>
  );
}

/** Shadow snapshots taken before each turn (docs/checkpoints.md). Only the user rolls back; the current state is snapshotted first. */
function CheckpointsDialog({ bot, busy, onClose }: { bot: Bot; busy: boolean; onClose(): void }) {
  const [checkpoints, setCheckpoints] = useState<CheckpointInfo[] | null>(null);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState('');
  const load = () => api().listTaskCheckpoints(bot.id).then(setCheckpoints, e => setError(ipcError(e)));
  useEffect(() => { void load(); }, [bot.id]);
  const rollBack = async (c: CheckpointInfo) => {
    setPending(true); setError(''); setDone('');
    try { await api().restoreTaskCheckpoint(bot.id, c.id); setDone(`Rolled back to “${c.label}”. The state before the rollback was saved as a checkpoint.`); setConfirming(null); await load(); }
    catch (e) { setError(ipcError(e)); }
    finally { setPending(false); }
  };
  return (
    <Modal className="role-dialog worktree-dialog" ariaLabel="Task checkpoints" onClose={onClose}>
      <div className="role-dialog__content">
        <div className="role-dialog__head">
          <h2>Checkpoints</h2>
          <button className="icon-button icon-button--ghost" aria-label="Close checkpoints" onClick={onClose}><Icon name="close" /></button>
        </div>
        <p className="role-dialog__note">Relay snapshots this task’s folder before each turn in a hidden repository. Your Git history isn’t touched. Rolling back restores every file to that moment and removes files created since; the current state is saved first, so a rollback can be undone.</p>
        {!checkpoints && !error && <p className="role-dialog__note" role="status">Loading checkpoints…</p>}
        {checkpoints && !checkpoints.length && <p className="role-dialog__note">No checkpoints yet. One is taken before {bot.name}’s next turn.</p>}
        {!!checkpoints?.length && <div className="role-editor__scroll">
          <ul className="checkpoint-list" aria-label="Checkpoints">
            {checkpoints.map((c, i) => <li key={c.id}>
              <span className="checkpoint-list__label">{c.label}{i === 0 && <span className="checkpoint-list__latest"> · latest</span>}</span>
              <span className="checkpoint-list__time">{new Date(c.createdAt).toLocaleString()}</span>
              <button type="button" className={'pill-button' + (confirming === c.id ? ' pill-button--danger' : '')} disabled={busy || pending}
                onClick={() => confirming === c.id ? void rollBack(c) : setConfirming(c.id)}>
                {pending && confirming === c.id ? 'Rolling back…' : confirming === c.id ? 'Roll back folder' : 'Roll back'}
              </button>
            </li>)}
          </ul>
        </div>}
        {busy && <p className="role-dialog__note">Stop {bot.name} or wait for it to finish before rolling back.</p>}
        {done && <p className="role-dialog__note" role="status">{done}</p>}
        {error && <p className="skills-tab__error" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

/** A task worktree's changes since its base commit, with merge and discard. Only the user merges. */
function WorktreeDialog({ bot, busy, onClose }: { bot: Bot; busy: boolean; onClose(): void }) {
  const [changes, setChanges] = useState<TaskWorkspaceChanges | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<'merge' | 'discard' | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  useEffect(() => {
    let live = true;
    api().taskWorkspaceChanges(bot.id).then(c => { if (live) setChanges(c); }, e => { if (live) setError(ipcError(e)); });
    return () => { live = false; };
  }, [bot.id]);
  const act = async (kind: 'merge' | 'discard') => {
    setPending(kind); setError('');
    try { await (kind === 'merge' ? api().mergeTaskWorkspace(bot.id) : api().discardTaskWorkspace(bot.id)); onClose(); }
    catch (e) { setError(ipcError(e)); setPending(null); setConfirmDiscard(false); }
  };
  const total = changes ? changes.files.length + changes.untracked.length : 0;
  return (
    <Modal className="role-dialog worktree-dialog" ariaLabel="Review task worktree" onClose={onClose}>
      <div className="role-dialog__content">
        <div className="role-dialog__head">
          <h2>Review {bot.name}’s worktree</h2>
          <button className="icon-button icon-button--ghost" aria-label="Close worktree review" onClick={onClose}><Icon name="close" /></button>
        </div>
        {!changes && !error && <p className="role-dialog__note" role="status">Loading changes…</p>}
        {changes && <div className="role-editor__scroll">
          <p className="role-dialog__note">
            Branch <code>{changes.branch}</code> from <code>{changes.baseCommit.slice(0, 7)}</code>, at <code>{changes.worktreePath}</code>.{' '}
            {total ? `${total} file${total === 1 ? '' : 's'} changed` : 'No changes yet'}{changes.commits ? `, ${changes.commits} commit${changes.commits === 1 ? '' : 's'}` : ''}.{' '}
            {changes.integrationBranch ? <>Merges into <code>{changes.integrationBranch}</code>. Nothing is pushed.</> : 'Set the integration branch on the project page before merging. Relay will not use whichever branch is checked out.'}
          </p>
          {changes.dirty && changes.integrationBranch && <p className="role-dialog__note" role="status">Commit the remaining changes on {changes.branch}, then merge into {changes.integrationBranch}. The worktree was kept.</p>}
          {!!total && <ul className="worktree-files" aria-label="Changed files">
            {changes.files.map(f => <li key={f.path}><span className="worktree-files__status">{f.status}</span><code>{f.path}</code></li>)}
            {changes.untracked.map(f => <li key={f}><span className="worktree-files__status">new</span><code>{f}</code></li>)}
          </ul>}
          {changes.diff && <pre className="worktree-diff" tabIndex={0} aria-label="Diff">{changes.diff}{changes.diffTruncated ? '\n… diff truncated' : ''}</pre>}
        </div>}
        {busy && <p className="role-dialog__note">Stop {bot.name} or wait for it to finish before merging or discarding.</p>}
        {error && <p className="skills-tab__error" role="alert">{error}</p>}
        <div className="role-dialog__actions">
          <button type="button" className={'pill-button' + (confirmDiscard ? ' pill-button--danger' : '')} disabled={busy || !!pending || !changes}
            onClick={() => confirmDiscard ? void act('discard') : setConfirmDiscard(true)}>
            {pending === 'discard' ? 'Discarding…' : confirmDiscard ? 'Discard changes for good' : 'Discard'}
          </button>
          <button type="button" className="pill-button pill-button--primary" disabled={busy || !!pending || !changes || changes.dirty || !changes.integrationBranch} onClick={() => void act('merge')}>
            {pending === 'merge' ? 'Merging…' : changes?.integrationBranch ? `Merge into ${changes.integrationBranch}` : 'Merge'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function HandoffDialog({ bot, agents, messages, seedMessage, seedTarget, onClose, onHandedOff }: { bot: Bot; agents: Bot[]; messages: Message[]; seedMessage?: string; seedTarget?: string; onClose(): void; onHandedOff(targetId: string): void }) {
  const session = bot.sessions?.find(s => s.id === bot.activeSessionId) ?? bot.sessions?.[bot.sessions.length - 1];
  const cp = session?.checkpoint;
  const lastUser = [...messages].reverse().find(m => m.role === 'user' && !m.fromAgent)?.text ?? '';
  const [targetId, setTargetId] = useState(() => agents.find(agent => agent.name.toLowerCase() === seedTarget?.trim().toLowerCase())?.id ?? agents[0]?.id ?? '');
  const [objective, setObjective] = useState(() => cp?.objective || lastUser.slice(0, 500) || session?.title || '');
  const [remaining, setRemaining] = useState(() => cp?.remaining || '');
  const [completed, setCompleted] = useState(() => cp?.completed || '');
  const [decisions, setDecisions] = useState(() => cp?.decisions || '');
  const [files, setFiles] = useState(() => cp?.files || '');
  const [message, setMessage] = useState(() => seedMessage ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const folders = [...(bot.cwd ? [bot.cwd] : []), ...(session?.folders ?? [])].filter((f, i, a) => f && a.indexOf(f) === i);

  const submit = async () => {
    if (!targetId || !objective.trim() || pending) return;
    setPending(true); setError('');
    try {
      await api().handoffTask(bot.id, targetId, {
        objective: objective.trim(),
        remaining: remaining.trim() || undefined,
        completed: completed.trim() || undefined,
        decisions: decisions.trim() || undefined,
        files: files.trim() || undefined,
        message: message.trim() || undefined,
      });
      onHandedOff(targetId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  };

  return (
    <Modal className="role-dialog handoff-dialog" ariaLabel="Hand off task to another agent" onClose={onClose}>
      <div className="role-dialog__content">
        <div className="role-dialog__head">
          <h2>Hand off task from {bot.name}</h2>
          <button className="icon-button icon-button--ghost" aria-label="Close handoff dialog" onClick={onClose}><Icon name="close" /></button>
        </div>
        <form className="role-editor" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="role-editor__scroll">
            <p className="role-dialog__note">Transfers a structured task checkpoint, recent conversation excerpts, and working folder access to another agent in a dedicated task session.</p>
            <div className="role-field">
              <span>Hand off to</span>
              <div className="handoff-agent-grid" role="radiogroup" aria-label="Target agent">
                {agents.map(a => (
                  <button type="button" key={a.id} role="radio" aria-checked={targetId === a.id}
                    className={'handoff-agent-pill' + (targetId === a.id ? ' is-selected' : '')}
                    onClick={() => setTargetId(a.id)}>
                    <BotAvatar bot={a} size={20} />
                    <span className="handoff-agent-pill__info">
                      <b>{a.name}</b>
                      {a.label && <span>{a.label}</span>}
                    </span>
                    {(a.status === 'working' || a.status === 'waiting') && <span className="mention-menu__busy">Busy · will queue</span>}
                  </button>
                ))}
              </div>
            </div>
            <label className="role-field">Objective<input className="field" required maxLength={2000} value={objective} onChange={e => setObjective(e.target.value)} placeholder="What is the goal of this task?" /></label>
            <label className="role-field">Remaining work / instructions<textarea className="field field--area" rows={2} maxLength={2000} value={remaining} onChange={e => setRemaining(e.target.value)} placeholder="What should the receiving agent do next?" /></label>
            <label className="role-field">Completed so far<input className="field" maxLength={2000} value={completed} onChange={e => setCompleted(e.target.value)} placeholder="What has already been done?" /></label>
            <label className="role-field">Decisions & constraints<input className="field" maxLength={2000} value={decisions} onChange={e => setDecisions(e.target.value)} placeholder="Architectural decisions or constraints to respect" /></label>
            <label className="role-field">Relevant files<input className="field" maxLength={2000} value={files} onChange={e => setFiles(e.target.value)} placeholder="Paths or modules touched so far" /></label>
            {seedMessage !== undefined && (
              <label className="role-field">Additional context / excerpt<textarea className="field field--area" rows={2} maxLength={8000} value={message} onChange={e => setMessage(e.target.value)} placeholder="Optional message or excerpt to include" /></label>
            )}
            {!!folders.length && (
              <div className="handoff-folders-note">
                <Icon name="folder" size={13} />
                <span>Working folder access carried over automatically: <code>{folders.join(', ')}</code></span>
              </div>
            )}
          </div>
          {error && <p className="skills-tab__error" role="alert">{error}</p>}
          <div className="role-dialog__actions">
            <button type="button" className="pill-button" disabled={pending} onClick={onClose}>Cancel</button>
            <button type="submit" className="pill-button pill-button--primary" disabled={pending || !targetId || !objective.trim()}>
              {pending ? 'Handing off…' : 'Hand off task'}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
