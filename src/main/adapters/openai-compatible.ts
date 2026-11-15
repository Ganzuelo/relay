// OpenAI, xAI (Grok) and Muse provider adapters. All three speak OpenAI-style APIs unless Muse is set otherwise.
import OpenAI from 'openai';
import { withRelayInstructions, type ProviderAdapter, type RunContext } from './types';
import type { ProviderConfig, ProviderKind } from '../../shared/types';
import { anthropicAdapter } from './anthropic';
import { attachmentText, attachmentData } from '../attachments';
import type { Attachment } from '../../shared/types';
import { MAX_TOOL_ROUNDS, toolResultText, withApiTools, type ApiTools } from './api-tools';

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
    relayToolLoop: true,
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
      const instructions = withRelayInstructions(ctx.bot.instructions, ctx);
      const turns = ctx.history
        .filter(m => (m.role === 'user' || m.role === 'assistant') && (m.text.trim() || m.attachments?.length))
        .map(m => ({ role: m.role as 'user' | 'assistant', text: m.text, attachments: m.attachments }));
      turns.push({ role: 'user', text: ctx.prompt, attachments: ctx.attachments });

      if (protocolOf(config) === 'openai-responses') {
        const input: OpenAI.Responses.ResponseInput = turns.map(t => ({
          role: t.role, content: t.attachments?.length ? responseContent(t.text, t.attachments) : t.text,
        }));
        await withApiTools(ctx, tools => runResponses(api, { model, instructions, input, stream: true }, ctx, tools));
      } else {
        if (turns.some(t => t.attachments?.some(a => a.mime === 'application/pdf'))) throw new Error('This provider protocol does not support PDF attachments. Use a Responses or Claude provider, or attach text instead.');
        const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
          ...(instructions ? [{ role: 'system' as const, content: instructions }] : []),
          ...turns.map(t => t.role === 'assistant' ? { role: 'assistant' as const, content: t.text } : {
            role: 'user' as const, content: t.attachments?.length ? [
              { type: 'text' as const, text: attachmentText(t.text, t.attachments) || 'Please review the attached files.' },
              ...t.attachments.filter(a => a.mime.startsWith('image/')).map(a => ({ type: 'image_url' as const, image_url: { url: attachmentData(a) } })),
            ] : t.text,
          }),
        ];
        await withApiTools(ctx, tools => runChatCompletions(api, { model, messages, stream: true }, ctx, tools));
      }
    },
  };
}

export const openaiAdapter = makeAdapter('openai');
export const xaiAdapter = makeAdapter('xai');
export const museAdapter = makeAdapter('muse');

async function runResponses(api: OpenAI, params: OpenAI.Responses.ResponseCreateParamsStreaming & { input: OpenAI.Responses.ResponseInput }, ctx: RunContext, tools: ApiTools) {
  if (tools.definitions.length) {
    params.tools = tools.definitions.map(({ name, description, inputSchema }) => ({
      type: 'function', name, description, parameters: inputSchema, strict: false,
    }));
    params.store = false;
    params.include = ['reasoning.encrypted_content'];
  }

  for (let round = 0; ; round++) {
    ctx.signal.throwIfAborted();
    const stream = await api.responses.create(params, { signal: ctx.signal });
    let output: OpenAI.Responses.ResponseOutputItem[] | undefined;
    for await (const ev of stream) {
      if (ev.type === 'response.output_text.delta') ctx.emit({ type: 'text-delta', text: ev.delta });
      if (ev.type === 'response.completed') output = ev.response.output ?? [];
      if (ev.type === 'response.failed') throw new Error(ev.response.error?.message || 'The response failed.');
      if (ev.type === 'error') throw new Error(ev.message);
      if (ev.type === 'response.incomplete') {
        ctx.emit({ type: 'notice', text: 'The provider stopped before completing the reply.' });
        return;
      }
    }
    if (!output) {
      if (params.tools?.length) throw new Error('The provider stream ended before completing the response.');
      return;
    }
    const calls = output.filter(item => item.type === 'function_call');
    if (!calls.length) return;
    if (round >= MAX_TOOL_ROUNDS) throw new Error('This turn reached the Relay tool round limit.');
    ctx.emit({ type: 'text-break' });
    // Replay the completed output (including reasoning items) with its matching function results.
    params.input.push(...output.filter(item => item.type === 'message' || item.type === 'reasoning' || item.type === 'function_call'));
    for (const call of calls) {
      const result = await tools.call({ id: call.call_id, name: call.name, input: call.arguments });
      params.input.push({ type: 'function_call_output', call_id: call.call_id, output: toolResultText(result) });
    }
  }
}

async function runChatCompletions(api: OpenAI, params: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming, ctx: RunContext, tools: ApiTools) {
  if (tools.definitions.length) {
    params.tools = tools.definitions.map(({ name, description, inputSchema }) => ({
      type: 'function', function: { name, description, parameters: inputSchema },
    }));
  }

  for (let round = 0; ; round++) {
    ctx.signal.throwIfAborted();
    const stream = await api.chat.completions.create(params, { signal: ctx.signal });
    const calls = new Map<number, { type: 'function'; id: string; function: { name: string; arguments: string } }>();
    let content = '';
    let finishReason: string | undefined;
    for await (const chunk of stream) {
      const choice = chunk.choices[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      if (choice.delta.content) {
        content += choice.delta.content;
        ctx.emit({ type: 'text-delta', text: choice.delta.content });
      }
      for (const part of choice.delta.tool_calls ?? []) {
        const call = calls.get(part.index) ?? { type: 'function', id: '', function: { name: '', arguments: '' } };
        call.id += part.id ?? '';
        call.function.name += part.function?.name ?? '';
        call.function.arguments += part.function?.arguments ?? '';
        calls.set(part.index, call);
      }
    }
    if (finishReason === 'length') ctx.emit({ type: 'notice', text: 'The reply hit the output limit and was cut off.' });
    if (!finishReason && calls.size) throw new Error('The provider stream ended before completing its tool calls.');
    if (finishReason !== 'tool_calls') return;
    if (!calls.size) throw new Error('The provider requested tools without a complete tool call.');
    if (round >= MAX_TOOL_ROUNDS) throw new Error('This turn reached the Relay tool round limit.');
    ctx.emit({ type: 'text-break' });
    const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
    params.messages.push({ role: 'assistant', content: content || null, tool_calls: toolCalls });
    for (const call of toolCalls) {
      const result = await tools.call({ id: call.id, name: call.function.name, input: call.function.arguments });
      params.messages.push({ role: 'tool', tool_call_id: call.id, content: toolResultText(result) });
    }
  }
}

function responseContent(text: string, attachments: Attachment[]): OpenAI.Responses.ResponseInputContent[] {
  return [
    { type: 'input_text', text: attachmentText(text, attachments) || 'Please review the attached files.' },
    ...attachments.filter(a => a.mime !== 'text/plain').map(a => a.mime === 'application/pdf'
      ? { type: 'input_file' as const, filename: a.name, file_data: attachmentData(a) }
      : { type: 'input_image' as const, image_url: attachmentData(a), detail: 'auto' as const }),
  ];
}
