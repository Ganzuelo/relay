import type { McpConnectionInput } from '../../shared/types';

export type SshServer = NonNullable<McpConnectionInput['ssh']>;
export function SshFields({ value, onChange, disabled = false, compact = false }: { value: SshServer; onChange(value: SshServer): void; disabled?: boolean; compact?: boolean }) {
  const options = <>
    <label className="role-field">Username (optional)<input className="field" aria-label="SSH username" disabled={disabled} placeholder="Use SSH config or local username" value={value.username ?? ''} onChange={e => onChange({ ...value, username: e.target.value || undefined })} /></label>
    <label className="role-field">Port (optional)<input className="field" aria-label="SSH port" type="number" min={1} max={65535} disabled={disabled} placeholder="Use SSH config or 22" value={value.port ?? ''} onChange={e => onChange({ ...value, port: e.target.value ? Number(e.target.value) : undefined })} /></label>
    <label className="role-field">Local identity file (optional)<input className="field" aria-label="SSH identity file" disabled={disabled} placeholder="~/.ssh/id_ed25519" value={value.identityFile ?? ''} onChange={e => onChange({ ...value, identityFile: e.target.value || undefined })} /></label>
  </>;
  return <>
    <label className="role-field">Host<input className="field" aria-label="SSH host" required disabled={disabled} placeholder="server.example.com or SSH config alias" value={value.host} onChange={e => onChange({ ...value, host: e.target.value })} /></label>
    {compact ? <details className="ssh-options"><summary>Connection options</summary><div className="ssh-options__fields">{options}</div></details> : options}
    {!compact && <p className="settings-section__note">Uses your local SSH keys or SSH agent. Relay asks you to confirm a new server's fingerprint the first time it connects. Unlock encrypted keys in your SSH agent before testing.</p>}
  </>;
}
