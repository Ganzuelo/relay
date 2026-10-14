import { useState } from 'react';
import type { AppState, McpConnection, McpConnectionInput, McpCredentials } from '../../shared/types';
import { MCP_PRESETS, type McpPreset } from '../../shared/mcpPresets';
import { api, Icon } from '../lib/ui';
import { Select } from './controls';

export const presetFor = (id: string | null | undefined) => MCP_PRESETS.find(p => p.id === id);

export function PresetMark({ preset, size = 42 }: { preset?: McpPreset; size?: number }) {
  if (!preset) return <span className="skill-glyph"><Icon name="cube" size={20} /></span>;
  const m = preset.mark;
  return <span className="provider-mark" style={{ width: size, height: size, background: m.bg, color: m.fg, fontSize: size * (m.text.length > 1 ? 0.34 : 0.42), borderRadius: size * 0.24 }}>{m.text}</span>;
}

function statusText(c: McpConnection) {
  if (c.status === 'connected') return `Connected · ${c.tools.length} tools`;
  if (c.auth === 'oauth' && !c.signedIn && c.status !== 'connecting') return 'Not signed in';
  return c.status === 'untested' ? 'Not tested' : c.status === 'connecting' ? 'Connecting…' : c.status === 'disabled' ? 'Disabled' : 'Needs attention';
}

export function McpCards({ state, query, onOpen }: { state: AppState; query: string; onOpen(id: string): void }) {
  const q = query.trim().toLowerCase();
  const connections = state.mcpConnections.filter(c => !q || `${c.name} MCP connectors services`.toLowerCase().includes(q));
  const added = new Set(state.mcpConnections.map(c => c.presetId).filter(Boolean));
  const suggested = MCP_PRESETS.filter(p => !added.has(p.id) && (!q || `${p.name} ${p.description} MCP connectors services`.toLowerCase().includes(q)));
  return <>
    <section className="connect__section">
      <div className="mcp-section-head"><h3 className="connect__section-title">Your connectors</h3><button className="pill-button pill-button--small" onClick={() => onOpen('new')}><Icon name="plus" size={14} /> Add custom connector</button></div>
      <div className="connect__grid">{connections.map(c => <div className="app-card" key={c.id}>
        <button className="app-card__main" aria-label={`Open ${c.name}`} onClick={() => onOpen(c.id)}>
          <PresetMark preset={presetFor(c.presetId)} /><span className="app-card__text"><span className="app-card__name">{c.name}</span><span className="app-card__desc">{statusText(c)}</span></span>
        </button><button className="icon-button icon-button--ghost icon-button--sm" aria-label={`Manage ${c.name}`} title="Manage" onClick={() => onOpen(c.id)}><Icon name="gear" size={14} /></button>
      </div>)}</div>
      {!state.mcpConnections.length && <p className="settings-section__note">Connect a suggested service below, or add any MCP server as a custom connector.</p>}
    </section>
    {suggested.length > 0 && <section className="connect__section">
      <h3 className="connect__section-title">Suggested</h3>
      <div className="connect__grid">{suggested.map(p => <div className="app-card" key={p.id}>
        <button className="app-card__main" aria-label={`Set up ${p.name}`} onClick={() => onOpen('preset:' + p.id)}>
          <PresetMark preset={p} /><span className="app-card__text"><span className="app-card__name">{p.name}</span><span className="app-card__desc">{p.description}</span></span>
        </button><button className="pill-button pill-button--small" onClick={() => onOpen('preset:' + p.id)}>Connect</button>
      </div>)}</div>
    </section>}
  </>;
}

