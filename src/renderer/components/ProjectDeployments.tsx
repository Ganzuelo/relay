import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { DeploymentConnection, DeploymentConnectionInput, DeploymentLink, DeploymentStatus, Project, RepositoryProvider } from '../../shared/types';
import { deploymentUrl, validateDeploymentLinks } from '../../shared/deployments';
import { commitUrl } from '../../shared/repository';
import '../styles/project-modules.css';
import { api, Icon } from '../lib/ui';
import { Select } from './controls';
import { Modal } from './Modal';
import { ago, SkeletonRows } from './ProjectPanels';
import { PROVIDER_NAMES, ProjectProviderIcon } from './ProjectProviders';
import { ProjectSectionHeader } from './ProjectSectionHeader';
import '../styles/project-integrations.css';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const STATUS_NAMES = { ready: 'Ready', building: 'Building', error: 'Deployment failed', unknown: 'Status unknown' };
type Repo = { url: string; provider: RepositoryProvider } | undefined;
export function DeploymentFields({ value, onChange, disabled, projectId }: { projectId?: string; value: DeploymentLink[]; onChange(value: DeploymentLink[]): void; disabled?: boolean }) {
  const [connections, setConnections] = useState<DeploymentConnection[]>([]);
  useEffect(() => { let live = true; if (projectId && api().listDeploymentConnections) api().listDeploymentConnections(projectId).then(items => { if (live) setConnections(items); }, () => {}); return () => { live = false; }; }, [projectId]);
  const patch = (id: string, patch: Partial<DeploymentLink>) => onChange(value.map(link => link.id === id ? { ...link, ...patch } : link));
  const providers = ['vercel', 'github-pages', 'other'].map(item => ({ value: item, label: PROVIDER_NAMES[item as keyof typeof PROVIDER_NAMES] }));
  return <>
    {value.map(link => {
      const name = link.label || 'Site';
      return <Fragment key={link.id}>
        <div className="settings-row"><span>Label</span><input className="field field--wide" aria-label="Deployment label" maxLength={80} disabled={disabled} value={link.label} onChange={e => patch(link.id, { label: e.target.value })} /></div>
        <div className="settings-row"><span>Provider</span><Select ariaLabel="Deployment provider" disabled={disabled} value={link.provider} options={providers} onChange={provider => patch(link.id, { provider: provider as DeploymentLink['provider'], connectionId: undefined })} /></div>
        <div className="settings-row"><span>Site URL</span><input className="field field--wide" aria-label="Deployment site URL" type="url" disabled={disabled} value={link.url} placeholder="https://example.com" onChange={e => patch(link.id, { url: e.target.value })} /></div>
        <div className="settings-row"><span>Environment</span><input className="field field--wide" aria-label="Deployment environment" disabled={disabled} maxLength={80} value={link.environment ?? ''} placeholder="Production or preview" onChange={e => patch(link.id, { environment: e.target.value || undefined })} /></div>
        <div className="settings-row"><span>Dashboard</span><input className="field field--wide" aria-label="Deployment dashboard URL" disabled={disabled} value={link.dashboardUrl ?? ''} placeholder="https://vercel.com/…" onChange={e => patch(link.id, { dashboardUrl: e.target.value || undefined })} /></div>
        {projectId && <div className="settings-row"><span>Status</span><Select ariaLabel={`Status connection for ${link.label || 'site'}`} disabled={disabled} value={link.connectionId ?? ''} options={[{ value: '', label: 'No status connection' }, ...connections.filter(c => c.provider === link.provider).map(c => ({ value: c.id, label: c.name })), ...(link.connectionId && !connections.some(c => c.id === link.connectionId) ? [{ value: link.connectionId, label: 'Disconnected connection' }] : [])]} onChange={connectionId => patch(link.id, { connectionId: connectionId || undefined })} /></div>}
        <div className="settings-row"><span className="settings-row__stack"><span>Remove {name}</span><span className="text-secondary">The hosted site stays where it is.</span></span><button type="button" className="pill-button pill-button--small pill-button--danger" disabled={disabled} aria-label={`Remove ${link.label || 'site link'}`} onClick={() => onChange(value.filter(item => item.id !== link.id))}>Remove</button></div>
      </Fragment>;
    })}
    <div className="settings-row"><span className="settings-row__stack"><span>Add a site</span><span className="text-secondary">A link only. Relay does not publish or change the hosted site.</span></span><button type="button" className="pill-button pill-button--small" disabled={disabled || value.length >= 30} onClick={() => onChange([...value, { id: crypto.randomUUID(), label: '', url: '', provider: 'other' }])}><Icon name="plus" size={14} />Add site link</button></div>
  </>;
}

