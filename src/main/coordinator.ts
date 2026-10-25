// Owns app state and runs: routes prompts to the Bot's runtime adapter and turns adapter events into messages.
import { ENVIRONMENT_INSTRUCTIONS, type AgentEnvironments } from './sandbox/environments';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { AgentRef, AppEvent, AppState, AvatarColor, Bot, MemoryFact, MemoryInput, MemoryNote, Message, NewAgentInit, PermissionMode, ProviderKind, Settings, RoleInput, RoleTemplate, RelayNotification, SetupApproval, SetupProposal, TaskCheckpoint, TaskSession } from '../shared/types';
import type { Project, QueueCommand, QueuedMessage, Ticket, TicketInput, TicketPriority, TicketStatus, TicketType, TodoRef } from '../shared/types';
import { TICKET_PRIORITIES, TICKET_STATUSES } from '../shared/types';
import { MAX_MENTIONS, mentionSegments } from '../shared/mentions';
import { effectiveInstructions, roleTitleKey } from '../shared/roles';
import { AVATAR_COLORS, AVATAR_SHAPES, DEFAULT_AVATAR_SHAPE, isHexColor, MAX_AGENT_SKILLS, MEMORY_CATEGORIES, PERMISSION_MODES, PERMISSION_OPTIONS, RUNTIME_INFO } from '../shared/types';
import { backupState, getKey, loadState, loadTickets, saveState, saveTickets, setKey } from './store';
import { TicketService } from './tickets';
import type { Adapter, ProviderAdapter, RunEvent } from './adapters/types';
import { codexAdapter, codexChatAdapter, detectCodex, readOpenAIAccount, signInOpenAI, signOutOpenAI, addOpenAIAccount, selectOpenAIAccount, cancelOpenAISignIn } from './adapters/codex';
import { claudeChatAdapter, claudeCodeAdapter, detectClaudeCode, readClaudeAccount } from './adapters/claude-code';
import { anthropicAdapter } from './adapters/anthropic';
import { museAdapter, openaiAdapter, xaiAdapter } from './adapters/openai-compatible';

import { activeSession, boundedHistory, configuration, contextPacket, emptyCheckpoint, engineOf, HISTORY_CHARS, initializeSessions, permissionsOnlyChange, recentExcerpts, usesChatGPT } from './sessions';
import { ConnectionService } from './connections';
import { SkillService } from './skills/service';
import type { AgentToolHost, MemoryToolHost, RelayMcp, SetupToolHost, UiToolHost } from './mcp';
import { setupInstructions, setupKickoff } from './setup';
import { MemoryStore } from './memory';
import { accentHex, previewHtml, UI_INSTRUCTIONS, validateForm, validateTable, validateUi } from './intelligentUi';
import { RoutineService } from './routines';
import { ProjectService } from './projects';
import { insideFolder, suggestedFolder, tooBroad } from './risk';
import { realFolderPath } from './paths';
import { resolveAttachments } from './attachments';
import type { Attachment } from '../shared/types';
import { triggerLabel, validateRoutine } from '../shared/routines';
import type { RoutineInput } from '../shared/types';
import { samePinList, withPinnedAgent, withoutPinnedAgent } from '../shared/sidebarOrder';

const providerAdapters: Record<ProviderKind, ProviderAdapter> = { anthropic: anthropicAdapter, openai: openaiAdapter, xai: xaiAdapter, muse: museAdapter };
/** Runtimes that can connect to Relay's MCP server (and so get skills). API-key adapters can't yet. */
const RELAY_CAPABLE = new Set<Adapter>([codexAdapter, codexChatAdapter, claudeCodeAdapter, claudeChatAdapter]);
/** Subscription sign-in routes through the vendor's own agent; API-key mode calls the API directly. */
const accountAdapters: Partial<Record<ProviderKind, Adapter>> = { openai: codexChatAdapter, anthropic: claudeChatAdapter };

interface ActiveRun {
  id: string; abort: AbortController; toolAbort: AbortController; approvals: Map<string, (ok: boolean, remember?: boolean) => void>;
  /** Closes the assistant bubble that is streaming, so a view lands in order between text. */
  breakText?: () => void;
  /** Views being written (Claude Code streams render_ui), oldest first. Shown live, never saved; render_ui replaces one. */
  uiDrafts: Message[];
  /** 0 for a run the user started; n for a run answering a chain of n agent-to-agent messages. */
  depth: number;
  /** notify_user calls in this run (capped so an agent can't spam notifications). */
  notifications: number;
  /** Agents the user @mentioned for this run; asking them needs no extra approval. */
  mentioned: Set<string>;
  /** remember/update_memory/forget_memory calls in this run (capped so one turn can't flood memory). */
  memoryWrites: number;
  /** The agent waiting on this run's reply (message_agent); its final reply goes straight back. */
  caller?: AgentRef;
  peerRunOf?: Message['peerRunOf'];
}

/** user -> A -> B -> C: C answers but can't ask further, which also bounds agents bouncing work around. */
const MAX_AGENT_DEPTH = 2;
const AGENT_REPLY_LIMIT = 24000;
/** A report starts a turn for the receiving agent, so it stays under a message's limit. */
const REPORT_LIMIT = 15000;
/** message_agent's tool call gave up waiting; the other agent keeps working and reports back later. */
class HandedOff extends Error {}
const MAX_MEMORY_WRITES = 10;
const MEMORY_INSTRUCTIONS = [
  'Relay memory is shared by your Relay team across chats, tasks and runtimes. Relevant memories are listed in your instructions under "Relay memory" at the start of each turn.',
  "Call remember when you learn something that will still matter in later conversations: the user's preferences and corrections, decisions, project facts, people and how they work. Save one self-contained fact per call; skip one-off task details, things already in the project files, and anything secret.",
  'Before finishing each reply, check whether the user taught you a durable fact worth saving. If so, call remember now; do not wait for the user to ask. When the user explicitly asks you to remember something, save it before confirming. Only claim it was saved after a successful tool result; if saving fails, explain the failure.',
  "Use recall to look further. When a memory is outdated or wrong, fix it with update_memory or forget_memory; after relying on one, rate_memory. Don't tell the user about routine saves: Relay shows them a card.",
].join(' ');
/** When to keep talking to another agent and when to hand the work over so its owner talks to the user directly. */
const DELEGATION_INSTRUCTIONS = (user: string) => [
  `Use message_agent for a question whose answer you need to continue your own work. When ${user} asks you to give work to another agent, or the work belongs to that agent, use handoff_task: the receiving agent then owns it, works on it with ${user} in its own chat, and sends you a short report when it is done.`,
  "In a handoff, write what you know that the receiving agent doesn't (the request, constraints, decisions); don't restate its own findings back to it.",
].join(' ');
/** Tool names whose detail is a file path (Claude Code file tools, Codex file changes). Commands and tool arguments aren't. */
const FILE_TOOL = /^(Read|Edit|Write|MultiEdit|NotebookEdit|Edited files|create_file|edit_file|write_file)$/i;
const NOTIFY_INSTRUCTIONS = 'To ping or alert the user (when asked to, or when long work they are waiting on finishes), call the Relay tool notify_user. The user reads your chat in Relay, so do not use other notification tools.';

interface RunOutcome { queueRedirect?: boolean; outcome: 'done' | 'stopped' | 'error'; reply: string; error?: string }
/** A run started by another agent's message_agent call rather than by the user. */
/** `exchangeId`: the asking agent's "Checking with…" card, updated when the report arrives later. */
interface AgentCaller { agent: AgentRef; depth: number; signal: AbortSignal; exchangeId?: string }

interface QueuedHandoff {
  to: string;
  from: AgentRef;
  sessionId: string;
  exchangeId: string;
  prompt: string;
  depth: number;
}

