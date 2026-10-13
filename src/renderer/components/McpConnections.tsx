import { useState } from 'react';
import type { AppState, McpConnection, McpConnectionInput, McpCredentials } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { Select } from './controls';

export function McpCards({ state, query, onOpen }: { state: AppState; query: string; onOpen(id: string): void }) {
  const connections = state.mcpConnections.filter(c => !query || `${c.name} MCP apps services`.toLowerCase().includes(query.toLowerCase()));
  return <section className="connect__section">
    <div className="mcp-section-head"><h3 className="connect__section-title">Connected services</h3><button className="pill-button pill-button--small" onClick={() => onOpen('new')}>Add MCP server</button></div>
    <div className="connect__grid">{connections.map(c => <div className="app-card" key={c.id}>
      <button className="app-card__main" aria-label={`Open ${c.name}`} onClick={() => onOpen(c.id)}>
        <span className="skill-glyph"><Icon name="cube" size={20} /></span><span className="app-card__text"><span className="app-card__name">{c.name}</span><span className="app-card__desc">{c.transport === 'http' ? 'Remote MCP' : 'Local MCP'} - {c.status === 'connected' ? `${c.tools.length} tools` : c.status}</span></span>
      </button><button className="pill-button pill-button--small" onClick={() => onOpen(c.id)}>Manage</button>
    </div>)}</div>
    {!state.mcpConnections.length && <p className="settings-section__note">Connect an MCP server to let your agents work with your services.</p>}
  </section>;
}