function WebLink({ url, label }: { url: string; label: string }) {
  try { deploymentUrl(url); } catch { return null; }
  return <a className="icon-button icon-button--small" href={url} target="_blank" rel="noreferrer" aria-label={label} title={label}><Icon name="external-link" size={14} /></a>;
}

/** Recent deployments, newest first, each with its commit linked into the project's repository when one is known. */
function DeploymentActivity({ deployments, repository }: { deployments: DeploymentStatus['deployments']; repository: Repo }) {
  if (!deployments.length) return null;
  return <ol className="deployment-activity" aria-label="Recent deployments">
    {deployments.map(item => {
      const state = item.state in STATUS_NAMES ? item.state : 'unknown';
      const link = item.commit ? commitUrl(repository, item.commit) : undefined;
      const sha = item.commit?.slice(0, 7);
      return <li key={item.id} className="deployment-activity__item">
        <span className={'deployment-activity__dot is-' + state} title={STATUS_NAMES[state as keyof typeof STATUS_NAMES]} aria-label={STATUS_NAMES[state as keyof typeof STATUS_NAMES]} />
        <span className="deployment-activity__main">
          <span>{item.environment ? item.environment[0].toUpperCase() + item.environment.slice(1) : 'Deployment'}{item.branch ? ` · ${item.branch}` : ''}</span>
          {sha && (link ? <a className="deployment-activity__commit" href={link} target="_blank" rel="noreferrer" title={`Open commit ${item.commit} in the repository`}>{sha}</a> : <code className="deployment-activity__commit">{sha}</code>)}
          {item.message && <span className="deployment-activity__subject" title={item.message}>{item.message}</span>}
        </span>
        {item.createdAt && <span className="text-tertiary">{ago(item.createdAt)}</span>}
        {item.url && <WebLink url={item.url} label={`Open deployment ${item.id}`} />}
      </li>;
    })}
  </ol>;
}

function ConnectionStatus({ projectId, connection, repository, onRemove, onEdit }: { projectId: string; connection: DeploymentConnection; repository: Repo; onRemove(): void; onEdit(): void }) {
  const [snapshot, setSnapshot] = useState<DeploymentStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // Recent activity is read once when the section opens, then on Refresh. A failed request retains the last successful result.
  useEffect(() => { if (connection.hasCredentials) void refresh(); }, []);
  const refresh = async () => {
    setBusy(true); setError('');
    try {
      const next = await api().deploymentStatus(projectId, connection.id);
      if (live.current) {
        if (next.error || (next.connectionState && next.connectionState !== 'connected')) {
          setError(next.error ?? next.detail ?? 'Could not read provider status. Refresh to retry.');
          if (next.stale && next.lastSuccessAt) setSnapshot({ ...next, checkedAt: next.lastSuccessAt, detail: undefined });
        } else setSnapshot(next);
      }
    }
    catch (e) { if (live.current) setError(cleanError(e)); }
    finally { if (live.current) setBusy(false); }
  };
  return <div className="project-integrations__connection"><div className="settings-row">
    <ProjectProviderIcon provider={connection.provider} /><span className="settings-row__stack"><strong>{connection.name}</strong><span className="text-secondary">{PROVIDER_NAMES[connection.provider]} · {connection.hasCredentials ? 'Status connection' : 'Credentials needed'}</span></span>
    <button type="button" className="icon-button icon-button--small" disabled={busy} aria-label={`Refresh ${connection.name} status`} title="Refresh status" onClick={() => void refresh()}><Icon name="refresh-cw" size={14} /></button>
    <button type="button" className="icon-button icon-button--small" disabled={busy} aria-label={`Edit ${connection.name} connection`} title="Edit connection or replace token" onClick={onEdit}><Icon name="pencil-square" size={14} /></button>
    <button type="button" className="icon-button icon-button--small" disabled={busy} aria-label={`Remove ${connection.name} connection`} title="Remove connection and saved token" onClick={onRemove}><Icon name="trash" size={14} /></button>
  </div><div className="project-integrations__status" aria-live="polite">
    {busy && !snapshot && <SkeletonRows label="Checking status" icon={false} count={2} widths={['30%']} heads={[18]} />}
    {error && <p className="confirm-dialog__error" role="alert">{error}{snapshot ? ' Showing the last successful check.' : ' Try refreshing again.'}</p>}
    {snapshot ? <><p>{STATUS_NAMES[snapshot.state]} <span className="text-tertiary">Checked {ago(snapshot.checkedAt)}{error ? ' · Stale' : ''}</span>{snapshot.url && <WebLink url={snapshot.url} label={`Open ${connection.name} site`} />}</p>{snapshot.detail && <p className="text-secondary">{snapshot.detail}</p>}
      {snapshot.branch && <p className="text-secondary">Branch: {snapshot.branch}</p>}
      <DeploymentActivity deployments={snapshot.deployments} repository={repository} /></> : !busy && <p className="text-tertiary">{connection.hasCredentials ? 'Refresh to check deployment status.' : 'Add an access token to see recent deployments.'}</p>}
  </div></div>;
}

