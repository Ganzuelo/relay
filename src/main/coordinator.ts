// Owns app state and runs: routes prompts to the Bot's runtime adapter and turns adapter events into messages.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { AppEvent, AppState, AvatarColor, Bot, Message, ProviderKind, Settings, RoleInput, RoleTemplate, TaskCheckpoint, TaskSession } from '../shared/types';
import { effectiveInstructions, roleTitleKey } from '../shared/roles';
import { AVATAR_COLORS, isHexColor, RUNTIME_INFO } from '../shared/types';
import { getKey, loadState, saveState, setKey } from './store';
import type { Adapter, ProviderAdapter, RunEvent } from './adapters/types';
import { codexAdapter, codexChatAdapter, detectCodex, readOpenAIAccount, signInOpenAI, signOutOpenAI } from './adapters/codex';
import { claudeChatAdapter, claudeCodeAdapter, detectClaudeCode, readClaudeAccount } from './adapters/claude-code';
import { anthropicAdapter } from './adapters/anthropic';
import { museAdapter, openaiAdapter, xaiAdapter } from './adapters/openai-compatible';

import { activeSession, boundedHistory, configuration, contextPacket, emptyCheckpoint, HISTORY_CHARS, initializeSessions, recentExcerpts } from './sessions';
import { ConnectionService } from './connections';
import { SkillService } from './skills/service';
import type { RelayMcp, UiToolHost } from './mcp';
import { accentHex, UI_INSTRUCTIONS, validateUi } from './intelligentUi';

const providerAdapters: Record<ProviderKind, ProviderAdapter> = { anthropic: anthropicAdapter, openai: openaiAdapter, xai: xaiAdapter, muse: museAdapter };
/** Runtimes that can connect to Relay's MCP server (and so get skills). API-key adapters can't yet. */
const RELAY_CAPABLE = new Set<Adapter>([codexAdapter, codexChatAdapter, claudeCodeAdapter, claudeChatAdapter]);
/** Subscription sign-in routes through the vendor's own agent; API-key mode calls the API directly. */
const accountAdapters: Partial<Record<ProviderKind, Adapter>> = { openai: codexChatAdapter, anthropic: claudeChatAdapter };

interface ActiveRun {
  id: string; abort: AbortController; toolAbort: AbortController; approvals: Map<string, (ok: boolean) => void>;
  /** Closes the assistant bubble that is streaming, so a view lands in order between text. */
  breakText?: () => void;
}

export class Coordinator {
  state: AppState = loadState();
  private runs = new Map<string, ActiveRun>();
  private listeners = new Set<(e: AppEvent) => void>();

  readonly skills = new SkillService({
    state: this.state,
    putBot: b => this.putBot(b),
    putMessage: m => this.putMessage(m),
    emitSkills: () => this.emit({ type: 'skills', skills: this.state.skills }),
    emitSources: () => this.emit({ type: 'skill-sources', sources: this.state.skillSources }),
    oneShot: (bot, prompt) => this.oneShot(bot, prompt),
    sendPrompt: (id, text) => this.sendPrompt(id, text),
  });
  readonly connections = new ConnectionService({
    state: this.state,
    changed: () => { this.emit({ type: 'mcp-connections', connections: this.state.mcpConnections }); this.persist(); },
    assertIdle: ids => { for (const id of ids) this.idle(id); },
    accessChanged: id => this.startTask(id, true, 'Connected apps changed'),
    authorize: (id, title, detail) => this.authorizeAppTool(id, title, detail),
  });
  private mcp?: RelayMcp;
  setMcp(mcp: RelayMcp) { this.mcp = mcp; }

  /** Intelligent UI host for Relay's MCP server: agents show interactive views in their own chat. */
  readonly ui: UiToolHost = {
    enabled: agentId => this.state.settings.intelligentUi !== false && this.state.bots.some(b => b.id === agentId),
    renderUi: (agentId, view) => {
      const run = this.runs.get(agentId);
      if (!run) throw new Error('Views can only be shown while you are answering the user.');
      const ui = validateUi(view);
      run.breakText?.();
      this.putMessage({ id: randomUUID(), botId: agentId, role: 'ui', text: ui.title, ui, createdAt: Date.now(), runId: run.id });
      return `Showing "${ui.title}" to the user now. Don't describe the view again; continue only if you have something to add.`;
    },
  };

