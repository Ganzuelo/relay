import { useEffect, useState } from 'react';
import type { Bot } from '../../shared/types';
import type { EnvironmentDirectory, EnvironmentFileEntry, EnvironmentPreview } from '../../shared/environmentFiles';
import { api, Icon } from '../lib/ui';
import { Modal } from './Modal';

const join = (folder: string, file: string) => folder ? `${folder}/${file}` : file;
const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : `${Math.ceil(bytes / 1024)} KiB`;

/** Key this component by agent id so navigation and previews never carry across agents. */
export function EnvironmentFiles({ bot }: { bot: Bot }) {
  const [folder, setFolder] = useState('');
  const [revision, setRevision] = useState(0);
  const [directory, setDirectory] = useState<EnvironmentDirectory | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<EnvironmentPreview | null>(null);
  useEffect(() => {
    let alive = true;
    setLoading(true); setDirectory(null); setError(''); setPreview(null);
    api().listEnvironmentFiles(bot.id, folder).then(d => { if (alive) setDirectory(d); }, e => { if (alive) setError(e.message); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [bot.id, folder, revision]);
  const busy = loading || pending;
  const act = async (fn: () => Promise<void>) => {
    if (busy) return;
    setPending(true); setError(''); setNotice('');
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setPending(false); }
  };
  const open = (entry: EnvironmentFileEntry) => {
    if (entry.kind === 'directory') { setFolder(join(folder, entry.name)); setNotice(''); }
    else if (entry.kind === 'file') void act(async () => setPreview(await api().previewEnvironmentFile(bot.id, join(folder, entry.name))));
  };
  const download = (file: string) => act(async () => { if (await api().downloadEnvironmentFile(bot.id, file)) setNotice('File downloaded.'); });
  return <section className="environment-files" aria-label={`${bot.name}'s private files`}>
    <h3>Private workspace</h3>
    <p className="text-secondary">{bot.name}'s files. Saved between sessions, separate from your computer.</p>
    <div className="environment-files__toolbar">
      <button className="text-button" disabled={busy || !folder} onClick={() => { setFolder(folder.split('/').slice(0, -1).join('/')); setNotice(''); }} aria-label="Parent folder"><Icon name="chevron-left" size={16} />Up</button>
      <button className="text-button" disabled={busy} onClick={() => setRevision(v => v + 1)} aria-label="Refresh files"><Icon name="refresh-cw" size={16} />Refresh</button>
      <button className="text-button" disabled={busy || !directory} onClick={() => void act(async () => {
        const name = await api().uploadEnvironmentFile(bot.id, folder);
        if (name) { setNotice(`Uploaded ${name}.`); setRevision(v => v + 1); }
      })}>Upload file</button>
    </div>
    <div className="environment-files__path" title={`/home/agent${folder ? '/' + folder : ''}`}>/home/agent{folder ? '/' + folder : ''}</div>
    {loading && <p role="status">Opening workspace…</p>}
    {pending && <p role="status">Working…</p>}
    {error && <p role="alert" className="text-danger">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {directory && <ul className="environment-files__list" aria-label="Workspace files">
      {directory.entries.map(entry => <li key={entry.name}>
        <button className="environment-files__entry" disabled={busy || !['directory', 'file'].includes(entry.kind)} onClick={() => open(entry)} title={entry.name}>
          <Icon name={entry.kind === 'directory' ? 'folder' : 'file-text'} size={16} />
          <span>{entry.name}</span><small>{entry.kind === 'file' ? size(entry.size) : entry.kind === 'directory' ? 'Folder' : entry.kind === 'symlink' ? 'Link' : 'Special file'}</small>
        </button>
        {entry.kind === 'file' && <button className="icon-button" aria-label={`Download ${entry.name}`} title={`Download ${entry.name}`} disabled={busy || entry.size > 512 * 1024} onClick={() => void download(join(folder, entry.name))}><Icon name="download" size={16} /></button>}
      </li>)}
      {!directory.entries.length && <li className="text-secondary">This folder is empty.</li>}
    </ul>}
    {directory?.truncated && <p className="text-secondary">Showing the first 500 entries.</p>}
    <p className="environment-files__hint">Transfers: up to 512 KiB per file. Existing files are never overwritten on upload. Links stay closed.</p>
    {preview && <Modal ariaLabel={`Preview ${preview.path}`} className="environment-preview" onClose={() => setPreview(null)}>
      <div className="environment-files__toolbar"><h3>{preview.path}</h3><button className="text-button" onClick={() => setPreview(null)}>Close</button></div>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <p className="text-secondary">{size(preview.size)}{preview.truncated ? ' · Preview limited to 64 KiB' : ''}</p>
      {preview.text === null ? <p>This file has no text preview. Download it to open on your computer.</p> : <pre tabIndex={0}>{preview.text || '(Empty file)'}</pre>}
      <button className="text-button" disabled={pending || preview.size > 512 * 1024} onClick={() => void download(preview.path)}>Download file</button>
    </Modal>}
  </section>;
}
