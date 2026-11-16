// SSH building blocks for remote projects in the new renderer: server fields, first-connection host-key
// confirmation, the remote folder browser, saved-server editing (Settings), and per-agent access to a
// project's SSH connection. Behaviour follows the old renderer's SshFields/SshConnections/RemoteFolderBrowser
// and McpConnections' host-key and access pieces; the main process (system OpenSSH) is unchanged.
import { useEffect, useId, useState } from 'react';
import { ChevronRight, Folder, FolderGit2, Globe, Home, ArrowUp } from 'lucide-react';
import type { McpConnection, McpConnectionInput, RemoteFolderListing, SshConnection, SshHostKey } from '../../../shared/types';
import { sshConnectionLabel, sshHostname, sshServerFromConnection } from '../../../shared/sshConnection';
import { isUnknownHostKey } from '../../../shared/sshHostKey';
import { relay } from '../../bridge';
import { Modal } from '../../components/Modal';
import { Switch, ghostButton, solidButton, textField } from '../../components/controls';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { errorText } from '../conversation/errors';
import { hasRelayTools, isBusy, useConnections } from '../agents/runtime';

export type SshServer = NonNullable<McpConnectionInput['ssh']>;

const HOST_KEY_FILE: Record<string, string> = { 'ssh-ed25519': 'ssh_host_ed25519_key.pub', 'ssh-rsa': 'ssh_host_rsa_key.pub' };

/** A new server's fingerprint and the button that trusts it, like OpenSSH's first-connection prompt. */
export function HostKeyConfirm({ scan, busy, error, onTrust }: { scan: { host: string; keys: SshHostKey[] }; busy: boolean; error?: string; onTrust(fingerprint: string): void }) {
  const key = scan.keys[0];
  if (!key) return <p className="text-[13px] text-muted-foreground">The server didn't report a host key.</p>;
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      <p>Relay hasn't connected to {scan.host} before. Its {key.label} key fingerprint is:</p>
      <code className="rounded-sm bg-muted px-2 py-1.5 font-mono text-xs">{key.fingerprint}</code>
      <p className="text-muted-foreground">To double-check, run <code className="font-mono text-xs">ssh-keygen -lf /etc/ssh/{HOST_KEY_FILE[key.type] ?? 'ssh_host_ecdsa_key.pub'}</code> on the server and compare.</p>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div>
        <Button type="button" className={solidButton} disabled={busy} onClick={() => onTrust(key.fingerprint)}>{busy ? 'Connecting…' : 'Trust and connect'}</Button>
      </div>
    </div>
  );
}

/** Host, username, port and identity file for one SSH server (a project's own copy of the details). */
export function SshServerFields({ value, onChange, disabled }: { value: SshServer; onChange(next: SshServer): void; disabled?: boolean }) {
  const id = useId();
  const field = (label: string, key: string, node: React.ReactNode, hint?: string) => (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`${id}-${key}`} className="text-[13px] font-medium">{label}</label>
      {node}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
  return (
    <>
      {field('Host', 'host', <Input id={`${id}-host`} className={textField} required disabled={disabled} spellCheck={false} placeholder="server.example.com or SSH config alias" value={value.host} onChange={e => onChange({ ...value, host: e.target.value })} />, 'Uses your local SSH keys or SSH agent. A new server asks you to confirm its fingerprint.')}
      {field('Username (optional)', 'username', <Input id={`${id}-username`} className={textField} disabled={disabled} spellCheck={false} placeholder="Use SSH config or local username" value={value.username ?? ''} onChange={e => onChange({ ...value, username: e.target.value || undefined })} />)}
      {field('Port (optional)', 'port', <Input id={`${id}-port`} className={textField} type="number" min={1} max={65535} disabled={disabled} placeholder="Use SSH config or 22" value={value.port ?? ''} onChange={e => onChange({ ...value, port: e.target.value ? Number(e.target.value) : undefined })} />)}
      {field('Local identity file (optional)', 'identity', <Input id={`${id}-identity`} className={textField} disabled={disabled} spellCheck={false} placeholder="~/.ssh/id_ed25519" value={value.identityFile ?? ''} onChange={e => onChange({ ...value, identityFile: e.target.value || undefined })} />)}
    </>
  );
}

