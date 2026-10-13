import type { AppState, Bot } from '../../shared/types';
import { Icon } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { providerConnected } from '../lib/providers';

function preview(state: AppState, bot: Bot) {
  if (bot.status === 'working') return 'Working…';
  if (bot.status === 'waiting') return 'Waiting for your approval';
  const list = state.messages[bot.id] ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m.role === 'assistant' || m.role === 'user') return m.text.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
    if (m.role === 'error') return m.text;
  }
  return '';
}

interface Props {
  state: AppState;
  selectedId: string | null;
  onSelect(id: string): void;
  onSearch(): void;
  onNewChat(): void;
  onAccount(anchor: HTMLElement): void;
  onConnectApps(): void;
}

export function Sidebar({ state, selectedId, onSelect, onSearch, onNewChat, onAccount, onConnectApps }: Props) {
  const bots = [...state.bots].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const connected = [
    state.runtimes.claudeCode.available && 'claude-code',
    state.runtimes.codex.available && 'codex',
    ...Object.values(state.providers).filter(p => providerConnected(state, p.kind)).map(p => p.kind),
  ].filter(Boolean) as string[];
  return (
    <aside className="sidebar">
      <div className="sidebar__header">
        <button className="icon-button" aria-label="Search" title="Search" onClick={onSearch}><Icon name="search" /></button>
        <button className="icon-button" aria-label="New chat" title="New chat" onClick={onNewChat}><Icon name="plus" /></button>
      </div>
      <nav className="sidebar__list" aria-label="Agents">
        {bots.map(bot => {
          const text = preview(state, bot);
          return (
            <button key={bot.id} className={'bot-row' + (bot.id === selectedId ? ' is-selected' : '')} onClick={() => onSelect(bot.id)}
              aria-label={bot.name + (bot.unread ? ', Unread activity' : '')}>
              <span className="bot-row__avatar">
                <BotAvatar bot={bot} messages={state.messages[bot.id]} size={36} />
              </span>
              <span className="bot-row__text">
                <span className="bot-row__title">
                  <span className="bot-row__name">{bot.name}</span>
                  {bot.label && <span className="chip">{bot.label}</span>}
                </span>
                <span className={'bot-row__preview' + (bot.status === 'error' ? ' is-error' : '')}>{text}</span>
              </span>
              {bot.unread && bot.id !== selectedId && <span className="unread-dot" />}
            </button>
          );
        })}
        {bots.length === 0 && <p className="sidebar__empty">No agents yet. Press + to create one.</p>}
      </nav>
      <div className="sidebar__footer">
        <button className="account-button" aria-label="Open account menu" onClick={e => onAccount(e.currentTarget)}>
          <span className="account-button__initial">{(state.settings.userName || '?').slice(0, 1).toUpperCase()}</span>
        </button>
        <button className="connect-apps" onClick={onConnectApps}>
          <span>Connect apps</span>
          {connected.length > 0 && (
            <span className="connect-apps__logos">
              {connected.slice(0, 3).map(k => <ProviderMark key={k} kind={k} size={18} />)}
            </span>
          )}
        </button>
      </div>
    </aside>
  );
}

const MARKS: Record<string, { bg: string; fg: string; text: string }> = {
  'codex': { bg: '#f5f5f5', fg: '#121212', text: '>_' },
  'claude-code': { bg: '#d97757', fg: '#fff', text: '✳' },
  'anthropic': { bg: '#d97757', fg: '#fff', text: 'A' },
  'openai': { bg: '#f5f5f5', fg: '#121212', text: '◎' },
  'xai': { bg: '#000', fg: '#fff', text: 'X' },
  'muse': { bg: '#905afb', fg: '#fff', text: 'M' },
};

/** Simple monogram tiles; original brand logos are not bundled. */
export function ProviderMark({ kind, size = 42 }: { kind: string; size?: number }) {
  const m = MARKS[kind] ?? { bg: '#1f1f1f', fg: '#f5f5f5', text: '?' };
  return (
    <span className="provider-mark" style={{ width: size, height: size, background: m.bg, color: m.fg, fontSize: size * 0.42, borderRadius: size * 0.24 }}>
      {m.text}
    </span>
  );
}
