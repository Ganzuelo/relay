import type { McpConnectionInput } from '../../shared/types';

export type SshServer = NonNullable<McpConnectionInput['ssh']>;
export function SshFields({ value, onChange, disabled = false, compact = false, rows = false }: { value: SshServer; onChange(value: SshServer): void; disabled?: boolean; compact?: boolean; rows?: boolean }) {
  const inputClass = 'field' + (rows ? ' field--wide' : '');
  const host = <input className={inputClass} aria-label="SSH host" required disabled={disabled} placeholder="server.example.com or SSH config alias" value={value.host} onChange={e => onChange({ ...value, host: e.target.value })} />;
  const username = <input className={inputClass} aria-label="SSH username" disabled={disabled} placeholder="Use SSH config or local username" value={value.username ?? ''} onChange={e => onChange({ ...value, username: e.target.value || undefined })} />;
  const port = <input className={inputClass} aria-label="SSH port" type="number" min={1} max={65535} disabled={disabled} placeholder="Use SSH config or 22" value={value.port ?? ''} onChange={e => onChange({ ...value, port: e.target.value ? Number(e.target.value) : undefined })} />;
  const identity = <input className={inputClass} aria-label="SSH identity file" disabled={disabled} placeholder="~/.ssh/id_ed25519" value={value.identityFile ?? ''} onChange={e => onChange({ ...value, identityFile: e.target.value || undefined })} />;
  if (rows) return <>
    <div className="settings-row"><span className="settings-row__stack"><span>Host</span><span className="text-secondary">Uses your SSH keys or agent. A new server asks you to confirm its fingerprint.</span></span>{host}</div>
    <div className="settings-row"><span>Username</span>{username}</div>
    <div className="settings-row"><span>Port</span>{port}</div>
    <div className="settings-row"><span>Identity file</span>{identity}</div>
  </>;
  const options = <>
    <label className="role-field">Username (optional){username}</label>
    <label className="role-field">Port (optional){port}</label>
    <label className="role-field">Local identity file (optional){identity}</label>
  </>;
  return <>
    <label className="role-field">Host{host}</label>
    {compact ? <details className="ssh-options"><summary>Connection options</summary><div className="ssh-options__fields">{options}</div></details> : options}
    {!compact && <p className="settings-section__note">Uses your local SSH keys or SSH agent. Relay asks you to confirm a new server's fingerprint the first time it connects. Unlock encrypted keys in your SSH agent before testing.</p>}
  </>;
}
