import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react';
import type { AgentRef, AppState, Bot, Message } from '../../shared/types';
import { MAX_MENTIONS, mentionedAgents, mentionQuery, mentionSegments, rankMentions } from '../../shared/mentions';
import { SkillProposalCard } from './Skills';
import { UiViewCard } from './UiView';
import { MemoryCard, MemoryEditor } from './Memory';
import { Modal } from './Modal';
import { accentFill, accentText, api, dayLabel, Icon, neutralAccent } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { Markdown } from '../lib/markdown';
import { TaskSessions } from './TaskSessions';
import { Menu, type MenuItem as MenuItemType } from './Menu';
import { AskCard, SetupProposalCard } from './SetupCards';

const GAP_FOR_TIMESTAMP = 60 * 60 * 1000;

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
  messages = messages.filter(m => !m.sessionId || m.sessionId === bot.activeSessionId);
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
  useEffect(toBottom, [bot.id, bot.activeSessionId]);
  // Sending a message always jumps back to the bottom, even if the user had scrolled up.
  const last = messages[messages.length - 1];
  const lastUserId = last?.role === 'user' && !last.fromAgent ? last.id : undefined;
  useLayoutEffect(() => { if (lastUserId) toBottom(); }, [lastUserId]);
  // Only an upward scroll unpins. Content growing between our scrollTop write and its (next-frame) scroll
  // event must not count as "the user scrolled away", or a large reply would stop the follow.
  const lastTop = useRef(0);
  const onScroll = (el: HTMLDivElement) => {
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) pinned.current = true;
    else if (el.scrollTop < lastTop.current - 1) pinned.current = false;
    lastTop.current = el.scrollTop;
  };

  // Right-click on a chat bubble (Grok Bot's message actions, trimmed to what Relay supports).
  const [menu, setMenu] = useState<{ message: Message; anchor: HTMLElement; point: { x: number; y: number }; selection: string } | null>(null);
  const [remember, setRemember] = useState<string | null>(null);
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
      ...(retry ? [{ separator: true } as const, { icon: 'rotate-ccw' as const, label: 'Retry', disabled: busy, hint: busy ? `${bot.name} is still working.` : 'Send your last message again',
        onSelect: () => { api().sendPrompt(bot.id, retryable!.prompt.text, retryable!.prompt.mentions?.map(a => a.id)); } }] : []),
    ];
  };

  const items: ReactElement[] = [];
  let prevTs = 0;
  for (const m of messages) {
    if (m.createdAt - prevTs > GAP_FOR_TIMESTAMP) items.push(<div key={'t' + m.id} className="timestamp">{dayLabel(m.createdAt)}</div>);
    prevTs = m.createdAt;
    items.push(<MessageItem key={m.id} message={m} bot={bot} accent={accent} neutral={neutral} state={state} onViewSkill={onViewSkill} onOpenBot={onOpenBot} onReviewMemory={onReviewMemory} onMenu={openMessageMenu} />);
  }
  if (bot.status === 'working' && !messages.some(m => m.streaming)) items.push(<div key="typing" className="typing"><span /><span /><span /></div>);

  return (
    <section className="chat" style={{ ['--chat-accent' as string]: accent, ...(accentFg ? { ['--chat-accent-fg' as string]: accentFg } : {}) }}>
      <button className={'header-pill' + (detailsOpen ? ' is-open' : '')} aria-label="View conversation details" onClick={onToggleDetails}>
        <BotAvatar bot={bot} messages={messages} size={24} />
        <span className="header-pill__name">{bot.name}</span>
        <span className="header-pill__chevron" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
      </button>
      <TaskSessions key={bot.id} bot={bot} />
      <div className="transcript" role="log" aria-label="Conversation transcript" ref={scroller}
        onScroll={e => onScroll(e.currentTarget)}>
        <div className="transcript__inner" ref={inner}>{items}</div>
      </div>
      <Composer bot={bot} agents={state.bots.filter(b => b.id !== bot.id)} spellcheck={spellcheck} neutral={neutral} />
      {menu && <Menu anchor={menu.anchor} point={menu.point} placement="below-start" className="context-menu" width={200}
        items={menuItems(menu.message, menu.selection)} onClose={() => setMenu(null)} />}
      {remember !== null && (
        <Modal className="confirm-dialog remember-dialog" onClose={() => setRemember(null)} ariaLabel="Remember this">
          <h2 className="confirm-dialog__title">Remember this</h2>
          <p className="confirm-dialog__text">Saved as your own memory: every agent gets it when it's relevant, and only you can change it. Trim it to the fact worth keeping.</p>
          <MemoryEditor initialContent={remember.trim()} onDone={() => setRemember(null)} />
        </Modal>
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

function MessageItem({ message: m, bot, accent, neutral, state, onViewSkill, onOpenBot, onReviewMemory, onMenu }: { message: Message; bot: Bot; accent: string; neutral: boolean; state: AppState; onViewSkill(id: string): void; onOpenBot(id: string): void; onReviewMemory(): void; onMenu(m: Message, e: MouseEvent<HTMLElement>): void }) {
  switch (m.role) {
    case 'user':
      if (m.fromAgent) return <PeerRequest message={m} state={state} onOpenBot={onOpenBot} />;
      return <div className="msg msg--user"><div onContextMenu={e => onMenu(m, e)} className={'bubble bubble--user' + (neutral ? ' is-neutral' : '')} style={{ background: accent, color: 'var(--chat-accent-fg, var(--sand-text-on-primary))' }}><MentionText text={m.text} mentions={m.mentions} /></div></div>;
    case 'agent':
      return m.exchange ? <AgentExchangeCard message={m} state={state} onOpenBot={onOpenBot} /> : null;
    case 'assistant':
      return <div className="msg msg--bot" role="article"><div onContextMenu={e => { if (!m.streaming) onMenu(m, e); }} className={'bubble bubble--bot' + (m.streaming ? ' is-streaming' : '')}><Markdown text={m.text} /></div></div>;
    case 'event':
      return <div className="event-line">{m.text}</div>;
    case 'error':
      return <div className="msg msg--bot"><div className="bubble bubble--error"><Icon name="close" size={12} /> {m.text}</div></div>;
    case 'tool':
      // Claude's deferred-tool lookup is plumbing, not work the user cares about.
      if (m.tool!.name === 'ToolSearch') return null;
      // A finished render_ui call is represented by the view itself.
      if (/(?:^mcp__relay__|^relay · )render_ui$/.test(m.tool!.name) && m.tool!.status === 'done') return null;
      // Asking another agent is shown as its own card (AgentExchangeCard).
      if (/(?:^mcp__relay__|^relay · )message_agents?$/.test(m.tool!.name)) return null;
      // Memory changes are shown as memory cards; only a failed attempt stays visible as a tool card.
      if (/(?:^mcp__relay__|^relay · )(?:remember|update_memory|forget_memory)$/.test(m.tool!.name) && m.tool!.status !== 'error') return null;
      // Questions and setup proposals show as their own cards.
      if (/(?:^mcp__relay__|^relay · )(?:ask_user|propose_setup)$/.test(m.tool!.name) && m.tool!.status !== 'error') return null;
      return <ToolCard message={m} />;
    case 'approval':
      return <ApprovalCard message={m} bot={bot} />;
    case 'skill':
      return <SkillProposalCard state={state} message={m} onView={onViewSkill} />;
    case 'ui':
      return m.ui ? <UiViewCard message={m} bot={bot} /> : null;
    case 'memory':
      return m.memory ? <MemoryCard message={m} bot={bot} onReview={onReviewMemory} /> : null;
    case 'question':
      return m.question ? <AskCard message={m} bot={bot} messages={state.messages[bot.id] ?? []} /> : null;
    case 'setup':
      return m.setup ? <SetupProposalCard message={m} bot={bot} /> : null;
  }
}

/** Friendly names for Relay's own tools, which arrive as mcp__relay__x (Claude) or "relay · x" (Codex). */
const RELAY_TOOL_LABELS: Record<string, string> = {
  list_agents: 'Checked your team', notify_user: 'Sent you a notification', list_apps: 'Checked connectors', list_app_tools: 'Discovered connector tools', call_app_tool: 'Used a connector',
  recall: 'Checked memory', rate_memory: 'Rated a memory', remember: "Couldn't save a memory", update_memory: "Couldn't update a memory", forget_memory: "Couldn't forget a memory",
  list_skills: 'Checked skills', load_skill: 'Used skill', read_skill_file: 'Read skill file', propose_skill: 'Drafted a skill', update_skill: 'Proposed a skill update',
  list_skill_catalog: 'Browsed skills',
};
function displayTool(t: NonNullable<Message['tool']>) {
  const relay = t.name.match(/^(?:mcp__relay__|relay · )(\w+)$/);
  if (!relay) return t;
  // The arguments are the view's HTML; never dump them into the card.
  if (relay[1] === 'render_ui') return { ...t, name: t.status === 'error' ? "Couldn't build the view" : 'Building an interactive view…', detail: '', output: t.status === 'error' ? t.output : undefined };
  let detail = t.detail;
  try { const a = JSON.parse(t.detail); detail = [a.tool ?? a.name, a.file].filter(Boolean).join(' · ') || ''; } catch { /* keep raw */ }
  return { ...t, name: RELAY_TOOL_LABELS[relay[1]] ?? relay[1], detail };
}

function ToolCard({ message: m }: { message: Message }) {
  const [open, setOpen] = useState(false);
  const t = displayTool(m.tool!);
  return (
    <div className="msg msg--bot">
      <div className={'tool-card is-' + t.status}>
        <button className="tool-card__head" onClick={() => setOpen(o => !o)} disabled={!t.output}>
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

/** User text with @mentions of agents set off, as in Grok Bot's mention pills. */
function MentionText({ text, mentions }: { text: string; mentions?: AgentRef[] }) {
  if (!mentions?.length) return <>{text}</>;
  return <>{mentionSegments(text, mentions).map((s, i) => s.agent ? <span key={i} className="mention">{s.text}</span> : s.text)}</>;
}

/** A small avatar for another agent; an empty placeholder if that agent was deleted. */
function PeerAvatar({ state, agent, size }: { state: AppState; agent: AgentRef; size: number }) {
  const peer = state.bots.find(b => b.id === agent.id);
  return peer ? <BotAvatar bot={peer} messages={state.messages[peer.id]} size={size} /> : <span className="peer-avatar-missing" style={{ width: size, height: size }} />;
}

/** A request from another agent, in the chat of the agent being asked. */
function PeerRequest({ message: m, state, onOpenBot }: { message: Message; state: AppState; onOpenBot(id: string): void }) {
  const from = m.fromAgent!;
  const exists = state.bots.some(b => b.id === from.id);
  return (
    <div className="msg msg--peer">
      <div className="peer-request">
        <button className="peer-request__from" disabled={!exists} onClick={() => onOpenBot(from.id)} title={exists ? `Open ${from.name}` : undefined}>
          <PeerAvatar state={state} agent={from} size={16} />
          <span><b>{from.name}</b> asked</span>
        </button>
        <div className="bubble bubble--peer">{m.text}</div>
      </div>
    </div>
  );
}

/** One agent asking another (Grok Bot's "Checking with {name}"), in the asking agent's chat. */
function AgentExchangeCard({ message: m, state, onOpenBot }: { message: Message; state: AppState; onOpenBot(id: string): void }) {
  const x = m.exchange!;
  const [open, setOpen] = useState(false);
  const peer = state.bots.find(b => b.id === x.agent.id);
  const name = peer?.name ?? x.agent.name;
  // A handed-over task can outlive the asking run: while the other agent is idle, its report is still owed.
  const working = x.status === 'running' && (peer?.status === 'working' || peer?.status === 'waiting');
  const title = x.status === 'running' ? (working ? `Checking with ${name}` : `Waiting for ${name}'s report`) : x.status === 'done' ? `${name} replied` : `Couldn't get an answer from ${name}`;
  const needsYou = x.status === 'running' && peer?.status === 'waiting';
  return (
    <div className="msg msg--bot">
      <div className={'agent-card is-' + x.status}>
        <div className="agent-card__head">
          <button className="agent-card__toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}>
            <PeerAvatar state={state} agent={x.agent} size={18} />
            <span className={'agent-card__title' + (working ? ' is-working' : '')}>{title}</span>
            {needsYou && <span className="agent-card__note">needs your approval</span>}
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} className="agent-card__chevron" />
          </button>
          {peer && (x.status === 'running' || open) && (
            <button className="pill-button agent-card__open" onClick={() => onOpenBot(peer.id)}>{needsYou ? 'Review' : 'Open chat'}</button>
          )}
        </div>
        {open && (
          <div className="agent-card__body">
            <div className="agent-card__label">{{ user: 'Asked (you mentioned them)', agent: 'Asked (you approved)', primary: 'Delegated (primary agent)' }[x.initiatedBy]}</div>
            <div className="agent-card__request">{x.request}</div>
            {x.reply && <><div className="agent-card__label">Reply</div><div className="agent-card__reply"><Markdown text={x.reply} /></div></>}
            {x.error && <div className="agent-card__error">{x.error}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

function ApprovalCard({ message: m, bot }: { message: Message; bot: Bot }) {
  const a = m.approval!;
  const label = { pending: '', approved: a.remembered ? (a.rememberLabel ? 'Allowed for this task' : 'Always allowed') : 'Allowed', denied: 'Declined', expired: 'Expired' }[a.status];
  return (
    <div className="msg msg--bot">
      <div className="question-card">
        <div className="question-card__title">{a.title}</div>
        <pre className="question-card__detail">{a.detail}</pre>
        {a.status === 'pending' ? (
          <div className="question-card__actions">
            <button className="pill-button" onClick={() => api().respondApproval(bot.id, a.requestId, false)}>Decline</button>
            {a.canRemember && <button className="pill-button" title={a.rememberHint ?? `Don't ask again when ${bot.name} uses this read-only tool`} onClick={() => api().respondApproval(bot.id, a.requestId, true, true)}>{a.rememberLabel ?? 'Always allow'}</button>}
            <button className="pill-button pill-button--primary" onClick={() => api().respondApproval(bot.id, a.requestId, true)}>Allow</button>
          </div>
        ) : <span className="status-chip"><span className="status-chip__dot" />{label}</span>}
      </div>
    </div>
  );
}

function Composer({ bot, agents, spellcheck, neutral }: { bot: Bot; agents: Bot[]; spellcheck: boolean; neutral: boolean }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  /** Start index of an @query the user dismissed (Escape or leaving the field). */
  const [dismissed, setDismissed] = useState<number | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const busy = bot.status === 'working' || bot.status === 'waiting';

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

  // ---- @mentions. Grok Bot: "@" opens a Mention list of agents; picking one inserts @Name. ----
  const query = mentionQuery(text, caret);
  const rows = useMemo(() => (query ? rankMentions(agents, query.query).slice(0, 50) : []), [agents, query?.query]);
  // Names can contain spaces, so the list stays open across spaces while something matches; "No matches" only for one word.
  const mentionOpen = !!query && query.start !== dismissed && (rows.length > 0 || !/\s/.test(query.query));
  const index = Math.min(active, Math.max(rows.length - 1, 0));
  const mentioned = useMemo(() => mentionedAgents(text, agents), [text, agents]);
  useEffect(() => setActive(0), [query?.start, query?.query]);

  const trackCaret = () => { const el = ref.current; if (el) setCaret(el.selectionStart ?? el.value.length); };
  const pick = (agent: Bot) => {
    if (!query) return;
    const insert = `@${agent.name} `;
    const next = text.slice(0, query.start) + insert + text.slice(caret).replace(/^ /, '');
    const at = query.start + insert.length;
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(at, at); } });
  };

  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    if (mentioned.length > MAX_MENTIONS) { setError(`Mention up to ${MAX_MENTIONS} agents in one message.`); return; }
    setText('');
    setError('');
    setDismissed(null);
    api().sendPrompt(bot.id, t, mentioned.map(a => a.id)).catch(e => { setError((e as Error).message); setText(t); });
  };
  const onKey = (e: KeyboardEvent) => {
    if (mentionOpen && !e.nativeEvent.isComposing) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
        e.preventDefault();
        setActive((index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && rows.length && !e.shiftKey) { e.preventDefault(); pick(rows[index]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setDismissed(query!.start); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
  };
  const listId = `mention-list-${bot.id}`;

  return (
    <div className="composer-wrap">
      {error && <p role="alert" className="skills-tab__error">{error}</p>}
      {mentionOpen && (
        <div className="mention-menu" role="listbox" id={listId} aria-label="Mention">
          {rows.length ? rows.map((a, i) => (
            <button type="button" key={a.id} id={`${listId}-${i}`} role="option" aria-selected={i === index} tabIndex={-1}
              className={'mention-menu__row' + (i === index ? ' is-active' : '')}
              onMouseDown={e => e.preventDefault()} onMouseMove={() => i !== index && setActive(i)} onClick={() => pick(a)}>
              <BotAvatar bot={a} size={16} />
              <span className="mention-menu__name">{a.name}</span>
              {a.label && <span className="mention-menu__sub">{a.label}</span>}
              {(a.status === 'working' || a.status === 'waiting') && <span className="mention-menu__busy">Busy</span>}
            </button>
          )) : (
            <div className="mention-menu__empty">{query!.query.trim() ? `No matches for \u201c${query!.query.trim()}\u201d` : 'Nothing to mention yet'}</div>
          )}
        </div>
      )}
      <div className={'composer' + (text.includes('\n') || text.length > 80 ? ' is-expanded' : '')}>
        <button className="composer__plus" aria-label="Composer actions" onClick={e => setMenu(e.currentTarget)}><Icon name="plus" size={14} /></button>
        <div className="composer__field">
          {/* Draws the text, with mentions highlighted, under the textarea (whose own text is transparent). */}
          <div className="composer__backdrop" ref={backdrop} aria-hidden>
            {mentionSegments(text, agents).map((s, i) => s.agent ? <span key={i} className="composer__mention">{s.text}</span> : s.text)}{'\u200b'}
          </div>
          <textarea ref={ref} className="composer__input" aria-label="Prompt" placeholder={`Message ${bot.name}`} rows={1}
            role="combobox" aria-expanded={mentionOpen} aria-controls={mentionOpen ? listId : undefined} aria-autocomplete="list"
            aria-activedescendant={mentionOpen && rows.length ? `${listId}-${index}` : undefined}
            spellCheck={spellcheck} value={text}
            onChange={e => { setText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); }}
            onSelect={trackCaret} onKeyDown={onKey} onScroll={syncBackdrop}
            onBlur={() => setDismissed(query?.start ?? null)} onFocus={() => setDismissed(null)} />
        </div>
        <div className="composer__right">
          {busy ? (
            <button className="round-28 round-28--accent" aria-label="Stop" title="Stop" onClick={() => api().interrupt(bot.id)}><span className="stop-square" /></button>
          ) : text.trim() ? (
            <button className={'round-28 round-28--accent' + (neutral ? ' is-neutral' : '')} aria-label="Send message" onClick={send}><Icon name="arrow-up" size={14} /></button>
          ) : (
            <>
              <button className="round-28 round-28--secondary" aria-label="Start voice input" title="Voice input isn't available in this build" disabled><Icon name="mic" size={14} /></button>
              <button className={'round-28 round-28--accent' + (neutral ? ' is-neutral' : '')} aria-label="Start voice chat" title="Voice chat isn't available in this build" disabled><Icon name="waveform" size={14} /></button>
            </>
          )}
        </div>
      </div>
      {menu && (
        <Menu anchor={menu} placement="above-start" onClose={() => setMenu(null)} items={[
          { icon: 'paperclip', label: 'Attach files', disabled: true, hint: 'Not available yet' },
          { icon: 'pencil-square', label: 'New task', onSelect: () => api().startTask(bot.id, false), disabled: busy },
        ]} />
      )}
    </div>
  );
}
