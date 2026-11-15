// `npm run dev:legacy`: the usual dev loop with the old renderer (src/renderer). Works the same in every shell.
process.env.RELAY_RENDERER = 'legacy';
await import('./dev.mjs');
