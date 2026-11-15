// Renderer choice: the new renderer is the default, RELAY_RENDERER=legacy selects the old one. No Electron.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const dir = fs.mkdtempSync(path.resolve('scratch/renderer-choice-'));
try {
  const outfile = path.join(dir, 'renderer.cjs');
  await build({ entryPoints: ['src/main/renderer.ts'], outfile, bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' });
  const { isLegacyRenderer } = createRequire(import.meta.url)(outfile);
  assert.equal(isLegacyRenderer({}), false, 'unset loads the new renderer');
  assert.equal(isLegacyRenderer({ RELAY_RENDERER: 'next' }), false, 'next loads the new renderer');
  assert.equal(isLegacyRenderer({ RELAY_RENDERER: 'legacy' }), true, 'legacy loads the old renderer');
  assert.equal(isLegacyRenderer({ RELAY_RENDERER: 'other' }), false, 'unknown values load the new renderer');
  console.log('PASS: unset/next load the new renderer, legacy loads the old renderer');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
