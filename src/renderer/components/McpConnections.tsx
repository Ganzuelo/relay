import { useEffect, useState, type ReactNode } from 'react';
import type { AppState, McpConnection, McpConnectionInput, McpCredentials, SshHostKey } from '../../shared/types';
import { isUnknownHostKey } from '../../shared/sshHostKey';
import { MCP_PRESETS, type McpPreset } from '../../shared/mcpPresets';
import { api, Icon } from '../lib/ui';
import { Callout, Select, type CalloutTone } from './controls';
import { connectorLogo } from '../lib/connectorLogos';
import { SshFields } from './SshFields';

export const presetFor = (id: string | null | undefined) => MCP_PRESETS.find(p => p.id === id);

export function PresetMark({ preset, size = 42 }: { preset?: McpPreset; size?: number }) {
  if (!preset) return <span className="mcp-custom-mark" style={{ width: size, height: size }}><Icon name="server" size={size * 0.48} /></span>;
  const logo = connectorLogo(preset.id);
  if (logo) return (
    <span className={'connector-logo' + (logo.fullBleed ? ' is-full-bleed' : '')} style={{ width: size, height: size, borderRadius: size * 0.24, padding: logo.fullBleed ? 0 : size * 0.18 }}>
      <img src={logo.url} alt="" draggable={false} />
    </span>
  );
  return <span className="mcp-custom-mark" style={{ width: size, height: size }}><Icon name="plug" size={size * 0.48} /></span>;
}

function statusText(c: McpConnection) {
  if (c.status === 'connected') return `Connected · ${c.tools.length} tools`;
  if (c.auth === 'oauth' && !c.signedIn && c.status !== 'connecting') return 'Not signed in';
  // A restart resets live status to untested; saved credentials still reconnect on Test or first agent use.
  if (c.status === 'untested') return c.auth === 'oauth' ? 'Signed in · reconnects on use' : c.hasCredentials ? 'Token saved · reconnects on use' : 'Not tested';
  return c.status === 'connecting' ? 'Connecting…' : c.status === 'disabled' ? 'Disabled' : 'Needs attention';
}

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function statusTone(c: McpConnection): CalloutTone {
  if (c.status === 'connected') return 'success';
  if (c.status === 'error') return isUnknownHostKey(c.detail) ? 'warn' : 'danger';
  return c.auth === 'oauth' && !c.signedIn && c.status !== 'connecting' ? 'warn' : 'neutral';
}

const HOST_KEY_FILE: Record<string, string> = { 'ssh-ed25519': 'ssh_host_ed25519_key.pub', 'ssh-rsa': 'ssh_host_rsa_key.pub' };

/** A new server's fingerprint and the button that trusts it, like OpenSSH's interactive first-connection prompt. */
export function HostKeyConfirm({ scan, busy, error, onTrust }: { scan: { host: string; keys: SshHostKey[] }; busy: boolean; error?: string; onTrust(fingerprint: string): void }) {
  const key = scan.keys[0];
  return <>
    <p>Relay hasn't connected to {scan.host} before. Its {key.label} key fingerprint is:</p>
    <code className="host-key__fingerprint">{key.fingerprint}</code>
    <p className="callout__hint">To double-check, run <code>ssh-keygen -lf /etc/ssh/{HOST_KEY_FILE[key.type] ?? 'ssh_host_ecdsa_key.pub'}</code> on the server and compare.</p>
    {error && <p className="host-key__error" role="alert">{error}</p>}
    <div className="host-key__actions">
      <button type="button" className="pill-button pill-button--small pill-button--primary" disabled={busy} onClick={() => onTrust(key.fingerprint)}>
        {busy ? 'Connecting…' : 'Trust and connect'}
      </button>
    </div>
  </>;
}

/** Keeps its own progress and errors so the outcome shows here once, not again as a page error. */
function HostKeyPrompt({ connection }: { connection: McpConnection }) {
  const [scan, setScan] = useState<{ host: string; keys: SshHostKey[] } | null>(null);
  const [error, setError] = useState('');
  const [trusting, setTrusting] = useState(false);
  useEffect(() => {
    let live = true; setScan(null); setError('');
    api().scanSshHostKey(connection.id).then(r => { if (live) setScan(r); }, e => { if (live) setError(cleanError(e)); });
    return () => { live = false; };
  }, [connection.id, connection.detail]);
  const trust = (fingerprint: string) => {
    setTrusting(true); setError('');
    api().trustSshHostKey(connection.id, fingerprint).catch(e => setError(cleanError(e))).finally(() => setTrusting(false));
  };
  const target = connection.ssh ? `${connection.ssh.username ? connection.ssh.username + '@' : ''}${connection.ssh.host}` : '';
  if (!scan) return error
    ? <p className="callout__hint">{error} You can also connect once from a terminal with <code>ssh {target}</code> and accept the key there, then test again.</p>
    : <p>Reading the server's fingerprint…</p>;
  return <HostKeyConfirm scan={scan} busy={trusting} error={error} onTrust={trust} />;
}

