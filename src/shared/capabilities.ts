// Capability registry and routing for provider-backed generation (starting with images).
// A capability is only declared from actual evidence: a runtime protocol item, a vendor API
// documented for the provider, or a discovered connector tool. A chat model name is never
// evidence that its runtime can generate an image, so model names play no part here.
// The registry is kind-extensible (search, audio can declare routes later); only
// 'image-generation' has routes and executors in this task.

export type CapabilityKind = 'image-generation' | 'web-search' | 'audio-generation';
export type CapabilityProvider = 'openai' | 'anthropic' | 'xai' | 'muse';
export type CapabilityVia = 'native-runtime' | 'direct-integration' | 'connector';

export interface CapabilityRoute {
  /** Stable id an approved fallback call passes back, e.g. "direct:openai" or "connector:<id>:<tool>". */
  id: string;
  kind: CapabilityKind;
  via: CapabilityVia;
  /** The provider that will actually carry the request, when the route belongs to one. */
  provider?: CapabilityProvider;
  /** User-facing service name, e.g. "ChatGPT (Codex)", "OpenAI API", or a connector's name. */
  service: string;
  /** The generation model the service will use, when known before the call. */
  imageModel?: string;
  connectionId?: string;
  tool?: string;
  /** Why Relay believes this route exists (protocol type, API documentation, discovered tool). */
  evidence: string;
}

export interface CapabilityRequest {
  kind: CapabilityKind;
  /** Provider the user named ("Use ChatGPT to…"), from the tool argument or the prompt text. */
  explicitProvider?: CapabilityProvider;
  /** The provider of the agent's active runtime, preferred when the user named none. */
  preferredProvider?: CapabilityProvider;
  /** Route id the user agreed to after Relay explained the fallback. */
  approvedRouteId?: string;
}

export type CapabilityResolution =
  | { action: 'route'; route: CapabilityRoute; reason: string }
  | { action: 'ask'; reason: string; candidates: CapabilityRoute[]; explicitProvider?: CapabilityProvider }
  | { action: 'unavailable'; reason: string; explicitProvider?: CapabilityProvider };

export const PROVIDER_LABELS: Record<CapabilityProvider, string> = {
  openai: 'OpenAI / ChatGPT', anthropic: 'Claude (Anthropic)', xai: 'Grok (xAI)', muse: 'Muse',
};

const VIA_RANK: Record<CapabilityVia, number> = { 'native-runtime': 0, 'direct-integration': 1, connector: 2 };
const byPreference = (a: CapabilityRoute, b: CapabilityRoute) => VIA_RANK[a.via] - VIA_RANK[b.via];

function describe(route: CapabilityRoute) {
  return `${route.service}${route.imageModel ? ` (image model ${route.imageModel})` : ''} via ${route.via === 'native-runtime' ? 'the active runtime' : route.via === 'direct-integration' ? 'a direct API integration' : 'a connected app'}`;
}

/**
 * Provider names in a user request. Only an explicit naming counts ("Use ChatGPT to generate…",
 * "with Claude", "via Grok"); a bare mention in passing ("like ChatGPT does") is not a request,
 * so the naming must sit next to a use/with/via/through verb or lead the sentence.
 */
export function parseExplicitProvider(text: string): CapabilityProvider | undefined {
  const t = ` ${text.toLowerCase()} `;
  const named: [CapabilityProvider, RegExp][] = [
    ['openai', /(chatgpt|openai|gpt-image|dall[-\s·]?e)/],
    ['anthropic', /(claude|anthropic)/],
    ['xai', /(grok|x\.ai|xai)/],
    ['muse', /\bmuse\b/],
  ];
  for (const [provider, name] of named) {
    if (new RegExp(`\\b(use|using|with|via|through|ask)\\s+(the\\s+)?${name.source}\\b`).test(t)) return provider;
    if (new RegExp(`^\\s*${name.source}\\s*[:,]`).test(text.toLowerCase())) return provider;
  }
  return undefined;
}