/** `connection` is undefined for a new connection; `preset` drives the guided view for suggested services. */
export function McpDetail({ state, connection, preset, onSaved, onBack }: { state: AppState; connection?: McpConnection; preset?: McpPreset; onSaved(id: string): void; onBack(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const perform = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  return <div className="connect-detail">
    <div className="connect-detail__nav"><button className="icon-button icon-button--ghost" aria-label="Back to apps" onClick={onBack}><Icon name="chevron-left" /></button></div>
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
    return { headers: { [preset.token!.header]: (preset.token!.prefix ?? '') + token.trim() }, env: {} };
  };
  const connect = () => perform(async () => {
    if (preset.auth === 'token' && !preset.token!.optional && !token.trim() && !connection?.hasCredentials) throw new Error(`Paste your ${preset.token!.label.toLowerCase()} first.`);
    const saved = await api().saveMcpConnection(input(), connection?.id, credentials());
    setToken(''); onSaved(saved.id);
    if (preset.auth === 'oauth') await api().signInMcpConnection(saved.id);
    else await api().testMcpConnection(saved.id);
  });
  return <>
    <div className="mcp-preset-head">
      <PresetMark preset={preset} size={48} />
      <div><h2 className="connect-detail__name">{preset.name}</h2><div className="text-secondary">{preset.description}</div></div>
    </div>
    <p className="connect-detail__desc">
      {preset.auth === 'oauth' ? `Sign in with your ${preset.name} account in your browser. Relay keeps the session encrypted on this computer and never shows it to agents.`
        : preset.auth === 'token' ? `Connects with a ${preset.token!.label.toLowerCase()}. It stays encrypted on this computer and is never shown to agents.`
        : preset.transport === 'stdio' ? 'Runs locally on this computer through npx. No account needed; the first connection downloads the server.'
        : 'Public service. No account needed.'}
      {' '}<a href={preset.docsUrl} target="_blank" rel="noreferrer">Service docs</a>
    </p>
    {preset.auth === 'token' && <label className="role-field">{preset.token!.label}{preset.token!.optional && ' (optional)'}
      <input className="field" type="password" autoComplete="off" spellCheck={false} aria-label={preset.token!.label} value={token} onChange={e => setToken(e.target.value)}
        placeholder={connection?.hasCredentials ? 'Saved securely. Paste a new one to replace it.' : ''} />
      <span className="settings-section__note mcp-token-help">{preset.token!.help}</span>
    </label>}
    {connection?.auth === 'oauth'
      ? <OAuthControls connection={connection} name={preset.name} busy={busy} perform={perform} />
      : <div className="mcp-actions">
        <button type="button" className="pill-button pill-button--primary" disabled={busy || connection?.status === 'connecting'} onClick={() => void connect()}>
          {busy ? 'Working…' : preset.auth === 'oauth' ? `Sign in with ${preset.name}` : !connection ? 'Connect' : preset.auth === 'token' ? 'Save and test' : 'Test connection'}
        </button>
      </div>}
    {connection && <div className="mcp-actions"><button type="button" className="text-button text-button--danger" disabled={busy} onClick={() => void perform(async () => { await api().removeMcpConnection(connection.id); onBack(); })}>Remove {preset.name}</button></div>}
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
    <h2 className="connect-detail__name">{connection ? connection.name : 'Add MCP server'}</h2>
    <p className="connect-detail__desc">Use the connection details supplied by the service. Credentials stay encrypted on this computer.</p>
    <form className="mcp-form" onSubmit={e => { e.preventDefault(); void perform(() => save(false)); }}>
      <label className="role-field">Name<input className="field" aria-label="Connection name" required maxLength={80} value={draft.name} onChange={e => set({ name: e.target.value })} /></label>
      <div className="settings-row"><span>Connection type</span><Select ariaLabel="MCP transport" value={draft.transport} options={[{ value: 'http', label: 'Remote HTTP' }, { value: 'stdio', label: 'Local command' }]} onChange={transport => { set({ transport, auth: transport === 'http' ? 'headers' : undefined }); setCredentials(''); setReplaceCredentials(true); }} /></div>
      {draft.transport === 'http' ? <>
        <label className="role-field">Server URL<input className="field" aria-label="MCP server URL" required placeholder="https://service.example/mcp" value={draft.url ?? ''} onChange={e => set({ url: e.target.value })} /></label>
        <div className="settings-row"><span>Authentication</span><Select ariaLabel="MCP authentication" value={draft.auth ?? 'headers'} options={[{ value: 'headers', label: 'Token or headers' }, { value: 'oauth', label: 'Sign in with browser' }]} onChange={auth => set({ auth })} /></div>
      </> : <>
        <label className="role-field">Executable<input className="field" aria-label="MCP command" required placeholder="npx" value={draft.command ?? ''} onChange={e => set({ command: e.target.value })} /></label>
        <label className="role-field">Arguments (JSON array)<textarea className="field field--area" aria-label="MCP arguments" value={args} onChange={e => setArgs(e.target.value)} placeholder={'["-y", "your-mcp-server"]'} /></label>
        <label className="role-field">Working folder (optional)<input className="field" aria-label="MCP folder" value={draft.cwd ?? ''} onChange={e => set({ cwd: e.target.value })} /></label>
        <p className="settings-section__note">Testing or using this connection runs the executable on your computer. Put tokens in Environment variables, not arguments.</p>
      </>}
      {oauth ? <p className="settings-section__note">Relay opens the service's sign-in page in your browser. The server must support OAuth with dynamic client registration.</p> : <>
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

function ConnectionAccess({ state, connection, busy, perform }: { state: AppState; connection: McpConnection; busy: boolean; perform: Perform }) {
  return <>
    <div className="mcp-status" role="status">{statusText(connection)}{connection.detail && connection.status !== 'connected' ? ` · ${connection.detail}` : ''}</div>
    <h3 className="detail-group-title">Agent access</h3><p className="settings-section__note">Choose which agents can use this service. Each tool call asks for approval; tools the server marks read-only can be set to Always allow from the approval card. Read-only agents can only request read-only tools.</p>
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
    })}{!state.bots.length && <p className="role-dialog__note">Create an agent to give it access.</p>}</div>
    <h3 className="detail-group-title">Tools ({connection.tools.length})</h3>
    <div className="settings-card">{connection.tools.map(tool => <details className="mcp-tool" key={tool.name}><summary>{tool.name}{tool.readOnlyHint ? ' - declared read-only' : ''}</summary><p>{tool.description}</p><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>)}</div>
    <p className="settings-section__note connect-detail__note">Remote servers use Streamable HTTP. Legacy SSE servers and direct API-agent tools are not supported in this version.</p>
  </>;
}
