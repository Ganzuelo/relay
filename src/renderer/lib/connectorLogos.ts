// Brand logos for the suggested connectors (MCP_PRESETS), bundled with the app; see assets/connectors/SOURCES.md.
// Drawn through <img>, so the SVGs can't run script or load anything, and their internal ids can't clash.
const urls = import.meta.glob('../assets/connectors/*.{svg,png}', { query: '?url', import: 'default', eager: true }) as Record<string, string>;

/** Logos that are already their own rounded-square tile fill the mark; the rest (including Canva's circle) sit inset on a light tile. */
const FULL_BLEED = new Set(['context7', 'intercom', 'stripe', 'zapier']);

export function connectorLogo(presetId: string): { url: string; fullBleed: boolean } | undefined {
  const url = urls[`../assets/connectors/${presetId}.svg`] ?? urls[`../assets/connectors/${presetId}.png`];
  return url ? { url, fullBleed: FULL_BLEED.has(presetId) } : undefined;
}
