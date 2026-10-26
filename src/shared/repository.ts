import type { Project, RepositoryLink, RepositoryProvider } from './types';
export const REPOSITORY_PROVIDERS: RepositoryProvider[] = ['github', 'gitlab', 'bitbucket', 'azure', 'cursor', 'other'];
export function parseRepository(input: string, override?: RepositoryProvider): RepositoryLink & { label: string; provider: RepositoryProvider } {
  if (typeof input !== 'string' || input.length > 2048 || /[\s\x00-\x1f]/.test(input)) throw new Error('Enter a repository URL.');
  if (override !== undefined && !REPOSITORY_PROVIDERS.includes(override)) throw new Error('Invalid repository provider.');
  let text = input;
  if (/^[\w.-]+@[\w.-]+:/.test(text)) text = text.replace(/^[^@]+@([^:]+):/, 'https://$1/');
  const u = new URL(text);
  if (!['https:', 'http:', 'ssh:'].includes(u.protocol) || !u.hostname || u.search || u.hash) throw new Error('Enter an HTTPS or SSH repository URL without query or fragment.');
  let label = u.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  if (!label || label.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('That URL does not name a repository.');
  const host = u.hostname.toLowerCase();
  if (host === 'cursor.com' && label.startsWith('codebase/')) {
    const match = /^codebase\/([^/]+)\/([^/]+)(?:\/(?:tree|blob)\/.+)?$/.exec(label);
    if (match) label = `${match[1]}/${match[2]}`;
    return { url: match ? `https://cursor.com/codebase/${label}` : `https://${u.host}/${label}`, label, provider: override ?? 'cursor' };
  }
  const provider = override ?? (host === 'github.com' ? 'github' : host === 'gitlab.com' ? 'gitlab' : host === 'bitbucket.org' ? 'bitbucket' : host === 'dev.azure.com' || host.endsWith('.visualstudio.com') ? 'azure' : 'other');
  return { url: `https://${u.protocol === 'ssh:' ? u.hostname : u.host}/${label}`, label, provider };
}
export function resolveRepository(project: Pick<Project, 'repository'>, origin?: string) {
  if (project.repository === null) return undefined;
  const source = project.repository?.url ?? origin;
  if (!source) return undefined;
  try { return parseRepository(source, project.repository?.provider); } catch { return undefined; }
}
export function validateRepository(value: RepositoryLink | null | undefined): RepositoryLink | null | undefined {
  if (value === null || value === undefined) return value;
  const parsed = parseRepository(value.url, value.provider);
  if (value.originalInput !== undefined && (typeof value.originalInput !== 'string' || value.originalInput.length > 2048 || /[\x00-\x1f]/.test(value.originalInput))) throw new Error('Invalid original repository input.');
  return { url: parsed.url, originalInput: /^(?:https?|ssh):\/\/[^/]*@/i.test(value.originalInput ?? value.url) ? parsed.url : value.originalInput ?? value.url, ...(value.provider ? { provider: value.provider } : {}) };
}
/** A web link to one commit, for hosts whose commit pages have a known shape. */
export function commitUrl(repo: { url: string; provider: RepositoryProvider } | undefined, sha: string): string | undefined {
  if (!repo || !/^[0-9a-f]{7,40}$/i.test(sha)) return undefined;
  const path = ({ github: 'commit', gitlab: '-/commit', bitbucket: 'commits', azure: 'commit' } as Partial<Record<RepositoryProvider, string>>)[repo.provider];
  return path ? `${repo.url}/${path}/${sha}` : undefined;
}