  /**
   * An agent without a chosen folder works in its own empty workspace (%APPDATA%\Relay\relay\workspaces\<id>),
   * never in the process's working directory, which is Relay's own install/source folder.
   */
  private workingFolder(bot: Bot): string {
    if (bot.cwd) return bot.cwd;
    const dir = path.join(app.getPath('userData'), 'relay', 'workspaces', bot.id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** Looks up a stored view for the relay-ui: scheme, with the agent's accent as a hex color. */
  findUiView(messageId: string) {
    for (const [botId, list] of Object.entries(this.state.messages)) {
      const m = list.find(x => x.id === messageId && x.role === 'ui' && x.ui);
      if (m) {
        const color = this.state.bots.find(b => b.id === botId)?.avatar.color;
        return { ui: m.ui!, accent: color ? accentHex(color) : undefined };
      }
    }
    return undefined;
  }

  onEvent(l: (e: AppEvent) => void) { this.listeners.add(l); return () => this.listeners.delete(l); }

  /** Runs a single prompt through the agent's runtime, outside its chat session (no tools, no session). */
  async oneShot(bot: Bot, prompt: string): Promise<string> {
    const probe: Bot = { ...bot, cwd: this.workingFolder(bot), sessionRef: undefined, instructions: 'You help configure an AI agent. Answer exactly in the format requested.' };
    // Use the chat flavor of the agent's runtime so a one-off question can't touch files.
    const adapter = bot.runtime === 'claude-code' ? claudeChatAdapter : bot.runtime === 'codex' ? codexChatAdapter : this.adapterFor(bot);
    const kind = bot.runtime === 'codex' || bot.runtime === 'claude-code' ? undefined : bot.runtime;
    let out = '';
    await adapter.run({
      bot: probe, history: [], prompt, signal: new AbortController().signal, ephemeral: true,
      emit: e => { if (e.type === 'text-delta') out += e.text; },
      requestApproval: async () => false,
      provider: kind ? this.state.providers[kind] : undefined,
      apiKey: kind ? getKey(kind) : undefined,
    });
    return out;
  }
  private emit(e: AppEvent) { for (const l of this.listeners) l(e); }
  private persist() { saveState(this.state); }

  private bot(botId: string) {
    const bot = this.state.bots.find(b => b.id === botId);
    if (!bot) throw new Error('Agent not found');
    return bot;
  }

  private putBot(bot: Bot) { this.emit({ type: 'bot', bot }); this.persist(); }

  private putMessage(m: Message) {
    m.sessionId ??= this.state.bots.find(b => b.id === m.botId)?.activeSessionId;
    const list = (this.state.messages[m.botId] ??= []);
    const i = list.findIndex(x => x.id === m.id);
    if (i >= 0) list[i] = m; else list.push(m);
    this.emit({ type: 'message', message: m });
    this.persist();
  }

  private adapterFor(bot: Bot): Adapter {
    if (bot.runtime === 'codex') return codexAdapter;
    if (bot.runtime === 'claude-code') return claudeCodeAdapter;
    const viaAccount = accountAdapters[bot.runtime];
    return viaAccount && (this.state.providers[bot.runtime].authMode ?? 'account') === 'account' ? viaAccount : providerAdapters[bot.runtime];
  }

  private setAccount(kind: 'openai' | 'anthropic', status: AppState['accounts']['openai']) {
    this.state.accounts = { ...this.state.accounts, [kind]: status };
    this.emit({ type: 'accounts', accounts: this.state.accounts });
    return status;
  }

  async refreshAccounts() {
    const [openai, anthropic] = await Promise.all([readOpenAIAccount(), readClaudeAccount()]);
    this.state.accounts = { openai, anthropic };
    this.emit({ type: 'accounts', accounts: this.state.accounts });
    return this.state.accounts;
  }

  async signInOpenAI(openUrl: (url: string) => void) {
    this.setAccount('openai', { ...this.state.accounts.openai, pending: true, detail: 'Finish signing in in your browser…' });
    try {
      return this.setAccount('openai', await signInOpenAI(openUrl));
    } catch (e) {
      return this.setAccount('openai', { signedIn: false, detail: (e as Error).message });
    }
  }

  async signOutOpenAI() {
    return this.setAccount('openai', await signOutOpenAI());
  }

  async detectRuntimes() {
    const [codex, claudeCode] = await Promise.all([detectCodex(), detectClaudeCode()]);
    this.state.runtimes = { codex, claudeCode };
    this.emit({ type: 'runtimes', runtimes: this.state.runtimes });
    return this.state.runtimes;
  }

  createBot(init: Partial<Pick<Bot, 'name' | 'runtime' | 'avatar'>> = {}): Bot {
    const now = Date.now();
    const used = new Set(this.state.bots.map(b => b.avatar.color));
    // Grok Bot starts new Bots as a blue hex; later Bots take the next unused color.
    const order: AvatarColor[] = ['blue', 'orange', 'green', 'violet', 'cyan', 'red', 'magenta', 'yellow', 'brown'];
    const color = order.find(c => !used.has(c)) ?? 'blue';
    const runtime = init.runtime ?? (this.state.runtimes.claudeCode.available ? 'claude-code' : this.state.runtimes.codex.available ? 'codex' : 'anthropic');
    const bot: Bot = {
      id: randomUUID(), name: init.name ?? 'New Agent', label: '', avatar: init.avatar ?? { shape: 'hex', color },
      runtime, status: 'idle', unread: false, createdAt: now, lastActivityAt: now,
    };
    this.state.bots.unshift(bot);
    this.state.messages[bot.id] = [];
    initializeSessions(this.state);
    this.putBot(bot);
    // Grok Bot opens a new Bot with a short greeting from the Bot itself.
    const who = this.state.settings.userName ? `Hey ${this.state.settings.userName}, ` : 'Hey, ';
    this.putMessage({ id: randomUUID(), botId: bot.id, role: 'assistant', text: `${who}I'm ${bot.name}, glad to be on the team! What would you like me to help you with?`, createdAt: now });
    return bot;
  }

  updateBot(botId: string, patch: Partial<Omit<Bot, 'id' | 'createdAt'>>) {
    const bot = this.bot(botId);
    if (['sessions', 'activeSessionId', 'sessionRef', 'memoryNotes', 'mcpConnectionIds'].some(k => k in patch)) throw new Error('Use task controls to change context.');
    if ('role' in patch || 'roleSkillIds' in patch) throw new Error('Use the role picker to change roles.');
    if (patch.permissions !== undefined && !['standard', 'read-only'].includes(patch.permissions)) throw new Error('Invalid permissions');
    const instructionsChanged = patch.instructions !== undefined && patch.instructions !== bot.instructions;
    const configChanged = ['label', 'runtime', 'model', 'instructions', 'permissions', 'cwd'].some(k => k in patch && patch[k as keyof typeof patch] !== bot[k as keyof Bot]);
    if (configChanged && this.runs.has(botId)) throw new Error('Stop this agent before changing its configuration.');
    if (patch.label !== undefined && patch.label.trim() !== bot.label.trim()) {
      const title = patch.label.trim();
      if (title.length > 80) throw new Error('Role titles must be 80 characters or fewer.');
      let role = this.state.roles.find(r => roleTitleKey(r.title) === roleTitleKey(title));
      if (title && !role) role = this.saveRole({ title, instructions: '', defaultSkills: [], permissions: 'standard', handoffTargets: [] }, undefined, true);
      this.assignRole(botId, role?.id ?? null);
      patch = { ...patch, label: bot.label };
    }
    // Colors end up in CSS; accept only the presets or a strict #rrggbb.
    if (patch.avatar && !(AVATAR_COLORS as readonly string[]).includes(patch.avatar.color) && !isHexColor(patch.avatar.color)) {
      throw new Error('Invalid avatar color');
    }
    const runtimeChanged = patch.runtime && patch.runtime !== bot.runtime;
    const renamed = patch.name !== undefined && patch.name !== bot.name;
    const relabeled = patch.label !== undefined && patch.label.trim() !== '' && patch.label.trim() !== bot.label.trim();
    Object.assign(bot, patch);
    if (configChanged && activeSession(bot).configuration !== configuration(bot, this.state)) this.startTask(botId, true, 'Agent configuration changed');
    this.putBot(bot);
    if (renamed) this.putMessage({ id: randomUUID(), botId, role: 'event', text: `Renamed to ${bot.name}`, createdAt: Date.now() });
    // A new role means the agent should look for skills that fit it.
    if (relabeled || (instructionsChanged && bot.label.trim())) this.skills.scheduleScout(botId);
    if (runtimeChanged) this.putMessage({ id: randomUUID(), botId, role: 'event', text: `Switched to ${patch.runtime === 'claude-code' ? 'Claude Code' : patch.runtime === 'codex' ? 'Codex' : patch.runtime}`, createdAt: Date.now() });
    return bot;
  }

  deleteRole(roleId: string) {
    if (!this.state.roles.some(r => r.id === roleId)) throw new Error('Role not found');
    // Assigned agents own snapshots, so deleting a template never changes their configuration.
    this.state.roles = this.state.roles.filter(r => r.id !== roleId);
    this.emit({ type: 'roles', roles: this.state.roles });
    this.persist();
  }

  saveRole(input: RoleInput, id?: string, adHoc = false): RoleTemplate {
    const title = input.title.trim();
    if (!title || title.length > 80) throw new Error('Give the role a title of 1–80 characters.');
    if (this.state.roles.some(r => r.id !== id && roleTitleKey(r.title) === roleTitleKey(title))) throw new Error('A role with that title already exists.');
    const existing = id ? this.state.roles.find(r => r.id === id) : undefined;
    if (id && !existing) throw new Error('Role not found');
    if (!['standard', 'read-only'].includes(input.permissions)) throw new Error('Invalid permissions');
    if (input.preferredRuntime && (!RUNTIME_INFO[input.preferredRuntime] || RUNTIME_INFO[input.preferredRuntime].comingSoon)) throw new Error('Choose an available runtime.');
    const defaultSkills = [...new Set(input.defaultSkills)];
    this.skills.validateRoleSkills(defaultSkills);
    const role: RoleTemplate = { id: id ?? randomUUID(), title, instructions: input.instructions.trim(), defaultSkills,
      preferredRuntime: input.preferredRuntime || undefined, preferredModel: input.preferredModel?.trim() || undefined,
      permissions: input.permissions, handoffTargets: [...new Set(input.handoffTargets)], builtIn: existing?.builtIn, adHoc };
    if (existing) this.state.roles = this.state.roles.map(r => r.id === id ? role : r); else this.state.roles.push(role);
    this.emit({ type: 'roles', roles: this.state.roles });
    this.persist();
    return role;
  }

  assignRole(botId: string, roleId: string | null): Bot {
    const bot = this.bot(botId);
    if (this.runs.has(botId)) throw new Error('Stop this agent before changing its role.');
    const role = roleId ? this.state.roles.find(r => r.id === roleId) : undefined;
    if (roleId && !role) throw new Error('Role not found');
    const skills = this.skills.skillsForRole(bot, role?.defaultSkills ?? []);
    bot.role = role ? structuredClone(role) : undefined;
    bot.label = role?.title ?? '';
    bot.skills = skills.skills;
    bot.roleSkillIds = skills.inherited;
    bot.permissions = role?.permissions ?? 'standard';
    if (role?.preferredRuntime) bot.runtime = role.preferredRuntime;
    if (role) bot.model = role.preferredModel;
    this.startTask(botId, true, 'Role changed');
    bot.skillSuggestions = [];
    bot.skillScout = undefined;
    this.skills.cancelScout(botId);
    this.putBot(bot);
    if (role) this.skills.scheduleScout(botId);
    return bot;
  }

  deleteBot(botId: string) {
    this.skills.cancelScout(botId);
    this.interrupt(botId);
    this.state.bots = this.state.bots.filter(b => b.id !== botId);
    delete this.state.messages[botId];
    this.emit({ type: 'bot-removed', botId });
    this.persist();
  }

  markRead(botId: string) {
    const bot = this.bot(botId);
    if (bot.unread) { bot.unread = false; this.putBot(bot); }
  }

  private idle(botId: string) {
    if (this.runs.has(botId)) throw new Error('Stop this agent before changing tasks or context.');
    return this.bot(botId);
  }

  resetSession(botId: string) { this.startTask(botId, false); }

  startTask(botId: string, carryContext: boolean, reason?: string) {
    const bot = this.idle(botId);
    const previous = activeSession(bot);
    const history = (this.state.messages[botId] ?? []).filter(m => m.sessionId === previous.id);
    const checkpoint = carryContext ? structuredClone(previous.checkpoint) : emptyCheckpoint();
    if (carryContext && !checkpoint.objective) checkpoint.objective = history.find(m => m.role === 'user')?.text.slice(0, 2000) ?? '';
    const session: TaskSession = { id: randomUUID(), title: carryContext ? previous.title : 'New task', createdAt: Date.now(),
      parentId: carryContext ? previous.id : undefined, configuration: configuration(bot, this.state), checkpoint,
      carryover: carryContext ? recentExcerpts(history) || previous.carryover : '' };
    bot.sessions!.push(session); bot.activeSessionId = session.id; bot.sessionRef = undefined;
    this.putBot(bot);
    this.putMessage({ id: randomUUID(), botId, role: 'event', text: reason
      ? `${reason}. Continued in a new session with a checkpoint and recent excerpts.`
      : carryContext ? 'Continued in a new session with a checkpoint and recent excerpts.' : 'New task started. Earlier task conversations are not included.', createdAt: Date.now() });
  }

  switchTask(botId: string, sessionId: string) {
    const bot = this.idle(botId);
    const session = bot.sessions?.find(s => s.id === sessionId);
    if (!session) throw new Error('Task not found for this agent');
    bot.activeSessionId = session.id; bot.sessionRef = session.sessionRef;
    if (session.configuration !== configuration(bot, this.state)) this.startTask(botId, true, 'Agent configuration has changed since this task');
    else this.putBot(bot);
  }

  saveTaskContext(botId: string, title: string, checkpoint: TaskCheckpoint, memoryNotes: string) {
    const bot = this.idle(botId);
    if (!title.trim() || title.length > 100) throw new Error('Task title must be 1-100 characters.');
    const clean = emptyCheckpoint();
    for (const key of Object.keys(clean) as (keyof TaskCheckpoint)[]) {
      if (typeof checkpoint[key] !== 'string' || checkpoint[key].length > 2000) throw new Error('Each checkpoint field must be 2,000 characters or fewer.');
      clean[key] = checkpoint[key].trim();
    }
    if (memoryNotes.length > 4000) throw new Error('Agent notes must be 4,000 characters or fewer.');
    const session = activeSession(bot);
    session.title = title.trim(); session.checkpoint = clean; bot.memoryNotes = memoryNotes.trim();
    this.putBot(bot);
  }

  interrupt(botId: string) { this.runs.get(botId)?.abort.abort(); }

  respondApproval(botId: string, requestId: string, approve: boolean) {
    this.runs.get(botId)?.approvals.get(requestId)?.(approve);
  }

  private async authorizeAppTool(botId: string, title: string, detail: string): Promise<AbortSignal> {
    const run = this.runs.get(botId);
    if (!run || run.abort.signal.aborted) throw new Error('An active agent run is required to use connected apps.');
    const bot = this.bot(botId);
    const requestId = randomUUID();
    const message: Message = { id: randomUUID(), botId, role: 'approval', text: '', createdAt: Date.now(), runId: run.id,
      approval: { requestId, title: `Use connected app: ${title}`, detail, status: 'pending' } };
    this.putMessage(message); bot.status = 'waiting'; this.putBot(bot);
    await new Promise<void>((resolve, reject) => {
      const finish = (approved: boolean, aborted = false) => {
        run.approvals.delete(requestId); run.abort.signal.removeEventListener('abort', onAbort);
        message.approval!.status = aborted ? 'expired' : approved ? 'approved' : 'denied'; this.putMessage(message);
        if (this.state.bots.includes(bot)) { bot.status = [...run.approvals.keys()].length ? 'waiting' : 'working'; this.putBot(bot); }
        if (approved) resolve(); else reject(new Error(aborted ? 'Run stopped' : 'The user declined the app tool call.'));
      };
      const onAbort = () => finish(false, true);
      run.approvals.set(requestId, ok => finish(ok));
      run.abort.signal.addEventListener('abort', onAbort, { once: true });
    });
    if (this.runs.get(botId) !== run) throw new Error('The agent run has ended.');
    run.abort.signal.throwIfAborted(); return AbortSignal.any([run.abort.signal, run.toolAbort.signal]);
  }

  async sendPrompt(botId: string, text: string) {
    const bot = this.bot(botId);
    if (this.runs.has(botId)) throw new Error(`${bot.name} is still working. Stop it first or wait for it to finish.`);
    if (RUNTIME_INFO[bot.runtime].comingSoon) {
      this.putMessage({ id: randomUUID(), botId, role: 'error', text: `${RUNTIME_INFO[bot.runtime].title} is coming soon. Choose another runtime in this agent's details.`, createdAt: Date.now() });
      return;
    }
    if (!text.trim()) return;
    if (text.length > 16000) throw new Error('Please keep a single message under 16,000 characters.');
    if (activeSession(bot).configuration !== configuration(bot, this.state)) this.startTask(botId, true, 'Runtime configuration changed');
    this.connections.assertReady(botId);
    const session = activeSession(bot);
    const history = (this.state.messages[botId] ?? []).filter(m => m.sessionId === session.id);
    if (!session.checkpoint.objective) session.checkpoint.objective = text.slice(0, 2000);
    if (session.title === 'New task' || session.title === 'Current task') session.title = text.replace(/\s+/g, ' ').slice(0, 70);
    const packet = contextPacket(bot, session);
    const recoveryContext = contextPacket(bot, session, history);
    const adapter = this.adapterFor(bot);
    const stateful = RELAY_CAPABLE.has(adapter);
    if (!stateful && text.length + packet.length + effectiveInstructions(bot).length > HISTORY_CHARS) throw new Error('This message and saved context exceed the API context budget. Shorten the message, checkpoint, or instructions.');
    const bounded = boundedHistory(history, Math.max(0, HISTORY_CHARS - text.length - packet.length - effectiveInstructions(bot).length));
    if (!stateful && bounded.limited && !session.historyLimited) {
      this.putMessage({ id: randomUUID(), botId, role: 'event', text: 'Older messages are outside the task API history budget. The saved checkpoint and recent turns remain in context; the full transcript is kept here.', createdAt: Date.now() });
    }
    session.historyLimited = !stateful && bounded.limited;
    const now = Date.now();
    this.putMessage({ id: randomUUID(), botId, role: 'user', text, createdAt: now });

    const run: ActiveRun = { id: randomUUID(), abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map() };
    this.runs.set(botId, run);
    Object.assign(bot, { status: 'working', lastActivityAt: now });
    this.putBot(bot);

    let current: Message | undefined; // the assistant bubble currently receiving text
    const tools = new Map<string, Message>();
    const handle = (e: RunEvent) => {
      switch (e.type) {
        case 'text-delta':
          if (!current) {
            current = { id: randomUUID(), botId, role: 'assistant', text: '', createdAt: Date.now(), runId: run.id, streaming: true };
            this.putMessage(current);
          }
          current.text += e.text;
          this.emit({ type: 'message-delta', botId, messageId: current.id, delta: e.text });
          this.persist();
          break;
        case 'text-break':
          if (current) { current.streaming = false; this.putMessage(current); current = undefined; }
          break;
        case 'tool': {
          const existing = tools.get(e.id);
          const m: Message = existing ?? { id: randomUUID(), botId, role: 'tool', text: '', createdAt: Date.now(), runId: run.id };
          m.tool = { name: e.name, detail: e.detail, status: e.status, output: e.output ?? existing?.tool?.output };
          tools.set(e.id, m);
          this.putMessage(m);
          break;
        }
        case 'session':
          bot.sessionRef = e.ref; session.sessionRef = e.ref; this.putBot(bot); break;
        case 'context':
          if (e.inputTokens !== undefined) session.inputTokens = e.inputTokens;
          if (e.contextWindow !== undefined) session.contextWindow = e.contextWindow;
          if (e.compacted) {
            session.compactedAt = Date.now();
            this.putMessage({ id: randomUUID(), botId, role: 'event', text: 'The runtime compacted the task working context. Your full transcript remains saved in Relay.', createdAt: Date.now(), runId: run.id });
          }
          this.putBot(bot); break;
        case 'notice':
          this.putMessage({ id: randomUUID(), botId, role: 'event', text: e.text, createdAt: Date.now(), runId: run.id }); break;
      }
    };

    run.breakText = () => handle({ type: 'text-break' });
    const kind = bot.runtime === 'codex' || bot.runtime === 'claude-code' ? undefined : bot.runtime;
    const relay = this.mcp && RELAY_CAPABLE.has(adapter) ? {
      mcpUrl: this.mcp.urlFor(bot.id),
      instructions: [this.skills.instructionsFor(bot), this.connections.instructions(bot.id), this.state.settings.intelligentUi ? UI_INSTRUCTIONS : ''].filter(Boolean).join('\n\n'),
    } : undefined;
    try {
      await adapter.run({
        bot: { ...bot, cwd: this.workingFolder(bot), instructions: [effectiveInstructions(bot), packet].filter(Boolean).join('\n\n') }, history: stateful ? history : bounded.history, recoveryContext, prompt: text, signal: run.abort.signal, emit: handle, relay,
        provider: kind ? this.state.providers[kind] : undefined,
        apiKey: kind ? getKey(kind) : undefined,
        requestApproval: ({ title, detail }) => new Promise<boolean>((resolve, reject) => {
          const requestId = randomUUID();
          const m: Message = { id: randomUUID(), botId, role: 'approval', text: '', createdAt: Date.now(), runId: run.id, approval: { requestId, title, detail, status: 'pending' } };
          if (current) handle({ type: 'text-break' });
          this.putMessage(m);
          bot.status = 'waiting'; this.putBot(bot);
          const finish = (ok: boolean) => {
            run.approvals.delete(requestId);
            m.approval!.status = ok ? 'approved' : 'denied';
            this.putMessage(m);
            bot.status = 'working'; this.putBot(bot);
            resolve(ok);
          };
          run.approvals.set(requestId, finish);
          run.abort.signal.addEventListener('abort', () => {
            if (m.approval!.status === 'pending') { m.approval!.status = 'expired'; this.putMessage(m); }
            reject(new Error('Run stopped'));
          }, { once: true });
        }),
      });
      bot.status = 'idle';
    } catch (err) {
      if (run.abort.signal.aborted) {
        this.putMessage({ id: randomUUID(), botId, role: 'event', text: 'Stopped', createdAt: Date.now(), runId: run.id });
        bot.status = 'idle';
      } else {
        this.putMessage({ id: randomUUID(), botId, role: 'error', text: (err as Error).message || String(err), createdAt: Date.now(), runId: run.id });
        bot.status = 'error';
      }
    } finally {
      if (current) { current.streaming = false; this.putMessage(current); }
      for (const m of tools.values()) if (m.tool!.status === 'running') { m.tool!.status = run.abort.signal.aborted ? 'error' : 'done'; this.putMessage(m); }
      run.toolAbort.abort();
      const finalStatus = bot.status;
      for (const finish of [...run.approvals.values()]) finish(false);
      bot.status = finalStatus;
      this.runs.delete(botId);
      bot.lastActivityAt = Date.now();
      bot.unread = true; // the renderer clears this immediately if the Bot is open
      this.putBot(bot);
      saveState(this.state, true);
    }
  }

  updateProvider(kind: ProviderKind, patch: Partial<Pick<AppState['providers'][ProviderKind], 'baseUrl' | 'protocol' | 'defaultModel' | 'authMode'>>) {
    const p = this.state.providers[kind];
    const changed = Object.entries(patch).some(([key, value]) => p[key as keyof typeof p] !== value);
    const affected = this.state.bots.filter(bot => bot.runtime === kind);
    if (changed) for (const bot of affected) this.idle(bot.id);
    Object.assign(p, patch);
    if (changed) for (const bot of affected) this.startTask(bot.id, true, 'Provider configuration changed');
    if (p.status === 'ok' && (patch.baseUrl !== undefined || patch.protocol !== undefined)) p.status = 'untested';
    this.emit({ type: 'providers', providers: this.state.providers });
    this.persist();
  }

  setProviderKey(kind: ProviderKind, key: string | null) {
    setKey(kind, key);
    const p = this.state.providers[kind];
    p.hasKey = !!key;
    p.status = key ? 'untested' : 'unconfigured';
    p.statusDetail = undefined;
    this.emit({ type: 'providers', providers: this.state.providers });
    this.persist();
  }

  async testProvider(kind: ProviderKind) {
    const p = this.state.providers[kind];
    const result = await providerAdapters[kind].test(p, getKey(kind));
    // A stored key or a responding endpoint is not "connected" until a real call succeeds.
    p.status = result.ok ? 'ok' : 'error';
    p.statusDetail = result.detail;
    this.emit({ type: 'providers', providers: this.state.providers });
    this.persist();
    return result;
  }

  updateSettings(patch: Partial<Settings>) {
    Object.assign(this.state.settings, patch);
    this.emit({ type: 'settings', settings: this.state.settings });
    this.persist();
  }
}
