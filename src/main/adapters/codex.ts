// Codex runtime adapter: drives a local `codex app-server` over stdio JSON-RPC (newline-delimited).
// Protocol shapes follow `codex app-server generate-ts` for codex-cli 0.162.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { withRelayInstructions, type Adapter, type RunContext } from './types';
import type { AccountStatus, RuntimeAvailability } from '../../shared/types';
import { insideFolder, instructionEditDecision, OUTSIDE_FOLDER, riskyCommand, suggestedFolder } from '../risk';
import { openAIAccounts } from '../openaiAccounts';
import type { RuntimeCredentials } from '../openaiAuth';
import { startChatGPTTransport, type ChatGPTTransport } from '../chatgptTransport';
import { codexExecutable, codexLaunch } from '../codexLaunch';
import { attachmentText, attachmentPath } from '../attachments';
import { observeNativeImage } from '../../shared/image';

type Json = Record<string, any>;
type Listener = (method: string, params: Json, id?: number | string) => void;

class AppServer {
  constructor(readonly credentials: RuntimeCredentials, readonly transport: ChatGPTTransport) {}
  private clean(text: string) { return text.split(this.credentials.accessToken).join('[redacted]'); }
  private proc?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Set<Listener>();
  private ready?: Promise<void>;

  start(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const launch = codexLaunch(this.credentials, this.transport.baseUrl);
      const proc = spawn(codexExecutable(), launch.args, { env: launch.env, cwd: this.credentials.home, stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true });
      this.proc = proc;
      proc.on('error', err => {
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
        this.ready = undefined;
        this.proc = undefined;
      });
      // Diagnostics may contain credentials or tokenized tool URLs. Never surface raw stderr.
      proc.stderr.on('data', () => {});
      proc.on('exit', code => {
        const err = new Error(`Relay's isolated Codex app-server exited (${code}).`);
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
      if (msg.error) { const error = new Error(this.clean(msg.error.message || 'Codex request failed')); Object.assign(error, { code: msg.error.code }); p.reject(error); } else p.resolve(msg.result);
    } else if (msg.method) {
      // Scrub the bearer token before any server-controlled text reaches Relay state/UI.
      const params = JSON.parse(this.clean(JSON.stringify(msg.params ?? {})));
      for (const l of this.listeners) l(msg.method, params, msg.id);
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
  close() {
    this.transport.close();
    const proc = this.proc; this.proc = undefined; this.ready = undefined;
    for (const p of this.pending.values()) p.reject(new Error('Relay closed this Codex connection.'));
    this.pending.clear(); proc?.stdin.end(); proc?.kill();
  }
}

/** Native image generation this runtime declares: the app-server protocol's imageGeneration item. */
export const CODEX_IMAGE_CAPABILITY: import('../../shared/capabilities').CapabilityRoute = {
  id: 'native:codex', kind: 'image-generation', via: 'native-runtime', provider: 'openai', service: 'ChatGPT (Codex)',
  evidence: 'Codex app-server imageGeneration ThreadItem (generate-ts, codex-cli 0.166).',
};
const servers = new Map<string, AppServer>();
export function closeCodexServers() { for (const server of servers.values()) server.close(); servers.clear(); }
async function acquireServer(registrationId?: string) {
  const credentials = await openAIAccounts().credentials(registrationId);
  const key = `${credentials.registrationId}:${credentials.generation}:${randomUUID()}`;
  // One child/transport per run; the transport renews credentials even after long tool/approval waits.
  const transport = await startChatGPTTransport({ registrationId: credentials.registrationId,
    credentials: (id, rejectedGeneration) => openAIAccounts().credentials(id, rejectedGeneration) });
  const server = new AppServer({ ...credentials, accessToken: transport.token }, transport); servers.set(key, server);
  try { await server.start(); }
  catch (e) { server.close(); servers.delete(key); throw e; }
  return { server, release() { server.close(); servers.delete(key); } };
}

async function listCodexModels(): Promise<import('../../shared/types').RuntimeModel[]> {
  return openAIAccounts().models();
}

export async function detectCodex(): Promise<RuntimeAvailability> {
  return new Promise(resolve => {
    let executable: string;
    try { executable = codexExecutable(); } catch (e) { resolve({ available: false, detail: (e as Error).message }); return; }
    const p = spawn(executable, ['--version'], { shell: false, windowsHide: true });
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
    case 'imageGeneration': return { name: 'Generated image', detail: 'ChatGPT (Codex) · native image generation' };
    default: return null;
  }
}

// ---- Relay-owned ChatGPT authorization (never Codex account RPCs) ----
export async function readOpenAIAccount(): Promise<AccountStatus> {
  try { return openAIAccounts().status(); }
  catch (e) { return { signedIn: false, detail: (e as Error).message }; }
}
export async function signInOpenAI(openUrl: (url: string) => void): Promise<AccountStatus> {
  return openAIAccounts().login(openUrl, openAIAccounts().status().registrationId);
}
export async function addOpenAIAccount(openUrl: (url: string) => void): Promise<AccountStatus> { return openAIAccounts().login(openUrl); }
export async function selectOpenAIAccount(id: string): Promise<AccountStatus> { return openAIAccounts().select(id); }
export function cancelOpenAISignIn() { openAIAccounts().cancelLogin(); }
export async function signOutOpenAI(): Promise<AccountStatus> { return openAIAccounts().logout(); }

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
  ctx.signal.throwIfAborted();
  const lease = await acquireServer(ctx.registrationId);
  try { await runCodexTurn(ctx, mode, lease.server); }
  finally { lease.release(); }
}

async function runCodexTurn(ctx: RunContext, mode: 'agent' | 'chat', server: AppServer) {
  ctx.signal.throwIfAborted();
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
    // Relay tools can wait on the user's approval (send_message, handoff_task); Codex's default tool timeout is 60 s.
    modelProvider: 'openai_chatgpt_plan',
    config: { ...codexLaunch(server.credentials, server.transport.baseUrl).config, ...(ctx.relay ? { 'mcp_servers.relay.url': ctx.relay.mcpUrl, 'mcp_servers.relay.tool_timeout_sec': 3600 } : {}) },
    ...(ctx.ephemeral ? { ephemeral: true } : {}),
  };
  let fresh = false;
  const binding = { version: 1 as const, registrationId: server.credentials.registrationId, namespace: 'relay-codex-v1' };
  const compatible = ctx.runtimeBinding?.registrationId === binding.registrationId && ctx.runtimeBinding?.namespace === binding.namespace;
  let threadId = ctx.ephemeral || !compatible ? undefined : bot.sessionRef;
  if (!compatible && ctx.runtimeBinding) throw new Error('This task belongs to another ChatGPT connection or runtime namespace. Start a new task.');
  if (threadId) {
    try { const resumed = await server.request('thread/resume', { threadId, ...threadParams }, 20_000); verifyPrivateThread(resumed.thread, server.credentials.home, !!ctx.ephemeral); }
    catch (e) {
      if (!/^(?:thread not found|missing thread|no rollout found)/i.test((e as Error).message)) throw e;
      ctx.emit({ type: 'notice', text: `Couldn't resume the previous Relay thread. Continued with the saved checkpoint and recent excerpts.` }); threadId = undefined;
    }
  }
  if (!threadId) {
    fresh = true;
    const res = await server.request('thread/start', threadParams, 20_000);
    verifyPrivateThread(res.thread, server.credentials.home, !!ctx.ephemeral);
    threadId = res.thread.id as string;
    if (!ctx.ephemeral) ctx.emit({ type: 'session', ref: threadId, binding });
  }

  // Actual capability probe: never infer native image support from the model name.
  server.request('modelProvider/capabilities/read', {}, 10000).then((caps: Json) => { if (caps && caps.imageGeneration === false) ctx.emit({ type: 'notice', text: 'This ChatGPT connection does not expose native image generation. Relay will route image requests through generate_image instead of assuming the model can make images.' }); }).catch(() => {});
  let turnId: string | undefined;
  let lastWasText = false;
  let cleanup = () => {};
  let interrupt = () => {};
  const done = new Promise<void>((resolve, reject) => {
    const off = server.on(async (method, params, id) => {
      if (method === 'process/exited') { off(); reject(new Error(params.message)); return; }
      // Codex asks before an MCP tool runs. A missing thread id still belongs to this run; ignoring it
      // makes Codex tell the model the user rejected the call.
      if (method === 'mcpServer/elicitation/request') {
        if (id !== undefined && (params.threadId == null || params.threadId === threadId)) server.respond(id, await mcpElicitationResult(ctx, bot, params));
        return;
      }
      if (params.threadId !== threadId) return;
      switch (method) {
        case 'thread/tokenUsage/updated': {
          const usage = params.tokenUsage;
          ctx.emit({ type: 'context', inputTokens: usage?.last?.inputTokens, contextWindow: usage?.modelContextWindow ?? undefined });
          break;
        }
        case 'turn/started': turnId = params.turn.id; if (ctx.signal.aborted) interrupt(); break;
        case 'item/agentMessage/delta':
          ctx.emit({ type: 'text-delta', text: params.delta }); lastWasText = true; break;
        case 'item/started': case 'item/completed': {
          if (params.item.type === 'contextCompaction' && method === 'item/completed') ctx.emit({ type: 'context', compacted: true });
          if (params.item.type === 'imageGeneration') {
            const observed = observeNativeImage(params.item);
            if (observed) ctx.emit({ type: 'image', id: params.item.id, service: 'ChatGPT (Codex)', chatModel: bot.model || ctx.provider?.defaultModel || undefined, image: observed });
          }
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
          // Project instruction-file policy: "never" declines the change; "ask" prompts even in Auto.
          const changeTargets = isCmd ? [] : [...(Array.isArray(params.changes) ? params.changes.map((c: Json) => c?.path) : []), params.grantRoot].filter((v): v is string => typeof v === 'string');
          const policyDecision = isCmd
            ? instructionEditDecision(params.command ? ctx.instructionEditPolicy?.(params.command.split(/\s+/).find((w: string) => /(AGENTS|CLAUDE)\.md$/i.test(w)) ?? '') : undefined, 'Bash', { command: params.command ?? '' })
            : changeTargets.map(target => instructionEditDecision(ctx.instructionEditPolicy?.(target), 'Write', { file_path: target })).find(d => d);
          if (policyDecision === 'deny') {
            if (id !== undefined) server.respond(id, { decision: 'decline' });
            ctx.emit({ type: 'notice', text: 'Declined: this project\u2019s settings say agents may never edit AGENTS.md or CLAUDE.md there.' });
            break;
          }
          const risk = policyDecision === 'ask' ? 'edits an instruction file (AGENTS.md or CLAUDE.md), and this project asks before such changes'
            : bot.permissions !== 'auto' ? undefined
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
          if (t.status === 'completed') resolve();
          else reject(new Error(t.status === 'interrupted' ? 'Codex turn interrupted' : t.error?.message || 'Codex turn failed'));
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
    interrupt = () => {
      if (turnId) server.request('turn/interrupt', { threadId, turnId }, 10_000).catch(() => {});
      // Each run owns its child: stopping also prevents an early-start race from leaving work running.
      server.close();
    };
    cleanup = () => { off(); ctx.signal.removeEventListener('abort', interrupt); };
    ctx.signal.addEventListener('abort', interrupt, { once: true });
  });

  // Attach a rejection handler before turn/start can emit an early terminal event.
  void done.catch(() => {});
  try {
    ctx.signal.throwIfAborted();
    const prompt = attachmentText(ctx.prompt, ctx.attachments, true) || 'Please review the attached files.';
    await server.request('turn/start', { threadId, input: [
      { type: 'text', text: fresh && ctx.recoveryContext ? `${ctx.recoveryContext}\n\nCurrent user request:\n${prompt}` : prompt, text_elements: [] },
      ...(ctx.attachments ?? []).filter(a => a.mime.startsWith('image/')).map(a => ({ type: 'localImage', path: attachmentPath(a.id) })),
    ] }, 30_000);
    await done;
    ctx.signal.throwIfAborted();
  } finally { cleanup(); }
}

export const codexAdapter = makeCodexAdapter('agent');
export const codexChatAdapter = makeCodexAdapter('chat');
codexAdapter.capabilities = [CODEX_IMAGE_CAPABILITY];
codexChatAdapter.capabilities = [CODEX_IMAGE_CAPABILITY];
codexAdapter.listModels = listCodexModels;
codexChatAdapter.listModels = listCodexModels;

function schemaRequiresInput(schema: Json | undefined): boolean {
  return Array.isArray(schema?.required) && schema.required.length > 0;
}

/** Yes/no approval for Relay's own tools. Forms and links Codex wants the user to fill in are declined. */
async function mcpElicitationResult(ctx: RunContext, bot: RunContext['bot'], params: Json): Promise<Json> {
  const relayApproval = params.serverName === 'relay' && params.mode !== 'url' && !schemaRequiresInput(params.requestedSchema);
  if (relayApproval) return { action: 'accept', content: {} };
  if (params.mode === 'url' || schemaRequiresInput(params.requestedSchema)) {
    ctx.emit({ type: 'notice', text: 'Codex asked for details Relay can\'t collect, so that request was declined.' });
    return { action: 'decline' };
  }
  const ok = await ctx.requestApproval({
    title: `${bot.name} wants to use a connected tool`,
    detail: typeof params.message === 'string' && params.message.trim() ? params.message : 'Codex asked to run a tool.',
  }).catch(() => false);
  return ok ? { action: 'accept', content: {} } : { action: 'decline' };
}

function verifyPrivateThread(thread: Json | undefined, home: string, ephemeral: boolean) {
  // Fail before inference if a launcher/daemon ignored Relay's storage namespace.
  if (ephemeral && !thread?.path) return;
  if (typeof thread?.path !== 'string') throw new Error('Codex did not confirm a private thread path. Update Codex before continuing.');
  // New threads can use DOS paths, while resume reads canonical \\?\ paths from
  // SQLite. Compare both in the same Windows namespace before checking containment.
  const relative = path.relative(path.toNamespacedPath(path.resolve(home)), path.toNamespacedPath(path.resolve(thread.path)));
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Codex selected shared history outside Relay. No model request was sent.');
}
