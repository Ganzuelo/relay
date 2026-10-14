// Guided-setup chat cards: a question with tappable answers (ask_user) and the agent's proposed setup (propose_setup).
import { useState } from 'react';
import type { Bot, Message } from '../../shared/types';
import { api, Icon } from '../lib/ui';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** Tapping an answer sends it as the user's reply. Once the user has replied (tapped or typed), the card locks. */
export function AskCard({ message, bot, messages }: { message: Message; bot: Bot; messages: Message[] }) {
  const q = message.question!;
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState('');
  const reply = messages.slice(messages.indexOf(message) + 1).find(m => m.role === 'user' && !m.fromAgent);
  const answered = !!reply;
  const chosen = new Set(reply ? q.options.filter(o => reply.text === o || reply.text.split(', ').includes(o)) : picked);
  const busy = bot.status === 'working' || bot.status === 'waiting';
  const send = (text: string) => { setError(''); api().sendPrompt(bot.id, text).catch(e => setError(cleanError(e))); };
  return (
    <div className="msg msg--bot">
      <div className="question-card ask-card">
        <div className="ask-card__question">{q.question}</div>
        <div className="ask-card__options" role={q.multi ? 'group' : undefined} aria-label={q.question}>
          {q.options.map(o => (
            <button key={o} className={'ask-card__option' + (chosen.has(o) ? ' is-chosen' : '')} disabled={answered || busy} aria-pressed={q.multi ? chosen.has(o) : undefined}
              onClick={() => q.multi ? setPicked(p => p.includes(o) ? p.filter(x => x !== o) : [...p, o]) : send(o)}>
              {q.multi && <Icon name={chosen.has(o) ? 'check' : 'plus'} size={12} />}{o}
            </button>
          ))}
        </div>
        {!answered && <div className="ask-card__foot">
          <span className="text-tertiary">{q.multi ? 'Pick any that apply, or type your own answer.' : 'Or type your own answer.'}</span>
          {q.multi && <button className="pill-button pill-button--small pill-button--primary" disabled={!picked.length || busy} onClick={() => send(picked.join(', '))}>Send</button>}
        </div>}
        {error && <span className="text-danger">{error}</span>}
      </div>
    </div>
  );
}

/** The agent's proposed role, instructions and skills: editable, applied in one step. */
export function SetupProposalCard({ message, bot }: { message: Message; bot: Bot }) {
  const p = message.setup!;
  const [role, setRole] = useState(p.role);
  const [instructions, setInstructions] = useState(p.instructions);
  const [keys, setKeys] = useState(() => new Set(p.skills.map(s => s.key)));
  const [pending, setPending] = useState<'apply' | 'skip' | null>(null);
  const [error, setError] = useState('');
  const busy = bot.status === 'working' || bot.status === 'waiting';
  const act = async (kind: 'apply' | 'skip') => {
    setPending(kind); setError('');
    try {
      if (kind === 'apply') await api().applySetup(bot.id, message.id, { role, instructions, skillKeys: [...keys] });
      else await api().dismissSetup(bot.id, message.id);
    } catch (e) { setError(cleanError(e)); setPending(null); }
  };
  if (p.status !== 'pending') {
    return (
      <div className="msg msg--bot">
        <div className="question-card">
          <div className="question-card__title">{bot.name}'s setup{p.role ? `: ${p.role}` : ''}</div>
          <span className="status-chip"><span className="status-chip__dot" />{p.status === 'applied' ? 'Applied' : 'Skipped'}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="msg msg--bot">
      <div className="question-card setup-card">
        <div className="question-card__title">{bot.name}'s proposed setup</div>
        {p.summary && <div className="question-card__text">{p.summary}</div>}
        <label className="setup-card__field"><span>Role</span>
          <input className="field" value={role} maxLength={80} onChange={e => setRole(e.target.value)} />
        </label>
        <label className="setup-card__field"><span>How should {bot.name} work?</span>
          <textarea className="field setup-card__instructions" value={instructions} maxLength={4000} onChange={e => setInstructions(e.target.value)} />
        </label>
        {p.skills.length > 0 && <div className="setup-card__field">
          <span>Skills</span>
          <div className="setup-card__skills">
            {p.skills.map(s => (
              <label key={s.key} className="setup-card__skill">
                <input type="checkbox" checked={keys.has(s.key)} onChange={e => setKeys(k => { const n = new Set(k); if (e.target.checked) n.add(s.key); else n.delete(s.key); return n; })} />
                <span><strong>{s.name}</strong>{s.reason && <small>{s.reason}</small>}</span>
              </label>
            ))}
          </div>
        </div>}
        {error && <span className="text-danger">{error}</span>}
        <div className="question-card__actions">
          <button className="pill-button" disabled={!!pending} onClick={() => act('skip')}>Skip setup</button>
          <button className="pill-button pill-button--primary" disabled={!!pending || busy || !instructions.trim()} title={busy ? `Wait for ${bot.name} to finish its reply` : undefined}
            onClick={() => act('apply')}>{pending === 'apply' ? 'Applying…' : 'Apply setup'}</button>
        </div>
      </div>
    </div>
  );
}
