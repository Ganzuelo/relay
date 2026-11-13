// Dev loop: Vite dev server for the renderer + bundled main process + Electron pointed at Vite.
import { spawn } from 'node:child_process';
import { createServer } from 'vite';

// RELAY_RENDERER=next serves the new renderer (src/app) instead of the old one.
const server = await createServer({ configFile: process.env.RELAY_RENDERER === 'next' ? 'vite.app.config.ts' : 'vite.config.ts' });
await server.listen();
const url = server.resolvedUrls.local[0];

await new Promise((resolve, reject) => {
  const p = spawn(process.execPath, ['scripts/build-main.mjs'], { stdio: 'inherit' });
  p.on('exit', code => (code === 0 ? resolve() : reject(new Error('main build failed'))));
});

const electronBin = (await import('electron')).default;
// Linux's chrome-sandbox is not setuid here; Chromium then aborts as if it were root.
const flags = process.platform === 'linux' ? ['--no-sandbox'] : [];
const app = spawn(electronBin, ['.', ...flags], { stdio: 'inherit', env: { ...process.env, VITE_DEV_URL: url } });
app.on('exit', async code => { await server.close(); process.exit(code ?? 0); });
