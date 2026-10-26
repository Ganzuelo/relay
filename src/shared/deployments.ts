import type { DeploymentLink } from './types';
export function deploymentUrl(value: string): string {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Enter a deployment HTTPS URL.');
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password) throw new Error('Use an HTTPS URL without credentials.');
  return u.toString();
}
export function validateDeploymentLinks(links: DeploymentLink[]): DeploymentLink[] {
  if (!Array.isArray(links) || links.length > 30) throw new Error('Use at most 30 deployment links.');
  const ids = new Set<string>();
  return links.map(link => {
    if (!link || typeof link.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(link.id) || ids.has(link.id)) throw new Error('Invalid or duplicate deployment link id.');
    ids.add(link.id);
    if (typeof link.label !== 'string' || !link.label.trim() || link.label.length > 80 || !['vercel', 'github-pages', 'other'].includes(link.provider)) throw new Error('Invalid deployment link.');
    if (link.environment !== undefined && (typeof link.environment !== 'string' || !link.environment.trim() || link.environment.length > 80)) throw new Error('Invalid deployment environment.');
    if (link.connectionId !== undefined && (typeof link.connectionId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(link.connectionId))) throw new Error('Invalid deployment connection association.');
    return { ...(link.connectionId ? { connectionId: link.connectionId } : {}), ...(link.environment ? { environment: link.environment.trim() } : {}), ...(link.dashboardUrl !== undefined ? { dashboardUrl: deploymentUrl(link.dashboardUrl) } : {}), id: link.id, label: link.label.trim(), url: deploymentUrl(link.url), provider: link.provider };
  });
}
