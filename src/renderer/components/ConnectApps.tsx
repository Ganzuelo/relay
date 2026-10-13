import { useState } from 'react';
import type { AppState, AuthMode, MuseProtocol, ProviderKind, RuntimeKind } from '../../shared/types';
import { ACCOUNT_PROVIDERS, RUNTIME_INFO } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { providerConnected, usesAccount } from '../lib/providers';
import { Select } from './controls';
import { Modal } from './Modal';
import { McpCards, McpDetail } from './McpConnections';
import { ProviderMark } from './Sidebar';

const DOCS: Record<RuntimeKind, string> = {
  'claude-code': 'https://code.claude.com/docs/en/agent-sdk/overview',
  'codex': 'https://developers.openai.com/codex',
  'anthropic': 'https://platform.claude.com/docs',
  'openai': 'https://platform.openai.com/docs',
  'xai': 'https://docs.x.ai/',
  'muse': '',
};

export function ConnectApps({ state, onClose, initial, onBrowseSkills }: { state: AppState; onClose(): void; initial?: RuntimeKind; onBrowseSkills(): void }) {
  const [detail, setDetail] = useState<RuntimeKind | null>(initial ?? null);
  const [mcpDetail, setMcpDetail] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const status = (k: RuntimeKind) => k === 'codex' ? state.runtimes.codex.available : k === 'claude-code' ? state.runtimes.claudeCode.available : providerConnected(state, k);
  const all = Object.keys(RUNTIME_INFO) as RuntimeKind[];
  const connected = all.filter(status);
  const match = (k: RuntimeKind) => !query || (RUNTIME_INFO[k].title + ' ' + RUNTIME_INFO[k].description).toLowerCase().includes(query.toLowerCase());

  return (
    <Modal className="connect" onClose={onClose} ariaLabel="Connect Apps">
      {mcpDetail ? <McpDetail key={mcpDetail} state={state} connection={state.mcpConnections.find(c => c.id === mcpDetail)} onSaved={setMcpDetail} onBack={() => setMcpDetail(null)} /> : detail ? <Detail state={state} kind={detail} onBack={() => setDetail(null)} onClose={onClose} /> : (
        <>
          <button className="connect__close icon-button icon-button--ghost" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
          <div className="connect__header">
            <h2 className="connect__title">Connect Apps</h2>
            <span className="connect__count">
              <span className="connect__count-logos">{connected.slice(0, 4).map(k => <ProviderMark key={k} kind={k} size={16} />)}</span>
              {connected.length + state.mcpConnections.filter(c => c.status === 'connected').length} connected
            </span>
          </div>
          <div className="connect__search-row">
            <label className="search-field">
              <Icon name="search" size={14} />
              <input placeholder="Search agents, providers and services" value={query} onChange={e => setQuery(e.target.value)} />
            </label>
          </div>
          <div className="connect__scroll">
            <McpCards state={state} query={query} onOpen={setMcpDetail} />
            {(['agent', 'api'] as const).map(group => {
              const items = all.filter(k => RUNTIME_INFO[k].kind === group && match(k));
              if (!items.length) return null;
              return (
                <section key={group} className="connect__section">
                  <h3 className="connect__section-title">{group === 'agent' ? 'Agents' : 'Model providers'}</h3>
                  <div className="connect__grid">
                    {items.map(k => (
                      <div key={k} className={'app-card' + (RUNTIME_INFO[k].comingSoon ? ' is-soon' : '')}>
                        <button className="app-card__main" aria-label={`Open ${RUNTIME_INFO[k].title}`} disabled={RUNTIME_INFO[k].comingSoon} onClick={() => setDetail(k)}>
                          <ProviderMark kind={k} />
                          <span className="app-card__text">
                            <span className="app-card__name">{RUNTIME_INFO[k].title}</span>
                            <span className="app-card__desc">{RUNTIME_INFO[k].description}</span>
                          </span>
                        </button>
                        {RUNTIME_INFO[k].comingSoon ? <span className="chip">Coming soon</span>
                          : status(k) ? <span className="text-success app-card__state">{group === 'agent' ? 'Detected' : 'Connected'}</span>
                          : <button className="pill-button pill-button--small" onClick={() => setDetail(k)}>{group === 'agent' ? 'Set up' : usesAccount(state, k as ProviderKind) ? 'Sign in' : 'Connect'}</button>}
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
            {(!query || 'skills skill library'.includes(query.toLowerCase())) && (
              <section className="connect__section">
                <h3 className="connect__section-title">Skills</h3>
                <div className="connect__grid">
                  <div className="app-card">
                    <button className="app-card__main" aria-label="Open skill library" onClick={onBrowseSkills}>
                      <span className="skill-glyph skill-glyph--lg"><Icon name="cube" size={20} /></span>
                      <span className="app-card__text">
                        <span className="app-card__name">Skill library</span>
                        <span className="app-card__desc">{state.skills.filter(k => k.status === 'active').length} installed · catalogs from {state.skillSources.map(k => k.label).join(', ')}</span>
                      </span>
                    </button>
                    <button className="pill-button pill-button--small" onClick={onBrowseSkills}>Browse</button>
                  </div>
                </div>
              </section>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}

function Detail({ state, kind, onBack, onClose }: { state: AppState; kind: RuntimeKind; onBack(): void; onClose(): void }) {
  const info = RUNTIME_INFO[kind];
  return (
    <div className="connect-detail">
      <div className="connect-detail__nav">
        <button className="icon-button icon-button--ghost" aria-label="Back" onClick={onBack}><Icon name="chevron-left" /></button>
        <button className="icon-button icon-button--ghost" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </div>
      <div className="connect-detail__scroll">
        <div className="connect-detail__head">
          <ProviderMark kind={kind} size={60} />
          <div>
            <div className="connect-detail__name">{info.title}</div>
            {DOCS[kind] && <a className="connect-detail__source" href={DOCS[kind]} target="_blank" rel="noreferrer">View docs <Icon name="arrow-right-up" size={12} /></a>}
          </div>
        </div>
        <p className="connect-detail__desc">{info.description}</p>
        {info.kind === 'agent' ? <AgentSetup state={state} kind={kind as 'codex' | 'claude-code'} /> : <ProviderSetup state={state} kind={kind as ProviderKind} />}
      </div>
    </div>
  );
}

function AgentSetup({ state, kind }: { state: AppState; kind: 'codex' | 'claude-code' }) {
  const r = kind === 'codex' ? state.runtimes.codex : state.runtimes.claudeCode;
  const [checking, setChecking] = useState(false);
  const steps = kind === 'codex'
    ? ['Install the Codex CLI.', 'Run `codex login` once in a terminal.', 'Pick Codex as an agent\'s runtime and choose its folder.']
    : ['Install Claude Code.', 'Run `claude` once in a terminal and sign in.', 'Pick Claude Code as an agent\'s runtime and choose its folder.'];
  return (
    <>
      <div className="detail-group-title">Status</div>
      <div className="settings-card">
        <div className="settings-row">
          <span className="settings-row__stack"><span>{r.available ? 'Detected on this computer' : 'Not found'}</span><span className="text-secondary">{r.version ?? r.detail ?? ''}</span></span>
          <button className="pill-button pill-button--small" disabled={checking} onClick={async () => { setChecking(true); try { await api().detectRuntimes(); } finally { setChecking(false); } }}>{checking ? 'Checking…' : 'Check again'}</button>
        </div>
      </div>
      <div className="detail-group-title">How it connects</div>
      <div className="settings-card">
        {steps.map((s, i) => <div key={i} className="settings-row"><span className="text-secondary">{i + 1}. {s}</span></div>)}
      </div>
    </>
  );
}

const ACCOUNT_LABEL: Record<'openai' | 'anthropic', string> = { openai: 'ChatGPT account', anthropic: 'Claude account' };

function ProviderSetup({ state, kind }: { state: AppState; kind: ProviderKind }) {
  const supportsAccount = (ACCOUNT_PROVIDERS as readonly string[]).includes(kind);
  const mode = supportsAccount ? (state.providers[kind].authMode ?? 'account') : 'apiKey';
  return (
    <>
      {supportsAccount && (
        <>
          <div className="detail-group-title">Sign-in method</div>
          <div className="settings-card">
            <div className="settings-row">
              <span className="settings-row__stack">
                <span>Use</span>
                <span className="text-secondary">{mode === 'account' ? 'Your subscription. No API key needed.' : 'A developer API key, billed per use.'}</span>
              </span>
              <Select<AuthMode> ariaLabel="Sign-in method" value={mode} onChange={authMode => api().updateProvider(kind, { authMode })}
                options={[{ value: 'account', label: ACCOUNT_LABEL[kind as 'openai' | 'anthropic'] }, { value: 'apiKey', label: 'API key' }]} />
            </div>
          </div>
        </>
      )}
      {mode === 'account' ? <AccountSetup state={state} kind={kind as 'openai' | 'anthropic'} /> : <KeySetup state={state} kind={kind} />}
    </>
  );
}

function AccountSetup({ state, kind }: { state: AppState; kind: 'openai' | 'anthropic' }) {
  const a = state.accounts[kind];
  const p = state.providers[kind];
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState(p.defaultModel ?? '');
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };
  const via = kind === 'openai' ? 'Codex' : 'Claude Code';
  const runtimeOk = kind === 'openai' ? state.runtimes.codex.available : state.runtimes.claudeCode.available;
  return (
    <>
      <div className="detail-group-title">Account</div>
      <div className="settings-card">
        <div className="settings-row">
          <span className="settings-row__stack">
            <span>{a.signedIn ? (a.email ?? 'Signed in') : 'Not signed in'}{a.plan ? <span className="chip chip--inline">{a.plan}</span> : null}</span>
            <span className="text-secondary">{a.signedIn ? `Signed in through ${via}. Shared with your ${via} sign-in.` : (a.detail ?? '')}</span>
          </span>
          {kind === 'openai' && runtimeOk && (a.signedIn
            ? <button className="pill-button pill-button--small" disabled={busy} onClick={() => run(() => api().signOutOpenAI())}>Sign out</button>
            : <button className="pill-button pill-button--small pill-button--primary" disabled={busy || a.pending} onClick={() => run(() => api().signInOpenAI())}>{a.pending ? 'Waiting…' : 'Sign in with ChatGPT'}</button>)}
          {kind === 'anthropic' && <button className="pill-button pill-button--small" disabled={busy} onClick={() => run(() => api().refreshAccounts())}>{busy ? 'Checking…' : 'Check again'}</button>}
        </div>
        {!runtimeOk && <div className="settings-row"><span className="text-secondary">{via} isn't installed. Account sign-in runs through {via}; install it, or switch to an API key.</span></div>}
        {kind === 'anthropic' && runtimeOk && !a.signedIn && <div className="settings-row"><span className="text-secondary">To sign in, run <code>claude</code> in a terminal, sign in with your Claude account, then press Check again.</span></div>}
        <div className="settings-row">
          <span>Default model</span>
          <input className="field field--compact field--wide" placeholder={`${via} default`} value={model}
            onChange={e => setModel(e.target.value)} onBlur={() => model !== (p.defaultModel ?? '') && api().updateProvider(kind, { defaultModel: model.trim() || undefined })} />
        </div>
      </div>
      {kind === 'openai' && <p className="settings-section__note connect-detail__note">Signing out here also signs out the Codex CLI. Usage counts toward your ChatGPT plan's Codex limits.</p>}
      {kind === 'anthropic' && <p className="settings-section__note connect-detail__note">Usage counts toward your Claude plan, the same as Claude Code.</p>}
    </>
  );
}

function KeySetup({ state, kind }: { state: AppState; kind: ProviderKind }) {
  const p = state.providers[kind];
  const [key, setKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(p.baseUrl ?? '');
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState(p.defaultModel ?? '');
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');

  const test = async () => {
    setTesting(true); setError('');
    try { const r = await api().testProvider(kind); if (r.models) setModels(r.models); }
    catch (e) { setError((e as Error).message); }
    finally { setTesting(false); }
  };
  const saveKey = async () => {
    setError('');
    try { await api().setProviderKey(kind, key.trim()); setKey(''); await test(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <>
      <div className="detail-group-title">Connection</div>
      <div className="settings-card">
        <div className="settings-row">
          <span className="settings-row__stack"><span>API key</span><span className="text-secondary">{p.hasKey ? 'Saved securely on this computer' : kind === 'anthropic' ? 'Optional if ANTHROPIC_API_KEY or `ant auth login` is set up' : 'Required'}</span></span>
          {p.hasKey ? <button className="pill-button pill-button--small" onClick={() => api().setProviderKey(kind, null)}>Remove</button> : null}
        </div>
        {!p.hasKey && (
          <div className="settings-row">
            <input className="field" type="password" placeholder="Paste API key" value={key} onChange={e => setKey(e.target.value)} onKeyDown={e => e.key === 'Enter' && key.trim() && saveKey()} />
            <button className="pill-button pill-button--small pill-button--primary" disabled={!key.trim()} onClick={saveKey}>Save</button>
          </div>
        )}
        {(kind === 'xai' || kind === 'muse' || kind === 'openai') && (
          <div className="settings-row">
            <span>Base URL</span>
            <input className="field field--compact field--wide" placeholder={kind === 'muse' ? 'Required — from Muse docs' : kind === 'xai' ? 'https://api.x.ai/v1' : 'https://api.openai.com/v1'} value={baseUrl}
              onChange={e => setBaseUrl(e.target.value)} onBlur={() => baseUrl !== (p.baseUrl ?? '') && api().updateProvider(kind, { baseUrl: baseUrl.trim() || undefined })} />
          </div>
        )}
        {kind === 'muse' && (
          <div className="settings-row">
            <span className="settings-row__stack"><span>Protocol</span><span className="text-secondary">Use what Muse's API documentation specifies</span></span>
            <Select<MuseProtocol> ariaLabel="Protocol" value={p.protocol ?? 'openai-chat'} onChange={protocol => api().updateProvider(kind, { protocol })}
              options={[{ value: 'openai-chat', label: 'OpenAI Chat' }, { value: 'openai-responses', label: 'OpenAI Responses' }, { value: 'anthropic', label: 'Anthropic Messages' }]} />
          </div>
        )}
        <div className="settings-row">
          <span>Default model</span>
          {models.length ? (
            <Select ariaLabel="Default model" value={model || models[0]} options={models.map(m => ({ value: m, label: m }))} onChange={m => { setModel(m); api().updateProvider(kind, { defaultModel: m }); }} />
          ) : (
            <input className="field field--compact field--wide" placeholder={kind === 'anthropic' ? 'claude-opus-5-5' : 'Test the connection to list models'} value={model}
              onChange={e => setModel(e.target.value)} onBlur={() => model !== (p.defaultModel ?? '') && api().updateProvider(kind, { defaultModel: model.trim() || undefined })} />
          )}
        </div>
      </div>
      <div className="connect-detail__test">
        <button className="pill-button" disabled={testing} onClick={test}>{testing ? 'Testing…' : 'Test connection'}</button>
        <span className={p.status === 'ok' ? 'text-success' : p.status === 'error' ? 'text-danger' : 'text-tertiary'}>
          {error || p.statusDetail || (p.status === 'unconfigured' ? 'Not connected' : p.status === 'untested' ? 'Not tested yet' : '')}
        </span>
      </div>
    </>
  );
}
