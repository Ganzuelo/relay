// Relay Memory UI: the chat card shown when an agent saves, changes or forgets a memory, and Settings > Memory,
// where the user turns memory on or off and reviews, edits, pins and deletes what agents remember.
import { useEffect, useState } from 'react';
import { MEMORY_CATEGORIES, type AppState, type Bot, type MemoryCategory, type MemoryFact, type Message } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { Select, Toggle } from './controls';

const CATEGORY_LABELS: Record<MemoryCategory, string> = { preference: 'Preference', project: 'Project', decision: 'Decision', person: 'Person', general: 'General' };
const CATEGORY_OPTIONS = MEMORY_CATEGORIES.map(value => ({ value, label: CATEGORY_LABELS[value] }));

/** A brain outline (the cursor-icons font has no brain glyph). Inherits the text color. */
export function BrainIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 5.5a3 3 0 0 0-5.6-1.5A3 3 0 0 0 3.6 8a3.2 3.2 0 0 0 .2 5.5A3.2 3.2 0 0 0 7 18.5a3 3 0 0 0 5 1.2V5.5Z" />
      <path d="M12 5.5a3 3 0 0 1 5.6-1.5A3 3 0 0 1 20.4 8a3.2 3.2 0 0 1-.2 5.5 3.2 3.2 0 0 1-3.2 5 3 3 0 0 1-5 1.2" />
      <path d="M8.5 9.5c1.2 0 2 .8 2 2M15.5 9.5c-1.2 0-2 .8-2 2M8 14.5c1 .3 1.8 1 2 2M16 14.5c-1 .3-1.8 1-2 2" />
    </svg>
  );
}

