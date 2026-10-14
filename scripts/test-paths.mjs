// Mapped network drives (T:\ → \\server\share). Uses a real mapped drive when this machine has one and only reads from it.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const scratch = path.resolve('scratch');
fs.mkdirSync(scratch, { recursive: true });
const fixture = fs.mkdtempSync(path.join(scratch, 'paths-unit-'));
await build({ stdin: { contents: "export * from './src/main/paths'; export * from './src/main/risk'; export * from './src/main/projects';", resolveDir: process.cwd() },
  outfile: path.join(fixture, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'] });
const { comparablePath, realFolderPath, insideFolder, canonicalFolder, foldersOverlap, projectLocation, UNTRUSTED_REPOSITORY } = require(path.join(fixture, 'test.cjs'));
function require(p) { return createRequire(import.meta.url)(p); }

// Local folders behave as before.
assert.equal(realFolderPath(fixture), fs.realpathSync.native(fixture));
assert.equal(comparablePath(fixture.toUpperCase()), comparablePath(fixture.toLowerCase()));
assert.equal(insideFolder(fixture, path.join(fixture, 'a', 'b.txt')), true);
assert.equal(insideFolder(fixture, fixture + '-other'), false);

const mapped = process.platform !== 'win32' ? undefined : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(l => `${l}:\\`).find(drive => {
  try { return fs.realpathSync.native(drive).startsWith('\\\\'); } catch { return false; }
});
if (!mapped) {
  console.log('paths: local checks passed; no mapped network drive here, so the network-drive checks were skipped.');
} else {
  const share = fs.realpathSync.native(mapped);
  const folders = fs.readdirSync(mapped, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(mapped, d.name));
  const plain = folders.find(f => !fs.existsSync(path.join(f, '.git')));
  const repo = folders.find(f => fs.existsSync(path.join(f, '.git')));
  assert.ok(plain, `${mapped} needs a folder that isn't a Git repository`);
  const asShare = path.join(share, path.basename(plain));

  // Stored paths keep the drive letter, even when a path arrives in share form.
  assert.equal(realFolderPath(plain).toLowerCase(), plain.toLowerCase());
  assert.equal(canonicalFolder(plain).toLowerCase(), plain.toLowerCase());
  assert.equal(realFolderPath(asShare).toLowerCase(), plain.toLowerCase());
  assert.equal(realFolderPath(mapped).toLowerCase(), mapped.toLowerCase());

  // Either spelling is the same place.
  assert.equal(comparablePath(plain), comparablePath(asShare));
  assert.equal(insideFolder(plain, path.join(asShare, 'src', 'x.ts')), true);
  assert.equal(insideFolder(asShare, path.join(plain, 'src', 'x.ts')), true);
  assert.equal(insideFolder(plain, asShare + '-other'), false);
  assert.equal(foldersOverlap(plain, asShare), true);

  assert.equal((await projectLocation(plain)).folder.toLowerCase(), plain.toLowerCase());
  if (repo) {
    // Either Git already trusts it, or it's refused with a message the New Project dialog can offer to fix.
    try {
      const location = await projectLocation(repo);
      assert.equal(location.folder.toLowerCase(), repo.toLowerCase());
      assert.equal(location.repositoryRoot.toLowerCase(), repo.toLowerCase(), 'repository root stays on the mapped drive');
    } catch (e) { assert.equal(e.message, UNTRUSTED_REPOSITORY); }
    // Trusted through a throwaway global Git config, Git answers in share form; the project still stays on the drive.
    const home = path.join(fixture, 'home');
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, '.gitconfig'), '[safe]\n\tdirectory = *\n');
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    Object.assign(process.env, { HOME: home, USERPROFILE: home });
    try {
      const location = await projectLocation(repo);
      assert.equal(location.folder.toLowerCase(), repo.toLowerCase());
      assert.equal(location.repositoryRoot.toLowerCase(), repo.toLowerCase(), 'repository root stays on the mapped drive');
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
  console.log(`paths: local and network-drive checks passed (${mapped} → ${share}).`);
}
fs.rmSync(fixture, { recursive: true, force: true });
