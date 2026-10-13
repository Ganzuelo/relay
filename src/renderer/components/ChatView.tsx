import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import type { AppState, Bot, Message } from '../../shared/types';
import { SkillProposalCard } from './Skills';
import { UiViewCard } from './UiView';
import { accentFill, accentText, api, dayLabel, Icon, neutralAccent } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { Markdown } from '../lib/markdown';
import { TaskSessions } from './TaskSessions';
import { Menu } from './Menu';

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
}

export function ChatView({ bot, messages, accentMode, spellcheck, detailsOpen, onToggleDetails, state, onViewSkill }: Props) {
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
  useEffect(() => { pinned.current = true; const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [bot.id, bot.activeSessionId]);

  const items: ReactElement[] = [];
  let prevTs = 0;
  for (const m of messages) {
    if (m.createdAt - prevTs > GAP_FOR_TIMESTAMP) items.push(<div key={'t' + m.id} className="timestamp">{dayLabel(m.createdAt)}</div>);
    prevTs = m.createdAt;
    items.push(<MessageItem key={m.id} message={m} bot={bot} accent={accent} neutral={neutral} state={state} onViewSkill={onViewSkill} />);
  }
  if (bot.status === 'working' && !messages.some(m => m.streaming)) items.push(<div key="typing" className="typing"><span /><span /><span /></div>);

  return (
    <section className="chat" style={{ ['--chat-accent' as string]: accent, ...(accentFg ? { ['--chat-accent-fg' as string]: accentFg } : {}) }}>
      <button className={'header-pill' + (detailsOpen ? ' is-open' : '')} aria-label="View conversation details" onClick={onToggleDetails}>
        <BotAvatar bot={bot} messages={messages} size={24} />
        <span className="header-pill__name">{bot.name}</span>
      </button>
      <TaskSessions key={bot.id} bot={bot} />
      <div className="transcript" role="log" aria-label="Conversation transcript" ref={scroller}
        onScroll={e => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        <div className="transcript__inner" ref={inner}>{items}</div>
      </div>
      <Composer bot={bot} spellcheck={spellcheck} neutral={neutral} />
    </section>
  );
}

function MessageItem({ message: m, bot, accent, neutral, state, onViewSkill }: { message: Message; bot: Bot; accent: string; neutral: boolean; state: AppState; onViewSkill(id: string): void }) {
  switch (m.role) {
    case 'user':
      return <div className="msg msg--user"><div className={'bubble bubble--user' + (neutral ? ' is-neutral' : '')} style={{ background: accent, color: 'var(--chat-accent-fg, var(--sand-text-on-primary))' }}>{m.text}</div></div>;
    case 'assistant':
      return <div className="msg msg--bot" role="article"><div className={'bubble bubble--bot' + (m.streaming ? ' is-streaming' : '')}><Markdown text={m.text} /></div></div>;
    case 'event':
      return <div className="event-line">{m.text}</div>;
    case 'error':
      return <div className="msg msg--bot"><div className="bubble bubble--error"><Icon name="close" size={12} /> {m.text}</div></div>;
    case 'tool':
      // Claude's deferred-tool lookup is plumbing, not work the user cares about.
      if (m.tool!.name === 'ToolSearch') return null;
      // A finished render_ui call is represented by the view itself.
      if (/(?:^mcp__relay__|^relay · )render_ui$/.test(m.tool!.name) && m.tool!.status === 'done') return null;
      return <ToolCard message={m} />;
    case 'approval':
      return <ApprovalCard message={m} bot={bot} />;
    case 'skill':
      return <SkillProposalCard state={state} message={m} onView={onViewSkill} />;
    case 'ui':
      return m.ui ? <UiViewCard message={m} bot={bot} /> : null;
  }
}

/** Friendly names for Relay's own tools, which arrive as mcp__relay__x (Claude) or "relay · x" (Codex). */
const RELAY_TOOL_LABELS: Record<string, string> = {
  list_apps: 'Checked connected apps', list_app_tools: 'Discovered app tools', call_app_tool: 'Used connected app',
  list_skills: 'Checked skills', load_skill: 'Used skill', read_skill_file: 'Read skill file', propose_skill: 'Drafted a skill', update_skill: 'Proposed a skill update',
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

function ApprovalCard({ message: m, bot }: { message: Message; bot: Bot }) {
  const a = m.approval!;
  const label = { pending: '', approved: 'Allowed', denied: 'Declined', expired: 'Expired' }[a.status];
  return (
    <div className="msg msg--bot">
      <div className="question-card">
        <div className="question-card__title">{a.title}</div>
        <pre className="question-card__detail">{a.detail}</pre>
        {a.status === 'pending' ? (
          <div className="question-card__actions">
            <button className="pill-button" onClick={() => api().respondApproval(bot.id, a.requestId, false)}>Decline</button>
            <button className="pill-button pill-button--primary" onClick={() => api().respondApproval(bot.id, a.requestId, true)}>Allow</button>
          </div>
        ) : <span className="status-chip"><span className="status-chip__dot" />{label}</span>}
      </div>
    </div>
  );
}

function Composer({ bot, spellcheck, neutral }: { bot: Bot; spellcheck: boolean; neutral: boolean }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const busy = bot.status === 'working' || bot.status === 'waiting';

  useEffect(() => { ref.current?.focus(); }, [bot.id, bot.activeSessionId]);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    el.style.height = '20px';
    el.style.height = Math.min(el.scrollHeight, 200) + 'px';
  }, [text]);

  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    setText('');
    setError('');
    api().sendPrompt(bot.id, t).catch(e => { setError((e as Error).message); setText(t); });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
  };

  return (
    <div className="composer-wrap">
      {error && <p role="alert" className="skills-tab__error">{error}</p>}
      <div className={'composer' + (text.includes('\n') || text.length > 80 ? ' is-expanded' : '')}>
        <button className="composer__plus" aria-label="Composer actions" onClick={e => setMenu(e.currentTarget)}><Icon name="plus" size={14} /></button>
        <textarea ref={ref} className="composer__input" aria-label="Prompt" placeholder={`Message ${bot.name}`} rows={1}
          spellCheck={spellcheck} value={text} onChange={e => setText(e.target.value)} onKeyDown={onKey} />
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
          { icon: 'arrow-bracket-from-up', label: 'New task', onSelect: () => api().startTask(bot.id, false), disabled: busy },
        ]} />
      )}
    </div>
  );
}
