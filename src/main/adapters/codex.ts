// Codex runtime adapter: drives a local `codex app-server` over stdio JSON-RPC (newline-delimited).
// Protocol shapes follow `codex app-server generate-ts` for codex-cli 0.162.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import { withRelayInstructions, type Adapter, type RunContext } from './types';
import type { AccountStatus, RuntimeAvailability } from '../../shared/types';
import { insideFolder, OUTSIDE_FOLDER, riskyCommand, suggestedFolder } from '../risk';

type Json = Record<string, any>;
type Listener = (method: string, params: Json, id?: number | string) => void;

class AppServer {
  private proc?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Set<Listener>();
  private ready?: Promise<void>;
  stderrTail = '';

  start(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const proc = spawn('codex', ['app-server'], { stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32', windowsHide: true });
      this.proc = proc;
      proc.on('error', err => {
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
        this.ready = undefined;
        this.proc = undefined;
      });
      proc.stderr.on('data', d => { this.stderrTail = (this.stderrTail + d.toString()).slice(-4000); });
      proc.on('exit', code => {
        const err = new Error(`codex app-server exited (${code}). ${this.stderrTail.trim().split('\n').slice(-3).join(' ')}`);
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
        this.ready = undefined;
        this.proc = undefined;
        for (const l of this.listeners) l('process/exited', { message: err.message });
      });
      readline.createInterface({ input: proc.stdout }).on('line', line => this.onLine(line));
      await this.request('initialize', { clientInfo: { name: 'relay', title: 'Relay', version: '0.1.0' }, capabilities: { experimentalApi: false } }, 20000);
      this.notify('initialized');
    })();
    this.ready.catch(() => { this.ready = undefined; });
    return this.ready;
  }

