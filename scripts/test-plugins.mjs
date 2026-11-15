// Plugins list classification: a remote project's backing SSH connection is project infrastructure,
// never a plugin; every other MCP connection (including a standalone SSH one) stays listed.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const scratch = path.resolve('scratch');
fs.mkdirSync(scratch, { recursive: true });
const fixture = fs.mkdtempSync(path.join(scratch, 'plugins-'));
await build({ entryPoints: ['src/app/lib/plugins.ts'], outfile: path.join(fixture, 'plugins.cjs'), bundle: true, platform: 'node', format: 'cjs' });
const req = createRequire(import.meta.url);
const { pluginConnections, projectConnectionIds } = req(path.join(fixture, 'plugins.cjs'));

const conn = (id, transport) => ({ id, name: id, transport, enabled: true, hasCredentials: false, status: 'untested', tools: [] });
const connections = [conn('linear', 'http'), conn('playwright', 'stdio'), conn('homelab-ssh', 'ssh'), conn('standalone-ssh', 'ssh')];
const projects = [
  { id: 'p1', location: undefined },
  { id: 'p2', location: { type: 'ssh', connectionId: 'homelab-ssh' } },
];

assert.deepEqual([...projectConnectionIds(projects)], ['homelab-ssh']);
assert.deepEqual(pluginConnections(connections, projects).map(c => c.id), ['linear', 'playwright', 'standalone-ssh'],
  'the project-backed SSH connection is hidden; other connections keep their order');
// No projects, or projects without a location, hide nothing.
assert.deepEqual(pluginConnections(connections, []).map(c => c.id), connections.map(c => c.id));
assert.deepEqual(pluginConnections(connections, [{ id: 'p3' }]).map(c => c.id), connections.map(c => c.id));
// A location pointing at a connection that no longer exists hides nothing else.
assert.deepEqual(pluginConnections(connections, [{ id: 'p4', location: { type: 'ssh', connectionId: 'gone' } }]).map(c => c.id), connections.map(c => c.id));

fs.rmSync(fixture, { recursive: true, force: true });
console.log('plugins: project-backed SSH connections are excluded from the plugin list.');
