import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RemoteFolderListing, SshHostKey } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { Modal } from './Modal';
import { Callout } from './controls';
import { HostKeyConfirm } from './McpConnections';
import type { SshServer } from './SshFields';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
/** Shows paths under the server's home folder as ~/…, the way people type them. */
export const tildePath = (path: string, home: string) => home && (path === home || path.startsWith(home + '/')) ? '~' + path.slice(home.length) : path;

/** Walks the server's folders one level at a time over SSH; picking returns the folder as ~/… when it is under home. */
export function RemoteFolderBrowser({ server, start, onPick, onClose }: { server: SshServer; start?: string; onPick(folder: string): void; onClose(): void }) {
  const [listing, setListing] = useState<RemoteFolderListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hostKey, setHostKey] = useState<{ host: string; keys: SshHostKey[] } | null>(null);
  const [trusting, setTrusting] = useState(false);
  const [pending, setPending] = useState<string | undefined>(start);

  const open = async (folder?: string, fallback = false) => {
    setLoading(true); setError(''); setPending(folder);
    try {
      const result = await api().browseSshFolder(server, folder);
      if ('hostKey' in result) { setHostKey(result.hostKey); return; }
      setListing(result);
    } catch (e) {
      // A half-typed start folder shouldn't block browsing: start from home instead.
      if (fallback && folder) return open(undefined);
      setError(cleanError(e));
    } finally { setLoading(false); }
  };
  useEffect(() => { void open(start?.trim() || undefined, true); }, []);

  const trust = async (fingerprint: string) => {
    setTrusting(true); setError('');
    try { await api().trustSshServer(server, fingerprint); setHostKey(null); await open(pending, true); }
    catch (e) { setError(cleanError(e)); } finally { setTrusting(false); }
  };

  const path = listing?.path ?? '';
  const parent = path && path !== '/' ? path.replace(/\/[^/]+$/, '') || '/' : '';
  const child = (name: string) => (path === '/' ? '' : path) + '/' + name;
  // Portaled so it stacks above the dialog that opened it instead of inside its scrolling body.
  return createPortal(
    <Modal className="confirm-dialog remote-browser" onClose={onClose} ariaLabel="Choose remote folder">
      <h2 className="confirm-dialog__title">Choose remote folder</h2>
      <div className="remote-browser__bar">
        <button type="button" className="icon-button icon-button--ghost icon-button--small" aria-label="Parent folder" disabled={!parent || loading} onClick={() => void open(parent)}><Icon name="arrow-up" size={14} /></button>
        <button type="button" className="icon-button icon-button--ghost icon-button--small" aria-label="Home folder" disabled={loading || !listing || path === listing.home} onClick={() => void open('~')}><Icon name="house" size={14} /></button>
        <span className="remote-browser__path" title={path}>{listing ? tildePath(path, listing.home) : server.host}</span>
      </div>
      {hostKey
        ? <Callout tone="warn" title="Confirm this server"><HostKeyConfirm scan={hostKey} busy={trusting} onTrust={fp => void trust(fp)} /></Callout>
        : (
          <div className={'remote-browser__list' + (loading ? ' is-loading' : '')} aria-label="Folders" aria-busy={loading}>
            {listing?.folders.map(folder => (
              <button type="button" key={folder.name} className="remote-browser__item" disabled={loading} onClick={() => void open(child(folder.name))}>
                <Icon name={folder.git ? 'folder-git-2' : 'folder'} size={14} />
                <span className="remote-browser__name">{folder.name}</span>
                <Icon name="chevron-right" size={12} />
              </button>
            ))}
            {listing && !listing.folders.length && !loading && <p className="remote-browser__empty">No folders here.</p>}
            {!listing && loading && <p className="remote-browser__empty">Connecting to {server.host}…</p>}
            {listing?.truncated && <p className="remote-browser__empty">Showing the first {listing.folders.length} folders. Type the path to reach others.</p>}
          </div>
        )}
      {error && <p className="confirm-dialog__error" role="alert">{error}</p>}
      <div className="confirm-dialog__actions">
        <button type="button" className="pill-button" onClick={onClose}>Cancel</button>
        <button type="button" className="pill-button pill-button--primary" disabled={!listing || loading || !!hostKey} onClick={() => { onPick(tildePath(path, listing!.home)); onClose(); }}>Use this folder</button>
      </div>
    </Modal>,
    document.body,
  );
}
