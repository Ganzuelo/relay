// Claude Code runtime adapter: the Claude Agent SDK runs the Claude Code harness locally with the user's sign-in.
import { spawn } from 'node:child_process';
import { RELAY_TOOLS, withRelayInstructions, type Adapter, type RunContext } from './types';
import type { AccountStatus, RuntimeAvailability } from '../../shared/types';
import { autoApprovalReason, instructionEditDecision, instructionWriteTarget, OUTSIDE_FOLDER, suggestedFolder, writeTarget } from '../risk';
import { SETUP_TOOL_NAMES } from '../setup';
import { trustedReadInput } from '../projectTrust';
import { anthropicContent } from '../attachments';
import { uiDraft } from '../intelligentUi';

const RENDER_UI = 'mcp__relay__render_ui';
/** How often a streaming view is re-parsed and redrawn. */
const UI_DRAFT_MS = 120;
/** Chat agents can look things up (forecasts, hours, prices), like ChatGPT-account agents with Codex web search. */
// No native image capability is declared for Claude Code: the Anthropic Messages API accepts image input but has no image-generation endpoint, so Relay never routes images natively here.
const CHAT_TOOLS = ['WebSearch', 'WebFetch'];

// The SDK is ESM-only; load it lazily from the CommonJS main bundle.
const loadSdk = () => import('@anthropic-ai/claude-agent-sdk');

export async function detectClaudeCode(): Promise<RuntimeAvailability> {
  return new Promise(resolve => {
    const p = spawn('claude', ['--version'], { shell: process.platform === 'win32', windowsHide: true });
    let out = '';
    p.stdout.on('data', d => (out += d));
    p.on('error', () => resolve({ available: false, detail: 'claude CLI not found on PATH' }));
    p.on('exit', code => resolve(code === 0 ? { available: true, version: out.trim() } : { available: false, detail: `claude --version exited ${code}` }));
  });
}

function summarizeToolInput(name: string, input: Record<string, unknown>): string {
  const pick = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? input.description;
  return typeof pick === 'string' ? pick : JSON.stringify(input).slice(0, 300);
}

/** Reads the Claude subscription sign-in that Claude Code uses, without sending a message. */
export async function readClaudeAccount(): Promise<AccountStatus> {
  try {
    const { query } = await loadSdk();
    // A prompt stream that never yields: the session starts (so account info is available) but no turn runs.
    let release!: () => void;
    const idle = new Promise<void>(r => (release = r));
    const q = query({ prompt: (async function* () { await idle; })(), options: { tools: [], settingSources: [] } });
    try {
      const info = await Promise.race([q.accountInfo(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timed out')), 20000))]);
      if (info.apiProvider && info.apiProvider !== 'firstParty') return { signedIn: true, detail: `Claude Code uses ${info.apiProvider}` };
      if (info.email || info.subscriptionType) return { signedIn: true, email: info.email, plan: info.subscriptionType };
      if (info.apiKeySource && info.apiKeySource !== 'none') return { signedIn: false, detail: 'Claude Code is using an API key, not a Claude account' };
      return { signedIn: false, detail: 'Not signed in. Run `claude` in a terminal and sign in.' };
    } finally {
      release();
      q.close();
    }
  } catch (e) {
    return { signedIn: false, detail: `Claude Code unavailable: ${(e as Error).message}` };
  }
}

/**
 * 'agent' is the Claude Code runtime (full tools, approvals). 'chat' backs the Claude provider when signed in
 * with a Claude account: web search and fetch only (no files or commands), no project settings, plain
 * conversational system prompt.
 */
function makeClaudeAdapter(mode: 'agent' | 'chat'): Adapter {
  return { run: ctx => runClaude(ctx, mode), listModels: listClaudeModels };
}

async function listClaudeModels(): Promise<import('../../shared/types').RuntimeModel[]> {
  const { query } = await loadSdk();
  let release!: () => void;
  const idle = new Promise<void>(resolve => { release = resolve; });
  const q = query({ prompt: (async function* () { await idle; })(), options: { tools: [], settingSources: [], persistSession: false } });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const models = await Promise.race([q.supportedModels(), new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Claude model discovery timed out. Try again.')), 20000);
    })]);
    return models.map(m => ({ value: m.value, label: m.displayName || m.value, description: m.description,
      aliases: m.resolvedModel ? [m.resolvedModel] : undefined }));
  } finally {
    clearTimeout(timeout);
    release();
    q.close();
  }
}