export function McpDetail({ state, connection, onSaved, onBack }: { state: AppState; connection?: McpConnection; onSaved(id: string): void; onBack(): void }) {
  const [draft, setDraft] = useState<McpConnectionInput>(() => connection ?? { name: '', transport: 'http', url: '', enabled: true });
  const [args, setArgs] = useState(JSON.stringify(connection?.args ?? []));
  const [credentials, setCredentials] = useState('');
  const [replaceCredentials, setReplaceCredentials] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const perform = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  const save = async (test: boolean) => {
    const values = draft.transport === 'stdio' ? JSON.parse(args) : undefined;
    if (values && (!Array.isArray(values) || !values.every(x => typeof x === 'string'))) throw new Error('Arguments must be a JSON array of strings.');
    let secret: McpCredentials | null | undefined;
    if (replaceCredentials || credentials.trim()) {
      const parsed = credentials.trim() ? JSON.parse(credentials) : {};
      if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || !Object.values(parsed).every(v => typeof v === 'string')) throw new Error('Credentials must be a JSON object of string values.');
      secret = Object.keys(parsed).length ? { headers: draft.transport === 'http' ? parsed : {}, env: draft.transport === 'stdio' ? parsed : {} } : null;
    }
    const saved = await api().saveMcpConnection({ ...draft, args: values }, connection?.id, secret);
    setCredentials(''); setReplaceCredentials(false); onSaved(saved.id);
    if (test) await api().testMcpConnection(saved.id);
  };
  const set = (patch: Partial<McpConnectionInput>) => setDraft(d => ({ ...d, ...patch }));
  return <div className="connect-detail">
    <div className="connect-detail__nav"><button className="icon-button icon-button--ghost" aria-label="Back to apps" onClick={onBack}><Icon name="chevron-left" /></button></div>
    <div className="connect-detail__scroll">
      <h2 className="connect-detail__name">{connection ? connection.name : 'Add MCP server'}</h2>
      <p className="connect-detail__desc">Use the connection details supplied by the service. Credentials stay encrypted on this computer.</p>
      <form className="mcp-form" onSubmit={e => { e.preventDefault(); void perform(() => save(false)); }}>
        <label className="role-field">Name<input className="field" aria-label="Connection name" required maxLength={80} value={draft.name} onChange={e => set({ name: e.target.value })} /></label>
        <div className="settings-row"><span>Connection type</span><Select ariaLabel="MCP transport" value={draft.transport} options={[{ value: 'http', label: 'Remote HTTP' }, { value: 'stdio', label: 'Local command' }]} onChange={transport => { set({ transport }); setCredentials(''); setReplaceCredentials(true); }} /></div>
        {draft.transport === 'http' ? <label className="role-field">Server URL<input className="field" aria-label="MCP server URL" required placeholder="https://service.example/mcp" value={draft.url ?? ''} onChange={e => set({ url: e.target.value })} /></label> : <>
          <label className="role-field">Executable<input className="field" aria-label="MCP command" required placeholder="npx" value={draft.command ?? ''} onChange={e => set({ command: e.target.value })} /></label>
          <label className="role-field">Arguments (JSON array)<textarea className="field field--area" aria-label="MCP arguments" value={args} onChange={e => setArgs(e.target.value)} placeholder={'["-y", "your-mcp-server"]'} /></label>
          <label className="role-field">Working folder (optional)<input className="field" aria-label="MCP folder" value={draft.cwd ?? ''} onChange={e => set({ cwd: e.target.value })} /></label>
          <p className="settings-section__note">Testing or using this connection runs the executable on your computer. Put tokens in Environment variables, not arguments.</p>
        </>}
        <label className="role-field">{draft.transport === 'http' ? 'Headers' : 'Environment variables'} (JSON object)
          <textarea className="field field--area mcp-credentials" aria-label="MCP credentials" autoComplete="off" spellCheck={false} value={credentials} onChange={e => setCredentials(e.target.value)} placeholder={connection?.hasCredentials ? 'Saved securely. Leave blank to keep.' : draft.transport === 'http' ? '{"Authorization":"Bearer your-token"}' : '{"SERVICE_TOKEN":"your-token"}'} />
        </label>
        {connection?.hasCredentials && <label className="role-skill"><input type="checkbox" checked={replaceCredentials} onChange={e => setReplaceCredentials(e.target.checked)} />Replace saved credentials (leave blank to remove)</label>}
        <label className="role-skill"><input type="checkbox" checked={draft.enabled} onChange={e => set({ enabled: e.target.checked })} />Enabled</label>
        <div className="mcp-actions"><button type="submit" className="pill-button" disabled={busy}>Save</button><button type="button" className="pill-button pill-button--primary" disabled={busy || !draft.enabled} onClick={() => void perform(() => save(true))}>{busy ? 'Working...' : 'Save and test'}</button>
          {connection && <button type="button" className="icon-button icon-button--ghost" aria-label="Remove MCP connection" disabled={busy} onClick={() => void perform(async () => { await api().removeMcpConnection(connection.id); onBack(); })}><Icon name="trash" /></button>}
        </div>
      </form>
      {error && <p role="alert" className="skills-tab__error">{error}</p>}
      {connection && <>
        <div className="mcp-status" role="status">{connection.status}: {connection.detail ?? 'Test to discover available tools.'}</div>
        <h3 className="detail-group-title">Agent access</h3><p className="settings-section__note">Choose which agents can use this service. Each tool call asks for approval. Read-only agents can only request tools the server marks read-only.</p>
        <div className="settings-card">{state.bots.map(bot => {
          const supported = bot.runtime === 'codex' || bot.runtime === 'claude-code' || (['openai', 'anthropic'].includes(bot.runtime) && (state.providers[bot.runtime as 'openai' | 'anthropic'].authMode ?? 'account') === 'account');
          return <label className="role-skill" key={bot.id}><input aria-label={`Allow ${bot.name}`} type="checkbox" checked={!!bot.mcpConnectionIds?.includes(connection.id)} disabled={busy || bot.status === 'working' || bot.status === 'waiting' || !supported} onChange={e => void perform(() => api().setAgentMcpConnection(bot.id, connection.id, e.target.checked))} /><span>{bot.name}{!supported && <small className="skill-row__desc">Requires Codex or Claude account runtime</small>}</span></label>;
        })}{!state.bots.length && <p className="role-dialog__note">Create an agent to give it access.</p>}</div>
        <h3 className="detail-group-title">Tools ({connection.tools.length})</h3>
        <div className="settings-card">{connection.tools.map(tool => <details className="mcp-tool" key={tool.name}><summary>{tool.name}{tool.readOnlyHint ? ' - declared read-only' : ''}</summary><p>{tool.description}</p><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>)}</div>
      </>}
      <p className="settings-section__note connect-detail__note">Remote servers use Streamable HTTP. Browser OAuth, legacy SSE, and direct API-agent tools are not supported in this version.</p>
    </div>
  </div>;
}
