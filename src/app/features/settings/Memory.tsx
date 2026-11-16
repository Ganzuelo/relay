// Memory (Settings): turn memory on or off, and review what agents remember — search, filter, add, edit,
// pin and delete facts. Behaviour follows the old MemorySettings; destructive actions confirm in a modal.
import { useEffect, useState } from 'react';
import { Pencil, Plus, Search, Star, Trash2 } from 'lucide-react';
import { MEMORY_CATEGORIES, type MemoryCategory, type MemoryFact } from '../../../shared/types';
import { relay } from '../../bridge';
import { Modal } from '../../components/Modal';
import { Card, Switch, ghostButton, solidButton, textField } from '../../components/controls';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { SelectField } from '../../components/ui/select';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { errorText } from '../conversation/errors';
import { Alert, Rows, SwitchRow, saveSettings } from './rows';

const CATEGORY_LABELS: Record<MemoryCategory, string> = { preference: 'Preference', project: 'Project', decision: 'Decision', person: 'Person', general: 'General' };
const CATEGORY_OPTIONS = MEMORY_CATEGORIES.map(value => ({ value, label: CATEGORY_LABELS[value] }));

type Filter = 'all' | 'pinned' | 'mine' | MemoryCategory;

const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });

export function MemorySettings() {
  const enabled = useApp(s => s.settings.memory) !== false;
  const count = useApp(s => s.memoryCount);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [facts, setFacts] = useState<MemoryFact[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState('');

  useEffect(() => {
    let live = true;
    const load = () => relay().listMemories(query.trim()).then(f => { if (live) { setFacts(f); setLoadError(''); } }, e => { if (live) setLoadError(errorText(e)); });
    const timer = setTimeout(load, query ? 150 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [query, count]);

  const shown = (facts ?? []).filter(f => (filter === 'all' ? true : filter === 'pinned' ? f.pinned : filter === 'mine' ? !f.authorId : f.category === filter));
  const clear = async () => {
    setClearing(true); setClearError('');
    try { await relay().clearMemories(); setConfirmClear(false); }
    catch (e) { setClearError(errorText(e)); }
    finally { setClearing(false); }
  };

  return (
    <div className="flex flex-col gap-5">
      <Card title="Memory">
        <Rows>
          <SwitchRow title="Let agents remember" on={enabled} onSave={memory => saveSettings({ memory })}
            hint={enabled
              ? 'Agents save facts worth keeping, like your preferences, decisions and project details, and get the relevant ones at the start of each turn. A card in the chat shows each save, and you can undo it there. Memories stay on this computer.'
              : 'Memory is off: agents don\u2019t save memories or see saved ones. Saved memories are kept until you delete them.'} />
        </Rows>
      </Card>

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">Saved memories{count ? ` (${count})` : ''}</h3>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2 rounded-sm border px-2.5 py-2">
            <Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="sr-only">Search memories</span>
            <Input type="search" className="h-auto min-w-0 flex-1 border-transparent bg-transparent px-0 py-0 focus-visible:outline-none" placeholder="Search memories" aria-label="Search memories" value={query} onChange={e => setQuery(e.target.value)} />
          </label>
          <SelectField aria-label="Show" className="w-40" value={filter}
            options={[{ value: 'all', label: 'All' }, { value: 'pinned', label: 'Pinned' }, { value: 'mine', label: 'Written by you' }, ...CATEGORY_OPTIONS]}
            onValueChange={v => setFilter(v as Filter)} />
          <Button type="button" className={solidButton} disabled={adding} onClick={() => setAdding(true)}><Plus aria-hidden className="size-3.5" /> Add</Button>
        </div>
        {adding && (
          <Card>
            <div className="p-4"><MemoryEditor onDone={() => setAdding(false)} /></div>
          </Card>
        )}
        <Card>
          {facts === null ? <p className="px-4 py-3.5 text-[13px] text-muted-foreground">Loading…</p>
            : shown.length ? (
              <ul className="divide-y">
                {shown.map(f => <MemoryRow key={f.id} fact={f} onChanged={() => void relay().listMemories(query.trim()).then(setFacts)} />)}
              </ul>
            ) : <p className="px-4 py-3.5 text-[13px] text-muted-foreground">{query || filter !== 'all' ? 'No memories match.' : 'No memories yet. When an agent learns something worth keeping, it shows up here.'}</p>}
        </Card>
        <Alert>{loadError}</Alert>
        <p className="max-w-prose text-xs text-muted-foreground">Pinned memories go to every agent on every turn. Agents can't change memories you wrote, edited or pinned, and a private memory is seen only by the agent that saved it.</p>
      </section>

      {count > 0 && (
        <section className="flex flex-col gap-2 border-t pt-5">
          <h3 className="text-sm font-semibold">Delete all memories</h3>
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">Deleting removes every saved memory, for every agent. It can't be undone.</p>
            <Button type="button" variant="destructive" onClick={() => setConfirmClear(true)}>Delete all</Button>
          </div>
        </section>
      )}
      {confirmClear && (
        <Modal title="Delete all memories?" onClose={() => { if (!clearing) setConfirmClear(false); }}
          footer={<>
            <span className="flex-1" />
            <Button type="button" className={ghostButton} disabled={clearing} onClick={() => setConfirmClear(false)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={clearing} onClick={() => void clear()}>{clearing ? 'Deleting…' : 'Delete all'}</Button>
          </>}>
          <p className="text-[13px] leading-normal">This removes every saved memory, for every agent. It can't be undone.</p>
          {clearError && <p role="alert" className="mt-3 text-[13px] text-danger">{clearError}</p>}
        </Modal>
      )}
    </div>
  );
}

function MemoryRow({ fact, onChanged }: { fact: MemoryFact; onChanged(): void }) {
  const bots = useApp(s => s.bots);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  if (editing) {
    return (
      <li className="px-4 py-3.5">
        <MemoryEditor fact={fact} onDone={() => { setEditing(false); onChanged(); }} />
      </li>
    );
  }
  const author = fact.authorId ? (bots.find(b => b.id === fact.authorId)?.name ?? fact.authorName ?? 'An agent') : 'You';
  const meta = [CATEGORY_LABELS[fact.category], fact.authorId ? `Saved by ${author}${fact.userEdited ? ', edited by you' : ''}` : 'Written by you', fact.private ? `Private to ${author}` : '',
    `Trust ${Math.round(fact.trust * 100)}%`, fact.uses ? `Used ${fact.uses}×` : 'Not used yet', day(fact.updatedAt)].filter(Boolean);
  const run = (p: Promise<unknown>) => p.then(onChanged, e => setError(errorText(e)));
  const remove = async () => {
    setDeleting(true); setError('');
    try { await relay().deleteMemory(fact.id); setConfirmDelete(false); onChanged(); }
    catch (e) { setError(errorText(e)); }
    finally { setDeleting(false); }
  };
  return (
    <li className={cn('flex gap-3 px-4 py-3.5', fact.trust < 0.2 && 'opacity-60')}>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] leading-normal">{fact.content}</p>
        <p className="mt-1 text-xs text-muted-foreground">{meta.join(' · ')}</p>
        {fact.about.length > 0 && (
          <p className="mt-1.5 flex flex-wrap gap-1">{fact.about.map(a => <span key={a} className="rounded-full border px-2 py-0.5 text-[11px]">{a}</span>)}</p>
        )}
        {error && !confirmDelete && <p role="alert" className="mt-1.5 text-[13px] text-danger">{error}</p>}
      </div>
      <div className="flex shrink-0 items-start gap-1">
        <Button type="button" variant="ghost" className={cn('h-8 min-w-8 px-0', fact.pinned && 'text-primary')} aria-pressed={fact.pinned} title={fact.pinned ? 'Unpin' : 'Pin: give it to every agent, every turn'}
          aria-label={fact.pinned ? 'Unpin memory' : 'Pin memory'}
          onClick={() => void run(relay().saveMemory({ content: fact.content, category: fact.category, private: fact.private, pinned: !fact.pinned }, fact.id))}>
          <Star aria-hidden className={cn('size-4', fact.pinned && 'fill-current')} />
        </Button>
        <Button type="button" variant="ghost" className="h-8 min-w-8 px-0" title="Edit" aria-label="Edit memory" onClick={() => setEditing(true)}><Pencil aria-hidden className="size-4" /></Button>
        <Button type="button" variant="ghost" className="h-8 min-w-8 px-0 hover:text-danger" title="Delete" aria-label="Delete memory" onClick={() => setConfirmDelete(true)}><Trash2 aria-hidden className="size-4" /></Button>
      </div>
      {confirmDelete && (
        <Modal title="Delete memory?" onClose={() => { if (!deleting) setConfirmDelete(false); }}
          footer={<>
            <span className="flex-1" />
            <Button type="button" className={ghostButton} disabled={deleting} onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={deleting} onClick={() => void remove()}>{deleting ? 'Deleting…' : 'Delete'}</Button>
          </>}>
          <p className="text-[13px] leading-normal">{fact.content}</p>
          {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
        </Modal>
      )}
    </li>
  );
}

export function MemoryEditor({ fact, initialContent, onDone }: { fact?: MemoryFact; initialContent?: string; onDone(): void }) {
  const [content, setContent] = useState(fact?.content ?? initialContent?.slice(0, 500) ?? '');
  const [category, setCategory] = useState<MemoryCategory>(fact?.category ?? 'preference');
  const [pinned, setPinned] = useState(fact?.pinned ?? false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true); setError('');
    try { await relay().saveMemory({ content, category, pinned, private: fact?.private ?? false }, fact?.id); onDone(); }
    catch (e) { setError(errorText(e)); }
    finally { setSaving(false); }
  };
  return (
    <div className="flex flex-col gap-2.5">
      <Textarea className={cn(textField, 'min-h-20 resize-y leading-normal')} autoFocus maxLength={500} value={content} aria-label="Memory"
        placeholder="One fact agents should know, e.g. “I prefer short answers with code first.”"
        onChange={e => setContent(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void save(); if (e.key === 'Escape') { e.preventDefault(); onDone(); } }} />
      <div className="flex flex-wrap items-center gap-3">
        <SelectField aria-label="Category" className="w-36" value={category} options={CATEGORY_OPTIONS} onValueChange={v => setCategory(v as MemoryCategory)} />
        <label className="flex items-center gap-2 text-[13px]">
          <Switch on={pinned} label="Pin" onChange={setPinned} />
          Pin: give it to every agent, every turn
        </label>
        <span className="flex-1" />
        <Button type="button" className={ghostButton} disabled={saving} onClick={onDone}>Cancel</Button>
        <Button type="button" className={solidButton} disabled={saving || !content.trim()} onClick={() => void save()}>{saving ? 'Saving…' : fact ? 'Save' : 'Add'}</Button>
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}
