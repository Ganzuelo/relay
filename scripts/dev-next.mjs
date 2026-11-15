// `npm run dev:next`: alias of the default dev loop, which now serves the new renderer (src/app). Works the same in every shell.
process.env.RELAY_RENDERER = 'next';
await import('./dev.mjs');