/** Shows paths under the server's home folder as ~/…, the way people type them. */
export const tildePath = (path: string, home: string) => (home && (path === home || path.startsWith(home + '/')) ? '~' + path.slice(home.length) : path);

/** Walks the server's folders one level at a time over SSH; picking returns the folder as ~/… under home. */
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
      const result = await relay().browseSshFolder(server, folder);
      if ('hostKey' in result) { setHostKey(result.hostKey); return; }
      setListing(result);
    } catch (e) {
      if (fallback && folder) return open(undefined);
      setError(errorText(e));
    } finally { setLoading(false); }
  };
  useEffect(() => { void open(start?.trim() || undefined, true); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const trust = async (fingerprint: string) => {
    setTrusting(true); setError('');
    try { await relay().trustSshServer(server, fingerprint); setHostKey(null); await open(pending, true); }
    catch (e) { setError(errorText(e)); } finally { setTrusting(false); }
  };

  const path = listing?.path ?? '';
  const parent = path && path !== '/' ? path.replace(/\/[^/]+$/, '') || '/' : '';
  const child = (name: string) => (path === '/' ? '' : path) + '/' + name;
  return (
    <Modal title="Choose remote folder" subtitle={server.host} onClose={onClose}
      footer={<>
        <Button type="button" className={ghostButton} onClick={onClose}>Cancel</Button>
        <Button type="button" className={solidButton} disabled={!listing || loading || !!hostKey} onClick={() => { onPick(tildePath(path, listing!.home)); onClose(); }}>Use this folder</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" className="h-7.5 min-w-7.5 px-0" aria-label="Parent folder" disabled={!parent || loading} onClick={() => void open(parent)}><ArrowUp className="size-3.5" /></Button>
          <Button type="button" variant="ghost" className="h-7.5 min-w-7.5 px-0" aria-label="Home folder" disabled={loading || !listing || path === listing.home} onClick={() => void open('~')}><Home className="size-3.5" /></Button>
          <span className="min-w-0 flex-1 truncate text-[13px]" title={path}>{listing ? tildePath(path, listing.home) : server.host}</span>
        </div>
        {hostKey
          ? <HostKeyConfirm scan={hostKey} busy={trusting} error={error} onTrust={fp => void trust(fp)} />
          : (
            <div className="flex flex-col" aria-busy={loading}>
              {listing?.folders.map(folder => (
                <Button type="button" variant="ghost" key={folder.name} disabled={loading} onClick={() => void open(child(folder.name))}
                  className="flex h-auto w-full items-center justify-start gap-2 whitespace-normal rounded-sm px-2 py-2 text-left text-[13px] hover:bg-muted">
                  {folder.git ? <FolderGit2 className="size-4 shrink-0" /> : <Folder className="size-4 shrink-0" />}
                  <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                  <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
                </Button>
              ))}
              {listing && !listing.folders.length && !loading && <p className="px-2 py-2 text-[13px] text-muted-foreground">No folders here.</p>}
              {!listing && loading && <p className="px-2 py-2 text-[13px] text-muted-foreground">Connecting to {server.host}…</p>}
              {listing?.truncated && <p className="px-2 py-2 text-xs text-muted-foreground">Showing the first {listing.folders.length} folders. Type the path to reach others.</p>}
            </div>
          )}
        {!hostKey && error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

type AuthMode = 'none' | 'identity';

/** Add or edit a saved SSH connection (Settings): display name, hostname, port, SSH agent or a key file. */
export function SshConnectionDialog({ connection, onClose, onSaved }: { connection?: SshConnection; onClose(): void; onSaved(saved: SshConnection): void }) {
  const id = useId();
  const [displayName, setDisplayName] = useState(connection?.displayName ?? '');
  const [hostname, setHostname] = useState(connection ? sshHostname(connection) : '');
  const [port, setPort] = useState(connection?.port ? String(connection.port) : '');
  const [auth, setAuth] = useState<AuthMode>(connection?.identityFile ? 'identity' : 'none');
  const [identity, setIdentity] = useState(connection?.identityFile ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    if (!displayName.trim()) { setError('Enter a display name.'); return; }
    if (port.trim() && !/^\d+$/.test(port.trim())) { setError('Enter an SSH port between 1 and 65535.'); return; }
    const portNumber = port.trim() ? Number(port.trim()) : undefined;
    if (portNumber !== undefined && (portNumber < 1 || portNumber > 65535)) { setError('Enter an SSH port between 1 and 65535.'); return; }
    if (auth === 'identity' && !identity.trim()) { setError('Enter the identity file, or choose No Auth.'); return; }
    setSaving(true); setError('');
    try {
      const saved = await relay().saveSshConnection({
        displayName: displayName.trim(), hostname: hostname.trim(),
        ...(portNumber !== undefined ? { port: portNumber } : {}),
        ...(auth === 'identity' ? { identityFile: identity.trim() } : {}),
      }, connection?.id);
      onSaved(saved);
    } catch (e) { setSaving(false); setError(errorText(e)); }
  };

  return (
    <Modal title={connection ? 'Edit SSH connection' : 'Add SSH connection'} onClose={onClose}
      footer={<>
        <Button type="button" className={ghostButton} disabled={saving} onClick={onClose}>Cancel</Button>
        <Button type="button" className={solidButton} disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button>
      </>}>
      <form className="flex flex-col gap-4" onSubmit={e => { e.preventDefault(); if (!saving) void save(); }}>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-name`} className="text-[13px] font-medium">Display name</label>
          <Input id={`${id}-name`} className={textField} value={displayName} maxLength={80} autoFocus disabled={saving} spellCheck={false} onChange={e => { setDisplayName(e.target.value); setError(''); }} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-host`} className="text-[13px] font-medium">Hostname</label>
          <Input id={`${id}-host`} className={textField} disabled={saving} spellCheck={false} placeholder="host.com or user@host.com" value={hostname} onChange={e => { setHostname(e.target.value); setError(''); }} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-port`} className="text-[13px] font-medium">SSH port <span className="font-normal text-muted-foreground">(optional)</span></label>
          <Input id={`${id}-port`} className={textField} inputMode="numeric" disabled={saving} spellCheck={false} value={port} onChange={e => { setPort(e.target.value); setError(''); }} />
        </div>
        <div className="flex gap-2" role="group" aria-label="Authentication">
          {(['none', 'identity'] as const).map(mode => (
            <Button key={mode} type="button" variant={auth === mode ? 'default' : 'outline'} className={auth === mode ? solidButton : ghostButton} aria-pressed={auth === mode} disabled={saving} onClick={() => setAuth(mode)}>
              {mode === 'none' ? 'No Auth' : 'Identity'}
            </Button>
          ))}
        </div>
        <p className="-mt-1 text-xs text-muted-foreground">{auth === 'none' ? 'Uses your SSH agent or default keys.' : 'Uses a key file on this computer.'}</p>
        {auth === 'identity' && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-identity`} className="text-[13px] font-medium">Identity file</label>
            <Input id={`${id}-identity`} className={textField} disabled={saving} spellCheck={false} placeholder="~/.ssh/id_ed25519" value={identity} onChange={e => { setIdentity(e.target.value); setError(''); }} />
          </div>
        )}
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      </form>
    </Modal>
  );
}

/** Live status of a project's SSH connection, with Test and first-connection host-key confirmation. */
export function SshConnectionStatus({ connection }: { connection: McpConnection }) {
  const [testing, setTesting] = useState(false);
  const [scan, setScan] = useState<{ host: string; keys: SshHostKey[] } | null>(null);
  const [scanError, setScanError] = useState('');
  const [trusting, setTrusting] = useState(false);
  const unknownHost = connection.transport === 'ssh' && connection.status === 'error' && isUnknownHostKey(connection.detail);

  useEffect(() => {
    if (!unknownHost) { setScan(null); return; }
    let live = true; setScan(null); setScanError('');
    relay().scanSshHostKey(connection.id).then(r => { if (live) setScan(r); }, e => { if (live) setScanError(errorText(e)); });
    return () => { live = false; };
  }, [connection.id, unknownHost, connection.detail]);

  const trust = (fingerprint: string) => {
    setTrusting(true); setScanError('');
    relay().trustSshHostKey(connection.id, fingerprint).catch(e => setScanError(errorText(e))).finally(() => setTrusting(false));
  };
  const test = async () => {
    setTesting(true);
    try { await relay().testMcpConnection(connection.id); } catch { /* The outcome lands in the connection status. */ } finally { setTesting(false); }
  };

  const text = !connection.enabled || connection.status === 'disabled' ? 'Turned off. Agents cannot use it.'
    : connection.status === 'connected' ? 'Connected'
    : connection.status === 'connecting' ? 'Connecting…'
    : connection.status === 'error' ? (connection.detail || 'Connection problem.')
    : 'Not checked yet.';
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-3">
        <p className={cn('min-w-0 flex-1 text-[13px]', connection.status === 'error' ? 'text-danger' : 'text-muted-foreground')}>{unknownHost ? 'Confirm this server' : text}</p>
        <Button type="button" className={ghostButton} disabled={testing || !connection.enabled} onClick={() => void test()}>{testing ? 'Testing…' : 'Test connection'}</Button>
      </div>
      {unknownHost && (scan
        ? <HostKeyConfirm scan={scan} busy={trusting} error={scanError} onTrust={trust} />
        : <p className="text-[13px] text-muted-foreground">{scanError || 'Reading the server\u2019s fingerprint…'}</p>)}
    </div>
  );
}