const IMAGE_TOOL_NAME = /(^|[_\-. ])(generate|create|make|draw|render|paint|produce)[_\-. ]?(an?[_\-. ]?)?(image|img|picture|photo|illustration)|text[_\-. ]?to[_\-. ]?image|txt2img|t2i|image[_\-. ]?(generation|generator|gen|create|creator)|dall[-\s]?e|gpt-image|imagen|midjourney|stable[_\-. ]?diffusion|^flux[_\-.]/i;
const IMAGE_TOOL_DESC = /generat\w* (an? |the )?(image|picture|photo|illustration)|creat\w* (an? )?(image|picture|photo|illustration) (from|with)|text.to.image/i;

/** True when a discovered connector tool actually generates images (not views, edits metadata, or searches). */
export function classifyImageTool(name: string, description?: string): boolean {
  if (/(view|read|describe|analy[sz]e|search|list|get|fetch|download|upload|edit_metadata)/i.test(name) && !IMAGE_TOOL_NAME.test(name)) return false;
  return IMAGE_TOOL_NAME.test(name) || (!!description && IMAGE_TOOL_DESC.test(description));
}

/**
 * The routing policy, in order:
 * 1. An explicit provider request wins and is never silently substituted: only that provider's
 *    routes are eligible; with none configured the answer is ask/unavailable, not another provider.
 * 2. Otherwise the active runtime's native capability for the preferred provider comes first.
 * 3. Then a configured direct integration for that provider.
 * 4. Anything else (another provider, or a connector) is a fallback the user must agree to first;
 *    `approvedRouteId` records that agreement for exactly one route.
 */
export function resolveCapability(routes: CapabilityRoute[], request: CapabilityRequest): CapabilityResolution {
  const eligible = routes.filter(r => r.kind === request.kind);
  if (request.approvedRouteId) {
    const approved = eligible.find(r => r.id === request.approvedRouteId);
    if (approved) return { action: 'route', route: approved, reason: 'The user agreed to this fallback.' };
    return { action: 'unavailable', reason: 'The fallback the user agreed to is no longer available. Explain that and ask again before using any other provider.' };
  }
  if (request.explicitProvider) {
    const mine = eligible.filter(r => r.provider === request.explicitProvider).sort(byPreference);
    if (mine.length) return { action: 'route', route: mine[0], reason: `The user asked for ${PROVIDER_LABELS[request.explicitProvider]}.` };
    const label = PROVIDER_LABELS[request.explicitProvider];
    if (!eligible.length) return { action: 'unavailable', explicitProvider: request.explicitProvider, reason: `${label} image generation is not available in Relay right now, and no other image provider is configured either. Say so plainly; do not claim ${label} was used.` };
    return { action: 'ask', explicitProvider: request.explicitProvider, candidates: eligible,
      reason: `${label} image generation is not available in Relay right now (no native support, direct integration or connected app for it is configured). The available fallback is ${eligible.map(describe).join('; ')}. Explain this and ask the user before generating through another provider; never silently substitute one.` };
  }
  const preferred = eligible.filter(r => !request.preferredProvider || r.provider === request.preferredProvider || r.via === 'connector' && !r.provider);
  const native = preferred.filter(r => r.via === 'native-runtime').sort(byPreference);
  if (native.length) return { action: 'route', route: native[0], reason: 'The active runtime exposes this capability natively.' };
  const direct = preferred.filter(r => r.via === 'direct-integration' && (!request.preferredProvider || r.provider === request.preferredProvider)).sort(byPreference);
  if (direct.length) return { action: 'route', route: direct[0], reason: 'No native support, so the configured direct integration carries it.' };
  if (!eligible.length) return { action: 'unavailable', reason: 'No image generation is available: the active runtime does not expose it natively, no direct provider integration is configured, and no connected app offers it. Explain that; do not invent a capability.' };
  return { action: 'ask', candidates: eligible,
    reason: `The active runtime does not expose image generation natively and no direct integration for it is configured. Available fallback: ${eligible.map(describe).join('; ')}. Explain this and ask the user before generating through another provider.` };
}
