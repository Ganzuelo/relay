import { useId, useState } from 'react';
import { Plus, Store, Trash2 } from 'lucide-react';
import { type PluginMarketplace, validateMarketplace } from '../../../shared/pluginMarketplaces';
import { relay } from '../../bridge';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { SelectField } from '../../components/ui/select';
import { Textarea } from '../../components/ui/textarea';
import { useApp } from '../../state/store';
import { errorText } from '../conversation/errors';

export function MarketplaceButton({ onClick }: { onClick(): void }) {
  return <Button variant="outline" onClick={onClick}><Plus aria-hidden className="size-4" />Add marketplace</Button>;
}

export function MarketplaceSources({ onEdit }: { onEdit(source: PluginMarketplace): void }) {
  const sources = useApp(state => state.settings.pluginMarketplaces);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  if (!sources?.length) return null;
  const remove = async (source: PluginMarketplace) => {
    setPending(source.id); setError('');
    try { await relay().removePluginMarketplace(source.id); }
    catch (e) { setError(errorText(e)); }
    finally { setPending(''); }
  };
  return <section className="mt-8 flex flex-col gap-3" aria-label="Plugin marketplaces">
    <h2 className="text-sm font-semibold">Marketplaces</h2>
    <div className="flex flex-col gap-1">
      {sources.map(source => <div key={source.id} className="flex items-center gap-3 rounded-sm p-3 transition-colors hover:bg-accent focus-within:bg-accent">
        <Store aria-hidden className="size-5 shrink-0 text-muted-foreground" />
        <Button variant="ghost" className="h-auto min-w-0 flex-1 justify-start whitespace-normal p-0 text-left hover:bg-transparent" onClick={() => onEdit(source)}>
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">{source.name}</span>
            <span className="block truncate text-xs font-normal text-muted-foreground">{source.repository} · {source.ref} · {source.plugins.length} {source.plugins.length === 1 ? 'plugin' : 'plugins'}</span>
          </span>
        </Button>
        <Button variant="ghost" size="icon" aria-label={`Remove marketplace ${source.name}`} disabled={!!pending} onClick={() => void remove(source)}><Trash2 aria-hidden className="size-4 text-muted-foreground" /></Button>
      </div>)}
    </div>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
  </section>;
}

export function MarketplaceModal({ marketplace, onClose }: { marketplace?: PluginMarketplace; onClose(): void }) {
  const id = useId();
  const [source, setSource] = useState<'github' | 'git'>(marketplace?.source ?? 'github');
  const [repository, setRepository] = useState(marketplace?.repository ?? '');
  const [ref, setRef] = useState(marketplace?.ref ?? 'main');
  const [paths, setPaths] = useState(marketplace?.sparsePaths.join('\n') ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (busy) return;
    setError('');
    try {
      const input = validateMarketplace({ source, repository, ref, sparsePaths: paths.split(/\r?\n/).map(value => value.trim()).filter(Boolean) });
      setBusy(true);
      await relay().savePluginMarketplace(input, marketplace?.id);
      onClose();
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <Modal title={marketplace ? 'Edit marketplace' : 'Add marketplace'} subtitle="Connect a Git repository with a Claude-style plugin catalog."
    className="max-w-lg" onClose={() => { if (!busy) onClose(); }} footer={<>
      <Button variant="ghost" className="ml-auto" disabled={busy} onClick={onClose}>Cancel</Button>
      <Button type="submit" form={`${id}-form`} disabled={busy}>{busy ? 'Checking repository…' : marketplace ? 'Save marketplace' : 'Add marketplace'}</Button>
    </>}>
    <form id={`${id}-form`} className="flex flex-col gap-4" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-source`} className="text-sm font-medium">Source</label>
        <SelectField id={`${id}-source`} value={source} disabled={busy} onValueChange={value => { setSource(value as 'github' | 'git'); setRepository(''); }} options={[{ value: 'github', label: 'GitHub repository' }, { value: 'git', label: 'Git URL' }]} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-repository`} className="text-sm font-medium">{source === 'github' ? 'Repository' : 'Repository URL'}</label>
        <Input id={`${id}-repository`} value={repository} disabled={busy} onChange={event => setRepository(event.target.value)} placeholder={source === 'github' ? 'owner/repository' : 'https://example.com/team/plugins.git'} required autoCapitalize="none" spellCheck={false} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-ref`} className="text-sm font-medium">Git ref</label>
        <Input id={`${id}-ref`} value={ref} disabled={busy} onChange={event => setRef(event.target.value)} placeholder="main" required aria-describedby={`${id}-ref-help`} spellCheck={false} />
        <p id={`${id}-ref-help`} className="text-xs text-muted-foreground">A branch, tag, or commit.</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-paths`} className="text-sm font-medium">Sparse paths <span className="font-normal text-muted-foreground">(optional)</span></label>
        <Textarea id={`${id}-paths`} value={paths} disabled={busy} onChange={event => setPaths(event.target.value)} placeholder={'plugins\nskills'} rows={3} spellCheck={false} aria-describedby={`${id}-paths-help`} />
        <p id={`${id}-paths-help`} className="text-xs leading-relaxed text-muted-foreground">One directory per line. Leave blank for the full repository. The .claude-plugin catalog directory is always included.</p>
      </div>
      {busy && <p role="status" className="text-xs text-muted-foreground">Fetching the selected ref and checking marketplace.json…</p>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </form>
  </Modal>;
}