/**
 * Which agents may run commands on a remote project, and what they can run. Every command asks for approval,
 * including for Auto agents; read-only agents cannot run SSH commands at all.
 */
export function SshAgentAccess({ connection }: { connection: McpConnection }) {
  const bots = useApp(s => s.bots);
  const connections = useConnections();
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const toggle = async (botId: string, name: string, enabled: boolean) => {
    setPending(botId); setError('');
    try { await relay().setAgentMcpConnection(botId, connection.id, enabled); }
    catch (e) { setError(`${name}: ${errorText(e)}`); }
    finally { setPending(''); }
  };
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-[13px] text-muted-foreground">Choose which agents can run commands on this server. Every command asks for approval, including for Auto agents. Read-only agents cannot run SSH commands. This is full shell access as your SSH user — the project folder is only the default folder, not a boundary.</p>
      {bots.length === 0 && <p className="text-[13px] text-muted-foreground">Create an agent to give it access.</p>}
      <ul>
        {bots.map(bot => {
          const supported = hasRelayTools(connections, bot.runtime);
          const on = !!bot.mcpConnectionIds?.includes(connection.id);
          return (
            <li key={bot.id} className="flex items-center gap-3 rounded-sm px-2 py-2.5">
              <Globe aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{bot.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{!supported ? 'Requires Codex or Claude account runtime' : bot.permissions === 'read-only' ? 'Read-only agents cannot run SSH commands' : on ? 'Can run commands on this server' : 'No access'}</span>
              </span>
              <Switch on={on} label={`Let ${bot.name} use ${connection.name}`} disabled={!!pending || isBusy(bot) || !supported} onChange={next => void toggle(bot.id, bot.name, next)} />
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">Tools (1): ssh_exec — run a shell command on this server. Discovery never contacts the server.</p>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}

export { sshServerFromConnection, sshConnectionLabel };
