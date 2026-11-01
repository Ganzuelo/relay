// Builds the capability registry from Relay's actual state and executes the direct
// OpenAI image integration. Declarations are evidence-based only:
// - Codex (ChatGPT account) runtimes: the app-server protocol carries a first-class
//   `imageGeneration` ThreadItem (verified against `codex app-server generate-ts`,
//   codex-cli 0.166) and `modelProvider/capabilities/read` reports imageGeneration.
// - Claude / Anthropic: the Messages API accepts image input but has no image
//   generation endpoint, so no route is ever declared for Anthropic.
// - OpenAI direct: the Images API (`images.generate`) with a configured API key.
//   A ChatGPT subscription is not an API key, so account mode alone declares nothing.
// - Connectors: tools Relay actually discovered, classified as image generation.
// No route is inferred from a chat model name.
import OpenAI from 'openai';
import { classifyImageTool, type CapabilityRoute } from '../shared/capabilities';
import type { ProviderKind, RuntimeKind } from '../shared/types';

export const DEFAULT_IMAGE_MODEL = 'gpt-image-1';

export interface CapabilityFacts {
  runtime: RuntimeKind;
  /** The local Codex runtime is installed (its app-server speaks the imageGeneration protocol). */
  codexAvailable: boolean;
  providers: Record<ProviderKind, { authMode?: string; hasKey: boolean; defaultModel?: string; baseUrl?: string }>;
  connections: { id: string; name: string; enabled: boolean; tools: { name: string; description?: string }[] }[];
  /** Connection ids this agent may use. */
  agentConnectionIds: string[];
}

/** The provider that carries the active runtime, for the no-explicit-request preference. */
export function runtimeProvider(runtime: RuntimeKind): 'openai' | 'anthropic' | 'xai' | 'muse' {
  if (runtime === 'codex' || runtime === 'openai') return 'openai';
  if (runtime === 'claude-code' || runtime === 'anthropic') return 'anthropic';
  return runtime;
}

export function buildImageRoutes(facts: CapabilityFacts): CapabilityRoute[] {
  const routes: CapabilityRoute[] = [];
  if ((facts.runtime === 'codex' || (facts.runtime === 'openai' && (facts.providers.openai.authMode ?? 'account') === 'account')) && facts.codexAvailable) {
    routes.push({ id: 'native:codex', kind: 'image-generation', via: 'native-runtime', provider: 'openai', service: 'ChatGPT (Codex)',
      evidence: 'Codex app-server imageGeneration ThreadItem (generate-ts, codex-cli 0.166); items are surfaced as Relay image cards.' });
  }
  const openai = facts.providers.openai;
  if (openai.hasKey) {
    const configured = openai.defaultModel && /^(gpt-image|dall)/i.test(openai.defaultModel) ? openai.defaultModel : DEFAULT_IMAGE_MODEL;
    routes.push({ id: 'direct:openai', kind: 'image-generation', via: 'direct-integration', provider: 'openai', service: 'OpenAI API', imageModel: configured,
      evidence: 'OpenAI Images API (images.generate) with the API key configured in Models.' });
  }
  for (const c of facts.connections) {
    if (!c.enabled || !facts.agentConnectionIds.includes(c.id)) continue;
    for (const tool of c.tools) {
      if (!classifyImageTool(tool.name, tool.description)) continue;
      routes.push({ id: `connector:${c.id}:${tool.name}`, kind: 'image-generation', via: 'connector', service: c.name, connectionId: c.id, tool: tool.name,
        evidence: `Discovered connector tool ${tool.name} on ${c.name}, classified as image generation.` });
    }
  }
  return routes;
}

export interface DirectImageClient { images: { generate(params: Record<string, unknown>): Promise<unknown> } }
export type DirectImageClientFactory = (apiKey: string, baseUrl?: string) => DirectImageClient;

/** Test seam mirroring the coordinator's other global fixtures; production uses the OpenAI SDK. */
export function directImageClientFactory(): DirectImageClientFactory {
  const override = (globalThis as { __relayImageClientFactory?: DirectImageClientFactory }).__relayImageClientFactory;
  if (override) return override;
  return (apiKey, baseUrl) => new OpenAI({ apiKey, baseURL: baseUrl, maxRetries: 0 }) as unknown as DirectImageClient;
}

/**
 * One direct Images API call. Exactly one attempt: Relay never silently retries a paid
 * generation. Returns an OpenAI-style payload the image service already understands.
 */
export async function generateDirectOpenAI(factory: DirectImageClientFactory, apiKey: string, baseUrl: string | undefined,
  model: string, prompt: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const client = factory(apiKey, baseUrl);
  const result = await client.images.generate({ model, prompt, n: 1, ...(signal ? { signal } : {}) } as Record<string, unknown>);
  return result as Record<string, unknown>;
}