const BADGE_ICONS = { success: 'circle-check', warn: 'circle-alert', danger: 'circle-alert', neutral: 'plug' } as const;
/** A compact status mark for headers: a green check when connected, with the details in its tooltip. */
export function ConnectionBadge({ connection: c }: { connection: McpConnection }) {
  const tone = c.status === 'connecting' ? 'neutral' : statusTone(c);
  const label = statusText(c) + (c.detail && c.status !== 'connected' ? ` · ${c.detail}` : '');
  return <span className={'connection-badge is-' + tone + (c.status === 'connecting' ? ' is-busy' : '')} role="img" aria-label={label} title={label}>
    <Icon name={c.status === 'connecting' ? 'refresh-cw' : BADGE_ICONS[tone]} size={16} />
  </span>;
}

function ConnectionStatus({ connection: c, action }: { connection: McpConnection; action?: ReactNode }) {
  const detail = c.status !== 'connected' ? c.detail : undefined;
  const unknownHost = c.transport === 'ssh' && c.status === 'error' && isUnknownHostKey(detail);
  return <div className="mcp-status"><Callout tone={statusTone(c)} title={unknownHost ? 'Confirm this server' : statusText(c)}>
    {unknownHost ? <HostKeyPrompt connection={c} /> : detail && <p>{detail}</p>}
    {action}
  </Callout></div>;
}

export function McpCards({ state, query, onOpen }: { state: AppState; query: string; onOpen(id: string): void }) {
  const q = query.trim().toLowerCase();
  const projectConnections = new Set(state.projects.flatMap(p => p.location ? [p.location.connectionId] : []));
  const visible = state.mcpConnections.filter(c => !projectConnections.has(c.id));
  const connections = visible.filter(c => !q || `${c.name} ${c.transport} ${c.ssh?.host ?? ''} MCP extensions connectors services`.toLowerCase().includes(q));
  const added = new Set(state.mcpConnections.map(c => c.presetId).filter(Boolean));
  const suggested = MCP_PRESETS.filter(p => !added.has(p.id) && (!q || `${p.name} ${p.description} MCP extensions connectors services`.toLowerCase().includes(q)));
  return <>
    <section className="connect__section">
      <div className="mcp-section-head"><h3 className="connect__section-title">Your extensions</h3><span className="mcp-section-count">{visible.length}</span></div>
      <div className="connect__grid">{connections.map(c => <div className="app-card" key={c.id}>
        <button className="app-card__main" aria-label={`Open ${c.name}`} onClick={() => onOpen(c.id)}>
          <PresetMark preset={presetFor(c.presetId)} /><span className="app-card__text"><span className="app-card__name">{c.name}</span><span className={"app-card__desc mcp-card-status" + (c.status === 'connected' ? ' is-connected' : '')}><Icon name={c.status === 'connected' ? 'check' : c.status === 'connecting' ? 'refresh-cw' : 'plug'} size={12} />{statusText(c)}</span></span>
        </button><button className="icon-button icon-button--ghost icon-button--sm" aria-label={`Manage ${c.name}`} title="Manage" onClick={() => onOpen(c.id)}><Icon name="gear" size={14} /></button>
      </div>)}</div>
      {!visible.length && !q && <div className="mcp-empty"><Icon name="plug" size={22} /><div><strong>Connect your first service</strong><p>Choose a service below, or use the + button to add your own.</p></div></div>}
    </section>
    {suggested.length > 0 && <section className="connect__section">
      <div className="mcp-section-head"><h3 className="connect__section-title">Suggested</h3><span className="mcp-section-count">{suggested.length}</span></div>
      <div className="connect__grid">{suggested.map(p => <div className="app-card" key={p.id}>
        <button className="app-card__main" aria-label={`Set up ${p.name}`} onClick={() => onOpen('preset:' + p.id)}>
          <PresetMark preset={p} /><span className="app-card__text"><span className="app-card__name">{p.name}</span><span className="app-card__desc">{p.description}</span></span>
        </button><button className="icon-button icon-button--sm app-card__add" aria-label={`Add ${p.name}`} title={`Add ${p.name}`} onClick={() => onOpen('preset:' + p.id)}><Icon name="plus" size={16} /></button>
      </div>)}</div>
    </section>}
    {q && !connections.length && !suggested.length && <div className="mcp-empty" role="status"><Icon name="search" size={22} /><div><strong>No extensions found</strong><p>Try another service name.</p></div></div>}
  </>;
}