/** One line ("Memory saved"); expands to what was saved, with Undo and Review. */
export function MemoryCard({ message: m, bot, onReview }: { message: Message; bot: Bot; onReview(): void }) {
  const note = m.memory!;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = note.undone
    ? { saved: 'Memory removed', updated: 'Memory change undone', forgot: 'Memory restored' }[note.action]
    : { saved: 'Memory saved', updated: 'Memory updated', forgot: 'Memory forgotten' }[note.action];
  const undo = async () => {
    setBusy(true); setError('');
    try { await api().undoMemory(bot.id, m.id); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="msg msg--bot">
      <div className={'memory-card' + (note.undone ? ' is-undone' : '') + (open ? ' is-open' : '')}>
        <button className="memory-card__head" aria-expanded={open} onClick={() => setOpen(o => !o)}>
          <BrainIcon size={14} className="memory-card__icon" />
          <span className="memory-card__title">{title}</span>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} className="memory-card__chevron" />
        </button>
        {open && (
          <div className="memory-card__body">
            <div className={'memory-card__content' + (note.action === 'forgot' && !note.undone ? ' is-struck' : '')}>{note.content}</div>
            {note.action === 'updated' && note.before && <div className="memory-card__before">Was: {note.before.content}</div>}
            {note.reason && <div className="memory-card__reason">{note.reason}</div>}
            <div className="memory-card__foot">
              <span className="memory-card__chip">{CATEGORY_LABELS[note.category] ?? note.category}</span>
              {note.private && <span className="memory-card__chip" title={`Only ${bot.name} sees this memory`}>Private to {bot.name}</span>}
              <span className="memory-card__actions">
                {!note.undone && <button className="pill-button pill-button--small" disabled={busy} onClick={undo}>Undo</button>}
                <button className="pill-button pill-button--small" onClick={onReview}>Review memories</button>
              </span>
            </div>
            {error && <div className="memory-card__error">{error}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });

export function MemoryEditor({ fact, initialContent, onDone }: { fact?: MemoryFact; initialContent?: string; onDone(): void }) {
  const [content, setContent] = useState(fact?.content ?? initialContent?.slice(0, 500) ?? '');
  const [category, setCategory] = useState<MemoryCategory>(fact?.category ?? 'preference');
  const [pinned, setPinned] = useState(fact?.pinned ?? false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true); setError('');
    try { await api().saveMemory({ content, category, pinned, private: fact?.private ?? false }, fact?.id); onDone(); }
    catch (e) { setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
    finally { setSaving(false); }
  };
  return (
    <div className="memory-editor">
      <textarea className="field field--area memory-editor__text" autoFocus maxLength={500} value={content} aria-label="Memory"
        placeholder="One fact agents should know, e.g. “I prefer short answers with code first.”"
        onChange={e => setContent(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); if (e.key === 'Escape') { e.preventDefault(); onDone(); } }} />
      <div className="memory-editor__bar">
        <Select<MemoryCategory> ariaLabel="Category" value={category} options={CATEGORY_OPTIONS} onChange={setCategory} />
        <label className="memory-editor__pin"><Toggle ariaLabel="Pin" checked={pinned} onChange={setPinned} /><span>Pin: give it to every agent, every turn</span></label>
        <span className="memory-editor__spacer" />
        <button className="pill-button pill-button--small" onClick={onDone}>Cancel</button>
        <button className="pill-button pill-button--small pill-button--primary" disabled={saving || !content.trim()} onClick={save}>{fact ? 'Save' : 'Add'}</button>
      </div>
      {error && <p className="memory-editor__error" role="alert">{error}</p>}
    </div>
  );
}

function MemoryRow({ fact, state }: { fact: MemoryFact; state: AppState }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  if (editing) return <li className="memory-row is-editing"><MemoryEditor fact={fact} onDone={() => setEditing(false)} /></li>;
  const author = fact.authorId ? (state.bots.find(b => b.id === fact.authorId)?.name ?? fact.authorName ?? 'An agent') : 'You';
  const run = (p: Promise<unknown>) => p.catch(e => setError((e as Error).message));
  const meta = [CATEGORY_LABELS[fact.category], fact.authorId ? `Saved by ${author}${fact.userEdited ? ', edited by you' : ''}` : 'Written by you', fact.private ? `Private to ${author}` : '',
    `Trust ${Math.round(fact.trust * 100)}%`, fact.uses ? `Used ${fact.uses}×` : 'Not used yet', day(fact.updatedAt)].filter(Boolean);
  return (
    <li className={'memory-row' + (fact.trust < 0.2 ? ' is-faded' : '')}>
      <div className="memory-row__body">
        <div className="memory-row__content">{fact.content}</div>
        <div className="memory-row__meta">{meta.join(' · ')}</div>
        {fact.about.length > 0 && <div className="memory-row__about">{fact.about.map(a => <span key={a} className="memory-card__chip">{a}</span>)}</div>}
        {error && <div className="memory-card__error">{error}</div>}
      </div>
      <div className="memory-row__actions">
        <button className={'icon-button icon-button--ghost' + (fact.pinned ? ' is-active' : '')} aria-pressed={fact.pinned} title={fact.pinned ? 'Unpin' : 'Pin: give it to every agent, every turn'}
          aria-label={fact.pinned ? 'Unpin memory' : 'Pin memory'}
          onClick={() => run(api().saveMemory({ content: fact.content, category: fact.category, private: fact.private, pinned: !fact.pinned }, fact.id))}><Icon name="star" size={14} /></button>
        <button className="icon-button icon-button--ghost" title="Edit" aria-label="Edit memory" onClick={() => setEditing(true)}><Icon name="pencil" size={14} /></button>
        <button className="icon-button icon-button--ghost" title="Delete" aria-label="Delete memory" onClick={() => run(api().deleteMemory(fact.id))}><Icon name="trash" size={14} /></button>
      </div>
    </li>
  );
}

type Filter = 'all' | 'pinned' | 'mine' | MemoryCategory;

export function MemorySettings({ state }: { state: AppState }) {
  const enabled = state.settings.memory !== false;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [facts, setFacts] = useState<MemoryFact[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    let live = true;
    const load = () => api().listMemories(query.trim()).then(f => { if (live) setFacts(f); });
    const timer = setTimeout(load, query ? 150 : 0);
    const off = api().onEvent(e => { if (e.type === 'memories') load(); });
    return () => { live = false; clearTimeout(timer); off(); };
  }, [query]);
  useEffect(() => { if (!confirmClear) return; const t = setTimeout(() => setConfirmClear(false), 4000); return () => clearTimeout(t); }, [confirmClear]);

  const shown = (facts ?? []).filter(f => filter === 'all' ? true : filter === 'pinned' ? f.pinned : filter === 'mine' ? !f.authorId : f.category === filter);
  return (
    <div className="settings__sections">
      <section className="settings-section">
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-row__stack"><span>Let agents remember</span>
              <span className="text-secondary">Agents save facts worth keeping, like your preferences, decisions and project details, and get the relevant ones at the start of each turn. A card in the chat shows each save, and you can undo it. Memories stay on this computer.</span></span>
            <Toggle ariaLabel="Let agents remember" checked={enabled} onChange={memory => api().updateSettings({ memory })} />
          </div>
        </div>
        {!enabled && <p className="settings-section__note">Memory is off: agents don't save memories or see saved ones. Your saved memories are kept here until you delete them.</p>}
      </section>
      <section className="settings-section">
        <h3 className="settings-section__title">Saved memories{state.memoryCount ? ` (${state.memoryCount})` : ''}</h3>
        <div className="memory-toolbar">
          <input className="field memory-toolbar__search" type="search" placeholder="Search memories" aria-label="Search memories" value={query} onChange={e => setQuery(e.target.value)} />
          <Select<Filter> ariaLabel="Show" value={filter} onChange={setFilter}
            options={[{ value: 'all', label: 'All' }, { value: 'pinned', label: 'Pinned' }, { value: 'mine', label: 'Written by you' }, ...CATEGORY_OPTIONS]} />
          <button className="pill-button pill-button--small" onClick={() => setAdding(true)} disabled={adding}><Icon name="plus" size={12} /> Add</button>
        </div>
        {adding && <div className="settings-card memory-add"><MemoryEditor onDone={() => setAdding(false)} /></div>}
        <div className="settings-card">
          {facts === null ? <div className="memory-empty">Loading…</div>
            : shown.length ? <ul className="memory-list">{shown.map(f => <MemoryRow key={f.id} fact={f} state={state} />)}</ul>
            : <div className="memory-empty">{query || filter !== 'all' ? 'No memories match.' : 'No memories yet. When an agent learns something worth keeping, it shows up here.'}</div>}
        </div>
        <p className="settings-section__note">Pinned memories go to every agent on every turn. Agents can't change memories you wrote, edited or pinned, and a private memory is seen only by the agent that saved it.</p>
      </section>
      {state.memoryCount > 0 && (
        <div>
          <button className={'pill-button' + (confirmClear ? ' pill-button--danger' : '')}
            onClick={() => { if (confirmClear) { setConfirmClear(false); api().clearMemories(); } else setConfirmClear(true); }}>
            {confirmClear ? `Delete all ${state.memoryCount} memories?` : 'Delete all memories'}
          </button>
        </div>
      )}
    </div>
  );
}
