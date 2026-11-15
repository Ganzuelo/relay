import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

fs.mkdirSync('scratch', { recursive: true });
const temporary = fs.mkdtempSync(path.resolve('scratch/marketplace-test-'));
let daemon;
const previousConfig = process.env.GIT_CONFIG_GLOBAL;
try {
  const bundled = path.join(temporary, 'marketplaces.mjs');
  await build({ entryPoints: ['src/main/pluginMarketplaces.ts'], outfile: bundled, bundle: true, platform: 'node', format: 'esm' });
  const { fetchPluginMarketplace, parseMarketplaceCatalog } = await import(pathToFileURL(bundled));
  const validationBundle = path.join(temporary, 'validation.mjs');
  await build({ entryPoints: ['src/shared/pluginMarketplaces.ts'], outfile: validationBundle, bundle: true, platform: 'node', format: 'esm' });
  const { validateMarketplace, marketplaceIdentity } = await import(pathToFileURL(validationBundle));
  const input = { source: 'github', repository: 'team/plugins', ref: 'main', sparsePaths: [] };
  for (const patch of [{ repository: '../plugins' }, { ref: '--upload-pack=evil' }, { ref: 'main..branch' }, { sparsePaths: ['../outside'] }, { sparsePaths: ['/absolute'] }, { sparsePaths: ['plugins/*'] }, { source: 'git', repository: 'file:///tmp/repo' }, { source: 'git', repository: 'https://token@example.test/repo' }]) {
    assert.throws(() => validateMarketplace({ ...input, ...patch }));
  }
  assert.deepEqual(validateMarketplace({ ...input, sparsePaths: ['./plugins/', 'plugins'] }).sparsePaths, ['plugins']);
  assert.equal(marketplaceIdentity(input), marketplaceIdentity({ ...input, source: 'git', repository: 'https://github.com/team/plugins.git' }));
  assert.throws(() => parseMarketplaceCatalog('{broken'), /invalid JSON/);
  assert.throws(() => parseMarketplaceCatalog(JSON.stringify({ name: 'bad', plugins: [] })), /owner/);
  const manifest = (name, plugins = [{ name: 'notes', source: './plugins/notes', description: 'Search team notes' }]) => JSON.stringify({ name, owner: { name: 'Team' }, plugins });
  assert.throws(() => parseMarketplaceCatalog(manifest('duplicates', [{ name: 'notes', source: './a' }, { name: 'notes', source: './b' }])), /unique/);

  const repo = path.join(temporary, 'catalog.git');
  fs.mkdirSync(repo);
  const git = args => execFileSync('git', args, { cwd: repo, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(['init', '-b', 'main']);
  git(['config', 'user.name', 'Relay Test']); git(['config', 'user.email', 'relay@example.test']);
  fs.mkdirSync(path.join(repo, '.claude-plugin'));
  fs.mkdirSync(path.join(repo, 'plugins', 'notes'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude-plugin', 'marketplace.json'), manifest('main-catalog'));
  fs.writeFileSync(path.join(repo, 'plugins', 'notes', 'README.md'), 'Test plugin');
  git(['add', '.']); git(['commit', '-m', 'Main catalog']);
  const mainCommit = git(['rev-parse', 'HEAD']);
  git(['checkout', '-b', 'release']);
  fs.writeFileSync(path.join(repo, '.claude-plugin', 'marketplace.json'), manifest('release-catalog'));
  git(['add', '.']); git(['commit', '-m', 'Release catalog']);
  git(['tag', 'v1']);
  git(['checkout', '-b', 'missing']);
  git(['rm', '.claude-plugin/marketplace.json']); git(['commit', '-m', 'Missing catalog']);
  git(['checkout', 'main']);

  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  daemon = spawn('git', ['daemon', '--reuseaddr', '--export-all', '--listen=127.0.0.1', `--port=${port}`, `--base-path=${temporary}`, temporary], { windowsHide: true, stdio: 'pipe' });
  await new Promise((resolve, reject) => {
    let attempts = 0;
    const connect = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(); });
      socket.once('error', () => { socket.destroy(); if (++attempts > 50) reject(Error('Git daemon did not start')); else setTimeout(connect, 50); });
    }; connect();
    daemon.once('error', reject);
  });
  const config = path.join(temporary, 'gitconfig');
  fs.writeFileSync(config, `[url "git://127.0.0.1:${port}/"]\n\tinsteadOf = https://marketplace.example.test/\n`);
  process.env.GIT_CONFIG_GLOBAL = config;
  const source = { source: 'git', repository: 'https://marketplace.example.test/catalog.git', ref: 'main', sparsePaths: ['plugins/notes'] };
  const loaded = await fetchPluginMarketplace(source);
  assert.equal(loaded.name, 'main-catalog');
  assert.equal(loaded.commit, mainCommit);
  assert.equal(loaded.plugins[0].name, 'notes');
  assert.deepEqual(loaded.sparsePaths, ['plugins/notes']);
  assert.equal((await fetchPluginMarketplace({ ...source, ref: 'v1', sparsePaths: [] })).name, 'release-catalog');
  assert.equal((await fetchPluginMarketplace({ ...source, ref: mainCommit })).name, 'main-catalog');
  await assert.rejects(fetchPluginMarketplace({ ...source, ref: 'missing' }), /marketplace.json/);
  await assert.rejects(fetchPluginMarketplace({ ...source, ref: 'does-not-exist' }), /repository or ref/);
  console.log('PASS: marketplace input validation, real Git fetch, main/tag/commit selection, sparse catalog inclusion, catalog parsing, missing ref/catalog errors.');
} finally {
  if (previousConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = previousConfig;
  if (daemon && daemon.exitCode === null) {
    if (process.platform === 'win32') {
      // git.exe launches git-daemon.exe on Windows; stop the entire test-owned tree.
      try { execFileSync('taskkill', ['/PID', String(daemon.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* Already exited. */ }
    } else daemon.kill();
  }
  fs.rmSync(temporary, { recursive: true, force: true });
}