export class Coordinator implements AgentToolHost {
  private openAIChanging = false;
  private openAIProbes = 0;
  state: AppState = loadState();
  private runs = new Map<string, ActiveRun>();
  /** Reports from agents that finished handed-over work, waiting for the receiving agent to be free. */
  private reports: { to: string; from: AgentRef; text: string }[] = [];
  /** Asynchronous task handoffs waiting for the receiving agent to become idle. */
  private handoffs: QueuedHandoff[] = [];
  private dispatching = new Set<string>();
  private preferQueue = new Set<string>();
  private queueRedirects = new Map<string, string>();
  private listeners = new Set<(e: AppEvent) => void>();
  readonly projects = new ProjectService({
    state: this.state,
    workspaceRoot: path.join(app.getPath('userData'), 'relay', 'project-workspaces'),
    changed: () => { this.tickets.detachRemovedProjects(); this.emit({ type: 'projects', projects: this.state.projects }); saveState(this.state, true); },
  });
  readonly tickets = new TicketService({
    state: this.state, load: loadTickets, save: saveTickets, backup: () => backupState('before-tickets'),
    changed: () => this.emit({ type: 'tickets', tickets: this.state.tickets }),
    projectsChanged: () => { this.emit({ type: 'projects', projects: this.state.projects }); saveState(this.state, true); },
  });
  readonly routines = new RoutineService({
    state: this.state,
    changed: () => { this.emit({ type: 'routines', routines: this.state.routines }); saveState(this.state, true); },
    busy: id => this.runs.has(id),
    run: (id, prompt) => this.execute(id, prompt),
    notice: (botId, text) => this.putMessage({ id: randomUUID(), botId, role: 'event', text, createdAt: Date.now() }),
  });
  async manageRoutine(botId: string, action: 'save' | 'pause' | 'resume' | 'delete', input?: RoutineInput, id?: string) {
    if (!this.runs.has(botId)) throw new Error('An active agent run is required.');
    const existing = id ? this.routines.owned(botId, id) : undefined;
    if (action === 'save') {
      const valid = validateRoutine(input!);
      await this.authorize(botId, `Allow ${this.bot(botId).name} to save a routine?`, `${valid.name}\n${triggerLabel(valid.trigger)}\n${valid.enabled ? 'Enabled' : 'Paused'}\n\n${valid.prompt}`);
      return this.routines.save(botId, valid, id);
    }
    if (!existing) throw new Error('Choose an existing routine.');
    await this.authorize(botId, `${action[0].toUpperCase() + action.slice(1)} routine "${existing.name}"?`, triggerLabel(existing.trigger));
    if (action === 'delete') this.routines.remove(existing.id);
    else this.routines.setEnabled(existing.id, action === 'resume');
    return { ok: true };
  }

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
    accessChanged: id => this.refreshTaskConfiguration(id, 'Extensions changed'),
    authorize: (id, title, detail, remember) => this.authorize(id, `${this.bot(id).name} wants to use ${title}`, detail, remember),
    botChanged: bot => this.putBot(bot),
    runSignal: id => {
      const run = this.runs.get(id);
      if (!run || run.abort.signal.aborted) throw new Error('An active agent run is required for this.');
      return AbortSignal.any([run.abort.signal, run.toolAbort.signal]);
    },
    notice: (id, text) => this.putMessage({ id: randomUUID(), botId: id, role: 'event', text, createdAt: Date.now(), runId: this.runs.get(id)?.id }),
  });
  constructor() {
    try { this.state.memoryCount = this.memory.count(); } catch (e) { console.error('Relay memory is unavailable:', e); }
  }
  closeMemory() { this.memoryStore?.close(); this.memoryStore = undefined; }

  private environments?: AgentEnvironments;
  setEnvironments(environments: AgentEnvironments) { this.environments = environments; }
  async environmentFiles(agentId: string, request: import('../shared/environmentFiles').EnvironmentFileRequest) {
    this.bot(agentId);
    if (!this.environments) throw new Error('Private workspaces are unavailable in this build.');
    return this.environments.files(agentId, request);
  }
  async environmentStatus(agentId: string) {
    this.bot(agentId);
    if (!this.environments) throw new Error('Agent environments are unavailable in this build.');
    return this.environments.status(agentId);
  }
  async environmentExec(agentId: string, command: string, timeoutMs?: number) {
    const bot = this.bot(agentId), run = this.runs.get(agentId);
    if (!run || run.abort.signal.aborted) throw new Error('An active agent run is required.');
    if (bot.permissions === 'read-only') throw new Error('This agent has read-only permissions.');
    if (!this.environments) throw new Error('Agent environments are unavailable in this build.');
    if (bot.permissions !== 'auto') await this.authorize(agentId, `${bot.name} wants to run a command in its environment`, command);
    if (this.runs.get(agentId) !== run) throw new Error('The agent run has ended.');
    const signal = AbortSignal.any([run.abort.signal, run.toolAbort.signal]);
    signal.throwIfAborted();
    return this.environments.exec(agentId, command, timeoutMs, signal);
  }
  private mcp?: RelayMcp;
  setMcp(mcp: RelayMcp) { this.mcp = mcp; }

  /** Intelligent UI host for Relay's MCP server: agents show interactive views in their own chat. */
  readonly ui: UiToolHost = {
    enabled: agentId => this.state.settings.intelligentUi !== false && this.state.bots.some(b => b.id === agentId),
    renderUi: (agentId, view) => {
      const run = this.runs.get(agentId);
      if (!run) throw new Error('Views can only be shown while you are answering the user.');
      // The draft this call streamed, if any: same title, else the oldest.
      const di = Math.max(0, run.uiDrafts.findIndex(d => d.ui?.title === view.title?.trim().slice(0, 80)));
      const [draft] = run.uiDrafts.splice(di, 1);
      let ui, old: Message | undefined;
      try {
        ui = validateUi(view);
        if (view.replaces) {
          old = this.state.messages[agentId]?.find(m => m.id === view.replaces!.trim() && m.role === 'ui' && m.ui);
          if (!old) throw new Error(`There is no earlier view with id "${view.replaces}" in this chat. Use the view id from that render_ui result, or leave replaces out to show a new view.`);
        }
      } catch (e) { if (draft) this.dropUiDraft(draft); throw e; }
      run.breakText?.();
      const id = draft?.id ?? randomUUID();
      this.putMessage({ id, botId: agentId, role: 'ui', text: ui.title, ui, createdAt: draft?.createdAt ?? Date.now(), runId: run.id });
      if (old) this.putMessage({ ...old, ui: { ...old.ui!, replacedBy: id } });
      return `Showing "${ui.title}" to the user now (view id: ${id}${old ? `; it replaces the earlier version` : ''}). Don't describe the view again; continue only if you have something to add.`;
    },
    showTable: (agentId, t) => {
      const run = this.runs.get(agentId);
      if (!run) throw new Error('Tables can only be shown while you are answering the user.');
      const table = validateTable(t);
      run.breakText?.();
      this.putMessage({ id: randomUUID(), botId: agentId, role: 'table', text: table.title, table, createdAt: Date.now(), runId: run.id });
      return `Showing the table "${table.title}" (${table.rows.length} rows). Don't repeat its contents; continue only if you have something to add.`;
    },
    showForm: (agentId, f) => {
      const run = this.runs.get(agentId);
      if (!run) throw new Error('Forms can only be shown while you are answering the user.');
      const form = validateForm(f);
      run.breakText?.();
      this.putMessage({ id: randomUUID(), botId: agentId, role: 'form', text: form.title, form, createdAt: Date.now(), runId: run.id });
      return "The form is showing. End your turn now; the answers arrive as the user's next message.";
    },
  };

  // ---- Guided setup ----

  readonly setupTools: SetupToolHost = {
    pending: agentId => this.state.bots.find(b => b.id === agentId)?.setup === 'pending',
    askUser: (agentId, q) => {
      const run = this.runs.get(agentId);
      if (!run) throw new Error('Questions can only be asked while you are answering the user.');
      const options = [...new Set(q.options.map(o => o.trim()).filter(Boolean))].slice(0, 6);
      if (!q.question.trim() || options.length < 2) throw new Error('Ask one question with at least two different options.');
      run.breakText?.();
      this.putMessage({ id: randomUUID(), botId: agentId, role: 'question', text: q.question.trim(), createdAt: Date.now(), runId: run.id,
        question: { question: q.question.trim(), options, ...(q.multi ? { multi: true } : {}) } });
      return 'The question is showing with tappable answers. End your turn now; the answer arrives as the user\'s next message.';
    },
    listCatalog: async agentId => {
      const bot = this.bot(agentId);
      const { installed, catalog } = await this.setupCandidates(bot);
      const line = (c: { key: string; name: string; description: string }) => `${c.key} | ${c.name} | ${c.description.replace(/\s+/g, ' ').slice(0, 200)}`;
      return [`You can take up to ${MAX_AGENT_SKILLS - (bot.skills?.length ?? 0)} skills.`, 'Installed in Relay:', ...(installed.length ? installed.map(line) : ['(none)']),
        'From catalog sources:', ...(catalog.length ? catalog.map(line) : ['(none)'])].join('\n');
    },
    proposeSetup: async (agentId, p) => {
      const bot = this.bot(agentId);
      if (bot.setup !== 'pending') throw new Error('Your setup is already done. The user can change it in your details.');
      if (!this.runs.has(agentId)) throw new Error('Propose your setup while you are answering the user.');
      const { installed, catalog } = await this.setupCandidates(bot);
      const byKey = new Map([...installed, ...catalog].map(c => [c.key, c]));
      const unknown = p.skills.filter(s => !byKey.has(s.key)).map(s => s.key);
      if (unknown.length) throw new Error(`Unknown skill keys: ${unknown.join(', ')}. Use keys from list_skill_catalog.`);
      const slots = MAX_AGENT_SKILLS - (bot.skills?.length ?? 0);
      const skills = [...new Map(p.skills.map(s => [s.key, s])).values()].slice(0, slots)
        .map(s => { const c = byKey.get(s.key)!; return { key: c.key, name: c.name, description: c.description, reason: s.reason.trim() }; });
      const setup: SetupProposal = { summary: p.summary.trim(), role: p.role.trim().slice(0, 80), instructions: p.instructions.trim().slice(0, 4000), skills, status: 'pending' };
      // A newer proposal replaces any earlier one that is still open.
      for (const m of this.state.messages[agentId] ?? []) if (m.role === 'setup' && m.setup?.status === 'pending') { m.setup.status = 'dismissed'; this.putMessage(m); }
      this.runs.get(agentId)?.breakText?.();
      this.putMessage({ id: randomUUID(), botId: agentId, role: 'setup', text: setup.summary, setup, createdAt: Date.now(), runId: this.runs.get(agentId)?.id });
      return 'Your proposed setup is showing in a card. The user can edit it and apply it; nothing changes until they do.';
    },
  };

  /** Skills a setup proposal may pick: installed ones the agent can use, and catalog entries not installed yet. */
  private async setupCandidates(bot: Bot) {
    const enabled = new Set(bot.skills ?? []);
    const installed = this.state.skills.filter(s => s.status === 'active' && !enabled.has(s.id) && (!s.ownerAgentId || s.ownerAgentId === bot.id))
      .map(s => ({ key: s.id, name: s.name, description: s.description }));
    let catalog: { key: string; name: string; description: string }[] = [];
    try { catalog = (await this.skills.getCatalog()).filter(c => !c.installedId).map(c => ({ key: c.key, name: c.name, description: c.description })); }
    catch { /* offline or no sources: installed skills only */ }
    return { installed, catalog };
  }

  private setupMessage(botId: string, messageId: string): { bot: Bot; message: Message & { setup: SetupProposal } } {
    const bot = this.bot(botId);
    const message = this.state.messages[botId]?.find(m => m.id === messageId);
    if (!message?.setup) throw new Error('Setup proposal not found');
    if (message.setup.status !== 'pending') throw new Error('This proposal was already handled.');
    return { bot, message: message as Message & { setup: SetupProposal } };
  }

  /** Applies an approved setup in one step: role, instructions and skills, then a fresh task that runs with them. */
  async applySetup(botId: string, messageId: string, approval: SetupApproval) {
    const { bot, message } = this.setupMessage(botId, messageId);
    if (this.runs.has(botId)) throw new Error(`Wait for ${bot.name} to finish its reply, then apply the setup.`);
    const title = approval.role.trim().slice(0, 80);
    const keys = [...new Set(approval.skillKeys)].filter(k => message.setup.skills.some(s => s.key === k));
    if ((bot.skills?.length ?? 0) + keys.length > MAX_AGENT_SKILLS) throw new Error(`An agent can have up to ${MAX_AGENT_SKILLS} skills. Untick some first.`);
    if (title) {
      const priorPermissions = bot.permissions;
      let role = this.state.roles.find(r => roleTitleKey(r.title) === roleTitleKey(title));
      role ??= this.saveRole({ title, instructions: '', defaultSkills: [], permissions: priorPermissions ?? 'standard', handoffTargets: [] }, undefined, true);
      // The role is a label here: its runtime/model never apply to an existing agent, and the proposal's instructions are the agent's own.
      // Preserve an existing custom permission setting (such as Auto) unless the matched role specifically requires read-only.
      this.applyRole(bot, role, false);
      // Matching a starter title must not stack that template's brief on top of the proposal.
      if (bot.role) bot.role.instructions = '';
      if (priorPermissions === 'auto' && role.permissions === 'standard') {
        bot.permissions = 'auto';
        if (bot.role) bot.role.permissions = 'auto';
      }
    }
    bot.instructions = approval.instructions.trim().slice(0, 4000);
    const failed: string[] = [];
    for (const key of keys) {
      try {
        if (this.state.skills.some(s => s.id === key)) this.skills.setAgentSkill(botId, key, true);
        else await this.skills.installCatalog(key, botId);
      } catch { failed.push(message.setup.skills.find(s => s.key === key)?.name ?? key); }
    }
    bot.setup = 'done';
    this.skills.cancelScout(botId);
    message.setup.status = 'applied';
    this.putMessage(message);
    this.startTask(botId, false, undefined, false); // the setup message below says what happened
    const added = keys.length - failed.length;
    this.putMessage({ id: randomUUID(), botId, role: 'event', createdAt: Date.now(),
      text: `${bot.name} is set up${title ? ` as ${title}` : ''}${added ? ` with ${added} skill${added === 1 ? '' : 's'}` : ''}.${failed.length ? ` Couldn't add: ${failed.join(', ')}.` : ''} Change any of it in the agent's details.` });
    this.putBot(bot);
  }

  dismissSetup(botId: string, messageId: string) {
    const { bot, message } = this.setupMessage(botId, messageId);
    message.setup.status = 'dismissed';
    bot.setup = 'done';
    this.putMessage(message);
    this.putBot(bot);
    this.putMessage({ id: randomUUID(), botId, role: 'event', createdAt: Date.now(), text: `Setup skipped. You can give ${bot.name} a role, instructions and skills in its details.` });
  }

  // ---- Relay Memory ----

  private memoryStore?: MemoryStore;
  /** Opened on first use: %APPDATA%\Relay\relay\memory.db. */
  get memory(): MemoryStore {
    return this.memoryStore ??= new MemoryStore(path.join(app.getPath('userData'), 'relay', 'memory.db'));
  }
  private memoryEnabled() { return this.state.settings.memory !== false; }
  private memoryChanged() {
    this.state.memoryCount = this.memory.count();
    this.emit({ type: 'memories', count: this.state.memoryCount });
  }
  /** The run a memory write belongs to; writes need one so the card lands in the chat the user is watching. */
  private memoryRun(agentId: string): ActiveRun {
    if (!this.memoryEnabled()) throw new Error('Relay memory is turned off.');
    const run = this.runs.get(agentId);
    if (!run || run.abort.signal.aborted) throw new Error('Memories can only be changed while you are answering.');
    if (run.memoryWrites >= MAX_MEMORY_WRITES) throw new Error(`You already changed ${MAX_MEMORY_WRITES} memories this turn. Save only what matters most.`);
    return run;
  }
  /** A fact the agent may see: shared, or private to itself. */
  private visibleFact(agentId: string, id: number): MemoryFact {
    const fact = this.memory.get(id);
    if (!fact || (fact.private && fact.authorId !== agentId)) throw new Error(`There's no memory #${id}. Use recall to find the right id.`);
    return fact;
  }
  /** The user's memories (written or pinned by them) are theirs to change. */
  private agentEditable(agentId: string, id: number): MemoryFact {
    const fact = this.visibleFact(agentId, id);
    if (!fact.authorId || fact.pinned || fact.userEdited) throw new Error('The user wrote, edited or pinned this memory, so only they can change it. Tell them what should change.');
    return fact;
  }
  private memoryCard(agentId: string, run: ActiveRun, note: MemoryNote) {
    run.memoryWrites++;
    run.breakText?.();
    this.putMessage({ id: randomUUID(), botId: agentId, role: 'memory', text: note.content, memory: note, createdAt: Date.now(), runId: run.id });
    this.memoryChanged();
  }
  private static describeFact(f: MemoryFact, agentId: string) {
    const by = !f.authorId ? 'written by the user' : f.authorId === agentId ? 'saved by you' : `saved by ${f.authorName ?? 'another agent'}`;
    return `#${f.id} [${f.category}${f.pinned ? ', pinned' : ''}${f.private ? ', private' : ''}] ${f.content} (${by}, trust ${f.trust.toFixed(2)}, updated ${new Date(f.updatedAt).toISOString().slice(0, 10)})`;
  }

  /** What an agent is told it remembers at the start of a turn (pinned + most relevant to the prompt). */
  private memoryContext(bot: Bot, prompt: string): string {
    if (!this.memoryEnabled()) return '';
    let facts: MemoryFact[];
    try { facts = this.memory.relevant(prompt, bot.id); } catch { return ''; }
    if (!facts.length) return '';
    return ['Relay memory (saved earlier by you, the user or your team; may be outdated, so check anything important):',
      ...facts.map(f => `- #${f.id} ${f.content}${f.authorId ? '' : ' (from the user)'}`)].join('\n');
  }

  readonly memoryTools: MemoryToolHost = {
    enabled: agentId => this.memoryEnabled() && this.state.bots.some(b => b.id === agentId),
    remember: (agentId, p) => {
      const run = this.memoryRun(agentId);
      const bot = this.bot(agentId);
      const { fact, duplicate } = this.memory.add({ content: p.content, category: p.category, about: p.about, private: p.private, authorId: agentId, authorName: bot.name });
      if (duplicate) return `Already remembered as #${fact.id}: "${fact.content}". Use update_memory if it needs changing.`;
      this.memoryCard(agentId, run, { action: 'saved', factId: fact.id, content: fact.content, category: fact.category, private: fact.private });
      return `Saved as memory #${fact.id}${fact.private ? ' (private to you)' : ''}. The user sees a card and can undo it.`;
    },
    recall: (agentId, p) => {
      if (!this.memoryEnabled()) throw new Error('Relay memory is turned off.');
      const limit = p.limit ?? 10;
      const facts = p.about?.trim() ? this.memory.about(p.about, { viewerId: agentId, limit }) : this.memory.search(p.query ?? '', { viewerId: agentId, limit });
      this.memory.markUsed(facts.map(f => f.id));
      if (!facts.length) return p.about ? `No memories about "${p.about}".` : 'No matching memories.';
      return facts.map(f => Coordinator.describeFact(f, agentId)).join('\n');
    },
    updateMemory: (agentId, p) => {
      const run = this.memoryRun(agentId);
      const before = this.agentEditable(agentId, p.id);
      const fact = this.memory.update(p.id, { content: p.content });
      this.memoryCard(agentId, run, { action: 'updated', factId: fact.id, content: fact.content, category: fact.category, private: fact.private, before, reason: p.reason.trim().slice(0, 300) || undefined });
      return `Updated memory #${fact.id}. The user sees the change and can undo it.`;
    },
    forgetMemory: (agentId, p) => {
      const run = this.memoryRun(agentId);
      const before = this.agentEditable(agentId, p.id);
      this.memory.remove(p.id);
      this.memoryCard(agentId, run, { action: 'forgot', factId: before.id, content: before.content, category: before.category, private: before.private, before, reason: p.reason.trim().slice(0, 300) || undefined });
      return `Forgot memory #${before.id}.`;
    },
    rateMemory: (agentId, p) => {
      if (!this.memoryEnabled()) throw new Error('Relay memory is turned off.');
      this.visibleFact(agentId, p.id);
      const fact = this.memory.feedback(p.id, p.helpful);
      return `Thanks. Memory #${fact.id} trust is now ${fact.trust.toFixed(2)}.`;
    },
  };

  listMemories(query?: string): MemoryFact[] { return this.memory.list(typeof query === 'string' ? query.slice(0, 200) : ''); }

  /** The user adds or edits a memory from Settings > Memory. */
  saveMemory(input: MemoryInput, id?: number): MemoryFact {
    if (!input || typeof input.content !== 'string') throw new Error('Write the memory.');
    if (!(MEMORY_CATEGORIES as readonly string[]).includes(input.category)) throw new Error('Choose a category.');
    let fact: MemoryFact;
    if (id !== undefined) fact = this.memory.update(id, { content: input.content, category: input.category, pinned: !!input.pinned, private: !!input.private }, true);
    else {
      const added = this.memory.add({ content: input.content, category: input.category, pinned: !!input.pinned });
      if (added.duplicate) throw new Error(`Memory #${added.fact.id} already says that.`);
      fact = added.fact;
    }
    this.memoryChanged();
    return fact;
  }

  deleteMemory(id: number) { this.memory.remove(id); this.memoryChanged(); }
  clearMemories() { this.memory.clear(); this.memoryChanged(); }

  /** Reverts what a memory card did. */
  undoMemory(botId: string, messageId: string) {
    const m = this.state.messages[botId]?.find(x => x.id === messageId && x.role === 'memory');
    const note = m?.memory;
    if (!m || !note || note.undone) return;
    if (note.action === 'saved') this.memory.remove(note.factId);
    else if (note.before) {
      if (note.action === 'updated' && this.memory.get(note.factId)) this.memory.update(note.factId, { content: note.before.content, category: note.before.category });
      else this.memory.restore(note.before);
    }
    m.memory = { ...note, undone: true };
    this.putMessage(m);
    this.memoryChanged();
  }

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

  /** Where Auto may change files without asking: the working folder plus folders the user allowed for the current task. */
  private writableFolders(bot: Bot): string[] {
    return [this.workingFolder(bot), ...(activeSession(bot).folders ?? [])];
  }

  /** Lets the agent change files in `folder` for the rest of its current task; a new task starts without it. */
  private grantFolder(bot: Bot, folder: string) {
    const session = activeSession(bot);
    session.folders = [...(session.folders ?? []).filter(f => !insideFolder(folder, f)), folder];
    this.putBot(bot);
    this.putMessage({ id: randomUUID(), botId: bot.id, role: 'event', createdAt: Date.now(),
      text: `${bot.name} can change files in ${folder} for this task without asking. Risky commands still ask.` });
  }

  /** The use_folder tool: an agent asks once to work in a folder for its current task, instead of the user approving every change there. */
  async useFolder(agentId: string, requested: string, reason: string): Promise<string> {
    const bot = this.bot(agentId);
    if (bot.permissions === 'read-only') throw new Error("You have read-only permissions, so you can't change files in any folder.");
    if (typeof requested !== 'string' || !path.isAbsolute(requested)) throw new Error('Give the absolute path of the folder.');
    let folder: string;
    try { folder = realFolderPath(requested); } catch { throw new Error(`${requested} doesn't exist.`); }
    if (!fs.statSync(folder).isDirectory()) throw new Error(`${requested} is a file. Give the folder that holds the work, usually the repository root.`);
    folder = suggestedFolder(folder);
    if (tooBroad(folder)) throw new Error(`${folder} is too broad to allow. Ask for the specific project or repository folder.`);
    if (this.writableFolders(bot).some(f => insideFolder(f, folder))) return `You can already change files in ${folder} for this task.`;
    if (bot.permissions !== 'auto') return `Your permissions ask ${this.state.settings.userName || 'the user'} before every change anyway, so there's nothing to allow. Work in ${folder} with absolute paths.`;
    await this.authorize(agentId, `${bot.name} wants to work in ${path.basename(folder)} for this task`,
      `${folder}\n\n${reason.trim() || 'No reason given.'}\n\nWhile this task is open, ${bot.name} can change files there without asking. Risky commands still ask.`);
    this.grantFolder(bot, folder);
    return `Approved. For the rest of this task you can change files in ${folder} without approval prompts. Your shell still starts in your working folder, so use absolute paths or cd there.`;
  }

  /** Looks up a stored view for the relay-ui: scheme, with the agent's accent as a hex color. */
  findUiView(messageId: string) {
    for (const [botId, list] of Object.entries(this.state.messages)) {
      const m = list.find(x => x.id === messageId && x.role === 'ui' && x.ui);
      if (m) return { ui: m.ui!, accent: this.uiAccent(botId) };
    }
    return undefined;
  }

  uiAccent(botId: string) {
    const color = this.state.bots.find(b => b.id === botId)?.avatar.color;
    return color ? accentHex(color) : undefined;
  }

  private dropUiDraft(m: Message) { this.emit({ type: 'message-removed', botId: m.botId, messageId: m.id }); }

  onEvent(l: (e: AppEvent) => void) { this.listeners.add(l); return () => this.listeners.delete(l); }

  /** Runs a single prompt through the agent's runtime, outside its chat session (no tools, no session). */
  async oneShot(bot: Bot, prompt: string): Promise<string> {
    if (usesChatGPT(bot, this.state) && this.openAIChanging) throw new Error('Finish connecting ChatGPT before starting work.');
    const probe: Bot = { ...bot, cwd: this.workingFolder(bot), sessionRef: undefined, instructions: 'You help configure an AI agent. Answer exactly in the format requested.' };
    // Use the chat flavor of the agent's runtime so a one-off question can't touch files.
    const adapter = bot.runtime === 'claude-code' ? claudeChatAdapter : bot.runtime === 'codex' ? codexChatAdapter : this.adapterFor(bot);
    const kind = bot.runtime === 'codex' || bot.runtime === 'claude-code' ? undefined : bot.runtime;
    let out = '';
    const probeUsesChatGPT = usesChatGPT(bot, this.state);
    if (probeUsesChatGPT) this.openAIProbes++;
    try {
    await adapter.run({
      bot: probe, history: [], prompt, signal: new AbortController().signal, ephemeral: true,
      registrationId: usesChatGPT(bot, this.state) ? this.state.accounts.openai.registrationId : undefined,
      emit: e => { if (e.type === 'text-delta') out += e.text; },
      requestApproval: async () => false,
      provider: kind ? this.state.providers[kind] : undefined,
      apiKey: kind ? getKey(kind) : undefined,
    });
    return out;
    } finally { if (probeUsesChatGPT) this.openAIProbes--; }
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
    const run = this.runs.get(m.botId);
    // New run output, including notices from tool hosts that don't supply a run id. Never retag old cards.
    if (run && m.role !== 'user' && (m.runId === run.id || (i < 0 && !m.runId))) {
      m.runId ??= run.id;
      if (run.peerRunOf) m.peerRunOf = run.peerRunOf;
    }
    if (i >= 0) list[i] = m; else list.push(m);
    if (m.approval) {
      const n = this.state.notifications.find(n => n.messageId === m.id && n.kind === 'approval');
      if (n) { n.approval = { ...m.approval }; this.publishNotifications(); }
      else if (m.approval.status === 'pending') this.addNotification({
        kind: 'approval', botId: m.botId, agentName: this.bot(m.botId).name,
        title: m.approval.title, body: m.approval.detail, createdAt: m.createdAt,
        messageId: m.id, sessionId: m.sessionId, approval: { ...m.approval },
      });
    }
    this.emit({ type: 'message', message: m });
    this.persist();
  }

  /** Whether the agent's runtime connects to Relay's MCP server (message_agent, send_report, notify_user...). */
  private hasRelayTools(bot: Bot): boolean {
    return !!this.mcp && RELAY_CAPABLE.has(this.adapterFor(bot));
  }

  private adapterFor(bot: Bot): Adapter {
    if (bot.runtime === 'codex') return codexAdapter;
    if (bot.runtime === 'claude-code') return claudeCodeAdapter;
    const viaAccount = accountAdapters[bot.runtime];
    return viaAccount && (this.state.providers[bot.runtime].authMode ?? 'account') === 'account' ? viaAccount : providerAdapters[bot.runtime];
  }

  private setAccount(kind: 'openai' | 'anthropic', status: AppState['accounts']['openai']) {
    const changed = kind === 'openai' && this.state.accounts.openai.registrationId !== status.registrationId;
    this.state.accounts = { ...this.state.accounts, [kind]: status };
    if (changed) for (const bot of this.state.bots) if (usesChatGPT(bot, this.state)) this.pauseQueue(bot, 'ChatGPT account changed; review queued messages');
    this.emit({ type: 'accounts', accounts: this.state.accounts });
    return status;
  }

  async refreshAccounts() {
    if (this.openAIChanging) return this.state.accounts;
    const [openai, anthropic] = await Promise.all([readOpenAIAccount(), readClaudeAccount()]);
    this.setAccount('openai', openai); this.setAccount('anthropic', anthropic);
    return this.state.accounts;
  }

  private assertOpenAIIdle() {
    if (this.openAIChanging) throw new Error('Finish or cancel the current ChatGPT connection change.');
    if (this.openAIProbes) throw new Error('Wait for Relay to finish its ChatGPT configuration request.');
    for (const bot of this.state.bots) if (usesChatGPT(bot, this.state)) this.idle(bot.id);
  }

  async signInOpenAI(openUrl: (url: string) => void, add = false) {
    this.assertOpenAIIdle(); this.openAIChanging = true;
    const previous = this.state.accounts.openai;
    this.setAccount('openai', { ...this.state.accounts.openai, pending: true, detail: 'Finish signing in in your browser…' });
    try {
      return this.setAccount('openai', await (add ? addOpenAIAccount(openUrl) : signInOpenAI(openUrl)));
    } catch (e) {
      return this.setAccount('openai', { ...previous, pending: false, detail: (e as Error).message });
    } finally { this.openAIChanging = false; }
  }

  async signOutOpenAI() {
    this.assertOpenAIIdle(); this.openAIChanging = true;
    try { return this.setAccount('openai', await signOutOpenAI()); }
    finally { this.openAIChanging = false; }
  }
  async selectOpenAIAccount(id: string) {
    this.assertOpenAIIdle(); this.openAIChanging = true;
    try { return this.setAccount('openai', await selectOpenAIAccount(id)); }
    finally { this.openAIChanging = false; }
  }
  cancelOpenAISignIn() { cancelOpenAISignIn(); }

  async detectRuntimes() {
    const [codex, claudeCode] = await Promise.all([detectCodex(), detectClaudeCode()]);
    this.state.runtimes = { codex, claudeCode };
    this.emit({ type: 'runtimes', runtimes: this.state.runtimes });
    return this.state.runtimes;
  }

  createBot(init: NewAgentInit = {}): Bot {
    this.projects.assertAgentName(init.name?.trim().slice(0, 40) || 'New Agent');
    const now = Date.now();
    const used = new Set(this.state.bots.map(b => b.avatar.color));
    // Grok Bot starts new Bots as a blue hex; later Bots take the next unused color.
    const order: AvatarColor[] = ['blue', 'orange', 'green', 'violet', 'cyan', 'red', 'magenta', 'yellow', 'brown'];
    const color = order.find(c => !used.has(c)) ?? 'blue';
    if (init.avatar && !(AVATAR_COLORS as readonly string[]).includes(init.avatar.color) && !isHexColor(init.avatar.color)) throw new Error('Invalid avatar color');
    if (init.avatar && !(AVATAR_SHAPES as readonly string[]).includes(init.avatar.shape)) throw new Error('Invalid avatar shape');
    const role = init.roleId ? this.state.roles.find(r => r.id === init.roleId) : undefined;
    if (init.roleId && !role) throw new Error('Role not found');
    const runtime = init.runtime ?? role?.preferredRuntime ?? (this.state.runtimes.claudeCode.available ? 'claude-code' : this.state.runtimes.codex.available ? 'codex' : 'anthropic');
    const bot: Bot = {
      id: randomUUID(), name: init.name?.trim().slice(0, 40) || 'New Agent', label: '', avatar: init.avatar ?? { shape: DEFAULT_AVATAR_SHAPE, color },
      runtime, cwd: init.cwd || undefined, status: 'idle', unread: false, createdAt: now, lastActivityAt: now,
    };
    // Applied before the first session exists, so a new agent starts with its role instead of a "Role changed" continuation.
    if (role) {
      this.applyRole(bot, role, true);
      if (init.runtime) bot.runtime = init.runtime;
    }
    // A model picked in the new-agent flow wins over the role's preference.
    if (init.model !== undefined) bot.model = typeof init.model === 'string' && init.model.trim() ? init.model.trim().slice(0, 200) : undefined;
    // Guided setup needs Relay's tools, which API-key agents don't have yet; they get the normal greeting.
    const setup = !!init.setup && RELAY_CAPABLE.has(this.adapterFor(bot));
    if (setup) bot.setup = 'pending';
    this.state.bots.unshift(bot);
    this.state.messages[bot.id] = [];
    initializeSessions(this.state);
    this.putBot(bot);
    if (setup) {
      void this.execute(bot.id, setupKickoff(bot, this.state.settings.userName), { kickoff: true }).catch(e =>
        this.putMessage({ id: randomUUID(), botId: bot.id, role: 'error', text: `Setup couldn't start: ${(e as Error).message}`, createdAt: Date.now() }));
      return bot;
    }
    // Claude Code / Codex resume a vendor session and never see Relay history, so a fake first-person
    // greeting would be words the model did not say. API adapters replay history, so they get a real bubble.
    if (RELAY_CAPABLE.has(this.adapterFor(bot))) {
      this.putMessage({ id: randomUUID(), botId: bot.id, role: 'event', text: `${bot.name} is ready.`, createdAt: now });
    } else {
      const who = this.state.settings.userName ? `Hey ${this.state.settings.userName}, ` : 'Hey, ';
      const as = role ? `, your new ${role.title}` : '';
      this.putMessage({ id: randomUUID(), botId: bot.id, role: 'assistant', text: `${who}I'm ${bot.name}${as}, glad to be on the team! What would you like me to help you with?`, createdAt: now });
    }
    if (role) this.skills.scheduleScout(bot.id);
    return bot;
  }

  /** Keep the current task when the fingerprint differs only by permission mode. Queued messages for that task follow. */
  private adoptPermissions(bot: Bot): boolean {
    const session = activeSession(bot);
    const next = configuration(bot, this.state);
    if (!permissionsOnlyChange(session.configuration, next)) return false;
    const previous = session.configuration;
    session.configuration = next;
    for (const item of bot.queue ?? []) {
      if (item.sessionId !== session.id) continue;
      if (item.configuration !== previous && !permissionsOnlyChange(item.configuration, next)) continue;
      item.configuration = next;
      if (item.error?.includes('configuration changed')) delete item.error;
    }
    return true;
  }

  updateBot(botId: string, patch: Partial<Omit<Bot, 'id' | 'createdAt'>>) {
    const bot = this.bot(botId);
    if (patch.name !== undefined) this.projects.assertAgentName(patch.name);
    if (['sessions', 'activeSessionId', 'sessionRef', 'memoryNotes', 'mcpConnectionIds', 'appGrants'].some(k => k in patch)) throw new Error('Use task controls to change context.');
    if ('role' in patch || 'roleSkillIds' in patch) throw new Error('Use the role picker to change roles.');
    if (patch.permissions !== undefined && !(PERMISSION_MODES as readonly string[]).includes(patch.permissions)) throw new Error('Invalid permissions');
    const instructionsChanged = patch.instructions !== undefined && patch.instructions !== bot.instructions;
    const configChanged = ['label', 'runtime', 'model', 'instructions', 'permissions', 'cwd'].some(k => k in patch && patch[k as keyof typeof patch] !== bot[k as keyof Bot]);
    if (configChanged && this.runs.has(botId)) throw new Error('Stop this agent before changing its configuration.');
    if (patch.label !== undefined && patch.label.trim() !== bot.label.trim()) {
      const title = patch.label.trim();
      if (title.length > 80) throw new Error('Role titles must be 80 characters or fewer.');
      const priorPermissions = patch.permissions ?? bot.permissions;
      let role = this.state.roles.find(r => roleTitleKey(r.title) === roleTitleKey(title));
      const createdAdHoc = !!(title && !role);
      if (title && !role) role = this.saveRole({ title, instructions: '', defaultSkills: [], permissions: priorPermissions ?? 'standard', handoffTargets: [] }, undefined, true);
      this.assignRole(botId, role?.id ?? null);
      if ((createdAdHoc || role?.adHoc || !role) && priorPermissions) {
        bot.permissions = priorPermissions;
        if (bot.role) bot.role.permissions = priorPermissions;
      }
      patch = { ...patch, label: bot.label };
    }
    // Colors end up in CSS; accept only the presets or a strict #rrggbb.
    if (patch.avatar && !(AVATAR_COLORS as readonly string[]).includes(patch.avatar.color) && !isHexColor(patch.avatar.color)) {
      throw new Error('Invalid avatar color');
    }
    if (patch.avatar && !(AVATAR_SHAPES as readonly string[]).includes(patch.avatar.shape)) throw new Error('Invalid avatar shape');
    if (patch.pinned !== undefined && typeof patch.pinned !== 'boolean') throw new Error('Invalid pinned value.');
    if (patch.pinned !== undefined) this.setAgentPinned(botId, patch.pinned);
    const runtimeChanged = patch.runtime && patch.runtime !== bot.runtime;
    const renamed = patch.name !== undefined && patch.name !== bot.name;
    const relabeled = patch.label !== undefined && patch.label.trim() !== '' && patch.label.trim() !== bot.label.trim();
    Object.assign(bot, patch);
    if (patch.permissions !== undefined && bot.role) bot.role = { ...bot.role, permissions: patch.permissions };
    if (runtimeChanged && !('model' in patch)) bot.model = undefined;
    if (configChanged && activeSession(bot).configuration !== configuration(bot, this.state)) {
      if (this.adoptPermissions(bot)) this.putMessage({ id: randomUUID(), botId, role: 'event', text: permissionEvent(bot.permissions), createdAt: Date.now() });
      else this.startTask(botId, true, 'Agent configuration changed');
    }
    // Permission choices must survive a restart even while other agents keep the normal save debounce busy.
    if (patch.permissions !== undefined) saveState(this.state, true);
    this.putBot(bot);
    if (renamed) this.putMessage({ id: randomUUID(), botId, role: 'event', text: `Renamed to ${bot.name}`, createdAt: Date.now() });
    // A new role means the agent should look for skills that fit it.
    if (relabeled || (instructionsChanged && bot.label.trim())) this.skills.scheduleScout(botId);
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
    if (!(PERMISSION_MODES as readonly string[]).includes(input.permissions)) throw new Error('Invalid permissions');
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
    this.applyRole(bot, role, false);
    this.refreshTaskConfiguration(botId, 'Role changed');
    if (role?.preferredRuntime && (role.preferredRuntime !== bot.runtime || role.preferredModel !== bot.model)) {
      const suggested = engineLabel({ runtime: role.preferredRuntime, model: role.preferredModel });
      this.putMessage({ id: randomUUID(), botId, role: 'event', text: `${role.title} suggests ${suggested}. ${bot.name} stays on ${engineLabel(bot)}; use Change model in the agent's details to switch.`, createdAt: Date.now() });
    }
    bot.skillSuggestions = [];
    bot.skillScout = undefined;
    this.skills.cancelScout(botId);
    this.putBot(bot);
    if (role) this.skills.scheduleScout(botId);
    return bot;
  }

  /** Copies a role's snapshot, skills and permissions onto an agent (no session or scout side effects). Its runtime/model
   * defaults apply only to a new agent (`engine`); switching an existing agent's model is the user's explicit choice. */
  private applyRole(bot: Bot, role: RoleTemplate | undefined, engine: boolean) {
    const skills = this.skills.skillsForRole(bot, role?.defaultSkills ?? []);
    const keepPermissions = !role ? (bot.permissions ?? 'standard')
      : (!engine && bot.permissions === 'auto' && role.permissions === 'standard') ? 'auto'
      : role.permissions;
    bot.role = role ? { ...structuredClone(role), permissions: keepPermissions } : undefined;
    bot.label = role?.title ?? '';
    bot.skills = skills.skills;
    bot.roleSkillIds = skills.inherited;
    bot.permissions = keepPermissions;
    if (engine && role?.preferredRuntime) bot.runtime = role.preferredRuntime;
    if (engine && role) bot.model = role.preferredModel;
  }

  /** The primary agent's id, if it still exists. */
  private get primaryId(): string | undefined {
    const id = this.state.settings.primaryAgentId;
    return id && this.state.bots.some(b => b.id === id) ? id : undefined;
  }

  setPrimaryAgent(botId: string) {
    const bot = this.bot(botId);
    if (this.primaryId !== botId) {
      this.updateSettings({ primaryAgentId: botId, primaryIntroSeen: true });
      this.putMessage({ id: randomUUID(), botId, role: 'event', text: `${bot.name} is now your primary agent`, createdAt: Date.now() });
    }
    // Grok Bot's ensurePinnedAgent: the primary Bot is added to the pin list (appended if it isn't already there).
    this.setAgentPinned(botId, true);
  }

  /** Grok Bot's "Create primary Bot": a fresh agent (black blob, like Grok's default) made primary. */
  createPrimaryAgent(): Bot {
    const taken = new Set(this.state.bots.map(b => b.name.trim().toLowerCase()));
    let name = 'Relay Agent';
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `Relay Agent ${n}`;
    const bot = this.createBot({ name, avatar: { shape: DEFAULT_AVATAR_SHAPE, color: 'black' } });
    this.setPrimaryAgent(bot.id);
    return bot;
  }

  deleteBot(botId: string) {
    // Grok Bot offers "Replace with different Bot" instead of deleting the primary Bot.
    if (this.primaryId === botId) throw new Error(`Choose a different primary agent before deleting ${this.bot(botId).name}.`);
    this.skills.cancelScout(botId);
    this.routines.removeAgent(botId);
    this.interrupt(botId);
    this.state.bots = this.state.bots.filter(b => b.id !== botId);
    delete this.state.messages[botId];
    this.setPinnedIds(withoutPinnedAgent(this.state.settings.pinnedAgentIds, botId));
    for (const n of this.state.notifications) if (n.botId === botId && n.approval?.status === 'pending') n.approval.status = 'expired';
    this.publishNotifications();
    this.emit({ type: 'bot-removed', botId });
    this.persist();
  }

  markRead(botId: string) {
    const bot = this.bot(botId);
    this.routines.markRead(botId);
    if (bot.unread) { bot.unread = false; this.putBot(bot); }
  }

  private idle(botId: string) {
    if (this.runs.has(botId)) throw new Error('Stop this agent before changing tasks or context.');
    return this.bot(botId);
  }

  /** Refresh tools/instructions while keeping the visible task and its transcript. */
  private refreshTaskConfiguration(botId: string, reason: string) {
    const bot = this.idle(botId);
    const session = activeSession(bot);
    const previous = session.configuration;
    session.configuration = configuration(bot, this.state);
    // Start a fresh runtime thread with recoveryContext from this same task.
    bot.sessionRef = undefined;
    delete session.sessionRef;
    for (const item of bot.queue ?? []) {
      if (item.sessionId === session.id && item.configuration === previous) item.configuration = session.configuration;
    }
    this.putBot(bot);
    this.putMessage({ id: randomUUID(), botId, role: 'event', text: `${reason}. Continuing in this task.`, createdAt: Date.now() });
  }

  resetSession(botId: string) { this.startTask(botId, false); }

  startTask(botId: string, carryContext: boolean, reason?: string, announce = true) {
    const bot = this.idle(botId);
    const previous = activeSession(bot);
    const history = (this.state.messages[botId] ?? []).filter(m => m.sessionId === previous.id);
    const checkpoint = carryContext ? structuredClone(previous.checkpoint) : emptyCheckpoint();
    if (carryContext && !checkpoint.objective) checkpoint.objective = history.find(m => m.role === 'user')?.text.slice(0, 2000) ?? '';
    // A different runtime/model starts from the checkpoint alone: the old model's words (e.g. "I'm Codex") would read as
    // the new model's own. The setup (role, instructions, skills, memories, connectors, project workspace) still carries.
    const engineChanged = carryContext && engineOf(previous.configuration) !== engineOf(configuration(bot, this.state));
    const session: TaskSession = { id: randomUUID(), title: carryContext ? previous.title : 'New task', createdAt: Date.now(),
      parentId: carryContext ? previous.id : undefined, configuration: configuration(bot, this.state), checkpoint,
      projectId: previous.projectId, workspace: carryContext ? previous.workspace : undefined,
      carryover: carryContext && !engineChanged ? recentExcerpts(history, bot.name) || previous.carryover : '' };
    this.pauseQueue(bot, 'The task changed');
    bot.sessions!.push(session); bot.activeSessionId = session.id; bot.sessionRef = undefined;
    session.configuration = configuration(bot, this.state);
    this.putBot(bot);
    if (announce) this.putMessage({ id: randomUUID(), botId, role: 'event', text: engineChanged
      ? `Now on ${engineLabel(bot)}. Continued in a new session from the task checkpoint; the earlier conversation stays in Task sessions and isn't carried over.`
      : reason ? `${reason}. Continued in a new session with a checkpoint and recent excerpts.`
      : carryContext ? 'Continued in a new session with a checkpoint and recent excerpts.' : 'New task started. Earlier task conversations are not included.', createdAt: Date.now() });
  }

  switchTask(botId: string, sessionId: string) {
    const bot = this.idle(botId);
    const session = bot.sessions?.find(s => s.id === sessionId);
    if (!session) throw new Error('Task not found for this agent');
    if (bot.activeSessionId !== session.id) this.pauseQueue(bot, 'The task changed');
    bot.activeSessionId = session.id; bot.sessionRef = session.sessionRef;
    if (usesChatGPT(bot, this.state) && session.runtimeBinding && session.runtimeBinding.registrationId !== this.state.accounts.openai.registrationId) {
      this.putBot(bot); return; // Read historical tasks without sending their context under another identity.
    }
    if (session.configuration !== configuration(bot, this.state)) {
      if (this.adoptPermissions(bot)) {
        this.putBot(bot);
        this.putMessage({ id: randomUUID(), botId, role: 'event', text: permissionEvent(bot.permissions), createdAt: Date.now() });
      } else this.startTask(botId, true, 'Agent configuration has changed since this task');
    } else this.putBot(bot);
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

  interrupt(botId: string) { this.queueRedirects.delete(botId); const bot = this.bot(botId); try { this.pauseQueue(bot, 'Stopped'); } finally { this.runs.get(botId)?.abort.abort(); } }

  private publishNotifications() {
    this.emit({ type: 'notifications', notifications: this.state.notifications });
    this.persist();
  }

  private addNotification(input: Omit<RelayNotification, 'id'>) {
    const n = { ...input, id: randomUUID() };
    this.state.notifications.push(n);
    this.publishNotifications();
    this.emit({ type: 'notify', botId: n.botId, title: n.kind === 'approval' ? n.agentName + ' needs approval' : n.agentName, body: n.title, notificationId: n.id });
    return n;
  }

  markNotificationRead(id?: string) {
    for (const n of this.state.notifications) if ((!id || n.id === id) && !n.readAt) n.readAt = Date.now();
    this.publishNotifications();
  }

  dismissNotification(id: string) {
    const n = this.state.notifications.find(n => n.id === id);
    if (!n || n.approval?.status === 'pending') return;
    n.dismissedAt = Date.now(); n.readAt ??= Date.now(); this.publishNotifications();
  }

  respondApproval(botId: string, requestId: string, approve: boolean, remember = false) {
    const run = this.runs.get(botId);
    const respond = run?.approvals.get(requestId);
    if (!respond || run?.abort.signal.aborted) throw new Error('This approval is no longer pending.');
    respond(approve, remember);
  }

  /** Asks the user to approve something an agent wants to do mid-run through Relay's own tools. */
  private async authorize(botId: string, title: string, detail: string, remember?: () => void): Promise<AbortSignal> {
    const run = this.runs.get(botId);
    if (!run || run.abort.signal.aborted) throw new Error('An active agent run is required for this.');
    const bot = this.bot(botId);
    const requestId = randomUUID();
    run.breakText?.();
    const message: Message = { id: randomUUID(), botId, role: 'approval', text: '', createdAt: Date.now(), runId: run.id,
      approval: { requestId, title, detail, status: 'pending', canRemember: !!remember } };
    this.putMessage(message); bot.status = 'waiting'; this.putBot(bot);
    await new Promise<void>((resolve, reject) => {
      const finish = (approved: boolean, aborted = false, keep = false) => {
        run.approvals.delete(requestId); run.abort.signal.removeEventListener('abort', onAbort);
        if (approved && keep && remember) { remember(); message.approval!.remembered = true; }
        message.approval!.status = aborted ? 'expired' : approved ? 'approved' : 'denied'; this.putMessage(message);
        if (this.state.bots.includes(bot)) { bot.status = [...run.approvals.keys()].length ? 'waiting' : 'working'; this.putBot(bot); }
        if (approved) resolve(); else reject(new Error(aborted ? 'Run stopped' : 'The user declined this request.'));
      };
      const onAbort = () => finish(false, true);
      run.approvals.set(requestId, (ok, keep) => finish(ok, false, keep));
      run.abort.signal.addEventListener('abort', onAbort, { once: true });
    });
    if (this.runs.get(botId) !== run) throw new Error('The agent run has ended.');
    run.abort.signal.throwIfAborted(); return AbortSignal.any([run.abort.signal, run.toolAbort.signal]);
  }

  private queueMentions(botId: string, mentionIds: string[]): AgentRef[] {
    if (!Array.isArray(mentionIds) || mentionIds.some(id => typeof id !== 'string')) throw new Error('Invalid mentions.');
    const ids = [...new Set(mentionIds)].filter(id => id !== botId);
    if (ids.length > MAX_MENTIONS) throw new Error(`Mention up to ${MAX_MENTIONS} agents in one message.`);
    const mentions = ids.map(id => {
      const other = this.state.bots.find(b => b.id === id);
      if (!other) throw new Error('A mentioned agent no longer exists.');
      return { id: other.id, name: other.name };
    });
    return mentions;
  }

  private pauseQueue(bot: Bot, reason: string, persist = true) {
    if (!bot.queue?.length) return;
    bot.queuePaused = { reason, at: Date.now() };
    if (persist) { saveState(this.state, true); this.putBot(bot); }
  }

  /** Legacy awaited immediate send for non-composer flows; busy guards retain their existing semantics. */
  async sendPrompt(botId: string, text: string, mentionIds: string[] = [], attachmentIds: string[] = []) {
    const mentions = this.queueMentions(botId, mentionIds);
    const attachments = resolveAttachments(attachmentIds);
    if (typeof text !== 'string' || (!text.trim() && !attachments.length) || text.length > 16000) throw new Error('Write a message or attach files (up to 16,000 characters).');
    await this.execute(botId, text, { mentions, attachments });
  }

  submitPrompt(botId: string, text: string, mentionIds: string[] = [], todo?: TodoRef, attachmentIds: string[] = []) {
    const bot = this.bot(botId);
    const mentions = this.queueMentions(botId, mentionIds);
    const attachments = resolveAttachments(attachmentIds);
    if (typeof text !== 'string' || (!text.trim() && !attachments.length) || text.length > 16000) throw new Error('Write a message or attach files (up to 16,000 characters).');
    if ((bot.queue?.length ?? 0) >= 10) throw new Error('Queue is full (10 messages).');
    // Always enqueue composer submissions: acceptance is durable and independent of model latency.
    const item: QueuedMessage = { id: randomUUID(), botId, text, mentions, ...(attachments.length ? { attachments } : {}),
      sessionId: activeSession(bot).id, configuration: configuration(bot, this.state), createdAt: Date.now(), ...(todo ? { todo } : {}) };
    const queue = bot.queue ??= [];
    queue.push(item);
    try { saveState(this.state, true); } catch (e) { queue.pop(); throw e; }
    this.putBot(bot);
    setImmediate(() => this.flushReports());
  }

  /** Edit tokens establish a main-process hold before the editor opens. Cancel never changes the original. */
  queueCommand(botId: string, command: QueueCommand) {
    const bot = this.bot(botId), queue = bot.queue ??= [];
    const before = structuredClone({ queue: bot.queue, queuePaused: bot.queuePaused, queueEditing: bot.queueEditing });
    try {
      if (command.action === 'resume') {
        if (bot.queueEditing) throw new Error('Save or cancel the queued edit first.');
        delete bot.queuePaused;
      } else if (command.action === 'clear') {
        if (bot.queueEditing) throw new Error('Save or cancel the queued edit first.');
        bot.queue = []; delete bot.queuePaused;
      } else {
        const index = queue.findIndex(q => q.id === command.id), item = queue[index];
        if (!item) throw new Error('This queued message has already been sent or removed.');
        if (command.action === 'hold') {
          if (bot.queueEditing || !command.token) throw new Error('An edit is already open.');
          bot.queueEditing = { id: item.id, token: command.token };
        } else if (command.action === 'edit' || command.action === 'cancel') {
          if (bot.queueEditing?.id !== item.id || bot.queueEditing.token !== command.token) throw new Error('This edit is no longer active.');
          if (command.action === 'edit') {
            if (typeof command.text !== 'string' || (!command.text.trim() && !item.attachments?.length) || command.text.length > 16000) throw new Error('Write 1-16,000 characters, attach files, or delete the item.');
            const mentions = this.queueMentions(botId, command.mentions);
            item.text = command.text; item.mentions = mentions; delete item.error;
          }
          delete bot.queueEditing;
          // Leaving an editor never implicitly starts work; Resume is explicit.
          this.pauseQueue(bot, 'Edit closed; resume when ready', false);
        } else {
          if (bot.queueEditing) throw new Error('Save or cancel the queued edit first.');
          if (command.action === 'send-now') {
            this.validateQueued(bot, item);
            queue.splice(index, 1); queue.unshift(item);
            delete bot.queuePaused;
          } else if (command.action === 'delete') queue.splice(index, 1);
          else if (command.action === 'move') {
            if (!Number.isInteger(command.index) || command.index < 0 || command.index >= queue.length) throw new Error('Invalid queue position.');
            queue.splice(index, 1); queue.splice(command.index, 0, item);
          } else if (command.action === 'rebind') {
            this.idle(botId);
            const owner = activeSession(bot).runtimeBinding?.registrationId;
            if (usesChatGPT(bot, this.state) && owner && owner !== this.state.accounts.openai.registrationId) throw new Error('This task belongs to another ChatGPT connection. Switch back or start a new task before rebinding queued messages.');
            if (activeSession(bot).configuration !== configuration(bot, this.state) && !this.adoptPermissions(bot)) this.startTask(botId, true, 'Queue binding reviewed');
            item.sessionId = activeSession(bot).id; item.configuration = configuration(bot, this.state); delete item.error;
            this.pauseQueue(bot, 'Binding updated; resume when ready', false);
          } else throw new Error('Unknown queue action.');
        }
      }
      if (!bot.queue?.length) { delete bot.queuePaused; delete bot.queueEditing; }
      saveState(this.state, true);
    } catch (e) {
      Object.assign(bot, before);
      this.emit({ type: 'bot', bot });
      throw e;
    }
    if (command.action === 'send-now') {
      this.preferQueue.add(botId);
      const run = this.runs.get(botId);
      if (run) { this.queueRedirects.set(botId, run.id); run.abort.abort(); }
    }
    this.putBot(bot);
    setImmediate(() => this.flushReports());
  }

  private validateQueued(bot: Bot, item: QueuedMessage) {
    if (item.botId !== bot.id || item.sessionId !== activeSession(bot).id) throw new Error('The task changed. Choose Send to this task to update the binding.');
    if (item.configuration !== configuration(bot, this.state) || activeSession(bot).configuration !== item.configuration) throw new Error('Agent configuration changed. Review the task and update the binding.');
    return this.queueMentions(bot.id, item.mentions.map(m => m.id));
  }

  /** Reports, asynchronous handoffs, and user messages share arbitration, alternating when lanes are ready. A user pause only pauses that lane. */
  private async dispatch(botId: string) {
    if (this.runs.has(botId) || this.dispatching.has(botId)) return;
    const bot = this.state.bots.find(b => b.id === botId); if (!bot) return;
    const item = !bot.queuePaused && !bot.queueEditing ? bot.queue?.[0] : undefined;
    const reportIndex = this.reports.findIndex(r => r.to === botId);
    const handoffIndex = this.handoffs.findIndex(h => h.to === botId);
    if (!item && reportIndex < 0 && handoffIndex < 0) return;
    this.dispatching.add(botId);
    try {
      if (reportIndex >= 0 && (!item || !this.preferQueue.has(botId))) {
        const report = this.reports.splice(reportIndex, 1)[0];
        this.preferQueue.add(botId);
        try { await this.execute(botId, report.text, { report: report.from }); }
        catch (e) { this.putMessage({ id: randomUUID(), botId, role: 'error', text: `${report.from.name} sent a report, but it couldn't start: ${(e as Error).message}`, createdAt: Date.now() }); }
      } else if (handoffIndex >= 0 && (!item || !this.preferQueue.has(botId))) {
        const handoff = this.handoffs.splice(handoffIndex, 1)[0];
        this.preferQueue.add(botId);
        await this.runQueuedHandoff(bot, handoff);
      } else if (item) {
        this.preferQueue.delete(botId);
        try {
          const mentions = this.validateQueued(bot, item);
          const result = await this.execute(botId, item.text, { mentions, attachments: item.attachments, queuedId: item.id });
          if (result.outcome !== 'done' && !result.queueRedirect) this.pauseQueue(bot, result.error || 'Stopped');
        } catch (e) {
          item.error = (e as Error).message || String(e);
          this.pauseQueue(bot, item.error);
        }
      }
    } finally {
      this.dispatching.delete(botId);
      setImmediate(() => this.flushReports());
    }
  }

  /** Runs one turn and resolves with the agent's written reply (message_agent hands it to the asking agent). */
  private async execute(botId: string, text: string, opts: { mentions?: AgentRef[]; attachments?: Attachment[]; caller?: AgentCaller; handoff?: { from: AgentRef; exchangeId?: string; depth: number }; kickoff?: boolean; report?: AgentRef; queuedId?: string } = {}): Promise<RunOutcome> {
    const bot = this.bot(botId);
    if (usesChatGPT(bot, this.state)) {
      if (this.openAIChanging) throw new Error('Finish connecting ChatGPT before starting work.');
      const owner = activeSession(bot).runtimeBinding?.registrationId;
      if (owner && owner !== this.state.accounts.openai.registrationId) throw new Error('This task belongs to another ChatGPT connection. Switch back to that account or start a new task.');
    }
    // Foundation only: don't launch project work before writer scheduling and adapter
    // boundary enforcement are implemented and verified. Cwd/worktrees alone are insufficient.
    if (activeSession(bot).projectId) throw new Error('Project execution is not enabled yet. Workspace isolation and scheduling must be verified first.');
    const { caller, handoff } = opts;
    const mentions = opts.mentions ?? [];
    caller?.signal.throwIfAborted();
    if (this.runs.has(botId)) throw new Error(caller ? `${bot.name} is busy with another task right now.` : `${bot.name} is still working. Stop it first or wait for it to finish.`);
    if (RUNTIME_INFO[bot.runtime].comingSoon) {
      const notice = `${RUNTIME_INFO[bot.runtime].title} is coming soon. Use Change model in this agent's details to pick another runtime.`;
      if (caller || handoff) throw new Error(`${bot.name} can't answer yet. ${notice}`);
      this.putMessage({ id: randomUUID(), botId, role: 'error', text: notice, createdAt: Date.now() });
      return { outcome: 'error', reply: '', error: notice };
    }
    const attachments = resolveAttachments(opts.attachments?.map(a => a.id));
    if (!text.trim() && !attachments.length) return { outcome: 'done', reply: '' };
    if (text.length > 16000) throw new Error('Please keep a single message under 16,000 characters.');
    // Adopt a permission-only drift before queue checks, so a queued message is not rejected for a mode change.
    if (this.adoptPermissions(bot)) this.putMessage({ id: randomUUID(), botId, role: 'event', text: permissionEvent(bot.permissions), createdAt: Date.now() });
    if (opts.queuedId) this.validateQueued(bot, bot.queue!.find(q => q.id === opts.queuedId)!);
    if (activeSession(bot).configuration !== configuration(bot, this.state)) this.startTask(botId, true, 'Runtime configuration changed');
    this.connections.assertReady(botId);
    const session = activeSession(bot);
    if (caller) session.requestedBy = { ...caller.agent, exchangeId: caller.exchangeId };
    else if (handoff) session.requestedBy = { ...handoff.from, exchangeId: handoff.exchangeId, handoff: true };
    const history = (this.state.messages[botId] ?? []).filter(m => m.sessionId === session.id);
    // A report belongs to work this agent already started, so it doesn't name the task or set its objective.
    if (!session.checkpoint.objective && !opts.kickoff && !opts.report) session.checkpoint.objective = text.slice(0, 2000);
    if ((session.title === 'New task' || session.title === 'Current task') && !opts.report) session.title = opts.kickoff ? 'Setup' : (text.trim() || attachments.map(a => a.name).join(', ')).replace(/\s+/g, ' ').slice(0, 70);
    const packet = [contextPacket(bot, session), this.memoryContext(bot, text)].filter(Boolean).join('\n\n');
    const recoveryContext = contextPacket(bot, session, history);
    const adapter = this.adapterFor(bot);
    const stateful = RELAY_CAPABLE.has(adapter);
    const attachmentCost = attachments.reduce((n, a) => n + (a.mime === 'text/plain' ? a.size : 4000), 0);
    if (!stateful && text.length + attachmentCost + packet.length + effectiveInstructions(bot).length > HISTORY_CHARS) throw new Error('This message, attachments, and saved context exceed the API context budget. Shorten the message, attachments, checkpoint, or instructions.');
    const bounded = boundedHistory(history, Math.max(0, HISTORY_CHARS - text.length - attachmentCost - packet.length - effectiveInstructions(bot).length));
    const runId = randomUUID();
    // Only a message_agent turn is peer work up front. A handed-off task belongs to this agent and the user, so its
    // turns stay visible; so does a turn the user starts in a task that still owes a report (send_report may re-tag it).
    const peerRunOf = caller ? { ...caller.agent, exchangeId: caller.exchangeId } : undefined;
    const historyNotice = !stateful && bounded.limited && !session.historyLimited;
    session.historyLimited = !stateful && bounded.limited;
    const now = Date.now();
    if (opts.kickoff) this.putMessage({ id: randomUUID(), botId, role: 'event', text: `${bot.name} will ask a few questions to set itself up.`, createdAt: now });
    else {
      const message: Message = { id: randomUUID(), botId, sessionId: session.id, role: 'user', text, createdAt: now, runId, peerRunOf,
        ...(attachments.length ? { attachments } : {}),
        ...(opts.report ? { peerReport: true } : {}), ...(handoff ? { peerHandoff: true } : {}),
        ...(mentions.length ? { mentions } : {}), ...(caller || opts.report || handoff ? { fromAgent: caller?.agent ?? opts.report ?? handoff?.from } : {}) };
      if (opts.queuedId) {
        const queue = bot.queue!, index = queue.findIndex(q => q.id === opts.queuedId);
        if (index !== 0 || bot.queuePaused || bot.queueEditing) throw new Error('The queue changed before delivery.');
        const [item] = queue.splice(index, 1), list = this.state.messages[botId] ??= [];
        list.push(message);
        try { saveState(this.state, true); }
        catch (e) { list.pop(); queue.splice(index, 0, item); throw e; }
        // Durable intent before vendor execution: at most once automatic dispatch, never automatic replay.
        this.emit({ type: 'message', message }); this.putBot(bot);
        if (item.todo) this.startedTodo(bot, item.todo);
      } else this.putMessage(message);
    }

    const run: ActiveRun = { id: runId, peerRunOf, abort: new AbortController(), toolAbort: new AbortController(), approvals: new Map(),
      depth: caller?.depth ?? handoff?.depth ?? (opts.report ? 1 : 0), notifications: 0, uiDrafts: [], memoryWrites: 0, caller: caller?.agent,
      // Answering the agent that just reported back or handed off a task needs no extra approval.
      mentioned: new Set([...mentions.map(m => m.id), ...(opts.report ? [opts.report.id] : []), ...(handoff ? [handoff.from.id] : []), ...(session.requestedBy && !caller ? [session.requestedBy.id] : [])]) };
    this.runs.set(botId, run);
    if (historyNotice) this.putMessage({ id: randomUUID(), botId, role: 'event', text: 'Older messages are outside the task API history budget. The saved checkpoint and recent turns remain in context; the full transcript is kept here.', createdAt: Date.now(), runId });
    // Stopping the asking agent stops the agent it is waiting on.
    caller?.signal.addEventListener('abort', () => run.abort.abort(), { once: true });
    // A run another agent asked for moves the agent in the sidebar only when it finishes, so parallel handoffs
    // don't reorder the list twice each.
    Object.assign(bot, { status: 'working', ...(caller || handoff ? {} : { lastActivityAt: now }) });
    this.putBot(bot);

    let current: Message | undefined; // the assistant bubble currently receiving text
    let reply = '';
    const tools = new Map<string, Message>();
    const drafts = new Map<string, Message>(); // tool call id -> draft view
    const handle = (e: RunEvent) => {
      switch (e.type) {
        case 'text-delta':
          reply += e.text;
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
          if (reply && !reply.endsWith('\n\n')) reply += '\n\n';
          break;
        case 'tool': {
          const existing = tools.get(e.id);
          const m: Message = existing ?? { id: randomUUID(), botId, role: 'tool', text: '', createdAt: Date.now(), runId: run.id };
          m.tool = { name: e.name, detail: e.detail, status: e.status, output: e.output ?? existing?.tool?.output };
          tools.set(e.id, m);
          this.putMessage(m);
          break;
        }
        case 'ui-draft': {
          if (this.state.settings.intelligentUi === false) break;
          let m = drafts.get(e.id);
          if (!m) {
            if (current) handle({ type: 'text-break' });
            m = { id: randomUUID(), botId, role: 'ui', text: '', createdAt: Date.now(), runId: run.id, sessionId: session.id, streaming: true };
            drafts.set(e.id, m);
            run.uiDrafts.push(m);
          } else if (!run.uiDrafts.includes(m)) break; // render_ui already replaced it
          const title = e.draft.title || 'Interactive view';
          m.text = title;
          // Like OpenIntelligentUI, html waits for the css so the user never sees it unstyled.
          m.ui = { title, html: e.draft.cssDone ? previewHtml(e.draft.html) : '', css: e.draft.cssDone ? e.draft.css : '', height: e.draft.height };
          // Drafts go to the window only; the finished view is saved by render_ui.
          this.emit({ type: 'message', message: { ...m, ui: { ...m.ui } } });
          break;
        }
        case 'session':
          bot.sessionRef = e.ref; session.sessionRef = e.ref; if (e.binding) session.runtimeBinding = e.binding; this.putBot(bot); break;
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
      instructions: [this.environments ? ENVIRONMENT_INSTRUCTIONS : '', bot.setup === 'pending' ? setupInstructions(bot, MAX_AGENT_SKILLS - (bot.skills?.length ?? 0)) : '', this.skills.instructionsFor(bot), this.connections.instructions(bot.id), this.agentInstructions(bot, run), this.reportInstructions(bot, run), this.folderInstructions(bot), NOTIFY_INSTRUCTIONS, 'When the user asks for a recurring task or reminder, use list_routines and manage_routine. Saving and changing routines asks the user for approval. Use a five-field cron expression with an IANA time zone for calendar schedules (ask if the time is ambiguous); interval for elapsed minutes, once for a future timestamp, webhook for local POST events. Routines run locally only while Relay is open. Never claim a routine is saved without a successful tool result.', this.state.settings.intelligentUi ? UI_INSTRUCTIONS : '', this.memoryEnabled() ? MEMORY_INSTRUCTIONS : ''].filter(Boolean).join('\n\n'),
    } : undefined;
    const asYou = speakAs(bot);
    const handoffReport = !!opts.report && this.reportIsHandoff(bot.id, opts.report);
    const user = this.state.settings.userName || 'the user';
    const User = this.state.settings.userName || 'The user';
    let prompt = caller
      ? `${asYou} ${caller.agent.name}, another agent on your Relay team, is asking you this while working for ${user}. Your reply goes back to ${caller.agent.name}, who can't see the rest of this chat. ${User} can read this chat in Relay; to get their attention, use the Relay tool notify_user.\n\n${text}`
      : handoff
        ? `${asYou} ${handoff.from.name}, another agent on your Relay team, handed this task off to you while working for ${user}. You own it now and work on it directly with ${user}, who reads this chat: address your progress, findings, questions and decisions to ${user}, not to ${handoff.from.name}. A structured task checkpoint and recent conversation excerpts have been loaded into your task context. ${relay ? `Ask ${handoff.from.name} with message_agent only for what only they know, such as their own records or intent. When the task is done, call send_report with a short note for ${handoff.from.name}.` : `Relay sends your final reply to ${handoff.from.name} as your report.`}\n\n${text}`
        : opts.report
          ? `${asYou} ${opts.report.name} finished the work you handed over and sent this report; ${user} sees it in your chat too${handoffReport ? `, and has already worked with ${opts.report.name} on it in their chat` : ''}. Act on it: answer what is yours to decide, reply to ${opts.report.name} with message_agent if they need something from you, and tell ${user} briefly what needs their decision${handoffReport ? ` without repeating ${opts.report.name}'s findings` : ''}.\n\n${text}`
          : text;
    if (mentions.length && relay) {
      prompt += `\n\n[Relay: the user @mentioned ${mentions.map(m => m.name).join(', ')}. Ask with the message_agent tool. Write each request as yourself, addressing that agent as "you" — not in the third person. Give them the context they need since they can't see this chat, then use the replies in your answer.]`;
    }
    let outcome: RunOutcome = { outcome: 'done', reply: '' };
    try {
      // Without Relay's tools this agent can't ask anyone, so Relay forwards the message to the mentioned agents itself.
      if (mentions.length && !relay) {
        const answers: string[] = [];
        for (const m of mentions) {
          try { answers.push(`${m.name} replied:\n${await this.messageAgent(botId, m.id, mentionForwardText(text, m, this.state.bots))}`); }
          catch (e) { run.abort.signal.throwIfAborted(); answers.push(`${m.name} couldn't answer: ${(e as Error).message}`); }
        }
        prompt += `\n\n[Relay: the user @mentioned other agents, so Relay asked them. Use their replies in your answer.]\n\n${answers.join('\n\n')}`;
      }
      await adapter.run({
        attachments,
        registrationId: usesChatGPT(bot, this.state) ? this.state.accounts.openai.registrationId : undefined,
        runtimeBinding: session.runtimeBinding,
        bot: { ...bot, cwd: this.workingFolder(bot), instructions: [effectiveInstructions(bot), engineInstructions(bot, this.state), permissionInstructions(bot.permissions), packet].filter(Boolean).join('\n\n') }, history: stateful ? history : bounded.history, recoveryContext, prompt, signal: run.abort.signal, emit: handle, relay,
        provider: kind ? this.state.providers[kind] : undefined,
        apiKey: kind ? getKey(kind) : undefined,
        writableFolders: () => this.writableFolders(bot),
        requestApproval: ({ title, detail, folder }) => new Promise<boolean>((resolve, reject) => {
          const requestId = randomUUID();
          // An outside-folder change can widen Auto to that folder for the rest of the task, so one answer covers the work.
          const offer = folder && bot.permissions === 'auto' && !tooBroad(folder) ? folder : undefined;
          const m: Message = { id: randomUUID(), botId, role: 'approval', text: '', createdAt: Date.now(), runId: run.id, approval: { requestId, title, detail, status: 'pending',
            ...(offer ? { canRemember: true, rememberLabel: `Allow ${path.basename(offer)} for this task`, rememberHint: `Don't ask again while this task is open when ${bot.name} changes files in ${offer}` } : {}) } };
          if (current) handle({ type: 'text-break' });
          this.putMessage(m);
          bot.status = 'waiting'; this.putBot(bot);
          const finish = (ok: boolean, keep?: boolean) => {
            if (m.approval!.status !== 'pending') return;
            run.approvals.delete(requestId);
            if (ok && keep && offer) { this.grantFolder(bot, offer); m.approval!.remembered = true; }
            m.approval!.status = run.abort.signal.aborted ? 'expired' : ok ? 'approved' : 'denied';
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
      run.abort.signal.throwIfAborted();
      bot.status = 'idle';
      outcome = { outcome: 'done', reply };
    } catch (err) {
      if (usesChatGPT(bot, this.state)) this.setAccount('openai', await readOpenAIAccount());
      if (run.abort.signal.aborted) {
        this.putMessage({ id: randomUUID(), botId, role: 'event', text: 'Stopped', createdAt: Date.now(), runId: run.id });
        bot.status = 'idle';
        outcome = { outcome: 'stopped', reply };
      } else {
        const error = (err as Error).message || String(err);
        this.putMessage({ id: randomUUID(), botId, role: 'error', text: error, createdAt: Date.now(), runId: run.id });
        bot.status = 'error';
        outcome = { outcome: 'error', reply, error };
      }
    } finally {
      if (current) { current.streaming = false; this.putMessage(current); }
      for (const m of tools.values()) if (m.tool!.status === 'running') { m.tool!.status = run.abort.signal.aborted ? 'error' : 'done'; this.putMessage(m); }
      run.toolAbort.abort();
      for (const d of run.uiDrafts.splice(0)) this.dropUiDraft(d);
      const finalStatus = bot.status;
      for (const finish of [...run.approvals.values()]) finish(false);
      bot.status = finalStatus;
      this.runs.delete(botId);
      outcome.queueRedirect = this.queueRedirects.get(botId) === run.id;
      this.queueRedirects.delete(botId);
      if (outcome.outcome !== 'done' && !outcome.queueRedirect) this.pauseQueue(bot, outcome.outcome === 'stopped' ? 'Stopped' : 'Last run failed', false);
      setImmediate(() => this.flushReports());
      bot.lastActivityAt = Date.now();
      bot.lastRun = { outcome: outcome.outcome, at: bot.lastActivityAt, id: run.id };
      delete bot.waitingOn;
      bot.unread = true; // the renderer clears this immediately if the Bot is open
      this.putBot(bot);
      saveState(this.state, true);
    }
    return outcome;
  }

  // ---- Agent-to-agent messages (@mentions): Relay MCP tools list_agents and message_agent ----

  private findAgent(target: string): Bot | undefined {
    const byId = this.state.bots.find(b => b.id === target.trim());
    if (byId) return byId;
    const key = target.trim().replace(/^@/, '').toLowerCase();
    const named = this.state.bots.filter(b => b.name.trim().toLowerCase() === key);
    if (named.length > 1) throw new Error(`More than one agent is named "${target}". Use the id from list_agents.`);
    return named[0];
  }

  /** The send_report tool: the agent finished a task another agent handed over, outside the run that agent was waiting on. */
  sendReport(agentId: string, report: string): string {
    const run = this.runs.get(agentId);
    if (!run || run.abort.signal.aborted) throw new Error('You can only send a report while working on a request.');
    if (run.caller) throw new Error(`${run.caller.name} is waiting on this reply, so just finish your answer; it goes back to them.`);
    if (!activeSession(this.bot(agentId)).requestedBy) throw new Error('No agent is waiting for a report from this task.');
    if (!report.trim()) throw new Error('Write the report.');
    // After a timed-out message_agent call, the decision to send a report identifies this turn as peer work, including
    // text/tools already emitted. A handed-off task's turns were addressed to the user and stay in their chat.
    const by = activeSession(this.bot(agentId)).requestedBy!;
    if (!by.handoff) {
      run.peerRunOf = { id: by.id, name: by.name, exchangeId: by.exchangeId };
      for (const m of this.state.messages[agentId] ?? []) {
        if (m.runId === run.id && m.role !== 'user') { m.peerRunOf = run.peerRunOf; this.putMessage(m); }
      }
    }
    return this.deliverReport(agentId, report);
  }

  /** Sends a finished task's report to the agent that handed it over: its card shows the reply and it gets a turn to act on it. */
  private deliverReport(fromId: string, report: string): string {
    const from = this.bot(fromId), session = activeSession(from), to = session.requestedBy!;
    delete session.requestedBy; this.putBot(from);
    const text = report.trim().slice(0, REPORT_LIMIT);
    if (!this.state.bots.some(b => b.id === to.id)) {
      this.putMessage({ id: randomUUID(), botId: fromId, role: 'event', text: `Couldn't send the report: ${to.name} is no longer on the team.`, createdAt: Date.now() });
      return `${to.name} is no longer on the team, so the report wasn't delivered. Tell ${this.state.settings.userName || 'the user'} instead.`;
    }
    const card = to.exchangeId ? this.state.messages[to.id]?.find(x => x.id === to.exchangeId) : undefined;
    if (card?.exchange) { card.exchange = { ...card.exchange, status: 'done', reply: text, error: undefined }; this.putMessage(card); }
    else {
      // Keep the report readable even when an old task has no surviving asking-side exchange.
      this.putMessage({ id: randomUUID(), botId: fromId, role: 'agent', text: '', createdAt: Date.now(),
        exchange: { agent: to, request: text, status: 'done', initiatedBy: 'agent' } });
    }
    this.putMessage({ id: randomUUID(), botId: fromId, role: 'event', text: `Sent the report to ${to.name}.`, createdAt: Date.now(),
      runId: this.runs.get(fromId)?.id ?? from.lastRun?.id, ...(to.handoff ? {} : { peerRunOf: { id: to.id, name: to.name, exchangeId: to.exchangeId } }) });
    this.reports.push({ to: to.id, from: { id: from.id, name: from.name }, text });
    this.flushReports();
    return `Delivered to ${to.name}. They'll pick it up in their chat.`;
  }

  /** Whether `from`'s report to `botId` closes a task handoff (rather than a message_agent call that timed out). */
  private reportIsHandoff(botId: string, from: AgentRef): boolean {
    return (this.state.messages[botId] ?? []).some(m => m.exchange?.agent.id === from.id && m.exchange.handoff && m.exchange.status === 'done');
  }

  /** Starts a turn for each agent with a report waiting, once it isn't busy. */
  private flushReports() {
    for (const bot of this.state.bots) void this.dispatch(bot.id).catch(e => console.error('Queue dispatch failed:', e));
  }

  /** For a task another agent handed over, outside the run that agent waits on: how to send the finished report. */
  private reportInstructions(bot: Bot, run: ActiveRun): string {
    const by = activeSession(bot).requestedBy;
    if (!by || run.caller) return '';
    const user = this.state.settings.userName || 'the user';
    if (by.handoff) return `${by.name} handed you this task; you own it and work on it with ${user} in this chat, so address your work, findings and questions to ${user}. When the task is done, call the Relay tool send_report once with a short note for ${by.name} (a few sentences): the outcome, where the results are, and anything ${by.name} itself must do. Don't repeat your findings in the report: ${user} already read them here. Don't send it for progress updates or while you still need ${user}'s input.`;
    return `${by.name} handed you this task and is waiting for your report. When the work is finished, call the Relay tool send_report with it (what you did, what is left, and any questions for ${by.name}); Relay delivers it to ${by.name}'s chat. This report-writing turn is shown in your pair conversation with ${by.name}. Don't send the report for progress updates or while you still need ${user}'s input; use notify_user to get their attention.`;
  }

  notifyUser(agentId: string, message: string): string {
    const run = this.runs.get(agentId);
    if (!run || run.abort.signal.aborted) throw new Error('You can only notify the user while working on a request.');
    const bot = this.bot(agentId);
    const body = message.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!body) throw new Error('Write the notification text.');
    if (run.notifications >= 3) throw new Error('You already sent 3 notifications in this turn. Put anything else in your reply.');
    run.notifications++;
    run.breakText?.();
    this.putMessage({ id: randomUUID(), botId: agentId, role: 'event', text: `${bot.name} sent you a notification: ${body}`, createdAt: Date.now(), runId: run.id });
    this.addNotification({ kind: 'ping', botId: agentId, agentName: bot.name, title: body, body, createdAt: Date.now(), sessionId: bot.activeSessionId });
    return `Notified ${this.state.settings.userName || 'the user'} in the Relay notification inbox (with a desktop alert when Relay is unfocused). Don't send another for the same thing.`;
  }

  // ---- Tickets: Relay MCP tools list_tickets and manage_ticket (list_project_tasks and manage_project_task are older names) ----

  /** The primary agent keeps the tickets; without one, any agent may. */
  private managesTodos(agentId: string) { return !this.primaryId || this.primaryId === agentId; }

  private findProject(target: string) {
    const key = target.trim().replace(/^@/, '').toLowerCase();
    const project = this.state.projects.find(p => p.id === target.trim() || p.name.toLowerCase() === key);
    if (!project) throw new Error(`There's no project named "${target}". Projects: ${this.state.projects.map(p => p.name).join(', ') || 'none yet'}.`);
    return project;
  }

  private ticketView(t: Ticket) {
    const name = (id?: string) => id ? this.state.bots.find(b => b.id === id)?.name ?? 'a removed agent' : undefined;
    return { key: t.key, id: t.id, project: this.state.projects.find(p => p.id === t.projectId)?.name, type: t.type, title: t.title, status: t.status, priority: t.priority,
      labels: t.labels.length ? t.labels : undefined, assignee: name(t.assigneeId), notes: t.notes || undefined,
      addedBy: t.createdBy === 'user' ? 'user' : name(t.createdBy), updated: new Date(t.updatedAt).toISOString() };
  }

  listTickets(agentId: string, f: { project?: string; status?: TicketStatus; assignee?: string; label?: string; text?: string } = {}) {
    if (!this.runs.has(agentId)) throw new Error('You can only read tickets while working on a request.');
    const project = f.project ? this.findProject(f.project) : undefined;
    const assignee = f.assignee ? this.findAgent(f.assignee) : undefined;
    if (f.assignee && !assignee) throw new Error(`There's no agent named "${f.assignee}". Call list_agents to see your team.`);
    const text = f.text?.trim().toLowerCase(), label = f.label?.trim().toLowerCase();
    const order = (t: Ticket) => TICKET_STATUSES.indexOf(t.status) * 10 + TICKET_PRIORITIES.indexOf(t.priority);
    const tickets = this.tickets.list().filter(t => (!project || t.projectId === project.id) && (!f.status || t.status === f.status)
      && (!assignee || t.assigneeId === assignee.id) && (!label || t.labels.includes(label))
      && (!text || `${t.key} ${t.title} ${t.notes}`.toLowerCase().includes(text)))
      .sort((a, b) => order(a) - order(b) || b.updatedAt - a.updatedAt);
    return JSON.stringify({ youManage: this.managesTodos(agentId), total: tickets.length, tickets: tickets.slice(0, 200).map(t => this.ticketView(t)) });
  }

  listProjectTodos(agentId: string, target?: string) {
    if (!this.runs.has(agentId)) throw new Error('You can only read project tasks while working on a request.');
    const view = (p: Project) => ({ project: p.name, folder: p.path, tasks: this.tickets.list().filter(t => t.projectId === p.id).map(t => this.ticketView(t)) });
    return JSON.stringify({ youManage: this.managesTodos(agentId), projects: (target ? [this.findProject(target)] : this.state.projects).map(view) });
  }

  manageTicket(agentId: string, p: { action: 'add' | 'update' | 'remove'; id?: string; project?: string | null; title?: string; notes?: string; status?: TicketStatus;
    type?: TicketType; priority?: TicketPriority; labels?: string[]; assignee?: string | null; dispatch?: boolean }) {
    if (!this.runs.has(agentId)) throw new Error('You can only change tickets while working on a request.');
    const manager = this.managesTodos(agentId);
    const primary = this.primaryId ? this.bot(this.primaryId).name : '';
    const user = this.state.settings.userName || 'the user';
    const project = p.project ? this.findProject(p.project) : undefined;
    const assigneeId = p.assignee === undefined ? undefined : p.assignee === null || p.assignee === '' ? null : this.findAgent(p.assignee)?.id;
    if (p.assignee && !assigneeId) throw new Error(`There's no agent named "${p.assignee}". Call list_agents to see your team.`);
    const fields: TicketInput = { title: p.title, notes: p.notes, status: p.status, type: p.type, priority: p.priority, labels: p.labels, assigneeId };
    const where = (t: Ticket) => this.state.projects.find(x => x.id === t.projectId)?.name ?? 'no project';
    if (p.action === 'add') {
      if (!manager) throw new Error(`${primary} (the primary agent) keeps the tickets. Ask them to add it.`);
      const ticket = this.tickets.add({ ...fields, status: p.status ?? (project ? 'todo' : 'inbox'), projectId: project?.id }, agentId);
      if (p.dispatch && this.sendable(ticket)) {
        this.sendTicket(ticket.id);
        return `Added ${ticket.key} to ${where(ticket)} and dispatched it to ${this.bot(ticket.assigneeId!).name}.`;
      }
      return `Added ${ticket.key} to ${where(ticket)}${ticket.status === 'inbox' ? `'s Inbox for ${user} to triage` : ''}.`;
    }
    if (!p.id) throw new Error('Pass the ticket key or id from list_tickets.');
    const ticket = this.tickets.get(p.id);
    if (p.action === 'remove') {
      if (!manager) throw new Error(`Only ${primary} (the primary agent) can remove tickets.`);
      this.tickets.remove(ticket.id);
      return `Removed ${ticket.key} from ${where(ticket)}.`;
    }
    // Other agents keep their own tickets current: status and notes only.
    if (!manager && (ticket.assigneeId !== agentId || [p.title, p.type, p.priority, p.labels, p.project, assigneeId].some(v => v !== undefined)))
      throw new Error(`You can only update the status and notes of tickets assigned to you. ${primary} (the primary agent) manages the rest.`);
    // Only the user takes a ticket out of the Inbox.
    if ((ticket.status === 'inbox' && ((p.status && p.status !== 'inbox') || p.dispatch)) || (ticket.status !== 'inbox' && p.status === 'inbox'))
      throw new Error(`The Inbox is ${user}'s to triage: ${ticket.key} ${ticket.status === 'inbox' ? 'is waiting there for them' : "can't be moved back into it"}.`);
    const updated = this.tickets.update(ticket.id, { ...fields, ...(p.project !== undefined ? { projectId: project?.id ?? null } : {}) }, agentId);
    if (p.dispatch && this.sendable(updated)) {
      this.sendTicket(updated.id);
      return `Updated ${updated.key} and dispatched it to ${this.bot(updated.assigneeId!).name}.`;
    }
    return `Updated ${updated.key}${updated.key !== ticket.key ? ` (was ${ticket.key})` : ''}.`;
  }

  /** The older project-scoped tool: same rules, with the project naming where the task is. */
  manageProjectTodo(agentId: string, p: { project: string; action: 'add' | 'update' | 'remove'; id?: string; title?: string; notes?: string; status?: TicketStatus; assignee?: string | null; dispatch?: boolean }) {
    if (!this.runs.has(agentId)) throw new Error('You can only change project tasks while working on a request.');
    const project = this.findProject(p.project);
    if (p.action === 'add') return this.manageTicket(agentId, { ...p, project: project.id });
    if (p.id && this.tickets.find(p.id) && this.tickets.get(p.id).projectId !== project.id) throw new Error(`${this.tickets.get(p.id).key} isn't in ${project.name}.`);
    return this.manageTicket(agentId, { ...p, project: undefined });
  }

  private sendable(t: Ticket) { return !!t.assigneeId && t.status !== 'done' && t.status !== 'inbox'; }

  /** User edits. Giving an open ticket to an agent messages them with it. */
  addTicket(input: TicketInput) {
    const ticket = this.tickets.add(input, 'user');
    if (this.sendable(ticket)) this.sendTicket(ticket.id);
    return ticket;
  }

  /** Quick capture: straight to the Inbox, linked to the chat it came from. */
  captureTicket(title: string, projectId?: string, session?: { botId: string; sessionId: string }) {
    const bot = session && this.state.bots.find(b => b.id === session.botId);
    const links = bot?.sessions?.some(s => s.id === session!.sessionId) ? [{ kind: 'session' as const, botId: bot.id, sessionId: session!.sessionId }] : [];
    return this.tickets.add({ title, status: 'inbox', projectId: projectId || undefined }, 'user', links);
  }

  updateTicket(id: string, input: TicketInput) {
    const before = this.tickets.get(id).assigneeId;
    const ticket = this.tickets.update(id, input, 'user');
    if (ticket.assigneeId !== before && this.sendable(ticket)) this.sendTicket(ticket.id);
    return ticket;
  }

  removeTicket(id: string) { this.tickets.remove(id); }
  mergeTicket(id: string, into: string) { return this.tickets.merge(id, into, 'user'); }

  /** Queues the ticket for its assignee, behind anything they're already doing. Delivery marks it in progress. */
  sendTicket(id: string) {
    const ticket = this.tickets.get(id);
    if (!ticket.assigneeId) throw new Error('Assign the ticket to an agent first.');
    if (ticket.status === 'done') throw new Error('This ticket is done. Reopen it first.');
    if (ticket.status === 'inbox') throw new Error('Accept the ticket from the Inbox first.');
    const bot = this.bot(ticket.assigneeId);
    if (bot.queue?.some(q => q.todo?.todoId === ticket.id)) return;
    this.submitPrompt(bot.id, this.ticketBrief(ticket), [], { todoId: ticket.id, ...(ticket.projectId ? { projectId: ticket.projectId } : {}) });
  }

  private ticketBrief(ticket: Ticket) {
    const user = this.state.settings.userName || 'The user';
    const project = this.state.projects.find(p => p.id === ticket.projectId);
    const kind = ticket.type[0].toUpperCase() + ticket.type.slice(1);
    return [
      `${user} assigned you ${ticket.key}${project ? ` in the ${project.name} project (folder: ${project.path})` : ''}.`,
      '', `${kind}: ${ticket.title}`, ...(ticket.priority !== 'normal' ? [`Priority: ${ticket.priority}`] : []), ...(ticket.notes ? ['', ticket.notes] : []), '',
      `Keep it current with manage_ticket (id ${ticket.key}): add a short note when you learn something or change course, and mark it done, or blocked with what you need, when you stop.`,
    ].join('\n');
  }

  /** The assignee has picked the ticket up: move it to in progress unless someone already moved it on. */
  private startedTodo(bot: Bot, ref: TodoRef) {
    const ticket = this.tickets.find(ref.todoId);
    if (ticket?.status === 'todo' && ticket.assigneeId === bot.id) this.tickets.update(ticket.id, { status: 'doing' }, bot.id);
  }

  listAgents(agentId: string) {
    return this.state.bots.filter(b => b.id !== agentId).map(b => ({ id: b.id, name: b.name, role: b.label || undefined, busy: this.runs.has(b.id) }));
  }

  /** In Auto, tells the agent where it can change files freely and how to ask for another folder. */
  private folderInstructions(bot: Bot): string {
    if (bot.permissions !== 'auto') return '';
    const [own, ...extra] = this.writableFolders(bot);
    return [`Your working folder is ${own}${extra.length ? `; for this task you may also change files in ${extra.join(', ')}` : ''}. You can change files there without asking ${this.state.settings.userName || 'the user'}.`,
      'When a task\'s files are somewhere else (for example a repository the user or another agent names), call the Relay tool use_folder with that folder before you edit anything, so the user approves it once instead of every change.'].join(' ');
  }

  /** Tells an agent who else is on the team and how @mentions and handoffs work. */
  private agentInstructions(bot: Bot, run: ActiveRun): string {
    const others = this.state.bots.filter(b => b.id !== bot.id);
    if (!others.length) return '';
    if (run.depth >= MAX_AGENT_DEPTH) return 'This request already came through other agents, so answer it yourself without messaging other agents.';
    const roster = others.slice(0, 30).map(b => `- ${b.name}${b.label ? ` (${b.label})` : ''}${this.primaryId === b.id ? ' [primary agent]' : ''}`);
    if (this.primaryId === bot.id) {
      const user = this.state.settings.userName || 'the user';
      return [
        `You are ${user}'s primary agent: their main point of contact on this Relay team, coordinating work with the other agents.`,
        'The other agents on your team (not you):', ...roster,
        'For requests that fit other agents\' roles, break the work into parts, delegate each part to the best-fitting agent (message_agents asks several in parallel; message_agent asks one and waits for its reply; handoff_task transfers ownership of a task asynchronously with a structured checkpoint and working folder access), then check and combine their replies into one answer.',
        `Do work yourself when no agent fits better or delegating would only add delay. Agents can't see your chat or each other, so give each one self-contained context. Say who you delegated to.`,
        DELEGATION_INSTRUCTIONS(user),
        this.state.settings.primaryDelegation !== false
          ? `${user} has allowed you to delegate without asking each time.`
          : `${user} approves each delegation, so delegate only when it clearly helps.`,
        this.todoInstructions(true),
      ].filter(Boolean).join('\n');
    }
    const allowedTargets = others.filter(o => this.isAllowedHandoffTarget(bot, o)).map(o => o.name);
    return [
      'The other agents on your Relay team (not you). You can ask them with the message_agent tool (message_agents asks several in parallel) or transfer a task asynchronously with handoff_task:',
      ...roster,
      "When the user @mentions an agent, ask that agent and use its reply. Agents can't see your chat, so give them the context they need. Asking an agent the user didn't mention needs the user's approval, so only do that when another agent's role clearly fits the work better.",
      DELEGATION_INSTRUCTIONS(this.state.settings.userName || 'the user'),
      allowedTargets.length ? `Your role is pre-authorized to message or hand off tasks to: ${allowedTargets.join(', ')}.` : '',
      this.todoInstructions(this.managesTodos(bot.id)),
    ].filter(Boolean).join('\n');
  }

  /** How an agent uses tickets; the managing agent also gets a one-line overview of each project and the Inbox. */
  private todoInstructions(manager: boolean): string {
    const tickets = this.tickets.list();
    if (!this.state.projects.length && !tickets.length) return '';
    if (!manager) return 'Relay keeps tickets: stories, bugs and tasks with keys like REL-12 (list_tickets). When you start, finish or get blocked on a ticket assigned to you, update its status and notes with manage_ticket.';
    const user = this.state.settings.userName || 'the user';
    const overview = this.state.projects.slice(0, 20).map(p => {
      const open = tickets.filter(t => t.projectId === p.id && t.status !== 'done' && t.status !== 'inbox');
      const unassigned = open.filter(t => !t.assigneeId).length;
      return `- ${p.name} (${p.ticketPrefix ?? 'no tickets yet'}): ${open.length} open${unassigned ? `, ${unassigned} unassigned` : ''}`;
    });
    const inbox = tickets.filter(t => t.status === 'inbox').length;
    return [
      `You keep the tickets (${user} reads them on the Tickets page and project pages to see where things stand when switching between work). Projects:`, ...overview,
      ...(inbox ? [`Inbox: ${inbox} ticket${inbox === 1 ? '' : 's'} waiting for ${user} to triage. Leave those to them.`] : []),
      "When work is planned, add tickets with manage_ticket and assign the best-fitting agent (pass dispatch: true to immediately queue the ticket for them, or hand it over with message_agent / handoff_task); mark tickets doing/blocked/done as they move, with a short note on where things stand. Keep titles short and outcome-focused, set type (story, bug, task) and priority when they aren't a normal task; check list_tickets before adding so you don't duplicate.",
    ].join('\n');
  }

  /** Checks whether `from`'s role template explicitly authorizes messaging/handing off to `to` without asking. */
  private isAllowedHandoffTarget(from: Bot, to: Bot): boolean {
    const targets = from.role?.handoffTargets;
    if (!targets?.length) return false;
    const toRoleKey = to.label ? roleTitleKey(to.label) : '';
    const toNameKey = roleTitleKey(to.name);
    return targets.some(t => {
      const trimmed = t.trim();
      if (!trimmed) return false;
      if (trimmed === to.id || (to.role?.id && trimmed === to.role.id)) return true;
      const key = roleTitleKey(trimmed);
      return (toRoleKey && key === toRoleKey) || key === toNameKey;
    });
  }

  /** Collects folders from `from` that should carry over to `to` during a handoff or peer consultation. */
  private inheritableFolders(from: Bot): string[] {
    const folders = [...(from.cwd ? [from.cwd] : []), ...(activeSession(from).folders ?? [])];
    const unique: string[] = [];
    for (const f of folders) {
      if (!f || tooBroad(f)) continue;
      if (!unique.some(existing => insideFolder(existing, f))) unique.push(f);
    }
    return unique;
  }

  /** Applies inherited folders onto `to`'s active task session so `to` doesn't hit duplicate approval prompts. */
  private inheritFolders(from: Bot, to: Bot): string[] {
    if (to.permissions === 'read-only') return [];
    const inherited = this.inheritableFolders(from);
    if (!inherited.length) return [];
    const session = activeSession(to);
    const current = this.writableFolders(to);
    const added: string[] = [];
    for (const folder of inherited) {
      if (!current.some(f => insideFolder(f, folder))) {
        session.folders = [...(session.folders ?? []).filter(f => !insideFolder(folder, f)), folder];
        current.push(folder);
        added.push(folder);
      }
    }
    if (added.length) this.putBot(to);
    return inherited;
  }

  /** Auto-extracts file paths touched or read by `bot` in its current session when `files` isn't explicitly passed. */
  private inferTouchedFiles(bot: Bot): string {
    const session = activeSession(bot);
    const history = (this.state.messages[bot.id] ?? []).filter(m => m.sessionId === session.id && m.role === 'tool' && m.tool?.detail);
    const seen = new Set<string>();
    for (const m of history) {
      if (!FILE_TOOL.test(m.tool!.name)) continue;
      // Codex lists every changed path in one "Edited files" detail.
      for (const file of m.tool!.detail.split(', ').map(f => f.trim())) {
        if (file && !/[\n{}"]/.test(file) && seen.size < 12) seen.add(file.slice(0, 200));
      }
      if (seen.size >= 12) break;
    }
    return [...seen].join(', ').slice(0, 2000);
  }

  /** Asks several agents in parallel; one failure doesn't stop the others. */
  async messageAgents(fromId: string, requests: { agent: string; message: string }[], signal?: AbortSignal): Promise<string> {
    if (!requests.length || requests.length > MAX_MENTIONS) throw new Error(`Ask between 1 and ${MAX_MENTIONS} agents at once.`);
    const targets = requests.map(r => this.findAgent(r.agent)?.id ?? r.agent.trim().toLowerCase());
    if (new Set(targets).size !== targets.length) throw new Error('Ask each agent once; combine requests to the same agent into one message.');
    const results = await Promise.allSettled(requests.map(r => this.messageAgent(fromId, r.agent, r.message, signal)));
    return results.map((r, i) => r.status === 'fulfilled'
      ? `## ${requests[i].agent} replied\n${r.value}`
      : `## ${requests[i].agent} couldn't answer\n${(r.reason as Error).message || String(r.reason)}`).join('\n\n');
  }

  /**
   * Sends a message from an agent that is mid-run to another agent, runs that agent on it in its own chat,
   * and resolves with its reply. Agents the user @mentioned or pre-authorized via role handoffTargets need no approval; any other agent does.
   */
  async messageAgent(fromId: string, target: string, message: string, signal?: AbortSignal): Promise<string> {
    const run = this.runs.get(fromId);
    if (!run || run.abort.signal.aborted) throw new Error('Agents can only message other agents while answering.');
    const from = this.bot(fromId);
    const to = this.findAgent(target);
    if (!to) throw new Error(`There's no agent named "${target}". Call list_agents to see your team.`);
    if (to.id === fromId) throw new Error("That's you. Choose another agent.");
    const text = message.trim();
    if (!text) throw new Error('Write the message for the other agent.');
    if (text.length > 16000) throw new Error('Keep the message under 16,000 characters.');
    if (run.depth >= MAX_AGENT_DEPTH) throw new Error('This request already came through other agents. Answer it yourself.');
    const initiatedBy = run.mentioned.has(to.id) ? 'user'
      : this.primaryId === fromId && this.state.settings.primaryDelegation !== false ? 'primary'
      : this.isAllowedHandoffTarget(from, to) ? 'role' : 'agent';
    if (initiatedBy === 'agent') await this.authorize(fromId, `${this.bot(fromId).name} wants to message ${to.name}`, text);
    run.breakText?.();
    if (!this.runs.has(to.id)) this.inheritFolders(from, to);
    const m: Message = { id: randomUUID(), botId: fromId, role: 'agent', text: '', createdAt: Date.now(), runId: run.id,
      exchange: { agent: { id: to.id, name: to.name }, request: text, status: 'running', initiatedBy } };
    this.putMessage(m);
    // Only stopping the asking agent's run stops the other agent. If the tool call itself gives up (a runtime's
    // tool timeout), the other agent keeps working and its reply is delivered to the asking agent's chat later.
    const asked = this.execute(to.id, text, { caller: { agent: { id: from.id, name: from.name }, depth: run.depth + 1, signal: run.abort.signal, exchangeId: m.id } });
    const gaveUp = new Promise<'gave-up'>(resolve => signal?.addEventListener('abort', () => resolve('gave-up'), { once: true }));
    // While the reply is pending the asking agent is checking with the other agent, not composing (agentPhase).
    const waiting: AgentRef = { id: to.id, name: to.name };
    from.waitingOn = [...(from.waitingOn ?? []), waiting]; this.putBot(from);
    try {
      const result = await Promise.race([asked, gaveUp]);
      if (result === 'gave-up') {
        asked.then(r => { if (r.outcome === 'done' && r.reply.trim() && activeSession(to).requestedBy?.exchangeId === m.id) this.deliverReport(to.id, r.reply); }, () => {});
        throw new HandedOff(`${to.name} is still working on it. Their reply will arrive in your chat when they finish, so don't ask again.`);
      }
      const owed = activeSession(to);
      // Answered, or the user stopped the asking agent (which cancels the handoff): nothing is owed any more.
      if (owed.requestedBy?.exchangeId === m.id && (result.outcome === 'done' || run.abort.signal.aborted)) { delete owed.requestedBy; this.putBot(to); }
      if (result.outcome === 'stopped') throw new Error(`${to.name} stopped before replying. If they pick the task back up, their report will come to your chat.`);
      if (result.outcome === 'error') throw new Error(`${to.name} ran into an error: ${result.error}`);
      const reply = result.reply.trim().slice(0, AGENT_REPLY_LIMIT);
      if (!reply) throw new Error(`${to.name} finished without a written reply.`);
      m.exchange = { ...m.exchange!, status: 'done', reply };
      this.putMessage(m);
      return reply;
    } catch (e) {
      if (e instanceof HandedOff) throw e; // the card keeps showing that the other agent is working
      m.exchange = { ...m.exchange!, status: 'error', error: (e as Error).message || String(e) };
      this.putMessage(m);
      throw e;
    } finally {
      from.waitingOn = from.waitingOn?.filter(a => a !== waiting);
      if (!from.waitingOn?.length) delete from.waitingOn;
      if (this.state.bots.includes(from)) this.putBot(from);
    }
  }

  /**
   * Asynchronous structured task handoff (`handoff_task` MCP tool): creates a dedicated task session on the target
   * agent with a structured checkpoint, recent conversation excerpts, and inherited folder permissions, then starts
   * (or queues if busy) the target agent and returns immediately so the caller is never blocked.
   */
  async handoffTask(fromId: string, p: { agent: string; objective: string; decisions?: string; files?: string; completed?: string; remaining?: string; message?: string }, _signal?: AbortSignal): Promise<string> {
    const run = this.runs.get(fromId);
    if (!run || run.abort.signal.aborted) throw new Error('Agents can only hand off tasks while working on a request.');
    const from = this.bot(fromId);
    const to = this.findAgent(p.agent);
    if (!to) throw new Error(`There's no agent named "${p.agent}". Call list_agents to see your team.`);
    if (to.id === fromId) throw new Error("That's you. Choose another agent.");
    const objective = p.objective?.trim() || '';
    if (!objective) throw new Error('Provide an objective for the handoff.');
    if (run.depth >= MAX_AGENT_DEPTH) throw new Error('This request already came through other agents. Answer it yourself.');
    const initiatedBy = run.mentioned.has(to.id) ? 'user'
      : this.primaryId === fromId && this.state.settings.primaryDelegation !== false ? 'primary'
      : this.isAllowedHandoffTarget(from, to) ? 'role' : 'agent';
    const { checkpoint, summaryText, promptText } = this.buildHandoffPayload(from, p);
    if (initiatedBy === 'agent') {
      await this.authorize(fromId, `${from.name} wants to hand off a task to ${to.name}`, summaryText);
    }
    run.breakText?.();
    const { session: targetSession, inheritedFolders, queued } = this.stageHandoffSession(from, to, checkpoint, promptText, run.id, initiatedBy, summaryText, run.depth + 1);
    return queued
      ? `Handed off task "${targetSession.title}" to ${to.name}${inheritedFolders.length ? ` (shared folder access: ${inheritedFolders.join(', ')})` : ''}. ${to.name} is currently finishing another turn and will pick this task up automatically next, then deliver a report to your chat.`
      : `Handed off task "${targetSession.title}" to ${to.name}${inheritedFolders.length ? ` (shared folder access: ${inheritedFolders.join(', ')})` : ''}. ${to.name} is now working on it in a dedicated task session, and their report will arrive in your chat when they finish.`;
  }

  /** User-initiated task handoff from the ChatView UI ("Hand off task to…"). */
  async userHandoffTask(fromBotId: string, toBotId: string, input: Partial<TaskCheckpoint> & { message?: string } = {}): Promise<{ sessionId: string }> {
    const from = this.bot(fromBotId);
    const to = this.bot(toBotId);
    if (from.id === to.id) throw new Error('Choose a different agent to hand off to.');
    const fromSession = activeSession(from);
    const history = (this.state.messages[from.id] ?? []).filter(m => m.sessionId === fromSession.id);
    const defaultObjective = input.objective?.trim()
      || fromSession.checkpoint.objective
      || [...history].reverse().find(m => m.role === 'user')?.text.slice(0, 500)
      || fromSession.title;
    const { checkpoint, summaryText, promptText } = this.buildHandoffPayload(from, {
      objective: defaultObjective,
      decisions: input.decisions,
      files: input.files,
      completed: input.completed,
      remaining: input.remaining,
      message: input.message,
    });
    const { session } = this.stageHandoffSession(from, to, checkpoint, promptText, undefined, 'user', summaryText, 1);
    return { sessionId: session.id };
  }

  private buildHandoffPayload(from: Bot, p: { objective: string; decisions?: string; files?: string; completed?: string; remaining?: string; message?: string }) {
    const fromSession = activeSession(from);
    const checkpoint: TaskCheckpoint = {
      objective: (p.objective?.trim() || fromSession.checkpoint.objective || 'Continue task').slice(0, 2000),
      decisions: (p.decisions?.trim() ?? fromSession.checkpoint.decisions ?? '').slice(0, 2000),
      files: (p.files?.trim() || fromSession.checkpoint.files || this.inferTouchedFiles(from) || '').slice(0, 2000),
      completed: (p.completed?.trim() ?? fromSession.checkpoint.completed ?? '').slice(0, 2000),
      remaining: (p.remaining?.trim() ?? fromSession.checkpoint.remaining ?? '').slice(0, 2000),
    };
    const extraMessage = p.message?.trim().slice(0, 8000) || '';
    const summaryLines = [
      `Objective: ${checkpoint.objective}`,
      checkpoint.completed ? `Completed: ${checkpoint.completed}` : '',
      checkpoint.remaining ? `Remaining: ${checkpoint.remaining}` : '',
      checkpoint.decisions ? `Decisions: ${checkpoint.decisions}` : '',
      checkpoint.files ? `Files: ${checkpoint.files}` : '',
      extraMessage ? `\n${extraMessage}` : '',
    ].filter(Boolean);
    const summaryText = summaryLines.join('\n').slice(0, 16000);
    const promptLines = [
      `Task handoff from ${from.name}: ${checkpoint.objective}`,
      checkpoint.remaining ? `What remains to do: ${checkpoint.remaining}` : '',
      checkpoint.completed ? `Already completed: ${checkpoint.completed}` : '',
      checkpoint.decisions ? `Decisions & constraints: ${checkpoint.decisions}` : '',
      checkpoint.files ? `Relevant files: ${checkpoint.files}` : '',
      extraMessage ? `\nInstructions from ${from.name}:\n${extraMessage}` : '',
    ].filter(Boolean);
    const promptText = promptLines.join('\n').slice(0, 16000);
    return { checkpoint, summaryText, promptText };
  }

  private stageHandoffSession(
    from: Bot,
    to: Bot,
    checkpoint: TaskCheckpoint,
    promptText: string,
    runId: string | undefined,
    initiatedBy: 'user' | 'agent' | 'primary' | 'role',
    summaryText: string,
    depth: number,
  ): { session: TaskSession; inheritedFolders: string[]; queued: boolean } {
    const fromSession = activeSession(from);
    const fromHistory = (this.state.messages[from.id] ?? []).filter(m => m.sessionId === fromSession.id);
    const inheritedFolders = to.permissions === 'read-only' ? [] : this.inheritableFolders(from);
    const exchangeId = randomUUID();
    const title = checkpoint.objective.replace(/\s+/g, ' ').slice(0, 70) || 'Handed-off task';
    const session: TaskSession = {
      id: randomUUID(),
      title,
      createdAt: Date.now(),
      parentId: fromSession.id,
      configuration: configuration(to, this.state),
      checkpoint,
      carryover: recentExcerpts(fromHistory, from.name) || fromSession.carryover || '',
      ...(inheritedFolders.length ? { folders: inheritedFolders } : {}),
      requestedBy: { id: from.id, name: from.name, exchangeId, handoff: true },
    };
    to.sessions!.push(session);
    const isBusy = this.runs.has(to.id);
    const m: Message = {
      id: exchangeId,
      botId: from.id,
      sessionId: fromSession.id,
      role: 'agent',
      text: '',
      createdAt: Date.now(),
      ...(runId ? { runId } : {}),
      exchange: {
        agent: { id: to.id, name: to.name },
        request: summaryText,
        status: 'running',
        initiatedBy,
        handoff: {
          sessionId: session.id,
          checkpoint,
          ...(inheritedFolders.length ? { folders: inheritedFolders } : {}),
          ...(isBusy ? { queued: true } : {}),
        },
      },
    };
    this.putMessage(m);
    const handoffItem: QueuedHandoff = {
      to: to.id,
      from: { id: from.id, name: from.name },
      exchangeId,
      sessionId: session.id,
      prompt: promptText,
      depth,
    };
    if (isBusy) {
      this.putBot(to);
      this.handoffs.push(handoffItem);
      return { session, inheritedFolders, queued: true };
    }
    void this.runQueuedHandoff(to, handoffItem);
    return { session, inheritedFolders, queued: false };
  }

  private async runQueuedHandoff(to: Bot, handoff: QueuedHandoff) {
    const session = to.sessions?.find(s => s.id === handoff.sessionId);
    if (!session) return;
    if (to.activeSessionId !== session.id) {
      this.pauseQueue(to, `New task handed off from ${handoff.from.name}`);
      to.activeSessionId = session.id;
      to.sessionRef = session.sessionRef;
      this.putBot(to);
    }
    const card = this.state.messages[handoff.from.id]?.find(x => x.id === handoff.exchangeId);
    if (card?.exchange?.handoff?.queued) {
      card.exchange = { ...card.exchange, handoff: { ...card.exchange.handoff, queued: false } };
      this.putMessage(card);
    }
    const folders = session.folders ?? [];
    this.putMessage({
      id: randomUUID(),
      botId: to.id,
      sessionId: session.id,
      role: 'event',
      text: `${handoff.from.name} handed off a task${folders.length ? ` with access to ${folders.map(f => path.basename(f) || f).join(', ')}` : ''}. Checkpoint and recent excerpts are loaded in task context.`,
      createdAt: Date.now(),
    });
    try {
      const result = await this.execute(to.id, handoff.prompt, {
        handoff: { from: handoff.from, exchangeId: handoff.exchangeId, depth: handoff.depth },
      });
      const currentSession = to.sessions?.find(s => s.id === handoff.sessionId) ?? activeSession(to);
      // Agents with Relay tools report with send_report when the task is done, which may take several turns with the
      // user. Without Relay tools the final reply is the only report they can give.
      if (result.outcome === 'done' && result.reply.trim() && currentSession.requestedBy?.exchangeId === handoff.exchangeId && !this.hasRelayTools(to)) {
        this.deliverReport(to.id, result.reply);
      } else if (result.outcome === 'error') {
        const latestCard = this.state.messages[handoff.from.id]?.find(x => x.id === handoff.exchangeId);
        if (latestCard?.exchange && latestCard.exchange.status === 'running') {
          latestCard.exchange = { ...latestCard.exchange, status: 'error', error: result.error || 'Handoff failed' };
          this.putMessage(latestCard);
        }
      }
    } catch (e) {
      const latestCard = this.state.messages[handoff.from.id]?.find(x => x.id === handoff.exchangeId);
      if (latestCard?.exchange && latestCard.exchange.status === 'running') {
        latestCard.exchange = { ...latestCard.exchange, status: 'error', error: (e as Error).message || String(e) };
        this.putMessage(latestCard);
      }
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

  async listModels(runtime: import('../shared/types').RuntimeKind): Promise<import('../shared/types').ModelListResult> {
    if (!Object.hasOwn(RUNTIME_INFO, runtime)) return { ok: false, models: [], detail: 'Unknown runtime.' };
    if (RUNTIME_INFO[runtime].comingSoon) return { ok: false, models: [], detail: 'Coming soon.' };
    try {
      // Follow the same account/API-key routing as runs. Discovery never updates provider status.
      const native = runtime === 'codex' ? codexAdapter : runtime === 'claude-code' ? claudeCodeAdapter
        : (this.state.providers[runtime].authMode ?? 'account') === 'account' ? accountAdapters[runtime] : undefined;
      let models: import('../shared/types').RuntimeModel[];
      if (native) {
        if (!native.listModels) throw new Error('This runtime does not support model discovery.');
        models = await native.listModels();
      } else {
        const kind = runtime as ProviderKind;
        const result = await providerAdapters[kind].test(this.state.providers[kind], getKey(kind));
        if (!result.ok) return { ok: false, models: [], detail: result.detail };
        models = (result.models ?? []).map(value => ({ value, label: value }));
      }
      models = [...new Map(models.filter(m => m.value).map(m => [m.value, m])).values()];
      return { ok: true, models, detail: models.length ? undefined : 'No models returned by this runtime.' };
    } catch (e) {
      return { ok: false, models: [], detail: (e as Error).message };
    }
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
    if (patch.pinnedAgentIds !== undefined) {
      if (!Array.isArray(patch.pinnedAgentIds) || patch.pinnedAgentIds.some(id => typeof id !== 'string')) throw new Error('Invalid pinnedAgentIds.');
      const known = new Set(this.state.bots.map(b => b.id));
      const seen = new Set<string>();
      patch = { ...patch, pinnedAgentIds: patch.pinnedAgentIds.filter(id => known.has(id) && !seen.has(id) && (seen.add(id), true)) };
    }
    Object.assign(this.state.settings, patch);
    if (patch.pinnedAgentIds !== undefined) this.syncBotPins();
    this.emit({ type: 'settings', settings: this.state.settings });
    this.persist();
  }

  /** Grok Bot appends a new pin and leaves an already-pinned agent where it is. */
  private setAgentPinned(botId: string, pinned: boolean) {
    const bot = this.bot(botId);
    const ids = this.state.settings.pinnedAgentIds ?? [];
    const next = pinned ? withPinnedAgent(ids, botId) : withoutPinnedAgent(ids, botId);
    if (samePinList(ids, next) && !!bot.pinned === pinned) return;
    this.setPinnedIds(next);
    bot.pinned = pinned;
  }

  private setPinnedIds(ids: string[]) {
    if (samePinList(this.state.settings.pinnedAgentIds, ids)) return;
    this.state.settings.pinnedAgentIds = ids;
    this.syncBotPins();
    this.emit({ type: 'settings', settings: this.state.settings });
  }

  private syncBotPins() {
    const ids = new Set(this.state.settings.pinnedAgentIds ?? []);
    for (const bot of this.state.bots) bot.pinned = ids.has(bot.id);
  }
}

/** "Claude Code · opus-5-5", or "Codex (default model)". */
function engineLabel(bot: Pick<Bot, 'runtime' | 'model'>): string {
  return `${RUNTIME_INFO[bot.runtime].title}${bot.model ? ` · ${bot.model}` : ' (default model)'}`;
}

function permissionLabel(permissions: PermissionMode | undefined): string {
  return PERMISSION_OPTIONS.find(option => option.value === (permissions ?? 'standard'))?.label ?? 'Standard approvals';
}

function permissionEvent(permissions: PermissionMode | undefined): string {
  return `Permissions changed to ${permissionLabel(permissions)}. This conversation continues.`;
}

/** Told on every turn, so a continued thread follows the mode in effect now. */
function permissionInstructions(permissions: PermissionMode | undefined): string {
  const mode = permissions ?? 'standard';
  switch (mode) {
    case 'standard':
      return 'Your permissions are Standard approvals. Ask before commands and edits.';
    case 'auto':
      return 'Your permissions are Auto. Act without asking except for risky actions, which still need approval.';
    case 'read-only':
      return 'Your permissions are read only. Do not change files or run commands.';
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

/** First-person identity restated on inbound peer, handoff and report turns. */
function speakAs(bot: Pick<Bot, 'name'>): string {
  return `You are ${bot.name}. Speak only as ${bot.name} in the first person.`;
}

/** User text forwarded to a mentioned agent: drop @Name chips so the receiver is not narrated as someone else. */
function mentionForwardText(text: string, receiver: AgentRef, agents: AgentRef[]): string {
  const cleaned = mentionSegments(text, agents).map(s => s.agent ? (s.agent.id === receiver.id ? '' : s.agent.name) : s.text).join('')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
  return cleaned || text.trim();
}

/** Tells the model who it is and where it runs, and (after a switch) that earlier claims about its identity no longer hold. */
function engineInstructions(bot: Bot, state: AppState): string {
  const current = engineOf(configuration(bot, state));
  const switched = bot.sessions?.some(s => engineOf(s.configuration) !== current);
  const team = state.settings.userName ? `${state.settings.userName}'s` : 'the user\'s';
  return [`You are ${bot.name}${bot.label ? `, the ${bot.label}` : ''} on ${team} Relay team. Speak in the first person as ${bot.name}. Never refer to yourself in the third person. You are not Claude, Claude Code, Codex, ChatGPT, or any other vendor assistant; those names describe the runtime you run on, not who you are. When you mention yourself, use this name. Don't sign your messages: Relay already shows who wrote each one.`,
    `You are running in Relay on ${engineLabel(bot)}.`,
    switched ? 'You previously ran on a different runtime or model in earlier tasks. Anything said there about which model you are no longer applies.' : ''].filter(Boolean).join(' ');
}