/** `connection` is undefined for a new connection; `preset` drives the guided view for suggested services. */
export function McpDetail({ state, connection, preset, onSaved, onBack, onClose }: { state: AppState; connection?: McpConnection; preset?: McpPreset; onSaved(id: string): void; onBack(): void; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const perform = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  return <div className="connect-detail">
    <div className="connect-detail__nav"><button className="icon-button icon-button--ghost" aria-label="Back to extensions" onClick={onBack}><Icon name="chevron-left" /></button><button className="icon-button icon-button--ghost connect-detail__close" aria-label="Close" title="Close" onClick={onClose}><Icon name="close" /></button></div>
    <div className="connect-detail__scroll">
      {preset
        ? <PresetSetup preset={preset} connection={connection} busy={busy} perform={perform} onSaved={onSaved} onBack={onBack} />
        : <CustomServer connection={connection} busy={busy} perform={perform} onSaved={onSaved} onBack={onBack} />}
      {error && <p role="alert" className="skills-tab__error">{error}</p>}
      {connection && <ConnectionAccess state={state} connection={connection} busy={busy} perform={perform} />}
    </div>
  </div>;
}

type Perform = (action: () => Promise<void>) => Promise<void>;
interface FormProps { connection?: McpConnection; busy: boolean; perform: Perform; onSaved(id: string): void; onBack(): void }

/** Sign-in state and actions for an OAuth connection. Sign-in waits for the browser, so it runs outside `busy`. */
function OAuthControls({ connection, name, busy, perform }: { connection: McpConnection; name: string; busy: boolean; perform: Perform }) {
  const waiting = connection.status === 'connecting' && !connection.signedIn;
  if (waiting) return <div className="mcp-actions">
    <span className="text-secondary">Finish signing in in your browser…</span>
    <button type="button" className="pill-button" onClick={() => void api().cancelMcpSignIn(connection.id)}>Cancel</button>
  </div>;
  if (connection.signedIn) return <div className="mcp-actions">
    <span className="text-success">Signed in</span>
    <button type="button" className="pill-button" disabled={busy} onClick={() => void perform(() => api().testMcpConnection(connection.id))}>Test</button>
    <button type="button" className="pill-button" disabled={busy} onClick={() => void perform(() => api().signOutMcpConnection(connection.id))}>Sign out</button>
  </div>;
  return <div className="mcp-actions">
    <button type="button" className="pill-button pill-button--primary" disabled={busy || !connection.enabled} onClick={() => void perform(() => api().signInMcpConnection(connection.id))}>Sign in with {name}</button>
  </div>;
}

function PresetSetup({ preset, connection, busy, perform, onSaved, onBack }: FormProps & { preset: McpPreset }) {
  const [token, setToken] = useState('');
  const input = (): McpConnectionInput => ({ name: preset.name, transport: preset.transport, url: preset.url, command: preset.command, args: preset.args,
    enabled: true, auth: preset.auth === 'oauth' ? 'oauth' : preset.transport === 'http' ? 'headers' : undefined, presetId: preset.id });
  const credentials = (): McpCredentials | null | undefined => {
    if (preset.auth !== 'token') return undefined;
    if (!token.trim()) return connection ? undefined : null;
    const secret = { [preset.token!.header]: (preset.token!.prefix ?? '') + token.trim() };
    return preset.transport === 'stdio' ? { headers: {}, env: secret } : { headers: secret, env: {} };
  };
  const connect = () => perform(async () => {
    if (preset.auth === 'token' && !preset.token!.optional && !token.trim() && !connection?.hasCredentials) throw new Error(`Paste your ${preset.token!.label.toLowerCase()} first.`);
    const saved = await api().saveMcpConnection(input(), connection?.id, credentials());
    setToken(''); onSaved(saved.id);
    if (preset.auth === 'oauth') await api().signInMcpConnection(saved.id);
    else await api().testMcpConnection(saved.id);
  });
  // The primary action sits in the header, across from the logo. Only OAuth services say "Sign in"; token, public and
  // local services connect without an account sign-in.
  const action = connection?.auth === 'oauth'
    ? <OAuthControls connection={connection} name={preset.name} busy={busy} perform={perform} />
    : <div className="mcp-actions">
      <button type="button" className="pill-button pill-button--primary" disabled={busy || connection?.status === 'connecting'} onClick={() => void connect()}>
        {busy ? 'Working…' : preset.auth === 'oauth' ? `Sign in with ${preset.name}` : !connection ? 'Connect' : preset.auth === 'token' ? 'Save and test' : 'Test connection'}
      </button>
    </div>;
  return <>
    <div className="mcp-preset-head">
      <PresetMark preset={preset} size={48} />
      <div className="mcp-preset-head__text"><h2 className="connect-detail__name">{preset.name}</h2><div className="text-secondary">{preset.description}</div></div>
      <div className="mcp-preset-head__action">{action}<a className="icon-button icon-button--ghost" href={preset.docsUrl} target="_blank" rel="noreferrer" aria-label={`${preset.name} service docs`} title="Service docs"><Icon name="arrow-right-up" size={18} /></a></div>
    </div>
    <p className="connect-detail__desc mcp-setup-note"><Icon name={preset.transport === 'stdio' ? 'terminal' : 'lock'} size={16} /><span>
      {preset.auth === 'oauth' ? `Sign in with your ${preset.name} account in your browser. Relay keeps the session encrypted on this computer and never shows it to agents.`
        : preset.auth === 'token' ? `Connects with a ${preset.token!.label.toLowerCase()}. It stays encrypted on this computer and is never shown to agents.`
        : preset.transport === 'stdio' ? 'Runs locally on this computer through npx. No account needed; the first connection downloads the server.'
        : 'Public service. No account needed.'}
      </span></p>
    {preset.auth === 'token' && <label className="role-field">{preset.token!.label}{preset.token!.optional && ' (optional)'}
      <input className="field" type="password" autoComplete="off" spellCheck={false} aria-label={preset.token!.label} value={token} onChange={e => setToken(e.target.value)}
        placeholder={connection?.hasCredentials ? 'Saved securely. Paste a new one to replace it.' : ''} />
      <span className="settings-section__note mcp-token-help">{preset.token!.help}</span>
    </label>}
    {connection && <div className="mcp-actions"><button type="button" className="text-button text-button--danger" disabled={busy} onClick={() => void perform(async () => { await api().removeMcpConnection(connection.id); onBack(); })} aria-label={`Remove ${preset.name}`} title={`Remove ${preset.name}`}><Icon name="trash" size={16} />Remove extension</button></div>}
  </>;
}

function CustomServer({ connection, busy, perform, onSaved, onBack }: FormProps) {
  const [draft, setDraft] = useState<McpConnectionInput>(() => connection ?? { name: '', transport: 'http', url: '', enabled: true, auth: 'headers' });
  const [args, setArgs] = useState(JSON.stringify(connection?.args ?? []));
  const [credentials, setCredentials] = useState('');
  const [replaceCredentials, setReplaceCredentials] = useState(false);
  const oauth = draft.transport === 'http' && draft.auth === 'oauth';
  const save = async (test: boolean) => {
    const values = draft.transport === 'stdio' ? JSON.parse(args) : undefined;
    if (values && (!Array.isArray(values) || !values.every(x => typeof x === 'string'))) throw new Error('Arguments must be a JSON array of strings.');
    let secret: McpCredentials | null | undefined;
    if (!oauth && (replaceCredentials || credentials.trim())) {
      const parsed = credentials.trim() ? JSON.parse(credentials) : {};
      if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || !Object.values(parsed).every(v => typeof v === 'string')) throw new Error('Credentials must be a JSON object of string values.');
      secret = Object.keys(parsed).length ? { headers: draft.transport === 'http' ? parsed : {}, env: draft.transport === 'stdio' ? parsed : {} } : null;
    }
    const saved = await api().saveMcpConnection({ ...draft, args: values }, connection?.id, secret);
    setCredentials(''); setReplaceCredentials(false); onSaved(saved.id);
    if (test) { if (oauth && !saved.signedIn) await api().signInMcpConnection(saved.id); else await api().testMcpConnection(saved.id); }
  };
  const set = (patch: Partial<McpConnectionInput>) => setDraft(d => ({ ...d, ...patch }));
  // Settings that change the server or auth mode end the saved OAuth session, so sign-in state only applies to the saved form.
  const unchanged = !!connection && connection.url === draft.url && connection.auth === draft.auth && connection.transport === draft.transport;
  return <>
    <div className="mcp-preset-head"><PresetMark size={48} /><div className="mcp-preset-head__text"><h2 className="connect-detail__name">{connection ? connection.name : 'Add connection'}</h2><span className="text-secondary">{draft.transport === 'ssh' ? 'SSH server' : 'Custom extension'}</span></div></div>
    <p className="connect-detail__desc">{draft.transport === 'ssh' ? 'Connect to a remote server using SSH keys or your local SSH agent.' : 'Use the connection details supplied by the service. Credentials stay encrypted on this computer.'}</p>
    <form className="mcp-form" onSubmit={e => { e.preventDefault(); void perform(() => save(false)); }}>
      <label className="role-field">Name<input className="field" aria-label="Connection name" required maxLength={80} value={draft.name} onChange={e => set({ name: e.target.value })} /></label>
      <div className="settings-row"><span>Connection type</span><Select ariaLabel="MCP transport" value={draft.transport} options={[{ value: 'http', label: 'Remote HTTP' }, { value: 'stdio', label: 'Local command' }, ...(connection?.transport === 'ssh' ? [{ value: 'ssh' as const, label: 'SSH server' }] : [])]} onChange={transport => { set({ transport, auth: transport === 'http' ? 'headers' : undefined }); setCredentials(''); setReplaceCredentials(true); }} /></div>
      {draft.transport === 'ssh' ? <>
        <SshFields value={draft.ssh ?? { host: '' }} onChange={ssh => set({ ssh })} disabled={busy} />
        <p className="settings-section__note">Save and test connects to the server and runs “true”. Agent commands require approval. Each command starts a new remote shell; cancelling disconnects SSH, but remote processes may continue.</p>
      </> : draft.transport === 'http' ? <>
        <label className="role-field">Server URL<input className="field" aria-label="MCP server URL" required placeholder="https://service.example/mcp" value={draft.url ?? ''} onChange={e => set({ url: e.target.value })} /></label>
        <div className="settings-row"><span>Authentication</span><Select ariaLabel="MCP authentication" value={draft.auth ?? 'headers'} options={[{ value: 'headers', label: 'Token or headers' }, { value: 'oauth', label: 'Sign in with browser' }]} onChange={auth => set({ auth })} /></div>
      </> : <>
        <label className="role-field">Executable<input className="field" aria-label="MCP command" required placeholder="npx" value={draft.command ?? ''} onChange={e => set({ command: e.target.value })} /></label>
        <label className="role-field">Arguments (JSON array)<textarea className="field field--area" aria-label="MCP arguments" value={args} onChange={e => setArgs(e.target.value)} placeholder={'["-y", "your-mcp-server"]'} /></label>
        <label className="role-field">Working folder (optional)<input className="field" aria-label="MCP folder" value={draft.cwd ?? ''} onChange={e => set({ cwd: e.target.value })} /></label>
        <p className="settings-section__note">Testing or using this connection runs the executable on your computer. Put tokens in Environment variables, not arguments.</p>
      </>}
      {draft.transport === 'ssh' ? null : oauth ? <p className="settings-section__note">Relay opens the service's sign-in page in your browser. The server must support OAuth with dynamic client registration.</p> : <>
        <label className="role-field">{draft.transport === 'http' ? 'Headers' : 'Environment variables'} (JSON object)
          <textarea className="field field--area mcp-credentials" aria-label="MCP credentials" autoComplete="off" spellCheck={false} value={credentials} onChange={e => setCredentials(e.target.value)} placeholder={connection?.hasCredentials ? 'Saved securely. Leave blank to keep.' : draft.transport === 'http' ? '{"Authorization":"Bearer your-token"}' : '{"SERVICE_TOKEN":"your-token"}'} />
        </label>
        {connection?.hasCredentials && <label className="role-skill"><input type="checkbox" checked={replaceCredentials} onChange={e => setReplaceCredentials(e.target.checked)} />Replace saved credentials (leave blank to remove)</label>}
      </>}
      <label className="role-skill"><input type="checkbox" checked={draft.enabled} onChange={e => set({ enabled: e.target.checked })} />Enabled</label>
      <div className="mcp-actions"><button type="submit" className="pill-button" disabled={busy}>Save</button>
        {!(oauth && unchanged && connection!.signedIn) && <button type="button" className="pill-button pill-button--primary" disabled={busy || !draft.enabled || connection?.status === 'connecting'} onClick={() => void perform(() => save(true))}>{busy ? 'Working…' : oauth ? 'Save and sign in' : 'Save and test'}</button>}
        {connection && <button type="button" className="icon-button icon-button--ghost" aria-label="Remove MCP connection" disabled={busy} onClick={() => void perform(async () => { await api().removeMcpConnection(connection.id); onBack(); })}><Icon name="trash" /></button>}
      </div>
    </form>
    {oauth && unchanged && (connection!.signedIn || connection!.status === 'connecting') && <OAuthControls connection={connection!} name={connection!.name} busy={busy} perform={perform} />}
  </>;
}

