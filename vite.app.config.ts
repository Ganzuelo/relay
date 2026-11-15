// The new renderer (src/app), now the default. The old one in src/renderer stays available via RELAY_RENDERER=legacy.
// `npm run dev` runs it in Electron; `npx vite --config vite.app.config.ts` opens it in a browser with sample data.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(projectRoot, 'src/app'),
  base: './',
  plugins: [react(), tailwindcss()],
  server: { port: 5198, strictPort: true, host: '127.0.0.1' },
  build: { outDir: path.join(projectRoot, 'dist/app'), emptyOutDir: true, chunkSizeWarningLimit: 800 },
});
