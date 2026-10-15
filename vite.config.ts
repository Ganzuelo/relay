import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react()],
  server: { port: 5199, strictPort: true, host: '127.0.0.1' },
  // Electron loads the bundle from disk, so Vite's 500 kB web-download warning is too low; this still flags real bloat.
  build: { outDir: '../../dist/renderer', emptyOutDir: true, chunkSizeWarningLimit: 800 },
});