  private onLine(line: string) {
    let msg: Json;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined) && !msg.method) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error))); else p.resolve(msg.result);
    } else if (msg.method) {
      for (const l of this.listeners) l(msg.method, msg.params ?? {}, msg.id);
    }
  }

  private write(obj: Json) { this.proc?.stdin.write(JSON.stringify(obj) + '\n'); }

  request<T = any>(method: string, params: Json, timeoutMs?: number): Promise<T> {
    const id = this.nextId++;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      if (timeoutMs) timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex ${method} timed out. Try again.`));
      }, timeoutMs);
      this.write({ id, method, params });
    }).finally(() => clearTimeout(timeout));
  }

  notify(method: string, params?: Json) { this.write(params ? { method, params } : { method }); }
  respond(id: number | string, result: Json) { this.write({ id, result }); }
  respondError(id: number | string, code: number, message: string) { this.write({ id, error: { code, message } }); }
  on(l: Listener) { this.listeners.add(l); return () => this.listeners.delete(l); }
}

const server = new AppServer();

async function listCodexModels(): Promise<import('../../shared/types').RuntimeModel[]> {
  await server.start();
  const models: import('../../shared/types').RuntimeModel[] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const page: { data: { model: string; displayName: string; description?: string; hidden?: boolean }[]; nextCursor: string | null } =
      await server.request('model/list', { cursor, limit: 100, includeHidden: false }, 20000);
    models.push(...page.data.filter(m => !m.hidden).map(m => ({ value: m.model, label: m.displayName || m.model, description: m.description })));
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('Codex returned a repeated model-list cursor.');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return models;
}

export async function detectCodex(): Promise<RuntimeAvailability> {
  return new Promise(resolve => {
    const p = spawn('codex', ['--version'], { shell: process.platform === 'win32', windowsHide: true });
    let out = '';
    p.stdout.on('data', d => (out += d));
    p.on('error', () => resolve({ available: false, detail: 'codex CLI not found on PATH' }));
    p.on('exit', code => resolve(code === 0 ? { available: true, version: out.trim() } : { available: false, detail: `codex --version exited ${code}` }));
  });
}

function describeItem(item: Json): { name: string; detail: string } | null {
  switch (item.type) {
    case 'commandExecution': return { name: 'Ran command', detail: item.command };
    case 'fileChange': return { name: 'Edited files', detail: (item.changes ?? []).map((c: Json) => c.path).join(', ') };
    case 'mcpToolCall': return { name: `${item.server} · ${item.tool}`, detail: JSON.stringify(item.arguments ?? {}).slice(0, 300) };
    case 'webSearch': return { name: 'Searched the web', detail: item.query ?? '' };
    default: return null;
  }
}

// ---- ChatGPT account (shared with the Codex CLI's own sign-in) ----

function toStatus(res: Json): AccountStatus {
  const a = res.account;
  if (!a) return { signedIn: false, detail: 'Not signed in' };
  if (a.type === 'chatgpt') return { signedIn: true, email: a.email ?? undefined, plan: a.planType && a.planType !== 'unknown' ? a.planType : undefined };
  // Codex itself is signed in with an API key rather than a ChatGPT plan.
  return { signedIn: false, detail: a.type === 'apiKey' ? 'Codex is signed in with an API key, not a ChatGPT account' : `Codex uses ${a.type}` };
}

export async function readOpenAIAccount(): Promise<AccountStatus> {
  try {
    await server.start();
    return toStatus(await server.request('account/read', {}));
  } catch (e) {
    return { signedIn: false, detail: `Codex unavailable: ${(e as Error).message}` };
  }
}

/** Starts the ChatGPT browser sign-in. `openUrl` shows the page; resolves once Codex reports completion. */
export async function signInOpenAI(openUrl: (url: string) => void): Promise<AccountStatus> {
  await server.start();
  const res = await server.request('account/login/start', { type: 'chatgpt' });
  if (res.type !== 'chatgpt') return readOpenAIAccount();
  const done = new Promise<Json>((resolve, reject) => {
    const timer = setTimeout(() => { off(); server.request('account/login/cancel', { loginId: res.loginId }).catch(() => {}); reject(new Error('Sign-in timed out. Try again.')); }, 10 * 60 * 1000);
    const off = server.on((method, params) => {
      if (method === 'account/login/completed' && (params.loginId === res.loginId || params.loginId == null)) { clearTimeout(timer); off(); resolve(params); }
    });
  });
  openUrl(res.authUrl);
  const result = await done;
  if (!result.success) throw new Error(result.error || 'Sign-in did not complete.');
  return readOpenAIAccount();
}

export async function signOutOpenAI(): Promise<AccountStatus> {
  await server.start();
  await server.request('account/logout', {});
  return readOpenAIAccount();
}

// ---- Runs ----

/**
 * 'agent' is the Codex runtime (edits files in the Bot's folder, asks before acting).
 * 'chat' backs the OpenAI provider when signed in with ChatGPT: read-only sandbox, and anything
 * outside Codex's trusted read-only set needs approval.
 */
function makeCodexAdapter(mode: 'agent' | 'chat'): Adapter {
  return { run: ctx => runCodex(ctx, mode) };
}

const CHAT_INSTRUCTIONS = 'You are a helpful conversational assistant in a chat app. Answer directly in conversation. Do not run commands or touch files unless the user explicitly asks.';

async function runCodex(ctx: RunContext, mode: 'agent' | 'chat') {
  await server.start();
  const { bot } = ctx;
  const instructions = withRelayInstructions(mode === 'chat' ? [CHAT_INSTRUCTIONS, bot.instructions].filter(Boolean).join('\n\n') : bot.instructions, ctx);
  const threadParams = {
    cwd: bot.cwd || null,
    model: bot.model || ctx.provider?.defaultModel || null,
    // Auto uses 'untrusted' so every non-trivial command reaches Relay, which accepts the safe ones itself;
    // under 'on-request' commands inside the workspace sandbox run without Relay ever seeing them.
    approvalPolicy: mode === 'chat' || bot.permissions === 'auto' ? 'untrusted' : 'on-request',
    sandbox: mode === 'chat' || bot.permissions === 'read-only' ? 'read-only' : 'workspace-write',
    developerInstructions: instructions || null,
    // Same dotted keys as `codex -c`; scoped to this thread, nothing is written to the user's config.toml.
    // Asking another agent (message_agent) waits for that agent's whole run; Codex's default tool timeout is 60 s.
    config: ctx.relay ? { 'mcp_servers.relay.url': ctx.relay.mcpUrl, 'mcp_servers.relay.tool_timeout_sec': 3600 } : null,
    ...(ctx.ephemeral ? { ephemeral: true } : {}),
  };
  let fresh = false;
  let threadId = ctx.ephemeral ? undefined : bot.sessionRef;
  if (threadId) {
    try { await server.request('thread/resume', { threadId, ...threadParams }); }
    catch (e) { ctx.emit({ type: 'notice', text: `Couldn't resume the previous Codex thread (${(e as Error).message}). Started a new one.` }); threadId = undefined; }
  }
  if (!threadId) {
    fresh = true;
    const res = await server.request('thread/start', threadParams);
    threadId = res.thread.id as string;
    if (!ctx.ephemeral) ctx.emit({ type: 'session', ref: threadId });
  }

  let turnId: string | undefined;
  let lastWasText = false;
  const done = new Promise<void>((resolve, reject) => {
    const off = server.on(async (method, params, id) => {
      if (method === 'process/exited') { off(); reject(new Error(params.message)); return; }
      if (params.threadId !== threadId) return;
      switch (method) {
        case 'thread/tokenUsage/updated': {
          const usage = params.tokenUsage;
          ctx.emit({ type: 'context', inputTokens: usage?.last?.inputTokens, contextWindow: usage?.modelContextWindow ?? undefined });
          break;
        }
        case 'turn/started': turnId = params.turn.id; break;
        case 'item/agentMessage/delta':
          ctx.emit({ type: 'text-delta', text: params.delta }); lastWasText = true; break;
        case 'item/started': case 'item/completed': {
          if (params.item.type === 'contextCompaction' && method === 'item/completed') ctx.emit({ type: 'context', compacted: true });
          const d = describeItem(params.item);
          if (!d) break;
          if (lastWasText) { ctx.emit({ type: 'text-break' }); lastWasText = false; }
          const failed = params.item.status === 'failed' || params.item.status === 'declined' || (params.item.exitCode ?? 0) !== 0;
          ctx.emit({ type: 'tool', id: params.item.id, ...d, status: method === 'item/started' ? 'running' : failed ? 'error' : 'done', output: params.item.aggregatedOutput ?? undefined });
          break;
        }
        case 'item/commandExecution/requestApproval':
        case 'item/fileChange/requestApproval': {
          if (bot.permissions === 'read-only') {
            if (id !== undefined) server.respond(id, { decision: 'decline' });
            break;
          }
          const isCmd = method.includes('commandExecution');
          const risk = bot.permissions !== 'auto' ? undefined
            : isCmd ? (params.command ? riskyCommand(params.command) : "runs a command Codex didn't show")
            : params.grantRoot && !(ctx.writableFolders?.() ?? [bot.cwd]).some(f => insideFolder(f, params.grantRoot)) ? OUTSIDE_FOLDER : undefined;
          if (bot.permissions === 'auto' && !risk) {
            if (id !== undefined) server.respond(id, { decision: 'accept' });
            break;
          }
          const ok = await ctx.requestApproval({
            title: isCmd ? `${bot.name} wants to run a command` : `${bot.name} wants to change files`,
            detail: ([params.command, params.reason, params.grantRoot].filter(Boolean).join('\n') || 'Details were not provided by Codex.') + (risk ? `\n\nAsking because this ${risk}.` : ''),
            folder: risk === OUTSIDE_FOLDER ? suggestedFolder(params.grantRoot) : undefined,
          }).catch(() => false);
          if (id !== undefined) server.respond(id, { decision: ok ? 'accept' : 'decline' });
          break;
        }
        case 'turn/completed': {
          off();
          const t = params.turn;
          if (t.status === 'failed') reject(new Error(t.error?.message || 'Codex turn failed')); else resolve();
          break;
        }
        default:
          // A server request Relay doesn't support yet: refuse it rather than leave the turn waiting forever.
          if (id !== undefined) {
            server.respondError(id, -32601, `Relay doesn't support ${method} yet`);
            ctx.emit({ type: 'notice', text: `Codex asked for something Relay doesn't support yet (${method}); it was declined.` });
          }
      }
    });
    ctx.signal.addEventListener('abort', () => {
      if (turnId) server.request('turn/interrupt', { threadId, turnId }).catch(() => {});
    }, { once: true });
  });

  await server.request('turn/start', { threadId, input: [{ type: 'text', text: fresh && ctx.recoveryContext ? `${ctx.recoveryContext}\n\nCurrent user request:\n${ctx.prompt}` : ctx.prompt, text_elements: [] }] });
  await done;
}

export const codexAdapter = makeCodexAdapter('agent');
export const codexChatAdapter = makeCodexAdapter('chat');
codexAdapter.listModels = listCodexModels;
codexChatAdapter.listModels = listCodexModels;
