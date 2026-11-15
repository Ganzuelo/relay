// Deployments module: saved site links for a project, and provider status connections (Vercel / GitHub
// Pages) whose recent activity is read on demand. Relay only reads status; it never publishes. Behaviour
// follows the old renderer's ProjectDeployments, with token discovery kept in the connection dialog.
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Link2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { DeploymentConnection, DeploymentConnectionInput, DeploymentLink, DeploymentStatus, Project } from '../../../shared/types';
import { deploymentUrl, validateDeploymentLinks } from '../../../shared/deployments';
import { projectModules } from '../../../shared/projectModules';
import { relay } from '../../bridge';
import { ghostButton, solidButton, textField } from '../../components/controls';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { SelectField } from '../../components/ui/select';
import { cn } from '../../lib/cn';
import { ago } from '../../lib/time';
import { errorText } from '../conversation/errors';
import { ModuleShell } from './modules';

export const PROVIDER_NAMES: Record<DeploymentLink['provider'], string> = {
  vercel: 'Vercel', 'github-pages': 'GitHub Pages', other: 'Other',
};

const STATUS_NAMES: Record<DeploymentStatus['state'], string> = { ready: 'Ready', building: 'Building', error: 'Deployment failed', unknown: 'Status unknown' };

export function DeploymentsModule({ project }: { project: Project }) {
  const modules = projectModules(project);
  const index = modules.findIndex(m => m.kind === 'deployments');
  const [connections, setConnections] = useState<DeploymentConnection[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [editingConnection, setEditingConnection] = useState<DeploymentConnection | undefined>();
  const [editingLinks, setEditingLinks] = useState(false);

  useEffect(() => {
    let live = true; setConnections(null); setError('');
    relay().listDeploymentConnections(project.id).then(list => { if (live) setConnections(list); }, e => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [project.id]);

  const links = project.deploymentLinks ?? [];
  return (
    <ModuleShell project={project} modules={modules} index={index} extra={(
      <Button type="button" className={cn(ghostButton, 'h-7.5')} onClick={() => setAdding(true)}><Plus aria-hidden className="size-3.5" /> Connect status</Button>
    )}>
      {connections === null && !links.length && <p className="p-4 text-[13px] text-muted-foreground">Loading deployments…</p>}
      {connections !== null && !links.length && !connections.length && (
        <p className="p-4 text-[13px] text-muted-foreground">Add site links, or connect a provider to check status.</p>
      )}
      {(links.length > 0 || connections !== null) && (
        <ul className="divide-y">
          {links.map(link => (
            <li key={link.id} className="flex items-center gap-3 px-4 py-3">
              <Link2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{link.label || 'Site'}{link.environment ? ` · ${link.environment}` : ''}</span>
                <span className="block truncate text-xs text-muted-foreground">Saved link · {PROVIDER_NAMES[link.provider]}{link.connectionId ? ` · ${connections?.find(c => c.id === link.connectionId)?.name ?? 'Disconnected connection'}` : ''}</span>
              </span>
              <WebLink url={link.url} label={`Open ${link.label || 'site'}`} />
              {link.dashboardUrl && <WebLink url={link.dashboardUrl} label={`Open ${link.label || 'site'} dashboard`} />}
            </li>
          ))}
          {(connections ?? []).map(connection => (
            <ConnectionStatus key={connection.id} project={project} connection={connection}
              onEdit={() => setEditingConnection(connection)}
              onRemoved={() => setConnections(items => (items ?? []).filter(c => c.id !== connection.id))}
              onError={setError} />
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2 border-t px-4 py-2.5">
        <Button type="button" variant="ghost" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => setEditingLinks(true)}>Edit site links</Button>
      </div>
      {error && <p role="alert" className="px-4 pb-3 text-[13px] text-danger">{error}</p>}
      {(adding || editingConnection) && (
        <ConnectionDialog project={project} connection={editingConnection} onClose={() => { setAdding(false); setEditingConnection(undefined); }}
          onSaved={saved => { setConnections(items => [...(items ?? []).filter(c => c.id !== saved.id), saved]); setAdding(false); setEditingConnection(undefined); }} />
      )}
      {editingLinks && <LinksEditor project={project} connections={connections ?? []} onClose={() => setEditingLinks(false)} onError={setError} />}
    </ModuleShell>
  );
}

function WebLink({ url, label }: { url: string; label: string }) {
  try { deploymentUrl(url); } catch { return null; }
  return (
    <a className="grid size-8 shrink-0 place-items-center rounded-sm hover:bg-muted" href={url} target="_blank" rel="noreferrer" aria-label={label} title={label}>
      <ExternalLink aria-hidden className="size-4" />
    </a>
  );
}

function ConnectionStatus({ project, connection, onEdit, onRemoved, onError }: {
  project: Project; connection: DeploymentConnection; onEdit(): void; onRemoved(): void; onError(message: string): void;
}) {
  const [snapshot, setSnapshot] = useState<DeploymentStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; if (connection.hasCredentials) void refresh(); return () => { live.current = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = async () => {
    setBusy(true); setError('');
    try {
      const next = await relay().deploymentStatus(project.id, connection.id);
      if (!live.current) return;
      if (next.error || (next.connectionState && next.connectionState !== 'connected')) {
        setError(next.error ?? next.detail ?? 'Could not read provider status. Refresh to retry.');
        if (next.stale && next.lastSuccessAt) setSnapshot({ ...next, checkedAt: next.lastSuccessAt, detail: undefined });
      } else setSnapshot(next);
    } catch (e) { if (live.current) setError(errorText(e)); }
    finally { if (live.current) setBusy(false); }
  };
  const remove = async () => {
    setBusy(true);
    try { await relay().removeDeploymentConnection(project.id, connection.id); onRemoved(); }
    catch (e) { onError(errorText(e)); }
    finally { setBusy(false); setConfirmRemove(false); }
  };
  return (
    <li className="px-4 py-3">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{connection.name}</span>
          <span className="block text-xs text-muted-foreground">{PROVIDER_NAMES[connection.provider]} · {connection.hasCredentials ? 'Status connection' : 'Credentials needed'}</span>
        </span>
        <Button type="button" variant="ghost" className="h-8 min-w-8 px-0" disabled={busy} aria-label={`Refresh ${connection.name} status`} title="Refresh status" onClick={() => void refresh()}><RefreshCw aria-hidden className={cn('size-4', busy && 'motion-safe:animate-spin')} /></Button>
        <Button type="button" className={ghostButton} disabled={busy} aria-label={`Edit ${connection.name} connection`} onClick={onEdit}>Edit</Button>
        <Button type="button" variant="ghost" className="h-8 min-w-8 px-0 hover:text-danger" disabled={busy} aria-label={`Remove ${connection.name} connection`} title="Remove connection and saved token" onClick={() => setConfirmRemove(true)}><Trash2 aria-hidden className="size-4" /></Button>
      </div>
      <div aria-live="polite" className="mt-1.5">
        {busy && !snapshot && <p className="text-[13px] text-muted-foreground">Checking status…</p>}
        {error && <p role="alert" className="text-[13px] text-danger">{error}{snapshot ? ' Showing the last successful check.' : ' Try refreshing again.'}</p>}
        {snapshot ? (
          <>
            <p className="text-[13px]">{STATUS_NAMES[snapshot.state]} <span className="text-muted-foreground">Checked {ago(snapshot.checkedAt)}{error ? ' · Stale' : ''}</span>{snapshot.url && <WebLink url={snapshot.url} label={`Open ${connection.name} site`} />}</p>
            {snapshot.detail && <p className="text-[13px] text-muted-foreground">{snapshot.detail}</p>}
            {snapshot.branch && <p className="text-[13px] text-muted-foreground">Branch: {snapshot.branch}</p>}
            {snapshot.deployments.length > 0 && (
              <ol aria-label="Recent deployments" className="mt-1.5 flex flex-col gap-1">
                {snapshot.deployments.map(item => (
                  <li key={item.id} className="flex items-center gap-2 text-[13px]">
                    <span className={cn('size-2 shrink-0 rounded-full border', item.state === 'ready' && 'bg-ok', item.state === 'error' && 'bg-danger', item.state === 'building' && 'bg-warn')} title={STATUS_NAMES[item.state as DeploymentStatus['state']] ?? item.state} />
                    <span className="min-w-0 flex-1 truncate">{item.environment ? item.environment[0].toUpperCase() + item.environment.slice(1) : 'Deployment'}{item.branch ? ` · ${item.branch}` : ''}{item.commit ? ` · ${item.commit.slice(0, 7)}` : ''}{item.message ? ` — ${item.message}` : ''}</span>
                    {item.createdAt && <span className="shrink-0 text-xs text-muted-foreground">{ago(item.createdAt)}</span>}
                    {item.url && <WebLink url={item.url} label={`Open deployment ${item.id}`} />}
                  </li>
                ))}
              </ol>
            )}
          </>
        ) : !busy && <p className="text-[13px] text-muted-foreground">{connection.hasCredentials ? 'Refresh to check deployment status.' : 'Add an access token to see recent deployments.'}</p>}
      </div>
      {confirmRemove && (
        <Modal title="Remove connection?" onClose={() => { if (!busy) setConfirmRemove(false); }}
          footer={<>
            <span className="flex-1" />
            <Button type="button" className={ghostButton} disabled={busy} onClick={() => setConfirmRemove(false)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void remove()}>{busy ? 'Removing…' : 'Remove'}</Button>
          </>}>
          <p className="text-[13px] leading-normal">This removes the {connection.name} status connection and its saved token. The hosted site stays where it is.</p>
        </Modal>
      )}
    </li>
  );
}

function LinksEditor({ project, connections, onClose, onError }: { project: Project; connections: DeploymentConnection[]; onClose(): void; onError(message: string): void }) {
  const [links, setLinks] = useState<DeploymentLink[]>(project.deploymentLinks ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const patch = (id: string, p: Partial<DeploymentLink>) => setLinks(items => items.map(l => (l.id === id ? { ...l, ...p } : l)));
  const save = async () => {
    setSaving(true); setError('');
    try {
      await relay().updateProject(project.id, { deploymentLinks: validateDeploymentLinks(links) });
      onError(''); onClose();
    } catch (e) { setError(errorText(e)); }
    finally { setSaving(false); }
  };
  return (
    <Modal title="Site links" subtitle={project.name} onClose={() => { if (!saving) onClose(); }}
      footer={<>
        <span className="flex-1" />
        <Button type="button" className={ghostButton} disabled={saving} onClick={onClose}>Cancel</Button>
        <Button type="button" className={solidButton} disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button>
      </>}>
      <div className="flex flex-col gap-5">
        {links.map(link => (
          <div key={link.id} className="flex flex-col gap-3 border-b pb-4 last:border-b-0">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`dl-${link.id}-label`} className="text-[13px] font-medium">Label</label>
              <Input id={`dl-${link.id}-label`} className={textField} maxLength={80} disabled={saving} value={link.label} onChange={e => patch(link.id, { label: e.target.value })} />
            </div>
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 text-[13px] font-medium">Provider</span>
              <SelectField aria-label="Deployment provider" className="w-44" value={link.provider} disabled={saving}
                options={(['vercel', 'github-pages', 'other'] as const).map(v => ({ value: v, label: PROVIDER_NAMES[v] }))}
                onValueChange={v => patch(link.id, { provider: v as DeploymentLink['provider'], connectionId: undefined })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`dl-${link.id}-url`} className="text-[13px] font-medium">Site URL</label>
              <Input id={`dl-${link.id}-url`} className={textField} type="url" disabled={saving} value={link.url} placeholder="https://example.com" onChange={e => patch(link.id, { url: e.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`dl-${link.id}-env`} className="text-[13px] font-medium">Environment</label>
              <Input id={`dl-${link.id}-env`} className={textField} disabled={saving} maxLength={80} value={link.environment ?? ''} placeholder="Production or preview" onChange={e => patch(link.id, { environment: e.target.value || undefined })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`dl-${link.id}-dash`} className="text-[13px] font-medium">Dashboard</label>
              <Input id={`dl-${link.id}-dash`} className={textField} disabled={saving} value={link.dashboardUrl ?? ''} placeholder="https://vercel.com/…" onChange={e => patch(link.id, { dashboardUrl: e.target.value || undefined })} />
            </div>
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 text-[13px] font-medium">Status</span>
              <SelectField aria-label={`Status connection for ${link.label || 'site'}`} className="w-44" value={link.connectionId ?? ''} disabled={saving}
                options={[{ value: '', label: 'No status connection' }, ...connections.filter(c => c.provider === link.provider).map(c => ({ value: c.id, label: c.name }))]}
                onValueChange={v => patch(link.id, { connectionId: v || undefined })} />
            </div>
            <div>
              <Button type="button" variant="ghost" className="text-danger hover:text-danger" disabled={saving} aria-label={`Remove ${link.label || 'site link'}`} onClick={() => setLinks(items => items.filter(l => l.id !== link.id))}>Remove link</Button>
            </div>
          </div>
        ))}
        <div>
          <Button type="button" className={ghostButton} disabled={saving || links.length >= 30} onClick={() => setLinks(items => [...items, { id: crypto.randomUUID(), label: '', url: '', provider: 'other' }])}>
            <Plus aria-hidden className="size-3.5" /> Add site link
          </Button>
          <p className="mt-1.5 text-xs text-muted-foreground">A link only. Relay does not publish or change the hosted site.</p>
        </div>
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

function ConnectionDialog({ project, connection, onClose, onSaved }: {
  project: Project; connection?: DeploymentConnection; onClose(): void; onSaved(c: DeploymentConnection): void;
}) {
  const [input, setInput] = useState<DeploymentConnectionInput>(connection
    ? { name: connection.name, provider: connection.provider, project: connection.project, teamId: connection.teamId, owner: connection.owner, repo: connection.repo }
    : { name: '', provider: 'vercel' });
  const [token, setToken] = useState('');
  const [resources, setResources] = useState<{ id: string; name: string; project?: string; owner?: string; repo?: string }[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<DeploymentConnectionInput>) => setInput(i => ({ ...i, ...patch }));

  const discover = async (more = false) => {
    setBusy(true); setError('');
    try {
      const result = token.trim()
        ? await relay().discoverDeploymentResourcesWithToken({ provider: input.provider, teamId: input.provider === 'vercel' ? input.teamId : undefined, token, cursor: more ? cursor : undefined })
        : connection ? await relay().discoverDeploymentResources(project.id, connection.id, more ? cursor : undefined)
        : (() => { throw new Error('Paste an access token to find resources.'); })();
      setResources(items => more ? [...items, ...result.resources.filter(r => !items.some(i => i.id === r.id))] : result.resources);
      setCursor(result.nextCursor);
      if (!more) setSelected('');
      if (!result.resources.length && !more) setError('No resources found. Check token access or enter the resource manually.');
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setError('');
    try {
      const saved = await relay().saveDeploymentConnection(project.id, input, connection?.id, token || undefined);
      setToken('');
      onSaved(saved);
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const canSave = !!input.name.trim() && (!!token.trim() || !!(connection?.hasCredentials && connection.provider === input.provider));
  return (
    <Modal title={connection ? 'Edit deployment connection' : 'Connect deployment status'} subtitle={project.name} onClose={() => { if (!busy) onClose(); }}
      footer={<>
        <span className="flex-1" />
        <Button type="button" className={ghostButton} disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="button" className={solidButton} disabled={busy || !canSave} onClick={() => void save()}>{busy ? 'Working…' : connection ? 'Save' : 'Connect'}</Button>
      </>}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <span className="min-w-0 flex-1 text-[13px] font-medium">Status provider</span>
          <SelectField aria-label="Status provider" className="w-44" value={input.provider} disabled={busy}
            options={[{ value: 'vercel', label: 'Vercel' }, { value: 'github-pages', label: 'GitHub Pages' }]}
            onValueChange={v => { setResources([]); setCursor(undefined); setSelected(''); setToken(''); setInput({ name: input.name, provider: v as DeploymentConnectionInput['provider'] }); }} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" className={ghostButton} disabled={busy || (!token.trim() && !connection?.hasCredentials)} onClick={() => void discover()}>Find resources</Button>
          {cursor && <Button type="button" className={ghostButton} disabled={busy} onClick={() => void discover(true)}>Load more</Button>}
          <span className="text-xs text-muted-foreground">{busy ? 'Working…' : resources.length ? `${resources.length} resources found. Select one or enter details manually.` : 'Find accessible resources with your token, or enter details manually. Discovery does not save your token.'}</span>
        </div>
        {!!resources.length && (
          <SelectField aria-label="Discovered resource" value={selected}
            options={[{ value: '', label: 'Select a resource' }, ...resources.map(r => ({ value: r.id, label: r.name }))]}
            onValueChange={id => { const r = resources.find(x => x.id === id); setSelected(id); if (r) set(input.provider === 'vercel' ? { project: r.project ?? r.id } : { owner: r.owner, repo: r.repo }); }} />
        )}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="dc-name" className="text-[13px] font-medium">Connection name</label>
          <Input id="dc-name" className={textField} value={input.name} disabled={busy} onChange={e => set({ name: e.target.value })} />
        </div>
        {(input.provider === 'vercel' ? (['project', 'teamId'] as const) : (['owner', 'repo'] as const)).map(key => (
          <div key={key} className="flex flex-col gap-1.5">
            <label htmlFor={`dc-${key}`} className="text-[13px] font-medium">{{ project: 'Vercel project ID', teamId: 'Team ID (optional)', owner: 'Repository owner', repo: 'Repository name' }[key]}</label>
            <Input id={`dc-${key}`} className={textField} value={input[key] ?? ''} disabled={busy} onChange={e => set({ [key]: e.target.value || undefined })} />
          </div>
        ))}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="dc-token" className="text-[13px] font-medium">{connection?.hasCredentials && connection.provider === input.provider ? 'Replace access token (optional)' : 'Access token'}</label>
          <Input id="dc-token" className={textField} type="password" autoComplete="off" value={token} disabled={busy} onChange={e => { setResources([]); setCursor(undefined); setToken(e.target.value); }} />
          <p className="text-xs text-muted-foreground">Authorize with a dedicated access token for {input.provider === 'vercel' ? 'the Vercel project' : 'Pages for this repository'}. Relay only reads status. Tokens are stored separately from project details.</p>
        </div>
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      </div>
    </Modal>
  );
}
