// Bundles the Electron main and preload processes to CommonJS with esbuild.
import { build } from 'esbuild';

const shared = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: true,
  logLevel: 'info',
  // SDKs ship their own native/CLI payloads; load them from node_modules at runtime.
  external: ['electron', '@anthropic-ai/claude-agent-sdk', '@anthropic-ai/sdk', 'openai', '@modelcontextprotocol/sdk', 'zod'],
};

await Promise.all([
  build({ ...shared, entryPoints: ['src/main/main.ts'], outfile: 'dist/main/main.cjs' }),
  build({ ...shared, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/main/preload.cjs' }),
]);