/** How many status connections each project had last time, so the loading skeleton reserves their rows. */
const connectionRows = new Map<string, number>();

export function ProjectDeployments({ project, repository, menu, onConfigure }: { project: Project; repository?: Repo; menu?: ReactNode; onConfigure?(): void }) {
  const [connections, setConnections] = useState<DeploymentConnection[]>([]);
  // Until the first list arrives, a skeleton holds the space instead of a premature empty state.
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<DeploymentConnection | undefined>();
  useEffect(() => {
    let live = true; setConnections([]); setError('');
    if (!api().listDeploymentConnections) { setLoaded(true); return; }
    setLoaded(false);
    api().listDeploymentConnections(project.id).then(list => { connectionRows.set(project.id, list.length); if (live) setConnections(list); }, e => { if (live) setError(cleanError(e)); }).finally(() => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [project.id]);
  const remove = async (id: string) => { try { await api().removeDeploymentConnection(project.id, id); setConnections(items => items.filter(item => item.id !== id)); } catch (e) { setError(cleanError(e)); } };
  return <section className="settings-section" aria-label="Project deployments"><ProjectSectionHeader title="Deployments" menu={menu} actions={<button type="button" className="icon-button icon-button--ghost icon-button--small" title="Connect deployment status" aria-label="Connect deployment status" onClick={() => setAdding(true)}><Icon name="plus" size={14} /></button>} />
    <div className="settings-card">{!loaded && (() => {
        // First visit: one row stands in for the empty state, unless saved links already fill the card.
        const rows = connectionRows.get(project.id) ?? (project.deploymentLinks?.length ? 0 : 1);
        return rows > 0 && <SkeletonRows label="Loading deployments" count={rows * 2} />;
      })()}{loaded && !project.deploymentLinks?.length && !connections.length && <div className="settings-row text-tertiary">{onConfigure ? <button type="button" className="text-button" onClick={onConfigure}>Add site links in Project settings</button> : 'Add site links in Project settings'}, or connect a provider to check status.</div>}
      {project.deploymentLinks?.map(link => <div className="settings-row project-integrations__launch" key={link.id}><ProjectProviderIcon provider={link.provider} /><span className="settings-row__stack"><span>{link.label}{link.environment ? ` · ${link.environment}` : ''}</span><span className="text-secondary">Saved link · {PROVIDER_NAMES[link.provider]}{link.connectionId ? ` · ${connections.find(c => c.id === link.connectionId)?.name ?? 'Disconnected connection'}` : ''}</span></span><WebLink url={link.url} label={`Open ${link.label} site`} />{link.dashboardUrl && <WebLink url={link.dashboardUrl} label={`Open ${link.label} dashboard`} />}</div>)}
      {connections.map(connection => <ConnectionStatus key={project.id + connection.id + JSON.stringify(connection)} projectId={project.id} connection={connection} repository={repository} onRemove={() => void remove(connection.id)} onEdit={() => setEditing(connection)} />)}
    </div>{error && <p className="confirm-dialog__error" role="alert">{error}</p>}
    {(adding || editing) && <DeploymentConnectionDialog key={project.id} projectId={project.id} connection={editing} onClose={() => { setAdding(false); setEditing(undefined); }} onSaved={connection => { setConnections(items => [...items.filter(item => item.id !== connection.id), connection]); setAdding(false); setEditing(undefined); }} />}
  </section>;
}

function DeploymentConnectionDialog({ projectId, connection, onClose, onSaved }: { projectId: string; connection?: DeploymentConnection; onClose(): void; onSaved(connection: DeploymentConnection): void }) {
  const [input, setInput] = useState<DeploymentConnectionInput>(connection ? { name: connection.name, provider: connection.provider, project: connection.project, teamId: connection.teamId, owner: connection.owner, repo: connection.repo } : { name: '', provider: 'vercel' });
  const [token, setToken] = useState('');
  const [resources, setResources] = useState<{ id: string; name: string; project?: string; owner?: string; repo?: string }[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const generation = useRef(0);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; generation.current++; }, []);
  const clearDiscovery = () => { generation.current++; setResources([]); setCursor(undefined); setSelected(''); setError(''); setBusy(false); };
  const close = () => { clearDiscovery(); setToken(''); onClose(); };
  const discover = async (more = false) => {
    const request = ++generation.current;
    setBusy(true); setError('');
    try {
      const result = token.trim()
        ? await api().discoverDeploymentResourcesWithToken({ provider: input.provider, teamId: input.provider === 'vercel' ? input.teamId : undefined, token, cursor: more ? cursor : undefined })
        : await api().discoverDeploymentResources(projectId, connection!.id, more ? cursor : undefined);
      if (!live.current || generation.current !== request) return;
      setResources(items => more ? [...items, ...result.resources.filter(resource => !items.some(item => item.id === resource.id))] : result.resources);
      setCursor(result.nextCursor);
      if (!more) setSelected('');
      if (!result.resources.length && !more) setError('No resources found. Check token access or enter the resource manually.');
    } catch { if (live.current && generation.current === request) setError('Could not discover resources. Check token access and try again.'); }
    finally { if (live.current && generation.current === request) setBusy(false); }
  };
  const save = async () => {
    const request = ++generation.current;
    setBusy(true); setError('');
    try {
      const saved = await api().saveDeploymentConnection(projectId, input, connection?.id, token || undefined);
      if (!live.current || generation.current !== request) return;
      setToken(''); setResources([]); setCursor(undefined); onSaved(saved);
    } catch { if (live.current && generation.current === request) setError('Could not save the connection. Check the resource details and token, then try again.'); }
    finally { if (live.current && generation.current === request) setBusy(false); }
  };
  return <Modal className="confirm-dialog project-dialog" ariaLabel={connection ? 'Edit deployment connection' : 'Connect deployment status'} onClose={close}><h2 className="confirm-dialog__title">{connection ? 'Edit deployment connection' : 'Connect deployment status'}</h2><div className="project-integrations">
    <Select ariaLabel="Status provider" disabled={busy} value={input.provider} options={['vercel', 'github-pages'].map(value => ({ value, label: PROVIDER_NAMES[value as keyof typeof PROVIDER_NAMES] }))} onChange={provider => { clearDiscovery(); setToken(''); setInput({ name: input.name, provider: provider as DeploymentConnectionInput['provider'] }); }} />
    <div className="project-integrations__actions"><button type="button" className="pill-button" disabled={busy || (!token.trim() && !(connection?.hasCredentials && input.provider === connection.provider && input.teamId === connection.teamId))} onClick={() => void discover()}><Icon name="search" size={14} />Find resources</button>{cursor && <button type="button" className="pill-button" disabled={busy} onClick={() => void discover(true)}>Load more</button>}</div>
    <p className="settings-section__note" role="status" aria-live="polite">{busy ? 'Working…' : resources.length ? `${resources.length} resources found. Select one or enter details manually.` : 'Find accessible resources with your token, or enter details manually. Discovery does not save your token.'}</p>
    {!!resources.length && <Select ariaLabel="Discovered resource" disabled={busy} value={selected} options={[{ value: '', label: 'Select a resource' }, ...resources.map(r => ({ value: r.id, label: r.name }))]} onChange={id => { const r = resources.find(r => r.id === id); setSelected(id); if (r) setInput({ ...input, ...(input.provider === 'vercel' ? { project: r.project ?? r.id } : { owner: r.owner, repo: r.repo }) }); }} />}
    <label className="role-field">Connection name<input className="field" aria-label="Connection name" value={input.name} disabled={busy} onChange={e => setInput({ ...input, name: e.target.value })} /></label>
    {(input.provider === 'vercel' ? ['project', 'teamId'] as const : ['owner', 'repo'] as const).map(key => <label key={key} className="role-field">{({ project: 'Vercel project ID', teamId: 'Team ID (optional)', owner: 'Repository owner', repo: 'Repository name' })[key]}<input className="field" aria-label={key} value={input[key] ?? ''} disabled={busy} onChange={e => { if (key === 'teamId') clearDiscovery(); else setSelected(''); setInput({ ...input, ...(key === 'teamId' && selected ? { project: undefined } : {}), [key]: e.target.value || undefined }); }} /></label>)}
    <label className="role-field">{connection?.hasCredentials && connection.provider === input.provider ? 'Replace access token (optional)' : 'Access token'}<input type="password" className="field" autoComplete="off" aria-label="Access token" value={token} disabled={busy} onChange={e => { clearDiscovery(); setToken(e.target.value); }} /></label>
    <p className="settings-section__note">Authorize with a dedicated access token for {input.provider === 'vercel' ? 'the Vercel project' : 'Pages for this repository'}. Relay only reads status. Tokens are stored separately from project details.</p>
    {error && <p className="confirm-dialog__error" role="alert">{error}</p>}
    <div className="confirm-dialog__actions"><button type="button" className="pill-button" onClick={close}>Cancel</button><button type="button" className="pill-button pill-button--primary" disabled={busy || !input.name.trim() || (!token.trim() && !(connection?.hasCredentials && connection.provider === input.provider))} onClick={() => void save()}>{busy ? 'Working…' : connection ? 'Save' : 'Connect'}</button></div>
  </div></Modal>;
}

export const checkedDeployments = validateDeploymentLinks;
