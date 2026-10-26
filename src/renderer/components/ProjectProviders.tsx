import { Icon } from '../lib/ui';
import type { RepositoryProvider } from '../../shared/types';

export const PROVIDER_NAMES: Record<RepositoryProvider | 'vercel' | 'github-pages', string> = {
  github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', azure: 'Azure DevOps', cursor: 'Cursor Codebase', other: 'Other', vercel: 'Vercel', 'github-pages': 'GitHub Pages',
};

/** Vercel uses a geometric triangle; other providers use the existing Relay icon.
 * Unverified marks use Relay’s neutral repository icon. No network requests. */
export function ProjectProviderIcon({ provider }: { provider: string }) {
  const paths: Record<string, string> = {
    vercel: 'M12 3 24 23H0Z',
  };
  const path = paths[provider === 'github-pages' ? 'github' : provider];
  return path ? <svg className="project-provider-icon" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fillRule="evenodd" d={path} /></svg> : <Icon name="git-branch" size={18} />;
}
