export interface PluginMarketplaceInput {
  source: 'github' | 'git';
  repository: string;
  ref: string;
  sparsePaths: string[];
}

export interface PluginMarketplace extends PluginMarketplaceInput {
  id: string;
  name: string;
  description: string;
  commit: string;
  syncedAt: number;
  plugins: { name: string; description: string }[];
}

export function validateMarketplace(input: PluginMarketplaceInput): PluginMarketplaceInput {
  if (!input || !['github', 'git'].includes(input.source)) throw new Error('Choose a marketplace source.');
  const repository = typeof input.repository === 'string' ? input.repository.trim() : '';
  if (input.source === 'github') {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || repository.split('/').some(p => p === '.' || p === '..')) throw new Error('Enter a GitHub repository as owner/repository.');
  } else {
    let valid = /^git@[\w.-]+:[\w./-]+$/.test(repository);
    try {
      const url = new URL(repository);
      valid = ['https:', 'ssh:'].includes(url.protocol) && !!url.hostname && !url.password && (!url.username || url.protocol === 'ssh:') && !url.search && !url.hash;
    } catch { /* SCP-style SSH URLs are checked above. */ }
    if (!valid) throw new Error('Enter an HTTPS or SSH Git repository URL without embedded credentials.');
  }
  const ref = typeof input.ref === 'string' ? input.ref.trim() : '';
  if (!ref || ref.length > 200 || ref.startsWith('-') || /[\s~^:?*\[\\\x00-\x1f\x7f]/.test(ref) || ref.includes('..') || ref.includes('@{') || ref.endsWith('/') || ref.endsWith('.')) throw new Error('Enter a valid Git branch, tag, or commit.');
  if (!Array.isArray(input.sparsePaths) || input.sparsePaths.length > 100) throw new Error('Enter up to 100 sparse paths.');
  const sparsePaths = [...new Set(input.sparsePaths.map(value => {
    if (typeof value !== 'string') throw new Error('Sparse paths must be directory names.');
    const clean = value.trim().replace(/^\.\//, '').replace(/\/$/, '');
    if (!clean || clean.length > 500 || clean.startsWith('-') || clean.startsWith('/') || clean.split('/').some(p => !p || p === '.' || p === '..') || /[\\:*?\[\]\x00-\x1f\x7f]/.test(clean)) throw new Error('Use relative directory paths, without wildcards or parent directories.');
    return clean;
  }))];
  return { source: input.source, repository, ref, sparsePaths };
}

export function marketplaceIdentity(input: PluginMarketplaceInput) {
  const repository = input.source === 'github' ? `https://github.com/${input.repository}` : input.repository;
  return `${repository.replace(/\.git\/?$/, '').replace(/\/$/, '')}#${input.ref}`;
}
