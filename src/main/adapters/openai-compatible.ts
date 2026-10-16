// OpenAI, xAI (Grok) and Muse provider adapters. All three speak OpenAI-style APIs unless Muse is set otherwise.
import OpenAI from 'openai';
import type { ProviderAdapter, RunContext } from './types';
import type { ProviderConfig, ProviderKind } from '../../shared/types';
import { anthropicAdapter } from './anthropic';
import { attachmentText, attachmentData } from '../attachments';
import type { Attachment } from '../../shared/types';

const DEFAULT_BASE: Partial<Record<ProviderKind, string>> = { xai: 'https://api.x.ai/v1' };

function client(config: ProviderConfig, apiKey: string | undefined) {
  const baseURL = config.baseUrl || DEFAULT_BASE[config.kind];
  if (config.kind === 'muse' && !baseURL) throw new Error('Set the Muse base URL in Models first.');
  if (!apiKey) throw new Error('Add an API key in Models first.');
  return new OpenAI({ apiKey, baseURL });
}

function protocolOf(config: ProviderConfig) {
  if (config.kind === 'muse') return config.protocol ?? 'openai-chat';
  return 'openai-responses';
}

function makeAdapter(kind: ProviderKind): ProviderAdapter {
  return {
    async test(config, apiKey) {
      if (kind === 'muse' && config.protocol === 'anthropic') return anthropicAdapter.test(config, apiKey);
      try {
        const models: string[] = [];
        for await (const m of client(config, apiKey).models.list({ timeout: 20000, maxRetries: 0 })) models.push(m.id);
        return { ok: true, detail: `Connected. ${models.length} models available.`, models: models.sort() };
      } catch (e) {
        if (e instanceof OpenAI.AuthenticationError) return { ok: false, detail: 'The API key was rejected.' };
        if (e instanceof OpenAI.APIConnectionError) return { ok: false, detail: "Couldn't reach the API at that address." };
        return { ok: false, detail: (e as Error).message };
      }
    },

    async run(ctx: RunContext) {
      const config = ctx.provider!;
      if (kind === 'muse' && config.protocol === 'anthropic') return anthropicAdapter.run(ctx);
      const model = ctx.bot.model || config.defaultModel;
      if (!model) throw new Error('Choose a model for this provider in Models, or set one on the agent.');
      const api = client(config, ctx.apiKey);
      const turns = ctx.history
        .filter(m => (m.role === 'user' || m.role === 'assistant') && (m.text.trim() || m.attachments?.length))
        .map(m => ({ role: m.role as 'user' | 'assistant', text: m.text, attachments: m.attachments }));
      turns.push({ role: 'user', text: ctx.prompt, attachments: ctx.attachments });

      if (protocolOf(config) === 'openai-responses') {
        const input = turns.map(t => ({ role: t.role, content: t.attachments?.length ? responseContent(t.text, t.attachments) : t.text }));
        const stream = await api.responses.create({ model, instructions: ctx.bot.instructions || undefined, input, stream: true }, { signal: ctx.signal });
        for await (const ev of stream) {
          if (ev.type === 'response.output_text.delta') ctx.emit({ type: 'text-delta', text: ev.delta });
          if (ev.type === 'response.failed') throw new Error(ev.response.error?.message || 'The response failed.');
        }
      } else {
        if (turns.some(t => t.attachments?.some(a => a.mime === 'application/pdf'))) throw new Error('This provider protocol does not support PDF attachments. Use a Responses or Claude provider, or attach text instead.');
        const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
          ...(ctx.bot.instructions ? [{ role: 'system' as const, content: ctx.bot.instructions }] : []),
          ...turns.map(t => t.role === 'assistant' ? { role: 'assistant' as const, content: t.text } : {
            role: 'user' as const, content: t.attachments?.length ? [
              { type: 'text' as const, text: attachmentText(t.text, t.attachments) || 'Please review the attached files.' },
              ...t.attachments.filter(a => a.mime.startsWith('image/')).map(a => ({ type: 'image_url' as const, image_url: { url: attachmentData(a) } })),
            ] : t.text,
          }),
        ];
        const stream = await api.chat.completions.create({ model, messages, stream: true }, { signal: ctx.signal });
        for await (const chunk of stream) {
          const delta = chunk.choices[0]?.delta?.content;
          if (delta) ctx.emit({ type: 'text-delta', text: delta });
        }
      }
    },
  };
}

export const openaiAdapter = makeAdapter('openai');
export const xaiAdapter = makeAdapter('xai');
export const museAdapter = makeAdapter('muse');

function responseContent(text: string, attachments: Attachment[]): OpenAI.Responses.ResponseInputContent[] {
  return [
    { type: 'input_text', text: attachmentText(text, attachments) || 'Please review the attached files.' },
    ...attachments.filter(a => a.mime !== 'text/plain').map(a => a.mime === 'application/pdf'
      ? { type: 'input_file' as const, filename: a.name, file_data: attachmentData(a) }
      : { type: 'input_image' as const, image_url: attachmentData(a), detail: 'auto' as const }),
  ];
}
