import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateMarketplace, type PluginMarketplace, type PluginMarketplaceInput } from '../shared/pluginMarketplaces';

const MAX_CATALOG_BYTES = 2 * 1024 * 1024;

export function parseMarketplaceCatalog(text: string): Pick<PluginMarketplace, 'name' | 'description' | 'plugins'> {
  let catalog;
  try { catalog = JSON.parse(text); } catch { throw new Error('The marketplace.json catalog contains invalid JSON.'); }
  if (!catalog || typeof catalog.name !== 'string' || !catalog.name.trim() || !catalog.owner || typeof catalog.owner.name !== 'string' || !catalog.owner.name.trim() || !Array.isArray(catalog.plugins) || catalog.plugins.length > 5000) throw new Error('The catalog must include a marketplace name, an owner name, and a plugins array (up to 5,000 entries).');
  const names = new Set<string>();
  const plugins = catalog.plugins.map((plugin: any) => {
    if (!plugin || typeof plugin.name !== 'string' || !plugin.name.trim() || plugin.name.length > 200 || !(typeof plugin.source === 'string' && plugin.source.trim() || plugin.source && typeof plugin.source === 'object' && typeof plugin.source.source === 'string') || names.has(plugin.name)) throw new Error('Each marketplace plugin needs a unique name and a source.');
    names.add(plugin.name);
    return { name: plugin.name.slice(0, 200), description: typeof plugin.description === 'string' ? plugin.description.slice(0, 2000) : '' };
  });
  return { name: catalog.name.slice(0, 200), description: typeof catalog.description === 'string' ? catalog.description.slice(0, 2000) : '', plugins };
}

/** Read catalog metadata only. Adding a marketplace never executes or installs its plugins. */
export async function fetchPluginMarketplace(raw: PluginMarketplaceInput): Promise<PluginMarketplace> {
  const input = validateMarketplace(raw);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-marketplace-'));
  const git = (args: string[]) => new Promise<string>((resolve, reject) => {
    execFile('git', ['-c', 'core.hooksPath=', '-c', 'protocol.file.allow=never', ...args], {
      cwd: directory, windowsHide: true, timeout: 90_000, maxBuffer: MAX_CATALOG_BYTES,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes' },
    }, (error, stdout) => error ? reject(new Error('Could not read this Git repository or ref. Check the source, ref, and your Git access, then try again.')) : resolve(stdout.trim()));
  });
  try {
    await git(['init', '--quiet']);
    await git(['remote', 'add', 'origin', input.source === 'github' ? `https://github.com/${input.repository}.git` : input.repository]);
    await git(['fetch', '--quiet', '--depth=1', '--filter=blob:none', 'origin', input.ref]);
    if (input.sparsePaths.length) {
      await git(['sparse-checkout', 'init', '--cone']);
      await git(['sparse-checkout', 'set', '--', '.claude-plugin', ...input.sparsePaths]);
    }
    await git(['checkout', '--quiet', '--detach', 'FETCH_HEAD']);
    const manifest = path.join(directory, '.claude-plugin', 'marketplace.json');
    let text: string;
    try {
      // A repository symlink must not make catalog loading read outside this checkout.
      const file = await fs.realpath(manifest);
      const relative = path.relative(await fs.realpath(directory), file);
      if (relative.startsWith('..') || path.isAbsolute(relative) || (await fs.stat(file)).size > MAX_CATALOG_BYTES) throw new Error('Invalid catalog path or size.');
      text = await fs.readFile(file, 'utf8');
    } catch { throw new Error('Could not read .claude-plugin/marketplace.json. Check that the repository contains a catalog smaller than 2 MB.'); }
    return { ...input, ...parseMarketplaceCatalog(text), id: randomUUID(), commit: await git(['rev-parse', 'HEAD']), syncedAt: Date.now() };
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}
