// The new renderer (src/app) is the default; RELAY_RENDERER=legacy loads the old one (src/renderer).
// RELAY_RENDERER=next (and any other value) means the same as unset.
export function isLegacyRenderer(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.RELAY_RENDERER === 'legacy';
}
