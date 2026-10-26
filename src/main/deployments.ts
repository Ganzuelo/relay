import { randomUUID } from 'node:crypto';
import type { Project, DeploymentConnection, DeploymentConnectionInput, DeploymentStatus, DeploymentDiscoveryInput, DeploymentDiscoveryResult } from '../shared/types';
import { deploymentUrl } from '../shared/deployments';
interface Host { get(id: string): Project; changed(): void }
interface Secrets { get(key: string): string | undefined; set(key: string, value: string | null): void }
const part = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_.-]{1,150}$/.test(v) && v !== '.' && v !== '..';
export class DeploymentService {
  private latestStatus = new Map<string, symbol>();
  private successful = new Map<string, DeploymentStatus>();
  constructor(private host: Host, private secrets: Secrets, private request: typeof fetch = fetch) {}
  list(projectId: string): DeploymentConnection[] { return (this.host.get(projectId).deploymentConnections ?? []).map(c => ({ ...c })); }
  private key(projectId: string, id: string) { return `deployment:${projectId}:${id}`; }
  save(projectId: string, input: DeploymentConnectionInput, id?: string, token?: string | null): DeploymentConnection {
    const project = this.host.get(projectId);
    const existing = id ? project.deploymentConnections?.find(c => c.id === id) : undefined;
    if (id && !existing) throw new Error('Deployment connection not found.');
    if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 80) throw new Error('Enter a connection name of at most 80 characters.');
    const clean: DeploymentConnectionInput = { name: input.name.trim(), provider: input.provider };
    if (input.provider === 'vercel') {
      if (!part(input.project) || (input.teamId !== undefined && !part(input.teamId))) throw new Error('Enter a Vercel project id and optional team id.');
      Object.assign(clean, { project: input.project, ...(input.teamId ? { teamId: input.teamId } : {}) });
    } else if (input.provider === 'github-pages') {
      if (!part(input.owner) || !part(input.repo)) throw new Error('Enter a GitHub repository owner and name.');
      Object.assign(clean, { owner: input.owner, repo: input.repo });
    } else throw new Error('Unsupported deployment provider.');
    if (token !== undefined && token !== null && (typeof token !== 'string' || !token.trim() || token.length > 8192 || /[\s\x00-\x1f]/.test(token))) throw new Error('Enter a valid access token.');
    if (!existing && (project.deploymentConnections?.length ?? 0) >= 20) throw new Error('Use at most 20 connections per project.');
    id ??= randomUUID();
    // Changing providers never carries a credential into another provider.
    if (existing && existing.provider !== clean.provider && token === undefined) token = null;
    if (token !== undefined) this.secrets.set(this.key(projectId, id), token);
    this.successful.delete(this.key(projectId, id));
    this.latestStatus.delete(this.key(projectId, id));
    const connection: DeploymentConnection = { ...clean, id, hasCredentials: token === undefined ? !!existing?.hasCredentials : !!token };
    if (existing && existing.provider !== clean.provider) project.deploymentLinks = project.deploymentLinks?.map(link => { if (link.connectionId !== id) return link; const { connectionId, ...rest } = link; return rest; });
    project.deploymentConnections = [...(project.deploymentConnections ?? []).filter(c => c.id !== id), connection];
    this.host.changed(); return { ...connection };
  }
  remove(projectId: string, id: string) {
    const project = this.host.get(projectId);
    if (!project.deploymentConnections?.some(c => c.id === id)) throw new Error('Deployment connection not found.');
    this.secrets.set(this.key(projectId, id), null);
    this.successful.delete(this.key(projectId, id));
    this.latestStatus.delete(this.key(projectId, id));
    project.deploymentConnections = project.deploymentConnections.filter(c => c.id !== id);
    project.deploymentLinks = project.deploymentLinks?.map(link => { if (link.connectionId !== id) return link; const { connectionId, ...rest } = link; return rest; });
    this.host.changed();
  }
  clear(projectId: string) { for (const c of this.list(projectId)) this.remove(projectId, c.id); }
  async discover(projectId: string, id: string, cursor?: string): Promise<{ resources: { id: string; name: string; project?: string; owner?: string; repo?: string }[]; nextCursor?: string }> {
    const c = this.list(projectId).find(c => c.id === id);
    if (!c) throw new Error('Deployment connection not found.');
    const token = this.secrets.get(this.key(projectId, id));
    if (!token) throw new Error('Add an access token to discover resources.');
    return this.discoverWithToken({ provider: c.provider, teamId: c.teamId, token, cursor });
  }
  async discoverWithToken(input: DeploymentDiscoveryInput): Promise<DeploymentDiscoveryResult> {
    if (!input || !['vercel', 'github-pages'].includes(input.provider)) throw new Error('Unsupported deployment provider.');
    const { provider, teamId, token, cursor } = input;
    if (typeof token !== 'string' || !token.trim() || token.length > 8192 || /[\s\x00-\x1f]/.test(token)) throw new Error('Enter a valid access token.');
    if (teamId !== undefined && (provider !== 'vercel' || !part(teamId))) throw new Error('Enter a valid Vercel team id.');
    if (cursor !== undefined && (typeof cursor !== 'string' || !/^[0-9]{1,16}$/.test(cursor) || (provider === 'github-pages' && (!Number.isSafeInteger(Number(cursor)) || Number(cursor) < 1)))) throw new Error('Invalid discovery cursor.');
    const url = new URL(provider === 'vercel' ? 'https://api.vercel.com/v10/projects' : 'https://api.github.com/user/repos');
    if (provider === 'vercel') { url.searchParams.set('limit', '20'); if (teamId) url.searchParams.set('teamId', teamId); if (cursor) url.searchParams.set('until', cursor); }
    else { url.searchParams.set('per_page', '20'); url.searchParams.set('page', cursor ?? '1'); }
    try {
      const response = await this.request(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${token}`, Accept: provider === 'github-pages' ? 'application/vnd.github+json' : 'application/json', ...(provider === 'github-pages' ? { 'X-GitHub-Api-Version': '2026-03-10' } : {}) } });
      if (!response.ok) throw new Error('request failed');
      const data = await response.json();
      const rows = provider === 'vercel' ? data.projects : data;
      if (!Array.isArray(rows)) throw new Error('Invalid provider response');
      const resources = rows.slice(0, 20).filter((r: any) => provider === 'vercel' ? part(r?.id) && part(r.name) : part(r?.owner?.login) && part(r.name)).map((r: any) => provider === 'vercel' ? { id: r.id, name: r.name, project: r.id } : { id: String(r.id), name: `${r.owner.login}/${r.name}`, owner: r.owner.login, repo: r.name });
      const next = provider === 'vercel' ? data.pagination?.next : rows.length === 20 ? Number(cursor ?? '1') + 1 : undefined;
      return { resources, ...(next != null && /^[0-9]{1,16}$/.test(String(next)) ? { nextCursor: String(next) } : {}) };
    } catch { throw new Error('Could not discover provider resources. Check token permissions and retry.'); }
  }
  async status(projectId: string, id: string): Promise<DeploymentStatus> {
    const c = this.list(projectId).find(c => c.id === id);
    if (!c) throw new Error('Deployment connection not found.');
    const key = this.key(projectId, id);
    // Each refresh owns its result until another refresh, edit or removal invalidates it.
    const requestId = Symbol();
    this.latestStatus.set(key, requestId);
    const current = () => this.latestStatus.get(key) === requestId;
    const discarded = (): DeploymentStatus => ({ checkedAt: Date.now(), state: 'unknown', deployments: [], connectionState: 'error', stale: false, detail: 'Connection changed or status request was superseded. Refresh to read current status.' });
    const result: DeploymentStatus = { checkedAt: Date.now(), state: 'unknown', deployments: [] };
    const previous = this.successful.get(this.key(projectId, id));
    const failure = (connectionState: DeploymentStatus['connectionState'], detail: string): DeploymentStatus => current() ? ({ ...result, ...previous, checkedAt: result.checkedAt, connectionState, stale: !!previous, detail, error: detail }) : discarded();
    const success = (snapshot: DeploymentStatus): DeploymentStatus => { if (!current()) return discarded(); const value = { ...snapshot, connectionState: 'connected' as const, stale: false, lastSuccessAt: result.checkedAt }; this.successful.set(this.key(projectId, id), value); return value; };
    const token = this.secrets.get(this.key(projectId, id));
    if (!token) return failure('disconnected', c.hasCredentials ? 'Saved token is unavailable. Replace it to reconnect.' : 'Add an access token to connect.');
    const url = c.provider === 'vercel' ? new URL('https://api.vercel.com/v7/deployments') : new URL(`https://api.github.com/repos/${encodeURIComponent(c.owner!)}/${encodeURIComponent(c.repo!)}/pages`);
    if (c.provider === 'vercel') { url.searchParams.set('projectId', c.project!); url.searchParams.set('limit', '10'); if (c.teamId) url.searchParams.set('teamId', c.teamId); }
    try {
      const response = await this.request(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${token}`, Accept: c.provider === 'github-pages' ? 'application/vnd.github+json' : 'application/json', ...(c.provider === 'github-pages' ? { 'X-GitHub-Api-Version': '2026-03-10' } : {}) } });
      if (!response.ok) return failure(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : response.status === 429 ? 'rate-limited' : response.status === 404 ? 'not-found' : 'error', response.status === 401 ? 'Token was rejected. Replace it to reconnect.' : response.status === 403 || response.status === 429 ? 'Provider denied access or rate limited the request. Check token permissions and retry later.' : response.status === 404 ? 'Site or project not found, or token lacks access.' : 'Provider request failed. Try again later.');
      const data = await response.json();
      const safeUrl = (value: unknown) => { try { return typeof value === 'string' ? deploymentUrl(value) : undefined; } catch { return undefined; } };
      const state = (s: unknown): DeploymentStatus['state'] => ['READY', 'built'].includes(String(s)) ? 'ready' : ['BUILDING', 'QUEUED', 'INITIALIZING', 'building'].includes(String(s)) ? 'building' : ['ERROR', 'CANCELED', 'BLOCKED', 'errored'].includes(String(s)) ? 'error' : 'unknown';
      if (c.provider === 'github-pages') return success({ ...result, state: state(data.status), url: safeUrl(data.html_url), ...(typeof data.source?.branch === 'string' ? { branch: data.source.branch.slice(0, 250) } : {}), detail: 'GitHub Pages site status; workflow history is not included.' });
      if (!Array.isArray(data.deployments)) throw new Error('Invalid provider response');
      // Vercel's Git metadata is keyed by host (githubCommitSha, gitlabCommitSha, bitbucketCommitSha).
      const git = (d: any, field: string) => ['github', 'gitlab', 'bitbucket'].map(host => d.meta?.[host + field]).find((v): v is string => typeof v === 'string');
      const deployments = data.deployments.slice(0, 10).map((d: any) => ({ ...(git(d, 'CommitRef') ? { branch: git(d, 'CommitRef')!.slice(0, 250) } : {}), ...(git(d, 'CommitSha') ? { commit: git(d, 'CommitSha')!.slice(0, 150) } : {}),
        ...(git(d, 'CommitMessage') ? { message: git(d, 'CommitMessage')!.split('\n')[0].slice(0, 200) } : {}), id: String(d.uid ?? d.id ?? '').slice(0, 150), state: state(d.readyState ?? d.state), url: safeUrl(typeof d.url === 'string' ? `https://${d.url}` : undefined), ...(Number.isFinite(Number(d.createdAt ?? d.created)) ? { createdAt: Number(d.createdAt ?? d.created) } : {}), ...(typeof d.target === 'string' ? { environment: d.target.slice(0, 80) } : {}) }));
      return success({ ...result, state: deployments[0]?.state ?? 'unknown', url: deployments[0]?.url, deployments });
    } catch { return failure('error', 'Could not read provider status. Check the connection and retry.'); }
  }
}
