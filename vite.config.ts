import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

/** Inline the theme script so it runs during parse, before the module bundle. CSP allows it by hash. */
function launchSplash(): Plugin {
  let source: Promise<string> | undefined;
  const script = () => {
    source ??= build({
      entryPoints: [path.join(projectRoot, 'src/renderer/launch.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: 'es2023',
      legalComments: 'none',
    }).then(result => result.outputFiles[0].text.trim());
    return source;
  };
  return {
    name: 'relay-launch-splash',
    enforce: 'post',
    async transformIndexHtml(html) {
      if (!html.includes('id="splash"')) return html;
      const js = await script();
      const hash = createHash('sha256').update(js).digest('base64');
      const withCsp = html.replace("script-src 'self'", `script-src 'self' 'sha256-${hash}'`);
      const meta = withCsp.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/);
      if (!meta || meta.index === undefined) return withCsp;
      const at = meta.index + meta[0].length;
      // After the policy, still in the head, so it blocks parsing and runs before the first paint.
      return withCsp.slice(0, at) + `<script>${js}</script>` + withCsp.slice(at);
    },
  };
}

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [launchSplash(), react()],
  server: { port: 5199, strictPort: true, host: '127.0.0.1' },
  // Electron loads the bundle from disk, so Vite's 500 kB web-download warning is too low; this still flags real bloat.
  build: { outDir: '../../dist/renderer', emptyOutDir: true, chunkSizeWarningLimit: 800 },
});
