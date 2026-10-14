// Grok Bot's "primary Bot": the user's main point of contact, which coordinates work with the other agents.
// A star badge marks it; a two-step dialog introduces it and chooses (or creates) one.
import { useMemo, useState } from 'react';
import type { AppState } from '../../shared/types';
import { api, Avatar, Icon } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { Modal } from './Modal';

/** The primary agent's star, on the corner of its avatar (Grok Bot: "Main Bot"). */
export function PrimaryStar({ size = 14 }: { size?: number }) {
  return <span className="primary-star" role="img" aria-label="Primary agent" style={{ width: size, height: size }}><Icon name="star" size={Math.round(size * 0.6)} filled /></span>;
}

/**
 * 'intro': Grok's "Introducing your primary Bot" (create one or choose an existing agent).
 * 'choose': the chooser alone, e.g. to replace the current primary agent.
 */
export function PrimaryAgentDialog({ state, mode, onClose, onOpenBot }: { state: AppState; mode: 'intro' | 'choose'; onClose(): void; onOpenBot(id: string): void }) {
  const [step, setStep] = useState<'intro' | 'choose'>(mode);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = state.settings.primaryAgentId;
  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...state.bots].filter(b => b.id !== current)
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
      .filter(b => !q || b.name.toLowerCase().includes(q) || b.label.toLowerCase().includes(q));
  }, [state.bots, current, query]);
  // Closing the intro counts as seen, so it doesn't come back on its own.
  const close = () => { if (!state.settings.primaryIntroSeen) void api().updateSettings({ primaryIntroSeen: true }); onClose(); };
  const run = async (action: () => Promise<string>) => {
    setBusy(true); setError('');
    try { const id = await action(); onClose(); onOpenBot(id); } catch (e) { setError((e as Error).message); setBusy(false); }
  };

  return (
    <Modal className="primary-dialog" ariaLabel={step === 'intro' ? 'Introducing your primary agent' : 'Choose a primary agent'} onClose={close}>
      {step === 'intro' ? (
        <div className="primary-dialog__intro">
          <span className="primary-dialog__avatar">
            <Avatar avatar={{ shape: 'circle', color: 'black' }} size={64} seed="primary-intro" />
            <PrimaryStar size={22} />
          </span>
          <h2 className="primary-dialog__title">Introducing your primary agent</h2>
          <p className="primary-dialog__copy">Your main point of contact. It coordinates work with your other agents, handing parts of a request to the agent whose role fits and bringing the results back to you.</p>
          {error && <p role="alert" className="primary-dialog__error">{error}</p>}
          <div className="primary-dialog__actions">
            <button className="pill-button" disabled={busy} onClick={() => run(async () => (await api().createPrimaryAgent()).id)}>Create primary agent</button>
            <button className="pill-button pill-button--primary" disabled={busy || candidates.length === 0} onClick={() => setStep('choose')}>Choose an existing agent</button>
          </div>
        </div>
      ) : (
        <div className="primary-dialog__chooser">
          <div className="primary-dialog__head">
            <h2>Choose a primary agent</h2>
            <button className="icon-button icon-button--ghost" aria-label="Close" onClick={close}><Icon name="close" /></button>
          </div>
          {state.bots.length > 1 && (
            <label className="search-field primary-dialog__search">
              <Icon name="search" size={14} />
              <input aria-label="Search agents" placeholder="Search agents" autoFocus spellCheck={false} value={query} onChange={e => setQuery(e.target.value)} />
            </label>
          )}
          <div className="primary-dialog__list" role="listbox" aria-label="Agents">
            {candidates.length ? candidates.map(b => (
              <button key={b.id} role="option" aria-selected={picked === b.id} className={'primary-dialog__row' + (picked === b.id ? ' is-picked' : '')}
                onClick={() => setPicked(b.id)} onDoubleClick={() => run(async () => { await api().setPrimaryAgent(b.id); return b.id; })}>
                <BotAvatar bot={b} size={28} />
                <span className="primary-dialog__name">{b.name}</span>
                {b.label && <span className="chip">{b.label}</span>}
                {picked === b.id && <Icon name="check" size={14} className="primary-dialog__check" />}
              </button>
            )) : <p className="primary-dialog__empty">{query.trim() ? 'No matching agents' : 'No other agents to choose from yet'}</p>}
          </div>
          {error && <p role="alert" className="primary-dialog__error">{error}</p>}
          <div className="primary-dialog__actions primary-dialog__actions--end">
            {mode === 'intro' && <button className="pill-button" disabled={busy} onClick={() => setStep('intro')}>Back</button>}
            <button className="pill-button pill-button--primary" disabled={busy || !picked}
              onClick={() => run(async () => { await api().setPrimaryAgent(picked!); return picked!; })}>Confirm</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
