import { useEffect, useRef, useState } from 'react';
import type { AppState } from '../../shared/types';
import { Avatar, Icon } from '../lib/ui';

export function NewChat({ state, onOpenBot, onCreate, onClose }: { state: AppState; onOpenBot(id: string): void; onCreate(name: string): void; onClose(): void }) {
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  // Match on the role label too, so typing "designer" finds the Product Designer agent.
  const bots = state.bots.filter(b => `${b.name} ${b.label}`.toLowerCase().includes(q.trim().toLowerCase()));
  // Creating opens the new-agent stepper (App), carrying over whatever was typed as the name.
  const create = () => onCreate(q.trim());

  return (
    <section className="chat new-chat">
      <div className="new-chat__to">
        <span className="text-tertiary">To:</span>
        <input ref={input} aria-label="Start a chat with…" placeholder="Start a chat with…" value={q} onChange={e => setQ(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') onClose(); if (e.key === 'Enter' && bots[0]) onOpenBot(bots[0].id); }} />
        <button className="new-chat__close" aria-label="Close new chat" onClick={onClose}><Icon name="close" size={14} /></button>
      </div>
      <div className="new-chat__list" role="listbox" aria-label="Recipients">
        <button className="new-chat__item" role="option" onClick={create}>
          <span className="new-chat__icon"><Icon name="plus" size={14} /></span>{q.trim() ? `Create “${q.trim()}”` : 'Create new agent'}
        </button>
        {bots.map(b => (
          <button key={b.id} className="new-chat__item" role="option" onClick={() => onOpenBot(b.id)}>
            <Avatar avatar={b.avatar} size={22} />
            <span className="new-chat__name">{b.name}</span>
            {b.label && <span className="chip">{b.label}</span>}
          </button>
        ))}
      </div>
      <div className="composer-wrap">
        <div className="composer is-disabled">
          <button className="composer__plus" aria-label="Attach file" disabled><Icon name="plus" size={14} /></button>
          <div className="composer__input composer__input--placeholder">Message agent</div>
          <div className="composer__right"><button className="round-28 round-28--accent is-neutral" aria-label="Start voice input" disabled><Icon name="mic" size={14} /></button></div>
        </div>
      </div>
    </section>
  );
}
