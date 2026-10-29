import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-project-trust-'));
try {
  const result = await build({ entryPoints: ['src/main/projectTrust.ts'], bundle: true, platform: 'node', format: 'cjs', write: false });
  const bundle = path.join(fixture, 'trust.cjs');
  fs.writeFileSync(bundle, result.outputFiles[0].text);
  const { createProjectFolderTrust, validProjectFolderTrust, projectTrustContains, trustedReadInput } = createRequire(import.meta.url)(bundle);
  const root = path.join(fixture, 'project');
  const outside = path.join(fixture, 'project-other');
  fs.mkdirSync(root); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(root, 'read.txt'), 'inside');
  const project = { id: 'project-1', path: root };
  assert.equal(validProjectFolderTrust(project, undefined), false, 'legacy projects stay untrusted');
  const trust = createProjectFolderTrust(project);
  assert.equal(validProjectFolderTrust(project, trust), true);
  assert.equal(validProjectFolderTrust(project, JSON.parse(JSON.stringify(trust))), true, 'serialization preserves consent');
  assert.equal(projectTrustContains(project, trust, path.join(root, 'read.txt')), true);
  assert.equal(projectTrustContains(project, trust, path.join(root, 'new', 'file.txt')), true, 'future writes resolve their parent');
  assert.equal(projectTrustContains(project, trust, outside), false, 'sibling prefix is outside');
  assert.equal(projectTrustContains(project, trust, path.join(root, '..', 'project-other')), false, 'traversal is outside');
  assert.equal(validProjectFolderTrust({ ...project, id: 'other' }, trust), false, 'no cross-project consent');
  assert.equal(validProjectFolderTrust({ ...project, path: outside }, trust), false, 'location change invalidates');
  assert.equal(validProjectFolderTrust({ ...project, location: { type: 'ssh' } }, trust), false, 'local grant never authorizes SSH');
  for (const corrupt of [{}, { ...trust, version: 2 }, { ...trust, generation: '' }, { ...trust, inode: 'invalid' }, { ...trust, createdNs: '0' }, { ...trust, trustedAt: -1 }, { ...trust, generation: 'replayed-text' }]) {
    assert.equal(validProjectFolderTrust(project, corrupt), false);
  }
  const allows = target => projectTrustContains(project, trust, target);
  assert.equal(trustedReadInput('Read', { file_path: path.join(root, 'read.txt') }, root, allows)?.file_path, path.join(root, 'read.txt'));
  assert.ok(trustedReadInput('Glob', { path: root, pattern: '**/*.txt' }, root, allows));
  assert.ok(trustedReadInput('Grep', { path: root, pattern: 'inside' }, root, allows));
  assert.equal(trustedReadInput('Glob', { path: root, pattern: '../*' }, root, allows), undefined);
  const ambiguousPatterns = ['{../outside,inside}/**', '{..,inside}/**', '**/{..,outside}/**', 'src/**/*.{ts,tsx}', '@(../outside|inside)/**', '!(inside)/**', '[.][.]/**', '../**', '/outside/**', 'C:/outside/**', '--help', 'inside//**', './**'];
  ambiguousPatterns.push('inside' + String.fromCharCode(92) + '..' + String.fromCharCode(92) + '**');
  for (const pattern of ambiguousPatterns) {
    assert.equal(trustedReadInput('Glob', { path: root, pattern }, root, allows), undefined, `Glob ${pattern} keeps approval`);
    assert.equal(trustedReadInput('Grep', { path: root, pattern: 'fixture', glob: pattern }, root, allows), undefined, `Grep glob ${pattern} keeps approval`);
  }
  for (const pattern of ['**/*.ts', 'src/**/*.tsx', '*.txt', 'file?.md', '.github/*.yml']) {
    assert.ok(trustedReadInput('Glob', { path: root, pattern }, root, allows), `simple ${pattern} remains eligible`);
  }

  assert.equal(trustedReadInput('Read', { file_path: outside }, root, allows), undefined);
  for (const tool of ['Bash', 'Write', 'Edit', 'NotebookEdit', 'WebFetch']) assert.equal(trustedReadInput(tool, { path: root }, root, allows), undefined);
  const link = path.join(root, 'escape');
  fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(projectTrustContains(project, trust, path.join(link, 'future.txt')), false, 'child link cannot escape');
  assert.equal(projectTrustContains(project, trust, link + path.sep + '..' + path.sep + 'file.txt'), false, 'junction plus parent traversal is never normalized into a grant');
  assert.equal(trustedReadInput('Grep', { path: root, pattern: 'inside' }, root, allows), undefined, 'recursive search with a link requires approval');
  fs.unlinkSync(link);
  fs.symlinkSync(root, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(projectTrustContains(project, trust, path.join(link, 'read.txt')), true);
  fs.unlinkSync(link);
  fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(projectTrustContains(project, trust, path.join(link, 'future.txt')), false, 'retargeting rechecked');
  fs.unlinkSync(link);
  fs.renameSync(root, root + '-old'); fs.mkdirSync(root);
  assert.equal(validProjectFolderTrust(project, trust), false, 'replacement root loses consent');
  console.log('Project trust identity, persistence and containment checks passed on ' + process.platform);
} finally { fs.rmSync(fixture, { recursive: true, force: true }); }
