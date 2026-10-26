import { useState } from 'react';
import type { AppState, SshConnection } from '../../shared/types';
import { sshConnectionLabel, sshHostname } from '../../shared/sshConnection';
import { api, Icon } from '../lib/ui';
import { Modal } from './Modal';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

type AuthMode = 'none' | 'identity';

/** Display name, host, optional port, and either the SSH agent or a key file. */
export function SshConnectionDialog({ connection, onClose, onSaved }: { connection?: SshConnection; onClose(): void; onSaved(saved: SshConnection): void }) {
  const [displayName, setDisplayName] = useState(connection?.displayName ?? '');
  const [hostname, setHostname] = useState(connection ? sshHostname(connection) : '');
  const [port, setPort] = useState(connection?.port ? String(connection.port) : '');
  const [auth, setAuth] = useState<AuthMode>(connection?.identityFile ? 'identity' : 'none');
  const [identity, setIdentity] = useState(connection?.identityFile ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    const name = displayName.trim();
    if (!name) { setError('Enter a display name.'); return; }
    if (port.trim() && !/^\d+$/.test(port.trim())) { setError('Enter an SSH port between 1 and 65535.'); return; }
    const portNumber = port.trim() ? Number(port.trim()) : undefined;
    if (portNumber !== undefined && (portNumber < 1 || portNumber > 65535)) { setError('Enter an SSH port between 1 and 65535.'); return; }
    if (auth === 'identity' && !identity.trim()) { setError('Enter the identity file, or choose No Auth.'); return; }
    setSaving(true); setError('');
    try {
      const saved = await api().saveSshConnection({
        displayName: name,
        hostname: hostname.trim(),
        ...(portNumber !== undefined ? { port: portNumber } : {}),
        ...(auth === 'identity' ? { identityFile: identity.trim() } : {}),
      }, connection?.id);
      onSaved(saved);
    } catch (e) { setSaving(false); setError(cleanError(e)); }
  };

  return (
    <Modal className="confirm-dialog ssh-connect" onClose={onClose} ariaLabel={connection ? 'Edit SSH connection' : 'Add SSH connection'}>
      <div className="project-create__head">
        <h2 className="confirm-dialog__title">{connection ? 'Edit SSH connection' : 'Add SSH connection'}</h2>
        <button type="button" className="icon-button icon-button--ghost project-create__close" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button>
      </div>
      <label className="role-field">Display name
        <span className={'project-name ssh-connect__name' + (error && !displayName.trim() ? ' is-invalid' : '')}>
          <span className="project-name__icon" aria-hidden><Icon name="globe" size={18} /></span>
          <input className="project-name__input" aria-label="Display name" value={displayName} maxLength={80} autoFocus disabled={saving} spellCheck={false}
            onChange={e => { setDisplayName(e.target.value); setError(''); }}
            onKeyDown={e => { if (e.key === 'Enter' && !saving) void save(); }} />
        </span>
      </label>
      <label className="role-field">Hostname
        <input className="field" aria-label="Hostname" disabled={saving} spellCheck={false} placeholder="host.com or user@host.com" value={hostname}
          onChange={e => { setHostname(e.target.value); setError(''); }} />
      </label>
      <label className="role-field"><span>SSH port <span className="text-tertiary">(optional)</span></span>
        <input className="field" aria-label="SSH port" inputMode="numeric" disabled={saving} spellCheck={false} value={port}
          onChange={e => { setPort(e.target.value); setError(''); }} />
      </label>
      <div className="ssh-auth" role="group" aria-label="Authentication">
        <button type="button" className={'ssh-auth__option' + (auth === 'none' ? ' is-selected' : '')} aria-pressed={auth === 'none'} disabled={saving} onClick={() => setAuth('none')}>No Auth</button>
        <button type="button" className={'ssh-auth__option' + (auth === 'identity' ? ' is-selected' : '')} aria-pressed={auth === 'identity'} disabled={saving} onClick={() => setAuth('identity')}>Identity</button>
      </div>
      {auth === 'identity' && (
        <label className="role-field">Identity file
          <input className="field" aria-label="SSH identity file" disabled={saving} spellCheck={false} placeholder="~/.ssh/id_ed25519" value={identity}
            onChange={e => { setIdentity(e.target.value); setError(''); }} />
        </label>
      )}
      {error && <p className="confirm-dialog__error" role="alert">{error}</p>}
      <div className="confirm-dialog__actions">
        <button type="button" className="pill-button" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="button" className="pill-button pill-button--primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </Modal>
  );
}

/** Settings list of SSH connections used when a project folder is on a remote computer. */
export function SshSettings({ state }: { state: AppState }) {
  const [editing, setEditing] = useState<SshConnection | 'new' | null>(null);
  const [error, setError] = useState('');
  const connections = state.sshConnections ?? [];
  const remove = (connection: SshConnection) => {
    setError('');
    api().removeSshConnection(connection.id).catch(e => setError(cleanError(e)));
  };
  return (
    <div className="settings__sections">
      <section className="settings-section">
        <h3 className="settings-section__title">SSH connections</h3>
        <div className="settings-card">
          {!connections.length && <div className="settings-row text-tertiary">No SSH connections yet.</div>}
          {connections.map(connection => (
            <div key={connection.id} className="settings-row">
              <span className="settings-row__stack">
                <span className="ssh-settings__name"><Icon name="globe" size={14} />{connection.displayName}</span>
                <span className="text-secondary">{sshConnectionLabel(connection)}{connection.identityFile ? ' · Identity' : ' · No Auth'}</span>
              </span>
              <span className="settings-row__controls">
                <button type="button" className="text-button" aria-label={`Edit ${connection.displayName}`} onClick={() => setEditing(connection)}>Edit</button>
                <button type="button" className="text-button text-button--danger" aria-label={`Remove ${connection.displayName}`} onClick={() => remove(connection)}>Remove</button>
              </span>
            </div>
          ))}
        </div>
        <p className="settings-section__note">Remote projects use these connections. No Auth uses your SSH agent or default keys. Identity uses a key file on this computer. Each project keeps its own copy, and Relay asks you to confirm a new server's fingerprint the first time it connects.</p>
      </section>
      {error && <p className="confirm-dialog__error" role="alert">{error}</p>}
      <div><button type="button" className="pill-button" onClick={() => setEditing('new')}><Icon name="plus" size={14} /> Add SSH connection</button></div>
      {editing && <SshConnectionDialog connection={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={() => setEditing(null)} />}
    </div>
  );
}