async function runClaude(ctx: RunContext, mode: 'agent' | 'chat') {
  const { query } = await loadSdk();
  const { bot } = ctx;
  const abortController = new AbortController();
  ctx.signal.addEventListener('abort', () => abortController.abort(), { once: true });

  const instructions = withRelayInstructions(bot.instructions, ctx);
  // Relay's tools: reading skills is harmless, and proposals become drafts the user reviews, so none need a prompt.
  const relayTools = ctx.relay ? [...RELAY_TOOLS, ...SETUP_TOOL_NAMES].map(t => `mcp__relay__${t}`) : [];
  const allowedTools = [...relayTools, ...(mode === 'chat' ? CHAT_TOOLS : [])];
  const prompt = !bot.sessionRef && ctx.recoveryContext ? `${ctx.recoveryContext}\n\nCurrent user request:\n${ctx.prompt}` : ctx.prompt;
  const q = query({
    prompt: ctx.attachments?.length ? (async function* () {
      yield { type: 'user' as const, session_id: bot.sessionRef ?? '', parent_tool_use_id: null, message: { role: 'user' as const, content: anthropicContent(prompt, ctx.attachments) } };
    })() : prompt,
    options: {
      abortController,
      cwd: bot.cwd || undefined,
      model: bot.model || ctx.provider?.defaultModel || undefined,
      resume: ctx.ephemeral ? undefined : bot.sessionRef || undefined,
      persistSession: !ctx.ephemeral,
      includePartialMessages: true,
      // Relay tools can wait on the user's approval (send_message, handoff_task); match Codex's one-hour tool timeout.
      ...(ctx.relay ? { mcpServers: { relay: { type: 'http' as const, url: ctx.relay.mcpUrl } }, env: { ...process.env, MCP_TOOL_TIMEOUT: '3600000' } } : {}),
      ...(allowedTools.length ? { allowedTools } : {}),
      ...(mode === 'chat'
        ? { tools: CHAT_TOOLS, settingSources: [], systemPrompt: instructions || 'You are a helpful assistant in a chat app.' }
        : { systemPrompt: instructions
            ? { type: 'preset' as const, preset: 'claude_code' as const, append: instructions }
            : { type: 'preset' as const, preset: 'claude_code' as const } }),
      permissionMode: 'default',
      // Claude Code's own notifier targets its terminal and silently skips inside Relay; agents use Relay's notify_user.
      disallowedTools: ['PushNotification'],
      ...(mode === 'agent' && bot.permissions === 'read-only' ? { tools: ['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch'], settingSources: [] } : {}),
      canUseTool: async (toolName, input) => {
        // Memory writes use Relay's active-run limits and undo cards, rather
        // than workspace permissions. Keep them usable in read-only chats.
        if (ctx.relay && ['remember', 'recall', 'update_memory', 'forget_memory', 'rate_memory'].some(t => toolName === `mcp__relay__${t}`)) {
          return { behavior: 'allow', updatedInput: input };
        }
        if (bot.permissions === 'read-only' && !['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', ...relayTools].includes(toolName)) {
          return { behavior: 'deny', message: 'This agent has read-only permissions.' };
        }
        // Keep this in canUseTool instead of additionalDirectories: consent is checked
        // live, so revocation cannot leave an SDK-wide directory grant behind.
        const trusted = mode === 'agent' && ctx.projectReadAllowed
          ? trustedReadInput(toolName, input, bot.cwd || process.cwd(), ctx.projectReadAllowed)
          : undefined;
        if (trusted && !ctx.signal.aborted) return { behavior: 'allow', updatedInput: trusted };
        // Project instruction-file policy: "never" refuses the edit outright; "ask" prompts even in Auto.
        const editTarget = instructionWriteTarget(toolName, input);
        const policyDecision = editTarget ? instructionEditDecision(ctx.instructionEditPolicy?.(editTarget), toolName, input) : undefined;
        if (policyDecision === 'deny') {
          return { behavior: 'deny', message: `${editTarget} is an instruction file, and this project's settings say agents may never edit AGENTS.md or CLAUDE.md there. Ask the user to change the file or the project setting.` };
        }
        // Auto: everything runs except risky commands and writes outside the working folder.
        const risk = policyDecision === 'ask'
          ? `edits an instruction file (${editTarget}), and this project asks before AGENTS.md or CLAUDE.md changes`
          : bot.permissions === 'auto' ? autoApprovalReason(toolName, input, ctx.writableFolders?.() ?? [bot.cwd]) : undefined;
        if (bot.permissions === 'auto' && !risk) return { behavior: 'allow', updatedInput: input };
        const target = risk === OUTSIDE_FOLDER ? writeTarget(toolName, input) : undefined;
        const ok = await ctx.requestApproval({
          title: `${bot.name} wants to use ${toolName}`,
          detail: summarizeToolInput(toolName, input) + (risk ? `\n\nAsking because this ${risk}.` : ''),
          folder: target && suggestedFolder(target),
        }).catch(() => false);
        return ok ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'The user declined this action.' };
      },
    },
  });

  const toolNames = new Map<string, { name: string; detail: string }>();
  let streamedText = false;
  // render_ui calls being written, by content block index: the input JSON so far, re-parsed at most every UI_DRAFT_MS.
  const views = new Map<number, { id: string; json: string; shownAt: number }>();
  const showView = (v: { id: string; json: string; shownAt: number }) => { v.shownAt = Date.now(); ctx.emit({ type: 'ui-draft', id: v.id, draft: uiDraft(v.json) }); };
  for await (const msg of q) {
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'compact_boundary') ctx.emit({ type: 'context', compacted: true, inputTokens: msg.compact_metadata.post_tokens });
        if (msg.subtype === 'init' && !ctx.ephemeral) ctx.emit({ type: 'session', ref: msg.session_id });
        break;
      case 'stream_event': {
        const ev = msg.event;
        if (msg.parent_tool_use_id) break; // subagent output stays inside its tool card
        if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') { ctx.emit({ type: 'text-delta', text: ev.delta.text }); streamedText = true; }
        if (ev.type === 'content_block_start' && ev.content_block.type === 'tool_use' && ev.content_block.name === RENDER_UI) views.set(ev.index, { id: ev.content_block.id, json: '', shownAt: 0 });
        const view = 'index' in ev ? views.get(ev.index) : undefined;
        if (view && ev.type === 'content_block_delta' && ev.delta.type === 'input_json_delta') {
          view.json += ev.delta.partial_json;
          if (Date.now() - view.shownAt >= UI_DRAFT_MS) showView(view);
        }
        if (view && ev.type === 'content_block_stop') { showView(view); views.delete(ev.index); }
        break;
      }
      case 'assistant': {
        if (msg.parent_tool_use_id) break;
        for (const block of msg.message.content) {
          if (block.type === 'text' && !streamedText) ctx.emit({ type: 'text-delta', text: block.text });
          if (block.type === 'tool_use') {
            const detail = summarizeToolInput(block.name, block.input as Record<string, unknown>);
            toolNames.set(block.id, { name: block.name, detail });
            ctx.emit({ type: 'text-break' });
            ctx.emit({ type: 'tool', id: block.id, name: block.name, detail, status: 'running' });
          }
        }
        streamedText = false;
        break;
      }
      case 'user': {
        const content = msg.message.content;
        if (!Array.isArray(content)) break;
        for (const block of content) {
          if (block.type !== 'tool_result') continue;
          const t = toolNames.get(block.tool_use_id);
          if (!t) continue;
          const out = typeof block.content === 'string' ? block.content
            : Array.isArray(block.content) ? block.content.map(c => (c.type === 'text' ? c.text : '')).join('\n') : '';
          ctx.emit({ type: 'tool', id: block.tool_use_id, ...t, status: block.is_error ? 'error' : 'done', output: out.slice(0, 4000) });
        }
        break;
      }
      case 'result':
        if (msg.subtype !== 'success') throw new Error(`Claude Code stopped: ${msg.subtype.replace(/_/g, ' ')}`);
        break;
    }
  }
}

export const claudeCodeAdapter = makeClaudeAdapter('agent');
export const claudeChatAdapter = makeClaudeAdapter('chat');