/** Keep actionable SSH feedback near the project title when access controls appear lower down. */
export function ConnectionProblem({ connection, action }: { connection: McpConnection; action?: ReactNode }) {
  return ['warn', 'danger'].includes(statusTone(connection)) ? <ConnectionStatus connection={connection} action={action} /> : null;
}

export function ConnectionAccess({ state, connection, busy, perform, problemsOnly, projectOverview, headingId }: { state: AppState; connection: McpConnection; busy: boolean; perform: Perform; problemsOnly?: boolean; projectOverview?: boolean; headingId?: string }) {
  const tools = <div className="settings-card">{connection.tools.map(tool => <details className="mcp-tool" key={tool.name}><summary>{tool.name}{tool.readOnlyHint && <span className="mcp-tool__hint" title="Declared read-only" aria-label="Declared read-only"><Icon name="shield" size={13} /></span>}</summary><p>{tool.description}</p><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>)}</div>;
  return <>
    {(!projectOverview && (!problemsOnly || ['warn', 'danger'].includes(statusTone(connection)))) && <ConnectionStatus connection={connection} />}
    {projectOverview ? <h3 id={headingId} tabIndex={headingId ? -1 : undefined} className="settings-section__title">Agent access</h3> : <h3 className="detail-group-title">Agent access</h3>}<p className="settings-section__note">{connection.transport === 'ssh' ? 'Choose which agents can run commands on this server. Every command asks for approval, including for Auto agents. Read-only agents cannot run SSH shell commands.' : 'Choose which agents can use this service. Each tool call asks for approval; tools the server marks read-only can be set to Always allow from the approval card. Read-only agents can only request read-only tools.'}</p>
    <div className="settings-card">{state.bots.map(bot => {
      const supported = bot.runtime === 'codex' || bot.runtime === 'claude-code' || (['openai', 'anthropic'].includes(bot.runtime) && (state.providers[bot.runtime as 'openai' | 'anthropic'].authMode ?? 'account') === 'account');
      const grants = bot.appGrants?.[connection.id] ?? [];
      return <div className="mcp-agent" key={bot.id}>
        <label className="role-skill"><input aria-label={`Allow ${bot.name}`} type="checkbox" checked={!!bot.mcpConnectionIds?.includes(connection.id)} disabled={busy || bot.status === 'working' || bot.status === 'waiting' || !supported} onChange={e => void perform(() => api().setAgentMcpConnection(bot.id, connection.id, e.target.checked))} /><span>{bot.name}{!supported && <small className="skill-row__desc">Requires Codex or Claude account runtime</small>}</span></label>
        {grants.length > 0 && <div className="mcp-agent__grants">
          <span className="text-secondary">Always allowed: {grants.join(', ')}</span>
          <button type="button" className="text-button" disabled={busy} onClick={() => void perform(() => api().resetAppGrants(bot.id, connection.id))}><Icon name="rotate-ccw" size={12} /> Reset</button>
        </div>}
      </div>;
    })}{!state.bots.length && (projectOverview ? <div className="settings-row text-tertiary">Create an agent to give it access.</div> : <p className="role-dialog__note">Create an agent to give it access.</p>)}</div>
    {projectOverview ? <details className="project-access-tools"><summary>Tools ({connection.tools.length})</summary>{tools}</details> : <><h3 className="detail-group-title">Tools ({connection.tools.length})</h3>{tools}</>}
    <p className="settings-section__note connect-detail__note">{connection.transport === 'ssh' ? 'SSH runs commands on the server. Agent conversations and model connections remain on this computer. Remote file browsing and remote agent runtimes are not included yet.' : 'Remote MCP servers use Streamable HTTP. Legacy SSE servers and direct API-agent tools are not supported in this version.'}</p>
  </>;
}
