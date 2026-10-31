// @project mentions: shared parsing/ranking for one @ menu with Agents and Projects.
// Pure shared-module checks; composer/coordinator behavior is covered by test-project-execution.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-project-mentions-'));
await build({
  stdin: { contents: "export * from './src/shared/mentions';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'error',
});
const m = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));

try {
  const agents = [{ id: 'a1', name: 'Builder' }, { id: 'a2', name: 'Relay' }];
  const projects = [{ id: 'p1', name: 'Relay App' }, { id: 'p2', name: 'Site' }];

  // One query finds agents and projects together (names never collide across the two).
  assert.deepEqual(m.rankMentions(projects, 'rel').map(p => p.id), ['p1']);
  assert.deepEqual(m.rankMentions(agents, 'rel').map(a => a.id), ['a2']);

  // Project mentions resolve in text, longest name first, word-boundary aware.
  assert.deepEqual(m.mentionedProjects('Work in @Relay App and check @Site please', projects).map(p => p.id), ['p1', 'p2']);
  assert.deepEqual(m.mentionedProjects('Ask @Relay about it', projects), [], 'an agent name is not a project mention');
  assert.deepEqual(m.mentionedProjects('Mail me@Site today', projects), [], 'no boundary before the @');
  assert.deepEqual(m.mentionedProjects('Work in @Relay Application', projects), [], 'a longer word is not the project');
  const segments = m.projectMentionSegments('In @Site: fix it', projects);
  assert.deepEqual(segments.map(s => [s.text, s.project?.id]), [['In ', undefined], ['@Site', 'p2'], [': fix it', undefined]]);

  console.log('project-mentions: all checks passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
