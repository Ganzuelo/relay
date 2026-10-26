import { useEffect, useRef, useState } from 'react';
import type { RepositoryLink, RepositoryProvider } from '../../shared/types';
import { parseRepository, validateRepository, REPOSITORY_PROVIDERS } from '../../shared/repository';
import { Select } from './controls';
import { PROVIDER_NAMES, ProjectProviderIcon } from './ProjectProviders';
import { api, Icon } from '../lib/ui';
import '../styles/project-integrations.css';

/** `autofill` applies the folder's origin while the link is untouched; otherwise the origin is only offered. */
export function RepositoryFields({ value, onChange, disabled, folder, remote = false, autofill = false }: { value: RepositoryLink | null | undefined; onChange(value: RepositoryLink | null): void; disabled?: boolean; folder?: string; remote?: boolean; autofill?: boolean }) {
  const [text, setText] = useState(value?.url ?? '');
  const [error, setError] = useState('');
  const [suggestion, setSuggestion] = useState<RepositoryLink>();
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const edits = useRef(0);
  useEffect(() => {
    const version = edits.current;
    let live = true;
    setSuggestion(undefined);
    if (value === undefined && folder && !remote && api().suggestRepository) api().suggestRepository(folder, false).then(link => { if (live && link) { setSuggestion(link); if (autofill && edits.current === version && latest.current.value === undefined) latest.current.onChange(link); } }, () => {});
    return () => { live = false; };
  }, [folder, remote]);
  useEffect(() => { setText(value?.url ?? ''); setError(''); }, [value?.url]);
  const provider = value?.provider;
  let preview: ReturnType<typeof parseRepository> | undefined;
  try { preview = parseRepository(text.trim(), provider); } catch { /* Incomplete input is editable. */ }
  return <section className="project-integrations" aria-label="Repository settings">
    <h3 className="settings-section__title">Repository</h3>
    <label className="role-field">Repository URL<input className="field" aria-label="Repository URL" disabled={disabled} value={text} placeholder="https://github.com/owner/repository" spellCheck={false} aria-invalid={!!error}
      onChange={e => { edits.current++; const url = e.target.value; setText(url); setError(''); onChange(url.trim() ? { url, ...(provider ? { provider } : {}) } : null); }}
      onBlur={() => { if (text.trim()) try { parseRepository(text.trim(), provider); } catch { setError('Enter a repository page URL or SSH remote.'); } }} /></label>
    <div className="project-integrations__provider"><ProjectProviderIcon provider={preview?.provider ?? 'other'} /><Select ariaLabel="Repository provider" value={provider ?? ''} disabled={disabled} options={[{ value: '', label: 'Detect provider' }, ...REPOSITORY_PROVIDERS.map(value => ({ value, label: PROVIDER_NAMES[value] }))]} onChange={v => onChange(text.trim() ? { url: text, ...(v ? { provider: v as RepositoryProvider } : {}) } : null)} /></div>
    {preview && <p className="settings-section__note" title={new URL(preview.url).hostname} aria-live="polite">{preview.label} · {preview.provider === 'other' ? new URL(preview.url).hostname : PROVIDER_NAMES[preview.provider]}</p>}
    <div className="project-integrations__actions"><button type="button" className="icon-button icon-button--small" disabled={disabled || value === null} aria-label="Clear repository" title="Clear repository" onClick={() => { edits.current++; setText(''); setError(''); onChange(null); }}><Icon name="close" size={14} /></button></div>
    {error && <p className="confirm-dialog__error" role="alert">{error}</p>}
    {suggestion && <div className="project-integrations__actions"><span className="settings-section__note">Folder origin: {suggestion.url}</span><button type="button" className="icon-button icon-button--small" aria-label="Use folder origin" title="Use folder origin" disabled={disabled} onClick={() => { edits.current++; onChange(suggestion); setText(suggestion.url); }}><Icon name="check" size={14} /></button></div>}
    <p className="settings-section__note">An optional link. Saving it does not clone a repository or change Git remotes.</p>
  </section>;
}

export function checkedRepository(value: RepositoryLink | null | undefined) {
  if (!value) return value;
  return validateRepository({ ...value, url: value.url.trim() });
}
