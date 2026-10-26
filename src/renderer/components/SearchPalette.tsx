import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppState } from '../../shared/types';
import type { SettingsSection } from './SettingsDialog';
import { Avatar, Icon } from '../lib/ui';

type Result = { id: string; kind: 'bot' | 'message' | 'settings'; title: string; subtitle: string; botId?: string; section?: SettingsSection };

export function SearchPalette({ state, onOpenBot, onOpenSettings, onClose }: { state: AppState; onOpenBot(id: string): void; onOpenSettings(section?: SettingsSection): void; onClose(): void }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  const results = useMemo<Result[]>(() => {
    const needle = q.trim().toLowerCase();
    const bots: Result[] = state.bots
      .filter(b => !needle || `${b.name} ${b.label} ${b.instructions ?? ''}`.toLowerCase().includes(needle))
      .map(b => ({ id: b.id, kind: 'bot', title: b.name, subtitle: (b.instructions ?? '').split('\n')[0], botId: b.id }));
    const msgs: Result[] = needle.length < 2 ? [] : state.bots.flatMap(b => (state.messages[b.id] ?? [])
      .filter(m => (m.role === 'user' || m.role === 'assistant') && m.text.toLowerCase().includes(needle))
      .slice(-3).map(m => ({ id: m.id, kind: 'message' as const, title: b.name, subtitle: snippet(m.text, needle), botId: b.id })));
    const settings: Result[] = 'settings: general'.includes(needle) || !needle ? [{ id: 'settings', kind: 'settings', title: 'Settings: General', subtitle: 'Settings', section: 'general' }] : [];
    if (needle && ['ssh', 'remote', 'connection'].some(word => word.startsWith(needle) && needle.length >= 2)) settings.push({ id: 'settings-ssh', kind: 'settings', title: 'Settings: SSH', subtitle: 'SSH connections', section: 'ssh' });
    return [...bots, ...msgs, ...settings];
  }, [q, state]);

  const choose = (r: Result) => { if (r.kind === 'settings') onOpenSettings(r.section); else onOpenBot(r.botId!); onClose(); };

  return (
    <div className="scrim scrim--clear" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-label="Search">
        <label className="palette__input">
          <Icon name="search" size={14} />
          <input ref={input} placeholder="Search" value={q} onChange={e => { setQ(e.target.value); setActive(0); }}
            onKeyDown={e => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, results.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); }
              if (e.key === 'Enter' && results[active]) choose(results[active]);
            }} />
        </label>
        <div className="palette__list" role="listbox">
          {results.map((r, i) => {
            const bot = r.botId ? state.bots.find(b => b.id === r.botId) : undefined;
            return (
              <button key={r.kind + r.id} role="option" aria-selected={i === active} className={'palette__item' + (i === active ? ' is-active' : '')}
                onMouseEnter={() => setActive(i)} onClick={() => choose(r)}>
                <span className="palette__icon">{bot ? <Avatar avatar={bot.avatar} size={24} /> : <Icon name="settings-gear" size={14} />}</span>
                <span className="palette__text">
                  <span className="palette__title">{r.title}{r.kind === 'bot' && bot?.label && <span className="chip">{bot.label}</span>}</span>
                  {r.subtitle && <span className="palette__subtitle">{r.subtitle}</span>}
                </span>
                {r.kind === 'bot' && bot?.unread && <span className="unread-dot" />}
              </button>
            );
          })}
          {!results.length && <div className="palette__empty">No results</div>}
        </div>
      </div>
    </div>
  );
}

function snippet(text: string, needle: string) {
  const i = text.toLowerCase().indexOf(needle);
  const start = Math.max(0, i - 30);
  return (start > 0 ? '…' : '') + text.slice(start, i + needle.length + 60).replace(/\s+/g, ' ');
}
