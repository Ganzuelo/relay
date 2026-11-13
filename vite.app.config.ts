// The new renderer (src/app). Built beside the old one in src/renderer until cutover.
// `npm run dev:next` runs it in Electron; `npx vite --config vite.app.config.ts` opens it in a browser with sample data.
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
