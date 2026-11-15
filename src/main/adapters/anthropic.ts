// Claude API provider adapter (Anthropic Messages API, streaming).
import Anthropic from '@anthropic-ai/sdk';
import { anthropicContent } from '../attachments';
import type { BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { withRelayInstructions, type ProviderAdapter, type RunContext } from './types';
import type { ProviderConfig } from '../../shared/types';
import { MAX_TOOL_ROUNDS, withApiTools } from './api-tools';

const DEFAULT_MODEL = 'claude-opus-5-5';
// Models that accept the server-side `fallbacks: "default"` refusal routing on the Claude API.
const FALLBACK_MODELS = new Set(['claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
// Current-generation models with effort support (Opus 5.5 / Haiku 5.5 default to medium; set it explicitly).
const EFFORT_MODELS = /^claude-(fable-5|opus-5|sonnet-5|haiku-5)/;

function client(config: ProviderConfig, apiKey: string | undefined) {
  // With no stored key the SDK resolves ANTHROPIC_API_KEY or an `ant auth login` profile.
  return new Anthropic({ apiKey: apiKey || undefined, baseURL: config.baseUrl || undefined });
}

export const anthropicAdapter: ProviderAdapter = {
  relayToolLoop: true,
  async test(config, apiKey) {
    try {
      const models: string[] = [];
      for await (const m of client(config, apiKey).models.list({}, { timeout: 20000, maxRetries: 0 })) models.push(m.id);
      return { ok: true, detail: `Connected. ${models.length} models available.`, models };
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) return { ok: false, detail: 'The API key was rejected.' };
      if (e instanceof Anthropic.APIConnectionError) return { ok: false, detail: "Couldn't reach the Anthropic API." };
      return { ok: false, detail: (e as Error).message };
    }
  },

  async run(ctx: RunContext) {
    const model = ctx.bot.model || ctx.provider?.defaultModel || DEFAULT_MODEL;
    const messages: Anthropic.Beta.BetaMessageParam[] = ctx.history
      .filter(m => (m.role === 'user' || m.role === 'assistant') && (m.text.trim() || m.attachments?.length))
      .map(m => ({ role: m.role as 'user' | 'assistant', content: m.role === 'user' && m.attachments?.length ? anthropicContent(m.text, m.attachments) : m.text }));
    messages.push({ role: 'user', content: ctx.attachments?.length ? anthropicContent(ctx.prompt, ctx.attachments) : ctx.prompt });

    const useFallback = FALLBACK_MODELS.has(model);
    const params: BetaMessageStreamParams = {
      model,
      max_tokens: 64000,
      system: withRelayInstructions(ctx.bot.instructions, ctx),
      messages,
    };
    if (EFFORT_MODELS.test(model)) params.output_config = { effort: 'medium' };
    if (useFallback) { params.betas = ['server-side-fallback-2026-07-01']; params.fallbacks = 'default'; }
    const api = client(ctx.provider!, ctx.apiKey);
    await withApiTools(ctx, async tools => {
      if (tools.definitions.length) {
        params.tools = tools.definitions.map(({ name, description, inputSchema }) => ({
          name, description, input_schema: inputSchema,
        }));
      }

      for (let round = 0; ; round++) {
        ctx.signal.throwIfAborted();
        const stream = api.beta.messages.stream(params, { signal: ctx.signal });
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') ctx.emit({ type: 'text-delta', text: event.delta.text });
        }
        const final = await stream.finalMessage();
        if (final.stop_reason !== 'tool_use') {
          if (final.stop_reason === 'refusal') ctx.emit({ type: 'notice', text: 'Claude declined to answer this request.' });
          if (final.stop_reason === 'max_tokens') ctx.emit({ type: 'notice', text: 'The reply hit the output limit and was cut off.' });
          return;
        }
        if (round >= MAX_TOOL_ROUNDS) throw new Error('This turn reached the Relay tool round limit.');
        const calls = final.content.filter(block => block.type === 'tool_use');
        if (!calls.length) throw new Error('Claude requested tools without a complete tool call.');
        ctx.emit({ type: 'text-break' });
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const call of calls) {
          const result = await tools.call(call);
          results.push({ type: 'tool_result', tool_use_id: call.id, content: result.text, is_error: result.isError });
        }
        messages.push({ role: 'assistant', content: final.content }, { role: 'user', content: results });
      }
    });
  },
};
