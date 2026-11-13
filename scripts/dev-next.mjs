// `npm run dev:next`: the usual dev loop with the new renderer (src/app). Works the same in every shell.
process.env.RELAY_RENDERER = 'next';
await import('./dev.mjs');
