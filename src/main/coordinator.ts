import { ProjectTrustController } from './projectTrustController';
import { projectTrustContains, validProjectFolderTrust } from './projectTrust';
// Owns app state and runs: routes prompts to the Bot's runtime adapter and turns adapter events into messages.
import { ENVIRONMENT_INSTRUCTIONS, type AgentEnvironments } from './sandbox/environments';
import { randomUUID } from 'node:crypto';
import { CollaborationAuthority, lesserPermission, type CollaborationGrant } from './collaboration';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { AgentRef, AppEvent, HandoffInfo, PeerMessageInfo, AppState, AvatarColor, Bot, MemoryFact, MemoryInput, MemoryNote, Message, NewAgentInit, PermissionMode, ProviderKind, Settings, RoleDecision, RoleInput, RoleTemplate, RelayNotification, RuntimeKind, SetupApproval, SetupProposal, TaskCheckpoint, TaskSession } from '../shared/types';
import type { CheckpointInfo, InstructionFilePolicy, Project, ProjectWorkspace, QueueCommand, QueuedMessage, Ticket, TicketInput, TicketPriority, TicketStatus, TicketType, TodoRef, WorkContract, WorkContractInput } from '../shared/types';
import { TICKET_PRIORITIES, TICKET_STATUSES, ticketClosed } from '../shared/types';
import { MAX_MENTIONS, mentionSegments } from '../shared/mentions';
import { commandsFor, LOCAL_COMMAND_RUN, parseSlashCommand, skillInvocationNote, TASK_USAGE, TICKET_USAGE, type LocalSlashCommand, type SlashCommand } from '../shared/commands';
import { ticketsShared, withTicketsModule } from '../shared/projectModules';
import { effectiveInstructions, roleScope, roleTitleKey } from '../shared/roles';
import { cleanContractInput, CONTRACT_FIELD_LIMIT, contractLines, ownershipConflict, roleFitInstructions } from './ownership';
import { heldForUser, workClosed, workConversation, workStatus } from '../shared/workLifecycle';
import { MAX_FOLLOWUPS, newProgress, progressInput, SUPERVISION_INTERVAL, transitionProgress } from './supervision';
import type { WorkDetail, WorkProgressInput, WorkResolution, WorkState, WorkTransitionCause } from '../shared/types';
import { decideRole, interpretRoleReply, rankSkills, roleDecisionPrompt } from '../shared/roleDecision';
import { assertAvatar, DEFAULT_AVATAR_SHAPE, MAX_AGENT_SKILLS, MEMORY_CATEGORIES, PERMISSION_MODES, PERMISSION_OPTIONS, RUNTIME_INFO } from '../shared/types';
import { backupState, getKey, loadState, loadTickets, resolveNotification, saveState, saveTickets, setKey } from './store';
import { TicketService } from './tickets';
import type { Adapter, ProviderAdapter, RunEvent } from './adapters/types';
import { codexAdapter, codexChatAdapter, detectCodex, readOpenAIAccount, signInOpenAI, signOutOpenAI, addOpenAIAccount, selectOpenAIAccount, cancelOpenAISignIn } from './adapters/codex';
import { claudeChatAdapter, claudeCodeAdapter, detectClaudeCode, readClaudeAccount } from './adapters/claude-code';
import { anthropicAdapter } from './adapters/anthropic';
import { museAdapter, openaiAdapter, xaiAdapter } from './adapters/openai-compatible';

import { activeSession, boundedHistory, configuration, contextPacket, emptyCheckpoint, engineOf, HISTORY_CHARS, initializeSessions, permissionsOnlyChange, recentExcerpts, usesChatGPT } from './sessions';
import { ConnectionService } from './connections';
import { oauthRecord } from './mcpOAuth';
import { applySshConnection } from './sshConnections';
import { SkillService } from './skills/service';
import type { AgentToolHost, MemoryToolHost, RelayMcp, SetupToolHost, UiToolHost } from './mcp';
import { setupInstructions, setupKickoff } from './setup';
import { choiceOptions, greeting, modelFamilies, pendingChoice, PICK_AN_OPTION, roleDone, roleQuestion, versionQuestion } from '../shared/onboarding';
import { MemoryStore } from './memory';
import { accentHex, previewHtml, UI_INSTRUCTIONS, validateAgentUi, validateForm, validateTable, validateUi } from './intelligentUi';
import { RoutineService } from './routines';
import { IntegrationBlocked, ProjectService, isolatesAgentTasks, projectLocation } from './projects';
import { acquireProjectLease, claimAreasFromText, leaseAvailable, normalizeClaimAreas, reconcileProjectLeases, releaseProjectLease, PROJECT_LEASE_TTL_MS } from './projectLeases';
import { CheckpointService } from './checkpoints';
import { insideFolder, isInstructionFile, suggestedFolder, tooBroad } from './risk';
import { realFolderPath } from './paths';
import { resolveAttachments } from './attachments';
import { AudioService } from './audio';
import { parseExplicitProvider, resolveCapability, PROVIDER_LABELS, type CapabilityProvider } from '../shared/capabilities';
import { buildImageRoutes, directImageClientFactory, generateDirectOpenAI, runtimeProvider } from './capabilities';
import { ImageService } from './image';
import type { Attachment } from '../shared/types';
import { triggerLabel, validateRoutine } from '../shared/routines';
import type { RoutineInput } from '../shared/types';
import { listNames } from '../shared/agentPhase';
import { samePinList, withPinnedAgent, withoutPinnedAgent } from '../shared/sidebarOrder';

const providerAdapters: Record<ProviderKind, ProviderAdapter> = { anthropic: anthropicAdapter, openai: openaiAdapter, xai: xaiAdapter, muse: museAdapter };
/** Native runtimes resume their own sessions and can run guided setup and remote project work. */
const NATIVE_RUNTIMES = new Set<Adapter>([codexAdapter, codexChatAdapter, claudeCodeAdapter, claudeChatAdapter]);
/** Subscription sign-in routes through the vendor's own agent; API-key mode calls the API directly. */
const accountAdapters: Partial<Record<ProviderKind, Adapter>> = { openai: codexChatAdapter, anthropic: claudeChatAdapter };

interface ActiveRun {
  userInitiated?: boolean;
  id: string; abort: AbortController; toolAbort: AbortController; approvals: Map<string, (ok: boolean, remember?: boolean) => void>;
  /** Closes the assistant bubble that is streaming, so a view lands in order between text. */
  breakText?: () => void;
  /** Views being written (Claude Code streams render_ui), oldest first. Shown live, never saved; render_ui replaces one. */
  uiDrafts: Message[];
  /** notify_user calls in this run (capped so an agent can't spam notifications). */
  notifications: number;
  /** Agents the user @mentioned for this run; asking them needs no extra approval. */
  mentioned: Set<string>;
  /** remember/update_memory/forget_memory calls in this run (capped so one turn can't flood memory). */
  memoryWrites: number;
  /** send_message calls in this run (capped so one turn can't flood other agents). */
  sends: number;
  taskSessionId?: string;
  /** Repository writer lease held for this run (project execution); released when the run ends. */
  projectLeaseKey?: string;
  collaboration?: CollaborationGrant;
  collaborationRevoked?: boolean;
  ceiling?: { permissions: PermissionMode; folders: string[]; connections: string[] };
  /** For a run started by other agents' messages: the senders, their latest messages, and the hop count reached. */
  inbound?: { hop: number; latest: Map<string, Message> };
  /** Set when this run is Relay resuming a coordination plan. */
  coordinationPlanId?: string;
  /** The model called wait_for_user or report_work waiting/blocked for the open plan. */
  userWait?: boolean;
  /** What this turn was asked to do, in the asker's words. A plan opened in this turn takes it as its goal. */
  request?: string;
}

/** handoff_task's arguments: the checkpoint, plus the ownership being transferred (docs/ownership.md). */
interface HandoffRequest {
  agent: string; objective: string; decisions?: string; files?: string; completed?: string; remaining?: string; message?: string;
  deliverable?: string; scope?: string; retained?: string; interfaces?: string; acceptance?: string; ticket?: string;
}

/** Agent messages in a row without a user turn; the next send is refused, so agents can't bounce work around forever. */
const MAX_PEER_HOPS = 6;
const MAX_PEER_SENDS = MAX_MENTIONS;
/**
 * How often an open combine-plan is checked. It resumes at a check only when nobody it waits on is still working:
 * an agent that is running, or has the ask waiting in its inbox, is not late.
 */
const COORDINATION_HOLD_MS = 90_000;
/** Replies that arrived are shown to the primary after this long even if another agent is still working, once per batch. */
const COORDINATION_MAX_HELD_MS = 10 * 60_000;
function testClock(name: '__coordinationHoldMs' | '__coordinationMaxHeldMs', fallback: number) {
  const override = (globalThis as Record<string, unknown>)[name];
  return typeof override === 'number' && Number.isFinite(override) && override >= 0 ? override : fallback;
}
const coordinationHoldMs = () => testClock('__coordinationHoldMs', COORDINATION_HOLD_MS);
const coordinationMaxHeldMs = () => testClock('__coordinationMaxHeldMs', COORDINATION_MAX_HELD_MS);
const MAX_MEMORY_WRITES = 10;
const MEMORY_INSTRUCTIONS = [
  'Relay memory is shared by your Relay team across chats, tasks and runtimes. Relevant memories are listed in your instructions under "Relay memory" at the start of each turn.',
  "Call remember when you learn something that will still matter in later conversations: the user's preferences and corrections, decisions, project facts, people and how they work. Save one self-contained fact per call; skip one-off task details, things already in the project files, and anything secret.",
  'Before finishing each reply, check whether the user taught you a durable fact worth saving. If so, call remember now; do not wait for the user to ask. When the user explicitly asks you to remember something, save it before confirming. Only claim it was saved after a successful tool result; if saving fails, explain the failure.',
  "Use recall to look further. When a memory is outdated or wrong, fix it with update_memory or forget_memory; after relying on one, rate_memory. Don't tell the user about routine saves: Relay shows them a card.",
].join(' ');
/** When to keep talking to another agent and when to hand the work over so its owner talks to the user directly. */
const DELEGATION_INSTRUCTIONS = (user: string) => [
  `Everything you write goes to ${user}; other agents only see what you send them with send_message. Messages are one-way: after sending, tell ${user} who you asked and finish your turn. Replies arrive later as new messages and start a new turn for you. When ${user} asks you to give work to another agent, or the work belongs to that agent, use handoff_task: the receiving agent then owns it, works on it with ${user} in its own chat, and sends you a short report when it is done.`,
  "In a handoff, write what you know that the receiving agent doesn't (the request, constraints, decisions); don't restate its own findings back to it.",
  "To split project work in parallel, use delegate_task instead: the other agent gets a structured subtask of your project task (own worktree, own claimed areas, deliverable, scope, interfaces, acceptance) and you supervise it with list_work, report_work and review_work. You keep your own task and worktree. Give each subtask disjoint areas so the subtasks can run at the same time.",
].join(' ');
/** Tool names whose detail is a file path (Claude Code file tools, Codex file changes). Commands and tool arguments aren't. */
const FILE_TOOL = /^(Read|Edit|Write|MultiEdit|NotebookEdit|Edited files|create_file|edit_file|write_file)$/i;
const NOTIFY_INSTRUCTIONS = 'To ping or alert the user (when asked to, or when long work they are waiting on finishes), call the Relay tool notify_user. The user reads your chat in Relay, so do not use other notification tools.';
/** How generated media should come back: Relay turns supported connected-app results into inline cards itself. */
export const MEDIA_INSTRUCTIONS = [
  '## Generated images and audio (Relay)',
  'When the user asks you to generate an image, call the Relay tool generate_image with the prompt. That is the only image-generation tool: Relay routes it to the provider the user named, else the active runtime native image generation, else a configured direct provider integration, else it tells you a fallback needs the user agreement first. If the user named a provider (for example "Use ChatGPT to generate..."), pass provider exactly (openai for ChatGPT/OpenAI, anthropic for Claude, xai for Grok); never substitute another provider silently. If generate_image says a fallback needs agreement or a provider is unavailable, explain the service it names and ask the user; only after they agree, call generate_image again with approvedRouteId set to the route id it gave you. Do not use list_app_tools or call_app_tool to generate images. For audio, use a connected app tool when one fits (list_app_tools to check). Relay turns supported results into an inline card in the chat by itself — a player for audio, the picture for an image, each with a download — so your job is the generation, not the presentation.',
  'A tool result that carries a "[Relay] The user can see…" note confirms the user already sees that media inline. In that case reply briefly (for example "Here\'s the image you asked for.") and do not paste the media URL, repeat it as a markdown image or link, save it to a file, or describe the card. If the note says some media is still generating, check the generation status as the tool describes until it finishes; the same card updates.',
  'If you end up with a generated image only as an https URL and no "[Relay]" note confirms a card, present it as a markdown image — ![short description](https://…) — so Relay displays it inline with a download, never as a bare link or a link alone. This does not apply to ordinary web images you are citing as a source; link those normally.',
  'Do not use render_ui to show a generated image or play generated audio, and do not write media to a file unless the user asks for a file. Never start a new (paid) generation to fix a failed or expired result unless the user asks for one; re-checking the status is enough.',
].join('\n');

interface RunOutcome { queueRedirect?: boolean; outcome: 'done' | 'stopped' | 'error'; reply: string; error?: string }
interface TurnOptions { initiation: 'user' | 'peer' | 'handoff' | 'supervision' | 'routine' | 'setup' | 'delegation' | 'automatic' | 'coordination'; mentions?: AgentRef[]; attachments?: Attachment[]; peer?: Message[]; handoff?: { from: AgentRef; exchangeId?: string }; kickoff?: boolean; queuedId?: string; coordinationPlanId?: string }
interface StartingTurn { id: string; taskSessionId: string; abort: AbortController; projectLeaseKey?: string }

interface QueuedHandoff {
  to: string;
  ticketId?: string;
  from: AgentRef;
  sessionId: string;
  exchangeId: string;
  prompt: string;
  /** The recipient's copy of the handoff message. */
  messageId: string;
}

export class Coordinator implements AgentToolHost {
  private openAIChanging = false;
  private openAIProbes = 0;
  state: AppState = loadState();
  private runs = new Map<string, ActiveRun>();
  /** Reserves an agent during preparation without granting runtime tools. */
  private startingTurns = new Map<string, StartingTurn>();
  private currentTurn(botId: string) { return this.runs.get(botId) ?? this.startingTurns.get(botId); }
  private turnInProgress(botId: string, sessionId?: string) {
    const turn = this.currentTurn(botId);
    return !!turn && (sessionId === undefined || turn.taskSessionId === sessionId);
  }
  /** Task sessions whose worktree is being merged or removed; runs and handoffs wait for it. */
  private worktreeBusy = new Set<string>();
  /** Messages from other agents (recipient copies), waiting for the recipient to be free. Delivered together in one turn. */
  private inbox: { to: string; messageId: string }[] = [];
  /** Asynchronous task handoffs waiting for the receiving agent to become idle. */
  private handoffs: QueuedHandoff[] = [];
  private dispatching = new Set<string>();
  private preferQueue = new Set<string>();
  private queueRedirects = new Map<string, string>();
  private listeners = new Set<(e: AppEvent) => void>();
  private supervisionTimer?: ReturnType<typeof setInterval>;
  private coordinationTimer?: ReturnType<typeof setTimeout>;
  private workCursor = 0;
  readonly projects = new ProjectService({
    state: this.state,
    workspaceRoot: path.join(app.getPath('userData'), 'relay', 'project-workspaces'),
    locationChanged: id => this.projectTrust.invalidate(id),
    changed: () => { this.tickets.detachRemovedProjects(); this.invalidateHiddenCollaboration(); this.emit({ type: 'projects', projects: this.state.projects }); saveState(this.state, true); },
  });
  readonly projectTrust = new ProjectTrustController({
    confirm: options => {
      if (!this.confirmProjectFolder) throw new Error('Project trust requires the desktop confirmation UI.');
      return this.confirmProjectFolder(options);
    },
    get: id => this.projects.get(id), changed: () => this.projects.notifyChanged(),
    invalidate: id => {
      for (const bot of this.state.bots) {
        for (const session of bot.sessions ?? []) {
          const ticket = session.contract?.ticketId ? this.tickets.find(session.contract.ticketId) : undefined;
          const grant = this.collaboration.get(bot, session, true);
          const originatingProject = grant?.tickets.some(t => this.tickets.find(t.id)?.projectId === id);
          if (session.projectId !== id && session.trustedProjectId !== id && ticket?.projectId !== id && !originatingProject) continue;
          this.collaboration.revoke(bot.id, session.id);
          const run = this.runs.get(bot.id);
          if (run?.taskSessionId === session.id) { run.toolAbort.abort(); run.abort.abort(); }
          const starting = this.startingTurns.get(bot.id);
          if (starting?.taskSessionId === session.id) starting.abort.abort();
        }
      }
      // Invalidate descendants too, including consultations on a different task.
      for (const run of this.runs.values()) if (run.collaboration && !this.collaboration.valid(run.collaboration)) {
        run.toolAbort.abort(); run.abort.abort();
      }
    },
  });
  readonly tickets = new TicketService({
    state: this.state, load: loadTickets, save: saveTickets, backup: () => backupState('before-tickets'),
    changed: () => this.emit({ type: 'tickets', tickets: this.state.tickets }),
    projectsChanged: () => { this.emit({ type: 'projects', projects: this.state.projects }); saveState(this.state, true); },
  });
  readonly routines = new RoutineService({
    state: this.state,
    changed: () => { this.emit({ type: 'routines', routines: this.state.routines }); saveState(this.state, true); },
    busy: id => this.turnInProgress(id),
    run: (id, prompt) => this.execute(id, prompt, { initiation: 'routine' }),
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
  private delegatedQueues = new Map<string, { source: CollaborationGrant; hop: number; ceiling: NonNullable<ActiveRun['ceiling']> }>();
  private peerCapabilities = new Map<string, { permissions: PermissionMode; folders: string[]; connections: string[] }>();
  private collaboration = new CollaborationAuthority(() => this.state.bots, (bot, task) => {
    const ticket = task.contract?.ticketId ? this.tickets.find(task.contract.ticketId) : undefined;
    return !task.contract?.ticketId || (!!ticket && !ticketClosed(ticket.status) && ticket.assigneeId === bot.id && this.agentTickets().includes(ticket));
  }, task => {
    const ticket = task.contract?.ticketId ? this.tickets.find(task.contract.ticketId) : undefined;
    return ticket ? [ticket.id, ticket.projectId, ticket.assigneeId, ticket.scope, ticket.interfaces, ticket.acceptance, this.agentTickets().includes(ticket)] : undefined;
  }, id => {
    const ticket = this.tickets.find(id);
    return ticket && !ticketClosed(ticket.status) && this.agentTickets().includes(ticket)
      ? JSON.stringify([ticket.id, ticket.projectId, ticket.scope, ticket.interfaces, ticket.acceptance]) : undefined;
  });

  private invalidateHiddenCollaboration() {
    if (!this.collaboration || !this.tickets) return;
    this.collaboration.revokeUnavailableTickets();
    for (const bot of this.state.bots) for (const task of bot.sessions ?? []) {
      const ticket = task.contract?.ticketId ? this.tickets.find(task.contract.ticketId) : undefined;
      if ((task.projectId && !this.state.projects.some(p => p.id === task.projectId))
        || (task.contract?.ticketId && (!ticket || !this.agentTickets().includes(ticket)))) this.collaboration.revoke(bot.id, task.id);
    }
    this.stopRevokedCollaboration();
  }

  /** All task activation paths invalidate the previous task and immediately stop its descendants. */
  private activateTask(bot: Bot, task: TaskSession) {
    const previous = bot.activeSessionId;
    bot.activeSessionId = task.id;
    bot.sessionRef = task.sessionRef;
    if (previous && previous !== task.id) this.collaboration.revoke(bot.id, previous);
    this.stopRevokedCollaboration();
  }

  private revokeCollaboration(botId: string, sessionId?: string) {
    this.collaboration.revoke(botId, sessionId);
    this.stopRevokedCollaboration();
  }
  private stopRevokedCollaboration() {
    for (const run of this.runs.values()) if (run.collaboration && !this.collaboration.valid(run.collaboration)) { run.collaborationRevoked = true; run.abort.abort(); }
  }

  /** Effective authority for peer-triggered execution; never mutates the saved agent. */
  private executionBot(bot: Bot): Bot {
    const run = this.runs.get(bot.id);
    const grant = run?.collaboration;
    if (grant && !this.collaboration.valid(grant)) throw new Error('Task collaboration was revoked.');
    if (!run?.ceiling && !grant?.parent) return bot;
    const ceiling = run?.ceiling ?? grant;
    if (!ceiling) return bot;
    let permissions = lesserPermission(bot.permissions, ceiling.permissions);
    // Relay's private workspace never widens the sender's authority; a chosen folder (bot.cwd) must sit inside the ceiling.
    const chosen = this.chosenFolder(bot);
    if (permissions === 'auto' && chosen && !ceiling.folders.some(f => insideFolder(f, chosen))) permissions = 'standard';
    return { ...bot, permissions, mcpConnectionIds: (bot.mcpConnectionIds ?? []).filter(id => ceiling.connections.includes(id)), appGrants: {} };
  }

  readonly connections = new ConnectionService({
    executionBot: id => this.executionBot(this.bot(id)),
    state: this.state,
    changed: () => { this.emit({ type: 'mcp-connections', connections: this.state.mcpConnections }); this.persist(); },
    assertIdle: ids => { for (const id of ids) this.idle(id); },
    accessChanged: id => this.refreshTaskConfiguration(id, 'Extensions changed'),
    authorize: (id, title, detail, remember) => this.authorize(id, `${this.bot(id).name} wants to use ${title}`, detail, remember),
    botChanged: bot => this.putBot(bot),
    runSignal: id => {
      const run = this.runs.get(id);
      if (!run || run.abort.signal.aborted) throw new Error('An active agent run is required for this.');
      this.executionBot(this.bot(id));
      return AbortSignal.any([run.abort.signal, run.toolAbort.signal]);
    },
    notice: (id, text) => this.putMessage({ id: randomUUID(), botId: id, role: 'event', text, createdAt: Date.now(), runId: this.runs.get(id)?.id }),
    observeResult: (id, connection, tool, args, result) => {
      const r = result as Record<string, unknown>, callId = randomUUID();
      const notes = [this.audio.observe(id, connection, tool, args, r, callId), this.images.observe(id, connection, tool, args, r, callId)].filter(Boolean);
      return notes.length ? notes.join(' ') : undefined;
    },
  });
  /** Generated audio from connector results: inline cards with Relay's own saved copies. */
  /** Generated images from connector results: inline cards with Relay's own saved copies. */
  readonly images = new ImageService({
    messages: botId => this.state.messages[botId] ?? [],
    putMessage: m => this.putMessage(m),
    agentName: botId => this.state.bots.find(b => b.id === botId)?.name ?? 'the agent',
  });
  readonly audio = new AudioService({
    messages: botId => this.state.messages[botId] ?? [],
    putMessage: m => this.putMessage(m),
    agentName: botId => this.state.bots.find(b => b.id === botId)?.name ?? 'the agent',
  });
  /** Paid image generations in flight (bot + route + prompt), so a repeated call cannot double-charge. */
  private imageGenerationsInFlight = new Set<string>();

  /** The capability routes Relay can actually offer this agent for image generation. */
  imageRoutes(agentId: string) {
    const bot = this.executionBot(this.bot(agentId));
    return buildImageRoutes({
      runtime: bot.runtime,
      codexAvailable: !!this.state.runtimes?.codex?.available,
      providers: this.state.providers as never,
      connections: this.state.mcpConnections.map(c => ({ id: c.id, name: c.name, enabled: c.enabled, tools: c.tools ?? [] })),
      agentConnectionIds: bot.mcpConnectionIds ?? [],
    });
  }

  /**
   * The single routed image-generation entry point (Relay MCP generate_image). Explicit provider
   * wins, then native runtime, then a configured direct integration; any other provider needs the
   * user's agreement first. Paid calls happen exactly once and only after existing approvals.
   */
  async generateImage(agentId: string, input: { prompt: string; provider?: string; approvedRouteId?: string }): Promise<string> {
    const bot = this.executionBot(this.bot(agentId));
    if (bot.permissions === 'read-only') throw new Error('This read-only agent cannot generate images.');
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    if (!prompt || prompt.length > 4000) throw new Error('Describe the image to generate (up to 4,000 characters).');
    const named = (input.provider && ['openai', 'anthropic', 'xai', 'muse'].includes(input.provider) ? input.provider : undefined) as CapabilityProvider | undefined;
    const routes = this.imageRoutes(agentId);
    const resolution = resolveCapability(routes, { kind: 'image-generation', explicitProvider: named, preferredProvider: runtimeProvider(bot.runtime), approvedRouteId: input.approvedRouteId });
    const chatModel = bot.model || (bot.runtime === 'codex' || bot.runtime === 'claude-code' ? undefined : this.state.providers[bot.runtime]?.defaultModel);
    if (resolution.action === 'unavailable') return JSON.stringify({ status: 'unavailable', message: resolution.reason });
    if (resolution.action === 'ask') return JSON.stringify({ status: 'needs_user_agreement', message: resolution.reason, candidates: resolution.candidates.map(r => ({ routeId: r.id, service: r.service, via: r.via, imageModel: r.imageModel })) });
    const route = resolution.route;
    const flightKey = agentId + ':' + route.id + ':' + prompt;
    if (this.imageGenerationsInFlight.has(flightKey)) return JSON.stringify({ status: 'already_generating', message: 'That exact generation is already running. Wait for its card; do not start it again.' });
    if (route.via === 'native-runtime') {
      return JSON.stringify({ status: 'native_runtime', service: route.service, chatModel, message: 'Your runtime (' + route.service + ') exposes image generation natively. Generate the image with your built-in capability now, in this turn; Relay shows it as an image card with a Download button. Do not call a connected app or another provider for this image.' });
    }
    this.imageGenerationsInFlight.add(flightKey);
    try {
      if (route.via === 'direct-integration') {
        const apiKey = getKey('openai');
        if (!apiKey) throw new Error('The OpenAI API key is no longer configured. Add it in Models; nothing was generated.');
        const imageModel = route.imageModel ?? 'gpt-image-1';
        await this.authorize(agentId, bot.name + ' wants to generate an image with ' + route.service, 'Service: ' + route.service + ' (direct API integration)\nImage model: ' + imageModel + '\nChat model: ' + (chatModel ?? 'runtime default') + '\nPrompt: ' + prompt + '\n\nThis is a paid generation. Relay makes exactly one attempt and never retries it silently.');
        const signal = this.connectionsHostSignal(agentId);
        const payload = await generateDirectOpenAI(directImageClientFactory(), apiKey, this.state.providers.openai.baseUrl, imageModel, prompt, signal);
        const note = this.images.observe(agentId, { id: route.id, name: route.service }, 'generate_image', { prompt }, { structuredContent: payload }, randomUUID(), { service: route.service, model: imageModel, chatModel });
        return JSON.stringify({ status: 'generated', service: route.service, imageModel, chatModel, message: (note ?? 'The image was generated.') + ' Service: ' + route.service + '. Image model: ' + imageModel + '. Chat model: ' + (chatModel ?? 'runtime default') + '.' });
      }
      // Connector route: the existing approval, permission and card pipeline carries the call.
      const result = await this.connections.callTool(agentId, route.connectionId!, route.tool!, { prompt });
      const blocks = (result.content ?? []) as unknown as { type?: string; text?: string }[];
      const text = blocks.filter(b => b.type === 'text').map(b => b.text ?? '').join('\n');
      return JSON.stringify({ status: result.isError ? 'failed' : 'generated', service: route.service, imageModel: route.imageModel, chatModel, message: (text || 'The connected app answered.') + ' Service: ' + route.service + '. Chat model: ' + (chatModel ?? 'runtime default') + '.' });
    } finally { this.imageGenerationsInFlight.delete(flightKey); }
  }

  private connectionsHostSignal(agentId: string): AbortSignal {
    const run = this.runs.get(agentId);
    if (!run || run.abort.signal.aborted) throw new Error('An active agent run is required for this.');
    return AbortSignal.any([run.abort.signal, run.toolAbort.signal]);
  }

  constructor(private readonly confirmProjectFolder?: (options: import('electron').MessageBoxOptions) => Promise<{ response: number }>) {
    // No run survives a restart, so every persisted writer lease is orphaned; worktrees are kept.
    reconcileProjectLeases(this.state, Date.now(), true);
    // Saved sign-in flags can outlive their session (a one-hour token with no refresh token); re-derive them on load.
    for (const c of this.state.mcpConnections) if (c.auth === 'oauth') c.signedIn = oauthRecord.hasSession(c.id);
    try { this.state.memoryCount = this.memory.count(); } catch (e) { console.error('Relay memory is unavailable:', e); }
    try { this.audio.recover(this.state.messages); } catch (e) { console.error('Audio card recovery failed:', e); }
    try { this.images.recover(this.state.messages); } catch (e) { console.error('Image card recovery failed:', e); }
  }
  closeMemory() { clearInterval(this.supervisionTimer); clearTimeout(this.coordinationTimer); this.memoryStore?.close(); this.memoryStore = undefined; }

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
    const bot = this.executionBot(this.bot(agentId)), run = this.runs.get(agentId);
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
  setMcp(mcp: RelayMcp) {
    this.mcp = mcp;
    this.reconcileWork(true);
    clearInterval(this.supervisionTimer);
    this.supervisionTimer = setInterval(() => { try { this.reconcileWork(); } catch (e) { console.error('Work reconciliation failed:', e); } }, SUPERVISION_INTERVAL);
    this.supervisionTimer.unref();
    this.interruptPlans();
    this.armCoordination();
  }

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
    renderAgentUi: (agentId, view) => {
      const run = this.runs.get(agentId);
      if (!run) throw new Error('Views can only be shown while you are answering the user.');
      let checked, old: Message | undefined;
      checked = validateAgentUi(view);
      if (view.replaces) {
        old = this.state.messages[agentId]?.find(m => m.id === view.replaces!.trim() && m.role === 'ui' && m.ui);
        if (!old) throw new Error(`There is no earlier view with id "${view.replaces}" in this chat. Use the view id from that render_ui/render_agent_ui result, or leave replaces out to show a new view.`);
      }
      run.breakText?.();
      const id = randomUUID();
      this.putMessage({ id, botId: agentId, role: 'ui', text: checked.title, ui: { title: checked.title, html: '', height: checked.height, spec: checked.spec }, createdAt: Date.now(), runId: run.id });
      if (old) this.putMessage({ ...old, ui: { ...old.ui!, replacedBy: id } });
      return `Showing "${checked.title}" to the user now (view id: ${id}${old ? '; it replaces the earlier version' : ''}). Don't describe the view again; continue only if you have something to add.`;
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
    if (this.turnInProgress(botId)) throw new Error(`Wait for ${bot.name} to finish its reply, then apply the setup.`);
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
    try { facts = this.memory.relevant(prompt, bot.id); } catch (error) {
      console.error('Relay memory retrieval failed:', error);
      return 'Relay memory retrieval is unavailable for this turn. Do not assume no saved memories exist.';
    }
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
    searchSessions: (agentId, p) => this.searchSessions(agentId, p),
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
    const worktree = this.taskWorktree(bot);
    if (worktree) return worktree.executionPath;
    if (bot.cwd) return bot.cwd;
    const dir = path.join(app.getPath('userData'), 'relay', 'workspaces', bot.id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** The active task's own Git worktree, once its first run has created it. */
  private taskWorktree(bot: Bot): ProjectWorkspace | undefined {
    const session = bot.sessions?.find(s => s.id === bot.activeSessionId);
    return session?.workspaceMode === 'worktree' && session.workspace?.mode === 'git-worktree' ? session.workspace : undefined;
  }

  /** A folder the user chose for the agent, as opposed to Relay-owned ones (its private workspace or a task worktree). */
  private chosenFolder(bot: Bot): string | undefined {
    return this.taskWorktree(bot) ? undefined : bot.cwd || undefined;
  }

  private trustedTaskProject(bot: Bot): Project | undefined {
    const session = activeSession(bot);
    const ticket = session.contract?.ticketId ? this.tickets.find(session.contract.ticketId) : undefined;
    // Conflicting bindings (for example a ticket from another project) are ambiguous, so neither applies.
    const ids = new Set([session.projectId, session.trustedProjectId, ticket?.projectId].filter(Boolean));
    if (ids.size !== 1) return undefined;
    const [id] = ids;
    const project = this.state.projects.find(p => p.id === id);
    const run = this.runs.get(bot.id);
    if (run && (run.abort.signal.aborted || run.taskSessionId !== session.id
      || (run.collaboration && !this.collaboration.valid(run.collaboration)))) return undefined;
    return project && validProjectFolderTrust(project, project.folderTrust) ? project : undefined;
  }

  /** An app-managed worktree of this trusted project. Paths outside Relay's workspace store are not covered. */
  private managedWorktreeContains(bot: Bot, project: Project, target: string): boolean {
    const session = activeSession(bot);
    const workspace = session.workspace;
    if (session.workspaceMode !== 'worktree' || workspace?.mode !== 'git-worktree' || workspace.projectId !== project.id || !workspace.worktreePath) return false;
    const store = path.join(app.getPath('userData'), 'relay', 'project-workspaces');
    if (path.basename(workspace.worktreePath) !== workspace.id || !insideFolder(store, workspace.worktreePath)) return false;
    return insideFolder(workspace.worktreePath, target);
  }

  private trustedProjectRead(bot: Bot, target: string): boolean {
    const project = this.trustedTaskProject(bot);
    if (!project) return false;
    const inScope = projectTrustContains(project, project.folderTrust, target) || this.managedWorktreeContains(bot, project, target);
    return inScope && this.writableFolders(bot, true).some(root => insideFolder(root, target));
  }

  /**
   * Where Auto may change files without asking: the working folder plus folders the user allowed for the current task.
   * A worktree task changes only its own copy; the shared checkout stays readable (`forRead`) but not writable.
   */
  private writableFolders(bot: Bot, forRead = false): string[] {
    const session = activeSession(bot);
    const project = this.trustedTaskProject(bot);
    const shared = project && (forRead || session.workspaceMode !== 'worktree') ? [project.folderTrust!.root] : [];
    const folders = [this.workingFolder(bot), ...(session.folders ?? []), ...shared];
    const run = this.runs.get(bot.id);
    const grant = run?.collaboration;
    const ceiling = run?.ceiling ?? grant;
    if (!ceiling) return folders;
    if (grant && !this.collaboration.valid(grant)) return [];
    // The receiver keeps its own private workspace; everything else must already be within the sender's folders.
    const own = this.chosenFolder(bot) ? undefined : this.workingFolder(bot);
    return folders.filter(f => f === own || ceiling.folders.some(root => insideFolder(root, f)));
  }

  /** The SSH connection backing a remote project, when the project has one. */
  private remoteConnection(project: Project) {
    return project.location ? this.state.mcpConnections.find(c => c.id === project.location!.connectionId && c.transport === 'ssh') : undefined;
  }

  /**
   * A remote project task works only while its backing connection exists, is turned on, is granted to this
   * agent, and the agent's runtime can reach Relay's tools (ssh_exec travels through them). Fail closed.
   */
  private assertRemoteProjectAccess(bot: Bot, project: Project) {
    const connection = this.remoteConnection(project);
    if (!connection) throw new Error(`${project.name}'s SSH connection is missing. Set it up again in Project settings.`);
    if (!connection.enabled) throw new Error(`${project.name}'s SSH connection is turned off. Turn it on in Project settings before running this task.`);
    if (!bot.mcpConnectionIds?.includes(connection.id)) throw new Error(`${bot.name} doesn't have access to ${project.name} yet. Give it access in Project settings, under Agent access.`);
    if (!NATIVE_RUNTIMES.has(this.adapterFor(bot))) throw new Error(`${bot.name}'s runtime can't work on a remote project. Switch what runs this agent first.`);
    return connection;
  }

  /**
   * User-only (renderer IPC): choose the trusted local project the current task works in, or clear it with null.
   * 'worktree' gives the task its own Git worktree. When mode is omitted, a project that isolates coding tasks uses a worktree.
   */
  async setTaskProject(botId: string, projectId: string | null, mode?: 'shared' | 'worktree') {
    const bot = this.idle(botId);
    const session = activeSession(bot);
    if (projectId === null) {
      if (this.taskWorktree(bot)) throw new Error('Merge or discard this task’s worktree first.');
      // A remote task is bound by projectId alone (no folder trust), so either field can hold the binding.
      const boundId = session.trustedProjectId ?? session.projectId;
      if (!boundId) return;
      const name = this.state.projects.find(p => p.id === boundId)?.name ?? 'the project';
      if (session.projectId === boundId) delete session.projectId;
      delete session.trustedProjectId;
      delete session.workspaceMode;
      delete session.claims;
      this.revokeCollaboration(botId, session.id);
      this.putBot(bot);
      this.putMessage({ id: randomUUID(), botId, role: 'event', createdAt: Date.now(), text: `This task no longer works in the ${name} folder.` });
      return;
    }
    const project = this.state.projects.find(p => p.id === projectId);
    if (!project) throw new Error('Project not found.');
    if (project.location) {
      // Remote project: no folder trust and no worktree; the task is scheduled on the project and the agent
      // reaches its folder through the project's SSH connection, granted per agent.
      if (mode === 'worktree') throw new Error(`${project.name} is on another computer. Worktrees are only for local Git projects.`);
      if (this.taskWorktree(bot)) throw new Error('Merge or discard this task’s worktree first.');
      this.assertRemoteProjectAccess(bot, project);
      if (session.projectId === project.id && !session.trustedProjectId) { this.putBot(bot); return; }
      if (session.projectId || session.trustedProjectId) throw new Error('This task is bound to a different project. Finish or rebind that work first.');
      session.projectId = project.id;
      delete session.claims;
      this.revokeCollaboration(botId, session.id);
      this.putBot(bot);
      this.putMessage({ id: randomUUID(), botId, role: 'event', createdAt: Date.now(), text: `This task works on ${project.name} on its server (${project.path}) over SSH. Commands run there with your approval; the project's files stay on the server, and Relay takes no checkpoints of them.` });
      return;
    }
    if (!validProjectFolderTrust(project, project.folderTrust)) throw new Error(`Trust the ${project.name} folder first, from the project's Folder access.`);
    const resolved = mode ?? (isolatesAgentTasks(project) ? 'worktree' : 'shared');
    if (this.taskWorktree(bot) && (projectId !== session.trustedProjectId || resolved !== 'worktree')) throw new Error('Merge or discard this task’s worktree first.');
    if (session.trustedProjectId === project.id && (session.workspaceMode === 'worktree') === (resolved === 'worktree')) { session.projectId = project.id; this.putBot(bot); return; }
    let integration = project.integrationBranch;
    if (resolved === 'worktree') {
      if (!(await projectLocation(project.path)).repositoryRoot) throw new Error(`${project.name} isn't a Git repository, so it can't have isolated worktrees. Use the shared folder instead.`);
      integration = await this.projects.ensureIntegrationBranch(project.id);
    }
    if (this.turnInProgress(botId) || activeSession(bot) !== session) throw new Error('The task changed. Try again.');
    session.trustedProjectId = project.id;
    if (session.projectId !== project.id) delete session.claims;
    session.projectId = project.id;
    if (resolved === 'worktree') session.workspaceMode = 'worktree'; else delete session.workspaceMode;
    this.revokeCollaboration(botId, session.id);
    this.putBot(bot);
    this.putMessage({ id: randomUUID(), botId, role: 'event', createdAt: Date.now(), text: resolved === 'worktree'
      ? `This task works in its own Git worktree of the trusted ${project.name} folder, created from ${integration} on its next run. Commit on that branch; review merges it into ${integration} and does not push. ${permissionInFolder(bot.permissions)}`
      : `This task works in the trusted ${project.name} folder (${project.folderTrust!.root}). ${permissionInFolder(bot.permissions)}` });
  }

  /**
   * User-only (renderer IPC): start a fresh task for an agent in a local project.
   * The task is bound for project scheduling (projectId) and folder trust (trustedProjectId);
   * its worktree, writer lease and boundary checks happen at run start.
   */
  async startProjectTask(projectId: string, botId: string, areas?: string[]): Promise<{ sessionId: string }> {
    const project = this.state.projects.find(p => p.id === projectId);
    if (!project) throw new Error('Project not found.');
    if (project.location) {
      // Remote project: the fresh task is scheduled on the project (projectId only, never folder trust or a
      // worktree) and runs through the project's SSH connection, which the agent must already be granted.
      if (areas?.length) throw new Error('Area claims are for local worktree tasks. A remote project task claims the whole project while it writes.');
      this.assertRemoteProjectAccess(this.idle(botId), project);
      this.startTask(botId, false);
      const bot = this.bot(botId);
      const session = activeSession(bot);
      session.projectId = project.id;
      delete session.trustedProjectId; delete session.workspaceMode; delete session.claims;
      session.configuration = configuration(bot, this.state);
      this.putBot(bot);
      this.projects.touch(project.id);
      return { sessionId: session.id };
    }
    if (!validProjectFolderTrust(project, project.folderTrust)) throw new Error(`Trust the ${project.name} folder first, from the project's Folder access.`);
    this.idle(botId);
    this.startTask(botId, false);
    const bot = this.bot(botId);
    const session = activeSession(bot);
    session.projectId = project.id;
    const claims = normalizeClaimAreas(areas);
    if (claims.length) session.claims = claims;
    try { await this.setTaskProject(botId, projectId); }
    catch (e) { delete session.projectId; this.putBot(bot); throw e; }
    session.configuration = configuration(bot, this.state);
    this.putBot(bot);
    this.projects.touch(project.id);
    return { sessionId: session.id };
  }

  /** Binds a project task to its project's trust and workspace mode, before its worktree is prepared. */
  private async bindProjectExecution(bot: Bot, session: TaskSession) {
    const project = this.state.projects.find(p => p.id === session.projectId);
    if (!project) throw new Error('This task\u2019s project no longer exists. Remove the project from this task before running it.');
    if (project.location) {
      // Remote project: no folder trust or worktree to prepare; the run lives or dies by the SSH grant.
      if (session.trustedProjectId) throw new Error('This task is bound to a different trusted project. Finish or rebind that work first.');
      this.assertRemoteProjectAccess(bot, project);
      return;
    }
    if (session.trustedProjectId && session.trustedProjectId !== project.id) throw new Error('This task is bound to a different trusted project. Finish or rebind that work first.');
    if (!validProjectFolderTrust(project, project.folderTrust)) throw new Error(`This task works in a project whose folder is no longer trusted. Trust the ${project.name} folder again, or remove the project from this task.`);
    session.trustedProjectId = project.id;
    if (bot.permissions !== 'read-only' && isolatesAgentTasks(project) && session.workspaceMode !== 'worktree') {
      if (!(await projectLocation(project.path)).repositoryRoot) throw new Error(`${project.name} isn't a Git repository, so it can't have isolated worktrees. Use the shared folder instead.`);
      await this.projects.ensureIntegrationBranch(project.id);
      if (activeSession(bot) !== session || session.projectId !== project.id) throw new Error('The task changed while its project was being prepared. Send the message again.');
      session.workspaceMode = 'worktree';
    }
  }

  /**
   * Fail-closed boundary check before a project run: Relay verifies the task's execution
   * folder and writable set itself. Vendor runtimes are not OS-sandboxed by this check, so
   * writers on the same repository are also serialized by the writer lease below.
   */
  private verifyProjectBoundary(bot: Bot, session: TaskSession) {
    const project = this.state.projects.find(p => p.id === session.projectId);
    if (project?.location) { this.assertRemoteProjectAccess(bot, project); return; }
    if (!project || this.trustedTaskProject(bot)?.id !== project.id) throw new Error('This task works in a project whose folder is no longer trusted. Trust the folder again, or remove the project from this task.');
    const worktree = this.taskWorktree(bot);
    if (session.workspaceMode === 'worktree') {
      if (bot.permissions !== 'read-only' && !worktree) throw new Error('This task has no verified worktree yet. Send the message again.');
      if (worktree && !this.managedWorktreeContains(bot, project, worktree.executionPath)) throw new Error('The task worktree is outside Relay\u2019s workspace store. Discard it and start the task again.');
    }
    const allowed = [worktree?.executionPath, this.workingFolder(bot), project.folderTrust!.root, ...(session.folders ?? [])].filter(Boolean) as string[];
    for (const folder of this.writableFolders(bot)) {
      if (!allowed.some(root => insideFolder(root, folder))) throw new Error(`The task could write outside its project boundary (${folder}). The run was stopped before it started.`);
    }
  }

  /**
   * The areas this task claims while writing: its declared claims, else path-like areas from
   * its contract/ticket interfaces, else the whole project. Only worktree tasks may claim
   * less than the whole project; shared-folder tasks always claim everything.
   */
  private taskClaimAreas(bot: Bot, session: TaskSession): string[] {
    if (session.workspaceMode !== 'worktree') return [];
    if (session.claims?.length) return session.claims;
    const ticket = session.contract?.ticketId ? this.tickets.find(session.contract.ticketId) : undefined;
    return claimAreasFromText(session.contract?.interfaces ?? ticket?.interfaces);
  }

  /** Waits for the task's area claim, then takes it atomically. Readers never wait. */
  private async waitForProjectWriter(bot: Bot, session: TaskSession, project: Project, signal: AbortSignal): Promise<string> {
    // A remote project's lease identity is server + folder; never resolve its path on this computer.
    const resourceKey = project.location ? this.projects.resourceKey(project) : session.workspace?.resourceKey ?? (await projectLocation(project.path)).resourceKey;
    const claim = { projectId: project.id, resourceKey, botId: bot.id, sessionId: session.id, areas: this.taskClaimAreas(bot, session) };
    let announced = false;
    while (!leaseAvailable(this.state, claim)) {
      signal.throwIfAborted();
      // A holder with no live run in this process gave up without releasing (pre-run failure);
      // its lease is orphaned after a grace period, while its worktree is always kept.
      const held = Object.values(this.state.projectLeases ?? {}).find(l => l.resourceKey === resourceKey && l.botId !== bot.id);
      if (held && !this.turnInProgress(held.botId) && Date.now() - held.acquiredAt > 30_000) delete this.state.projectLeases![held.key];
      reconcileProjectLeases(this.state);
      if (leaseAvailable(this.state, claim)) break;
      if (!announced) {
        const held = Object.values(this.state.projectLeases ?? {}).find(l => l.resourceKey === resourceKey && l.botId !== bot.id);
        const holder = held && this.state.bots.find(b => b.id === held.botId);
        this.putMessage({ id: randomUUID(), botId: bot.id, role: 'event', createdAt: Date.now(), text: `Waiting for ${holder?.name ?? 'another agent'} to finish writing in ${held?.areas?.join(', ') || project.name}; this task runs when its claimed areas are free.` });
        announced = true;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    signal.throwIfAborted();
    const lease = acquireProjectLease(this.state, claim);
    try { saveState(this.state, true); }
    catch (e) { releaseProjectLease(this.state, lease.key, bot.id, session.id); throw e; }
    return lease.key;
  }

  /**
   * The claim_areas tool: the running task declares the project areas it will write.
   * Atomic: it fails, changing nothing, when another live task already claims an overlap.
   * Claims are logical ownership, not a filesystem lock.
   */
  claimAreas(agentId: string, areas: string[]): string {
    const bot = this.bot(agentId);
    const run = this.runs.get(agentId);
    if (!run || run.abort.signal.aborted || run.taskSessionId !== bot.activeSessionId) throw new Error('An active run is required.');
    const session = activeSession(bot);
    if (!session.projectId) throw new Error('This task is not working in a project. Bind it to a project first.');
    if (this.state.projects.find(p => p.id === session.projectId)?.location) throw new Error('A remote project task claims the whole project while it writes; area claims are for local worktree tasks.');
    if (session.workspaceMode !== 'worktree') throw new Error('Only worktree tasks can claim areas; this task shares the project folder, so it claims the whole project.');
    const normalized = normalizeClaimAreas(areas);
    if (!normalized.length) throw new Error('Name at least one project-relative area, such as "src/auth".');
    if (run.projectLeaseKey) {
      const project = this.state.projects.find(p => p.id === session.projectId)!;
      // Re-claim under this run's own key: excluded from its own conflict check, so this is atomic.
      acquireProjectLease(this.state, { projectId: project.id, resourceKey: session.workspace?.resourceKey ?? '', botId: bot.id, sessionId: session.id, areas: normalized });
    }
    session.claims = normalized;
    this.putBot(bot); saveState(this.state, true);
    return `Claimed ${normalized.join(', ')} for this task. Other tasks work in parallel outside those areas; a task claiming an overlap waits. Claims are logical ownership, not a filesystem lock: stay inside them, and call claim_areas again before editing anywhere else.`;
  }

  /**
   * The instruction-file policy governing `target` for this task's project, or undefined when
   * the target is not an AGENTS.md/CLAUDE.md inside that project. Bare filenames (shell edits
   * in the working folder) count as the project's when the task is project-bound.
   */
  instructionEditPolicy(bot: Bot, target: string): InstructionFilePolicy | undefined {
    if (!isInstructionFile(target)) return undefined;
    const session = activeSession(bot);
    const project = this.trustedTaskProject(bot) ?? (session.projectId ? this.state.projects.find(p => p.id === session.projectId) : undefined);
    if (!project || project.location) return undefined;
    if (path.isAbsolute(target)) {
      const roots = [project.folderTrust?.root, session.workspace?.executionPath].filter(Boolean) as string[];
      if (!roots.some(root => insideFolder(root, target))) return undefined;
    }
    return project.instructionFilePolicy;
  }


  private checkpointService?: CheckpointService;

  private get checkpoints(): CheckpointService {
    return this.checkpointService ??= new CheckpointService(path.join(app.getPath('userData'), 'relay', 'checkpoints'));
  }

  /** The folder a task's checkpoints cover: its worktree, or the trusted project folder for shared tasks. */
  private taskCheckpointFolder(bot: Bot): string | undefined {
    const worktree = this.taskWorktree(bot);
    if (worktree) return worktree.executionPath;
    const project = this.trustedTaskProject(bot);
    return project?.folderTrust?.root;
  }

  /** Pre-turn shadow snapshot of a project task's folder. Fail-open: a snapshot problem never blocks a turn. */
  private async snapshotTaskCheckpoint(bot: Bot, session: TaskSession) {
    if (!session.projectId && !session.trustedProjectId) return;
    const folder = this.taskCheckpointFolder(bot);
    if (!folder) return;
    try { await this.checkpoints.snapshot(folder, `Before ${bot.name}'s turn`); } catch { /* checkpoints are a safety net, not a gate */ }
  }

  async listTaskCheckpoints(botId: string): Promise<CheckpointInfo[]> {
    const bot = this.bot(botId);
    const folder = this.taskCheckpointFolder(bot);
    return folder ? this.checkpoints.list(folder) : [];
  }

  /** User-only rollback. The service snapshots the current state first, so the rollback is itself undoable. */
  async restoreTaskCheckpoint(botId: string, checkpointId: string): Promise<void> {
    const bot = this.bot(botId);
    if (this.turnInProgress(botId)) throw new Error(`Stop ${bot.name} or wait for the turn to finish before rolling back.`);
    const folder = this.taskCheckpointFolder(bot);
    if (!folder) throw new Error('This task has no project folder to roll back.');
    await this.checkpoints.restore(folder, checkpointId);
    this.putMessage({ id: randomUUID(), botId, role: 'event', createdAt: Date.now(), text: `Rolled back ${folder} to checkpoint ${checkpointId.slice(0, 7)}. A safety snapshot of the previous state was taken first.` });
  }

  /** Creates (or re-validates) the active task's worktree before a run. Read-only agents read the shared checkout instead. */
  private async prepareTaskWorktree(bot: Bot, session: TaskSession) {
    if (this.worktreeBusy.has(session.id)) throw new Error('This task’s worktree is being merged or removed. Try again in a moment.');
    const project = this.trustedTaskProject(bot);
    if (!project || project.id !== session.trustedProjectId) throw new Error('This task works in a worktree of a project whose folder is no longer trusted. Trust the folder again, or remove the project from this task.');
    if (bot.permissions === 'read-only') return;
    const before = session.workspace?.mode === 'git-worktree' ? session.workspace : undefined;
    // A fresh worktree gets a new identity, so one handed to another task (or merged and removed) never collides.
    const workspace = await this.projects.prepare(project.id, before ? session.id : `${session.id}:${randomUUID()}`, false, before);
    if (workspace.mode !== 'git-worktree') throw new Error(`${project.name} isn't a Git repository, so it can't have isolated worktrees. Use the shared folder instead.`);
    if (activeSession(bot) !== session || session.workspaceMode !== 'worktree' || session.trustedProjectId !== project.id || this.runs.has(bot.id)) {
      if (!before) await this.projects.removeWorktree(workspace).catch(() => {});
      throw new Error('The task changed while its worktree was being prepared. Send the message again.');
    }
    if (before) return;
    session.workspace = workspace;
    // The runtime's saved conversation belongs to the old folder; continue from the task checkpoint instead.
    bot.sessionRef = undefined;
    delete session.sessionRef;
    this.putBot(bot);
    const integration = project.integrationBranch ?? 'the integration branch';
    this.putMessage({ id: randomUUID(), botId: bot.id, role: 'event', createdAt: Date.now(),
      text: `Created a worktree for this task at ${workspace.worktreePath} on branch ${workspace.branch}, from ${workspace.baseCommit!.slice(0, 7)} of ${integration}.${workspace.sourceDirty ? ' Uncommitted changes in the project folder are not included.' : ''}` });
  }

  private idleWorktree(botId: string) {
    const bot = this.idle(botId);
    const session = activeSession(bot);
    const workspace = this.taskWorktree(bot);
    if (!workspace) throw new Error('This task has no worktree yet. It is created on the task’s next run.');
    if (this.worktreeBusy.has(session.id)) throw new Error('This worktree is already being merged or removed.');
    return { bot, session, workspace };
  }

  /** The task keeps its worktree mode; its next run starts a fresh worktree. */
  private closeWorktree(bot: Bot, session: TaskSession, text: string) {
    delete session.workspace;
    bot.sessionRef = undefined;
    delete session.sessionRef;
    this.putBot(bot);
    this.putMessage({ id: randomUUID(), botId: bot.id, role: 'event', createdAt: Date.now(), text });
    return text;
  }

  async taskWorkspaceChanges(botId: string) {
    const workspace = this.taskWorktree(this.bot(botId));
    if (!workspace) throw new Error('This task has no worktree yet. It is created on the task’s next run.');
    await this.projects.ensureIntegrationBranch(workspace.projectId).catch(() => undefined);
    return this.projects.worktreeChanges(workspace);
  }

  /** User-only (renderer IPC). Agents never merge or push their own work. */
  async mergeTaskWorkspace(botId: string): Promise<string> {
    const { bot, session, workspace } = this.idleWorktree(botId);
    this.worktreeBusy.add(session.id);
    try {
      const integration = await this.projects.ensureIntegrationBranch(workspace.projectId);
      const { commits, target } = await this.projects.mergeWorktree(workspace, session.title, integration);
      return this.closeWorktree(bot, session, commits
        ? `Merged ${commits} commit${commits === 1 ? '' : 's'} from ${workspace.branch} into ${target}. Nothing was pushed. The worktree was removed. The next run starts a fresh worktree from ${target}.`
        : 'The worktree had no changes to merge, so it was removed. Nothing was pushed. The next run starts a fresh worktree.');
    } catch (error) {
      if (error instanceof IntegrationBlocked) {
        this.putMessage({ id: randomUUID(), botId, role: 'event', createdAt: Date.now(), text: error.message });
      }
      throw error;
    } finally { this.worktreeBusy.delete(session.id); }
  }

  /** User-only (renderer IPC): drop the worktree and its branch without merging. */
  async discardTaskWorkspace(botId: string): Promise<string> {
    const { bot, session, workspace } = this.idleWorktree(botId);
    this.worktreeBusy.add(session.id);
    try {
      await this.projects.removeWorktree(workspace);
      return this.closeWorktree(bot, session, `Discarded the worktree and its branch ${workspace.branch}. The next run starts a fresh worktree.`);
    } finally { this.worktreeBusy.delete(session.id); }
  }

  /** Lets the agent change files in `folder` for the rest of its current task; a new task starts without it. */
  private grantFolder(bot: Bot, folder: string) {
    const session = activeSession(bot);
    const grant = this.runs.get(bot.id)?.collaboration;
    if (grant && !grant.folders.includes(folder)) grant.folders.push(folder);
    session.folders = [...(session.folders ?? []).filter(f => !insideFolder(folder, f)), folder];
    const ceiling = this.runs.get(bot.id)?.ceiling;
    if (ceiling && !ceiling.folders.includes(folder)) ceiling.folders.push(folder);
    this.putBot(this.bot(bot.id));
    this.putMessage({ id: randomUUID(), botId: bot.id, role: 'event', createdAt: Date.now(),
      text: `${bot.name} can change files in ${folder} for this task without asking. Risky commands still ask.` });
  }

  /** The use_folder tool: an agent asks once to work in a folder for its current task, instead of the user approving every change there. */
  async useFolder(agentId: string, requested: string, reason: string): Promise<string> {
    const bot = this.executionBot(this.bot(agentId));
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
    if (run && m.role !== 'user' && m.peer?.direction !== 'in' && (m.runId === run.id || (i < 0 && !m.runId))) m.runId ??= run.id;
    if (i >= 0) list[i] = m; else list.push(m);
    if (m.approval) {
      const n = this.state.notifications.find(n => n.messageId === m.id && n.kind === 'approval');
      if (n) {
        n.approval = { ...m.approval };
        // Approved, rejected or expired, the request has nothing left to do, so it leaves the inbox.
        if (n.approval.status !== 'pending') resolveNotification(n);
        this.publishNotifications();
      }
      else if (m.approval.status === 'pending') this.addNotification({
        kind: 'approval', botId: m.botId, agentName: this.bot(m.botId).name,
        title: m.approval.title, body: m.approval.detail, createdAt: m.createdAt,
        messageId: m.id, sessionId: m.sessionId, approval: { ...m.approval },
      });
    }
    this.emit({ type: 'message', message: m });
    this.persist();
    this.indexTranscript(m);
  }
  private transcriptBackfilled = false;

  /** Keeps the FTS5 transcript index current. The first message also backfills all saved history. Fail-open: search is an aid, never a reason to lose a message. */
  private indexTranscript(m: Message) {
    if (m.role !== 'user' && m.role !== 'assistant') return;
    try {
      const store = this.memory;
      if (!this.transcriptBackfilled) {
        this.transcriptBackfilled = true;
        for (const list of Object.values(this.state.messages)) for (const x of list) this.indexOneTranscript(store, x);
        return;
      }
      this.indexOneTranscript(store, m);
    } catch { /* the index rebuilds from history on a later coordinator */ }
  }

  private indexOneTranscript(store: MemoryStore, m: Message) {
    const bot = this.state.bots.find(b => b.id === m.botId);
    const session = bot?.sessions?.find(s => s.id === m.sessionId);
    store.indexTranscriptMessage({ id: m.id, botId: m.botId, botName: bot?.name, sessionId: m.sessionId ?? bot?.activeSessionId ?? '', sessionTitle: session?.title, role: m.role, text: m.text ?? '', createdAt: m.createdAt });
  }

  /**
   * The session_search tool: full-text search over this agent's own earlier conversations.
   * Modes: discover (ranked snippets grouped by session), read (one session transcript,
   * around the first match when a query is given), browse (recent sessions).
   */
  searchSessions(agentId: string, input: { query?: string; mode?: string; sessionId?: string; limit?: number }): string {
    const bot = this.bot(agentId);
    const mode = input.mode ?? (input.sessionId ? 'read' : 'discover');
    const when = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ');
    try {
      if (mode === 'browse') {
        const sessions = this.memory.browseTranscriptSessions({ botId: bot.id, limit: input.limit ?? 10 });
        if (!sessions.length) return 'No earlier conversations are indexed yet.';
        return ['Your earlier conversations (most recent first):', ...sessions.map(s => `- "${s.sessionTitle ?? 'Untitled task'}" (${when(s.lastAt)}), ${s.messages} searchable messages, session ${s.sessionId}`),
          'Use session_search with mode "read" and a session id to read one, or mode "discover" with a query to search.'].join('\n');
      }
      if (mode === 'read') {
        if (!input.sessionId) throw new Error('Provide a session_id to read (find one with mode "discover" or "browse").');
        const all = this.memory.readTranscriptSession(input.sessionId, { botId: bot.id });
        if (!all.length) return 'No indexed messages in that session (it may belong to another agent, or predate transcript indexing).';
        let start = 0;
        if (input.query) {
          const terms = input.query.toLowerCase().split(/\W+/).filter(t => t.length > 1);
          const at = all.findIndex(m => terms.some(t => m.text.toLowerCase().includes(t)));
          if (at >= 0) start = Math.max(0, at - 5);
        }
        const lines = all.slice(start, start + 40).map(m => `${m.role === 'user' ? 'User' : bot.name}: ${m.text.replace(/\s+/g, ' ').slice(0, 600)}`);
        return [`Session transcript (${all.length} searchable messages)${input.query ? ', from the first match' : ''}:`, ...lines].join('\n');
      }
      const query = (input.query ?? '').trim();
      if (!query) throw new Error('Provide a query to search, or use mode "browse" to list recent conversations.');
      const hits = this.memory.searchTranscript(query, { botId: bot.id, limit: input.limit ?? 20 });
      if (!hits.length) return `No earlier conversation of yours mentions "${query}".`;
      const bySession = new Map<string, typeof hits>();
      for (const h of hits) bySession.set(h.sessionId, [...(bySession.get(h.sessionId) ?? []), h]);
      const lines: string[] = [`Matches for "${query}" in your earlier conversations:`];
      for (const [sessionId, sessionHits] of [...bySession.entries()].slice(0, 8)) {
        const first = sessionHits[0];
        lines.push(`- "${first.sessionTitle ?? 'Untitled task'}" (${when(first.createdAt)}), ${sessionHits.length} match${sessionHits.length === 1 ? '' : 'es'}, session ${sessionId}`);
        for (const h of sessionHits.slice(0, 3)) lines.push(`  ${h.role === 'user' ? 'User' : bot.name}: ${h.snippet}`);
      }
      lines.push('Use session_search with mode "read" and a session id to read the full conversation around a match.');
      return lines.join('\n');
    } catch (e) {
      if (e instanceof Error && /Provide|session_id/.test(e.message)) throw e;
      return 'Session search is unavailable right now (the transcript index could not be read).';
    }
  }


  private hasRelayTools(bot: Bot): boolean {
    const adapter = this.adapterFor(bot);
    return !!this.mcp && (NATIVE_RUNTIMES.has(adapter) || adapter.relayToolLoop === true);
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

  /** A runtime that can answer one question. The role step runs before the user picks a model, so this uses whatever is already connected. */
  private suggestionRuntime(): RuntimeKind | null {
    const order: RuntimeKind[] = ['claude-code', 'codex', 'anthropic', 'openai', 'xai', 'muse'];
    return order.find(runtime => this.runtimeReady(runtime)) ?? null;
  }

  private runtimeReady(runtime: RuntimeKind): boolean {
    const account = (kind: 'openai' | 'anthropic') => (this.state.providers[kind].authMode ?? 'account') === 'account';
    switch (runtime) {
      case 'codex':
        return this.state.runtimes.codex.available && !!this.state.accounts.openai.planEnabled;
      case 'claude-code':
        return this.state.runtimes.claudeCode.available;
      case 'openai':
        return account('openai')
          ? this.state.runtimes.codex.available && !!this.state.accounts.openai.planEnabled
          : this.state.providers.openai.status === 'ok';
      case 'anthropic':
        if (account('anthropic')) return this.state.accounts.anthropic.signedIn;
        if (this.state.providers.anthropic.status === 'ok') return true;
        return !this.state.providers.anthropic.hasKey && this.state.providers.anthropic.status !== 'error';
      case 'xai':
      case 'muse':
        return this.state.providers[runtime].status === 'ok';
      default: {
        const unknown: never = runtime;
        throw new Error(`Unknown runtime ${unknown}`);
      }
    }
  }

  /** Names a role and a skill scope from a description of the work. Uses a connected model when one is ready, and the local library otherwise. */
  async suggestAgentRole(description: string): Promise<RoleDecision> {
    const text = description.trim().replace(/\s+/g, ' ').slice(0, 2000);
    if (text.length < 8) throw new Error('Describe the work in a sentence or two.');
    const roles = this.state.roles.filter(role => !role.adHoc);
    const installed = this.state.skills.filter(skill => skill.status === 'active' && !skill.ownerAgentId)
      .map(skill => ({ key: skill.id, name: skill.name, description: skill.description }));
    let catalog: { key: string; name: string; description: string }[] = [];
    try { catalog = (await this.skills.getCatalog()).filter(entry => !entry.installedId).map(entry => ({ key: entry.key, name: entry.name, description: entry.description })); }
    catch { /* offline or no sources: installed skills still count */ }
    const skills = [...installed, ...catalog];
    const input = { description: text, roles, skills };
    const runtime = this.suggestionRuntime();
    if (runtime) {
      try {
        const now = Date.now();
        const probe: Bot = {
          id: 'role-suggest', name: 'Relay', label: '', avatar: { shape: DEFAULT_AVATAR_SHAPE, color: 'blue' },
          runtime, status: 'idle', unread: false, createdAt: now, lastActivityAt: now,
        };
        const decided = interpretRoleReply(await this.oneShot(probe, roleDecisionPrompt({ ...input, skills: rankSkills(text, skills, 40) })), input);
        if (decided) return decided;
      } catch { /* the library decision below still names a role */ }
    }
    return decideRole(input);
  }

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
    if (init.avatar) assertAvatar(init.avatar);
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
    // Guided setup uses the native runtime flow. Direct API agents get the normal greeting.
    const setup = !!init.setup && NATIVE_RUNTIMES.has(this.adapterFor(bot));
    if (setup) bot.setup = 'pending';
    // Scripted first chat: the agent asks for its model family and role. It starts on the first ready family.
    const families = init.onboarding && !role ? modelFamilies(this.state) : [];
    if (families.length) {
      bot.runtime = families[0].runtime; bot.model = undefined; bot.onboarding = 'model';
    } else if (init.onboarding && !role) throw new Error('Set up a model first: sign in to Claude or ChatGPT, or install Claude Code or Codex.');
    this.state.bots.unshift(bot);
    this.state.messages[bot.id] = [];
    initializeSessions(this.state);
    this.putBot(bot);
    if (bot.onboarding) {
      this.scripted(bot, greeting(bot, this.state.settings.userName, this.state));
      return bot;
    }
    if (setup) {
      void this.execute(bot.id, setupKickoff(bot, this.state.settings.userName), { kickoff: true, initiation: 'setup' }).catch(e =>
        this.putMessage({ id: randomUUID(), botId: bot.id, role: 'error', text: `Setup couldn't start: ${(e as Error).message}`, createdAt: Date.now() }));
      return bot;
    }
    // Claude Code / Codex resume a vendor session and never see Relay history, so a fake first-person
    // greeting would be words the model did not say. API adapters replay history, so they get a real bubble.
    if (NATIVE_RUNTIMES.has(this.adapterFor(bot))) {
      this.putMessage({ id: randomUUID(), botId: bot.id, role: 'event', text: `${bot.name} is ready.`, createdAt: now });
    } else {
      const who = this.state.settings.userName ? `Hey ${this.state.settings.userName}, ` : 'Hey, ';
      const as = role ? `, your new ${role.title}` : '';
      this.putMessage({ id: randomUUID(), botId: bot.id, role: 'assistant', text: `${who}I'm ${bot.name}${as}, glad to be on the team! What would you like me to help you with?`, createdAt: now });
    }
    if (role) this.skills.scheduleScout(bot.id);
    return bot;
  }

  /** Messages Relay writes for the agent in its scripted first chat, a beat apart so they read as typed. */
  private scripted(bot: Bot, drafts: ReturnType<typeof greeting>) {
    const now = Date.now();
    drafts.forEach((d, i) => this.putMessage({ ...d, id: randomUUID(), createdAt: now + i } as Message));
  }

  /** A pick in the scripted first chat. Only the offered options are accepted; nothing reaches the model. */
  private answerOnboarding(bot: Bot, text: string) {
    const answer = text.trim();
    const card = pendingChoice(bot, this.state.messages[bot.id] ?? []);
    if (!card?.ui?.choice || !choiceOptions(card).includes(answer)) throw new Error(PICK_AN_OPTION);
    card.ui.choice.answer = answer;
    this.putMessage(card);
    this.putMessage({ id: randomUUID(), botId: bot.id, role: 'user', text: answer, createdAt: Date.now() });
    if (bot.onboarding === 'model') {
      const family = modelFamilies(this.state).find(f => f.label === answer);
      if (!family) throw new Error(PICK_AN_OPTION);
      bot.runtime = family.runtime;
      bot.model = undefined;
      bot.onboarding = 'version'; // no card yet: picks are refused until the versions arrive
      activeSession(bot).configuration = configuration(bot, this.state); // nothing has run yet
      this.putBot(bot);
      void this.listModels(family.runtime).then(r => (r.ok ? r.models : []), () => []).then(models => {
        const version = versionQuestion(bot, answer, models);
        if (version.length) { this.scripted(bot, version); return; }
        bot.onboarding = 'role'; // no list: the runtime's default model
        this.putBot(bot);
        this.scripted(bot, roleQuestion(bot, answer, this.state.roles, this.state.bots));
      });
      return;
    }
    if (bot.onboarding === 'version') {
      bot.model = card.ui.choice.values?.[answer];
      bot.onboarding = 'role';
      activeSession(bot).configuration = configuration(bot, this.state);
      this.putBot(bot);
      this.scripted(bot, roleQuestion(bot, answer, this.state.roles, this.state.bots));
      return;
    }
    bot.onboarding = undefined;
    const role = this.state.roles.find(r => !r.adHoc && r.title === answer);
    if (role) {
      this.applyRole(bot, role, false); // the family the user picked stays
      activeSession(bot).configuration = configuration(bot, this.state);
      this.putBot(bot);
      this.scripted(bot, [roleDone(bot, role.title)]);
      this.skills.scheduleScout(bot.id);
      return;
    }
    // Help me decide opens the native runtime's guided setup interview.
    if (!NATIVE_RUNTIMES.has(this.adapterFor(bot))) {
      this.putBot(bot);
      this.scripted(bot, [{ botId: bot.id, role: 'assistant', text: 'Tell me what you’d like help with. You can give me a role any time in my details.' }]);
      return;
    }
    bot.setup = 'pending';
    this.putBot(bot);
    void this.execute(bot.id, setupKickoff(bot, this.state.settings.userName, true), { kickoff: true, initiation: 'setup' }).catch(e =>
      this.putMessage({ id: randomUUID(), botId: bot.id, role: 'error', text: `Setup couldn't start: ${(e as Error).message}`, createdAt: Date.now() }));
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
    if (configChanged && this.turnInProgress(botId)) throw new Error('Stop this agent before changing its configuration.');
    if (configChanged) this.revokeCollaboration(botId);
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
    if (patch.avatar) assertAvatar(patch.avatar);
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
    if (relabeled) this.skills.scheduleScout(botId);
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
    const scope = (value: unknown, label: string) => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'string' || value.length > CONTRACT_FIELD_LIMIT) throw new Error(`${label} must be text of ${CONTRACT_FIELD_LIMIT.toLocaleString('en-US')} characters or fewer.`);
      return value.trim();
    };
    const role: RoleTemplate = { id: id ?? randomUUID(), title, instructions: input.instructions.trim(), defaultSkills,
      preferredRuntime: input.preferredRuntime || undefined, preferredModel: input.preferredModel?.trim() || undefined,
      permissions: input.permissions, handoffTargets: [...new Set(input.handoffTargets)],
      responsibilities: scope(input.responsibilities, 'Responsibilities'), handsOff: scope(input.handsOff, 'Hands off'), builtIn: existing?.builtIn, adHoc };
    if (existing) this.state.roles = this.state.roles.map(r => r.id === id ? role : r); else this.state.roles.push(role);
    this.emit({ type: 'roles', roles: this.state.roles });
    this.persist();
    return role;
  }

  assignRole(botId: string, roleId: string | null): Bot {
    const bot = this.bot(botId);
    if (this.turnInProgress(botId)) throw new Error('Stop this agent before changing its role.');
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
    for (const n of this.state.notifications) if (n.botId === botId && n.approval?.status === 'pending') { n.approval.status = 'expired'; resolveNotification(n); }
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
    if (this.turnInProgress(botId)) throw new Error('Stop this agent before changing tasks or context.');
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
    if (this.worktreeBusy.has(previous.id)) throw new Error('This task’s worktree is being merged or removed. Try again in a moment.');
    this.revokeCollaboration(botId, previous.id);
    const history = (this.state.messages[botId] ?? []).filter(m => m.sessionId === previous.id);
    const movedPlan = carryContext ? previous.plan : undefined;
    delete previous.plan;
    const checkpoint = carryContext ? structuredClone(previous.checkpoint) : emptyCheckpoint();
    if (carryContext && !checkpoint.objective) checkpoint.objective = history.find(m => m.role === 'user')?.text.slice(0, 2000) ?? '';
    // A different runtime/model starts from the checkpoint alone: the old model's words (e.g. "I'm Codex") would read as
    // the new model's own. The setup (role, instructions, skills, memories, connectors, project workspace) still carries.
    const engineChanged = carryContext && engineOf(previous.configuration) !== engineOf(configuration(bot, this.state));
    const bound = previous.trustedProjectId ? this.state.projects.find(p => p.id === previous.trustedProjectId) : undefined;
    const isolate = !carryContext && !!bound && bot.permissions !== 'read-only' && isolatesAgentTasks(bound);
    const session: TaskSession = { id: randomUUID(), title: carryContext ? previous.title : 'New task', createdAt: Date.now(),
      parentId: carryContext ? previous.id : undefined, configuration: configuration(bot, this.state), checkpoint,
      projectId: previous.projectId, trustedProjectId: previous.trustedProjectId, workspaceMode: isolate ? 'worktree' : previous.workspaceMode, workspace: carryContext ? previous.workspace : undefined, claims: carryContext ? previous.claims : undefined,
      // A continuation is the same work: ownership and the report owed to the delegating agent carry over.
      ...(carryContext && previous.contract ? { contract: structuredClone(previous.contract) } : {}),
      ...(movedPlan ? { plan: movedPlan } : {}),
      ...(carryContext && previous.requestedBy ? { requestedBy: previous.requestedBy } : {}),
      carryover: carryContext && !engineChanged ? recentExcerpts(history, bot.name) || previous.carryover : '' };
    if (session.requestedBy) delete previous.requestedBy;
    // A continuation takes the worktree over; only one task may own it.
    if (carryContext && session.workspace) delete previous.workspace;
    if (carryContext && session.contract?.progress) delete previous.contract!.progress;
    if (carryContext) for (const owner of this.state.bots) for (const task of owner.sessions ?? []) {
      if (task.contract?.coordinatorId === botId && task.contract.progress?.supervisorSessionId === previous.id) {
        task.contract.progress.supervisorSessionId = session.id;
        this.putBot(owner);
      }
    }
    this.pauseQueue(bot, 'The task changed');
    bot.sessions!.push(session); this.activateTask(bot, session);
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
    if (bot.activeSessionId !== session.id) { this.revokeCollaboration(botId); this.pauseQueue(bot, 'The task changed'); }
    this.activateTask(bot, session);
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
    if (JSON.stringify(session.checkpoint) !== JSON.stringify(clean)) this.revokeCollaboration(botId, session.id);
    session.title = title.trim(); session.checkpoint = clean; bot.memoryNotes = memoryNotes.trim();
    this.putBot(bot);
  }

  interrupt(botId: string) {
    this.queueRedirects.delete(botId);
    this.revokeCollaboration(botId);
    const bot = this.bot(botId);
    // Stop also drops messages other agents sent meanwhile; the agents themselves keep working.
    const dropped = this.inbox.filter(r => r.to === botId).length + this.handoffs.filter(h => h.to === botId).length;
    this.inbox = this.inbox.filter(r => r.to !== botId);
    this.handoffs = this.handoffs.filter(h => h.to !== botId);
    if (dropped) this.putMessage({ id: randomUUID(), botId, role: 'event', text: `Stopped before reading ${dropped === 1 ? 'a message' : `${dropped} messages`} from other agents.`, createdAt: Date.now() });
    const plan = activeSession(bot).plan;
    if (plan) { plan.stopped = true; delete plan.wake; delete plan.reentry; this.armCoordination(); }
    try { this.pauseQueue(bot, 'Stopped'); }
    finally { this.currentTurn(botId)?.abort.abort(); }
  }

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
    const bot = this.bot(botId), session = activeSession(bot);
    const requestId = randomUUID();
    run.breakText?.();
    const message: Message = { id: randomUUID(), botId, role: 'approval', text: '', createdAt: Date.now(), runId: run.id,
      approval: { requestId, title, detail, status: 'pending', canRemember: !!remember } };
    this.putMessage(message); bot.status = 'waiting'; this.workState(bot, session, 'waiting', 'Waiting for user approval', 'approval-wait', 'approval'); this.putBot(bot);
    await new Promise<void>((resolve, reject) => {
      const finish = (approved: boolean, aborted = false, keep = false) => {
        run.approvals.delete(requestId); run.abort.signal.removeEventListener('abort', onAbort);
        if (approved && keep && remember) { remember(); message.approval!.remembered = true; }
        message.approval!.status = aborted ? 'expired' : approved ? 'approved' : 'denied'; this.putMessage(message);
        this.workState(bot, session, approved ? 'running' : 'blocked', approved ? undefined : aborted ? 'The run was stopped' : 'The user declined approval; do not retry', approved ? 'approval-resume' : 'lifecycle', approved ? undefined : aborted ? 'stopped' : 'declined');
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
    const onboarding = this.state.bots.find(b => b.id === botId);
    if (onboarding?.onboarding) { this.answerOnboarding(onboarding, String(text ?? '')); return; }
    const mentions = this.queueMentions(botId, mentionIds);
    const attachments = resolveAttachments(attachmentIds);
    if (typeof text !== 'string' || (!text.trim() && !attachments.length) || text.length > 16000) throw new Error('Write a message or attach files (up to 16,000 characters).');
    await this.execute(botId, text, { mentions, attachments, initiation: 'user' });
  }

  /** Built-ins plus skills enabled for this agent. Shared by send, queue edit, and dispatch. */
  private composerCommands(bot: Bot): SlashCommand[] {
    return commandsFor(this.skills.listSkills(bot.id).map(skill => ({ id: skill.name, name: skill.name, description: skill.description })));
  }

  /** Runs a local slash command. Returns null when the text should be delivered to the agent. */
  private consumeLocalCommand(bot: Bot, text: string): LocalSlashCommand | null {
    const parsed = parseSlashCommand(text, this.composerCommands(bot));
    if (!parsed || parsed.command.kind !== 'local') return null;
    const { command, arg } = parsed;
    switch (command.name) {
      case 'ticket': {
        if (!arg) throw new Error(TICKET_USAGE);
        const projectId = activeSession(bot).projectId;
        const ticket = this.captureTicket(arg, projectId, bot.activeSessionId ? { botId: bot.id, sessionId: bot.activeSessionId } : undefined);
        this.putMessage({ id: randomUUID(), botId: bot.id, role: 'event', text: `Captured ${ticket.key} in the Inbox.`, createdAt: Date.now(), runId: LOCAL_COMMAND_RUN });
        return command;
      }
      case 'task':
        if (arg) throw new Error(TASK_USAGE);
        this.startTask(bot.id, false);
        return command;
      case 'handoff':
      case 'attach':
        throw new Error(`Run /${command.name} from the chat composer.`);
      default: {
        const unknown: never = command.name;
        throw new Error(`Unknown command /${unknown}.`);
      }
    }
  }

  private invokedSkill(bot: Bot, text: string): string | null {
    const parsed = parseSlashCommand(text, this.composerCommands(bot));
    return parsed?.command.kind === 'skill' ? parsed.command.name : null;
  }

  submitPrompt(botId: string, text: string, mentionIds: string[] = [], todo?: TodoRef, attachmentIds: string[] = [], delegatedBy?: string) {
    const bot = this.bot(botId);
    if (typeof text !== 'string' || text.length > 16000) throw new Error('Write a message or attach files (up to 16,000 characters).');
    if (bot.onboarding) { this.answerOnboarding(bot, text); return; }
    if (text.trim() && this.consumeLocalCommand(bot, text)) return;
    const mentions = this.queueMentions(botId, mentionIds);
    const attachments = resolveAttachments(attachmentIds);
    if (!text.trim() && !attachments.length) throw new Error('Write a message or attach files (up to 16,000 characters).');
    if ((bot.queue?.length ?? 0) >= 10) throw new Error('Queue is full (10 messages).');
    // Always enqueue composer submissions: acceptance is durable and independent of model latency.
    const item: QueuedMessage = { id: randomUUID(), botId, text, mentions, initiation: delegatedBy ? 'delegation' : 'user', ...(attachments.length ? { attachments } : {}),
      sessionId: activeSession(bot).id, configuration: configuration(bot, this.state), createdAt: Date.now(), ...(todo ? { todo } : {}) };
    if (delegatedBy) {
      const sourceRun = this.runs.get(delegatedBy), sourceBot = this.bot(delegatedBy);
      if (!sourceRun || sourceRun.abort.signal.aborted || !this.collaboration.valid(sourceRun.collaboration)) throw new Error('Delegation requires existing user task authority.');
      if (sourceRun.sends >= MAX_PEER_SENDS || (sourceRun.inbound?.hop ?? 0) >= MAX_PEER_HOPS) throw new Error('The shared collaboration send/hop budget is exhausted.');
      const effective = this.executionBot(sourceBot);
      if (this.delegatedQueues.size >= 4096) this.delegatedQueues.delete(this.delegatedQueues.keys().next().value!);
      this.delegatedQueues.set(item.id, { source: sourceRun.collaboration, hop: (sourceRun.inbound?.hop ?? 0) + 1,
        ceiling: { permissions: effective.permissions ?? 'standard', folders: this.writableFolders(sourceBot), connections: effective.mcpConnectionIds ?? [] } });
      sourceRun.sends++;
    }
    const queue = bot.queue ??= [];
    queue.push(item);
    try { saveState(this.state, true); } catch (e) { queue.pop(); throw e; }
    this.putBot(bot);
    setImmediate(() => this.flushInbox());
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
        if (item.supervision && !['delete', 'move'].includes(command.action)) throw new Error('Internal follow-ups cannot be edited, steered or rebound. Resume the queue or remove the follow-up.');
        if (command.action === 'hold') {
          if (bot.queueEditing || !command.token) throw new Error('An edit is already open.');
          bot.queueEditing = { id: item.id, token: command.token };
        } else if (command.action === 'edit' || command.action === 'cancel') {
          if (bot.queueEditing?.id !== item.id || bot.queueEditing.token !== command.token) throw new Error('This edit is no longer active.');
          let consumed: LocalSlashCommand | null = null;
          if (command.action === 'edit') {
            if (typeof command.text !== 'string' || (!command.text.trim() && !item.attachments?.length) || command.text.length > 16000) throw new Error('Write 1-16,000 characters, attach files, or delete the item.');
            consumed = command.text.trim() ? this.consumeLocalCommand(bot, command.text) : null;
            if (consumed) queue.splice(index, 1);
            else {
              const mentions = this.queueMentions(botId, command.mentions);
              item.text = command.text; item.mentions = mentions; delete item.error;
              item.initiation = 'user'; delete item.supervision; this.delegatedQueues.delete(item.id);
            }
          }
          delete bot.queueEditing;
          // Leaving an editor never implicitly starts work; Resume is explicit. /task already paused for the new task.
          if (consumed?.name !== 'task') this.pauseQueue(bot, 'Edit closed; resume when ready', false);
        } else {
          if (bot.queueEditing) throw new Error('Save or cancel the queued edit first.');
          if (command.action === 'send-now') {
            this.validateQueued(bot, item);
            item.initiation = 'user'; delete item.supervision; this.delegatedQueues.delete(item.id);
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
            item.initiation = 'user'; delete item.supervision; this.delegatedQueues.delete(item.id);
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
      const run = this.currentTurn(botId);
      if (run) { this.queueRedirects.set(botId, run.id); run.abort.abort(); }
    }
    this.putBot(bot);
    setImmediate(() => this.flushInbox());
  }

  private validateQueued(bot: Bot, item: QueuedMessage) {
    // Ticket dispatch can select its own task; ordinary composer messages remain bound to the active task.
    const session = item.todo ? bot.sessions?.find(s => s.id === item.sessionId) : activeSession(bot);
    if (item.botId !== bot.id || !session || item.sessionId !== session.id) throw new Error('The task changed. Choose Send to this task to update the binding.');
    if (item.configuration !== configuration(bot, this.state) || session.configuration !== item.configuration) throw new Error('Agent configuration changed. Review the task and update the binding.');
    if (item.todo) {
      const ticket = this.tickets.find(item.todo.todoId);
      if (!ticket || ticket.assigneeId !== bot.id || !this.sendable(ticket)) throw new Error('This ticket is no longer available for you to work on.');
      if (session.projectId && item.todo.projectId && item.todo.projectId !== session.projectId) throw new Error('This ticket belongs to another project than the task it was queued for.');
      if (usesChatGPT(bot, this.state) && session.runtimeBinding && session.runtimeBinding.registrationId !== this.state.accounts.openai.registrationId)
        throw new Error('This task belongs to another ChatGPT connection. Switch back or start a new task before sending this ticket.');
    }
    return this.queueMentions(bot.id, item.mentions.map(m => m.id));
  }

  /** Capture all instruction-bearing fields, independently of revision bookkeeping. */
  private supervisionSnapshot(c: WorkContract) {
    const p = c.progress!;
    return JSON.stringify([c.ownerId, c.coordinatorId, c.deliverable, c.scope, c.acceptance, c.ticketId,
      p.state, p.reason, p.result, p.evidence, p.gaps, p.supervisorSessionId]);
  }

  private validSupervision(bot: Bot, item: QueuedMessage) {
    const ref = item.supervision;
    if (!ref || ref.coordinatorId !== bot.id || item.botId !== bot.id || item.sessionId !== ref.coordinatorSessionId
      || bot.activeSessionId !== item.sessionId) return false;
    const owner = this.state.bots.find(b => b.id === ref.ownerId);
    const session = owner?.sessions?.find(s => s.id === ref.ownerSessionId), c = session?.contract, p = c?.progress;
    const supervisorTask = bot.sessions?.find(s => s.id === item.sessionId);
    const authority = supervisorTask && this.collaboration.get(bot, supervisorTask);
    if (!owner || owner.activeSessionId !== session?.id || !c || !p || c.ownerId !== owner.id
      || c.coordinatorId !== bot.id || p.supervisorSessionId !== item.sessionId || p.id !== ref.assignmentId
      || p.revision !== ref.revision || p.reviewWait?.revision === p.revision
      || !['idle-unfinished', 'error', 'review'].includes(p.state) || this.turnInProgress(owner.id)
      || !authority || authority.id !== ref.authorityId || this.supervisionSnapshot(c) !== ref.snapshot
      || item.configuration !== supervisorTask?.configuration || item.configuration !== configuration(bot, this.state)) return false;
    const ticket = c.ticketId ? this.tickets.find(c.ticketId) : undefined;
    return !c.ticketId || !!ticket && ticket.assigneeId === owner.id && !ticketClosed(ticket.status) && this.agentTickets().includes(ticket);
  }

  private dropSupervision(bot: Bot, item: QueuedMessage) {
    bot.queue = bot.queue?.filter(q => q.id !== item.id);
    if (bot.queueEditing?.id === item.id) delete bot.queueEditing;
    this.putBot(bot); saveState(this.state, true);
  }

  /** Prune even paused/busy queues on every reconciliation, without a model turn or attempt. */
  private pruneSupervision() {
    for (const bot of this.state.bots) for (const item of [...bot.queue ?? []])
      if (item.supervision && !this.validSupervision(bot, item)) this.dropSupervision(bot, item);
  }

  /** Reports, asynchronous handoffs, and user messages share arbitration, alternating when lanes are ready. A user pause only pauses that lane. */
  private async dispatch(botId: string) {
    if (this.turnInProgress(botId) || this.dispatching.has(botId)) return;
    const bot = this.state.bots.find(b => b.id === botId); if (!bot) return;
    const item = !bot.queuePaused && !bot.queueEditing ? bot.queue?.[0] : undefined;
    const inboxed = this.inbox.filter(r => r.to === botId);
    const handoffIndex = this.handoffs.findIndex(h => h.to === botId);
    if (!item && !inboxed.length && handoffIndex < 0) return;
    this.dispatching.add(botId);
    try {
      if (item?.supervision && !this.validSupervision(bot, item)) {
        this.dropSupervision(bot, item);
        return;
      }
      if (inboxed.length && (!item || !this.preferQueue.has(botId))) {
        this.inbox = this.inbox.filter(r => r.to !== botId);
        this.preferQueue.add(botId);
        await this.deliverPeerMessages(bot, inboxed.map(r => r.messageId));
      } else if (handoffIndex >= 0 && (!item || !this.preferQueue.has(botId))) {
        const handoff = this.handoffs.splice(handoffIndex, 1)[0];
        this.preferQueue.add(botId);
        await this.runQueuedHandoff(bot, handoff);
      } else if (item) {
        this.preferQueue.delete(botId);
        try {
          const consumed = this.consumeLocalCommand(bot, item.text);
          if (consumed) {
            const queue = bot.queue ?? [];
            const index = queue.findIndex(entry => entry.id === item.id);
            if (index >= 0) queue.splice(index, 1);
            if (!queue.length) { delete bot.queuePaused; delete bot.queueEditing; }
            saveState(this.state, true);
            this.putBot(bot);
          } else {
            const mentions = this.validateQueued(bot, item);
            const result = await this.execute(botId, item.text, { initiation: item.supervision ? 'supervision' : item.initiation ?? 'automatic', mentions, attachments: item.attachments, queuedId: item.id });
            if (result.outcome !== 'done' && !result.queueRedirect) this.pauseQueue(bot, result.error || 'Stopped');
          }
        } catch (e) {
          item.error = (e as Error).message || String(e);
          this.pauseQueue(bot, item.error);
        }
      }
    } finally {
      this.dispatching.delete(botId);
      setImmediate(() => this.flushInbox());
    }
  }

  /** Runs one turn and resolves with the agent's written reply (for agents without Relay tools, Relay sends it on). */
  private async execute(botId: string, text: string, opts: TurnOptions): Promise<RunOutcome> {
    const bot = this.bot(botId);
    if (this.turnInProgress(botId)) throw new Error(`${bot.name} is still working. Stop it first or wait for it to finish.`);
    if (opts.initiation === 'supervision') {
      const item = bot.queue?.find(q => q.id === opts.queuedId);
      if (!item?.supervision || !this.validSupervision(bot, item)) {
        if (item) this.dropSupervision(bot, item);
        return { outcome: 'done', reply: '' };
      }
    }
    if (opts.initiation === 'automatic') throw new Error('This queued work has no trusted initiation; review and resend it as a user request.');
    const delegation = opts.queuedId ? this.delegatedQueues.get(opts.queuedId) : undefined;
    if (opts.initiation === 'delegation' && (!delegation || !this.collaboration.valid(delegation.source))) throw new Error('Delegated queue authority expired; ask the user to renew this task.');
    if (usesChatGPT(bot, this.state)) {
      if (this.openAIChanging) throw new Error('Finish connecting ChatGPT before starting work.');
      const owner = activeSession(bot).runtimeBinding?.registrationId;
      if (owner && owner !== this.state.accounts.openai.registrationId) throw new Error('This task belongs to another ChatGPT connection. Switch back to that account or start a new task.');
    }
    // Project tasks (session.projectId) are bound, boundary-checked and lease-scheduled below, before delivery.
    if (RUNTIME_INFO[bot.runtime].comingSoon) {
      const notice = `${RUNTIME_INFO[bot.runtime].title} is coming soon. Use Change model in this agent's details to pick another runtime.`;
      if (opts.peer?.length) throw new Error(`${bot.name} can't answer yet. ${notice}`);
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
    if (opts.queuedId) {
      const item = bot.queue!.find(q => q.id === opts.queuedId)!;
      if (item.todo) this.prepareTicketTask(bot, item);
    }
    // Accepted or closed work is never reopened by a new message; the request starts its own task.
    const closed = opts.initiation === 'user' ? activeSession(bot).contract?.progress?.state : undefined;
    if (workClosed(closed)) this.startTask(botId, false, closed === 'complete' ? 'Previous assignment completed' : 'Previous assignment was closed');
    const session = activeSession(bot);
    const starting: StartingTurn = { id: randomUUID(), taskSessionId: session.id, abort: new AbortController() };
    const previousStatus = bot.status;
    let stopped = false;
    this.startingTurns.set(botId, starting);
    try {
      if (session.projectId || session.trustedProjectId) {
        bot.status = 'working';
        this.putBot(bot);
      }
      return await this.executeTurn(bot, session, text, opts, attachments, starting);
    } catch (e) {
      if (this.startingTurns.get(botId) !== starting || !starting.abort.signal.aborted) throw e;
      stopped = true;
      return { outcome: 'stopped', reply: '', queueRedirect: this.queueRedirects.get(botId) === starting.id };
    } finally {
      if (this.startingTurns.get(botId) === starting) {
        this.startingTurns.delete(botId);
        this.queueRedirects.delete(botId);
        if (starting.projectLeaseKey) releaseProjectLease(this.state, starting.projectLeaseKey, botId, session.id);
        setImmediate(() => this.flushInbox());
        if (this.state.bots.includes(bot)) {
          if (stopped) {
            const at = Date.now();
            Object.assign(bot, { status: 'idle', lastActivityAt: at, lastRun: { outcome: 'stopped', at, id: starting.id }, unread: true });
            this.putMessage({ id: randomUUID(), botId, sessionId: session.id, role: 'event', text: 'Stopped', createdAt: at, runId: starting.id });
            this.putBot(bot);
          } else if (bot.status !== previousStatus) {
            bot.status = previousStatus;
            this.putBot(bot);
          }
        }
        if (starting.projectLeaseKey) saveState(this.state, true);
      }
    }
  }

  private async executeTurn(bot: Bot, session: TaskSession, text: string, opts: TurnOptions, attachments: Attachment[], starting: StartingTurn): Promise<RunOutcome> {
    const botId = bot.id;
    const { handoff } = opts;
    // Other agents' messages are already in this chat. They are the turn's prompt.
    const incoming = opts.peer ?? [];
    const mentions = opts.mentions ?? [];
    const signal = starting.abort.signal;
    signal.throwIfAborted();
    if (session.projectId) { await this.bindProjectExecution(bot, session); signal.throwIfAborted(); }
    if (session.workspaceMode === 'worktree') { await this.prepareTaskWorktree(bot, session); signal.throwIfAborted(); }
    if (session.projectId) this.verifyProjectBoundary(bot, session);
    // Local tasks touch through their trusted binding; a remote task has only its project binding.
    const projectId = session.trustedProjectId ?? session.projectId;
    if (projectId) {
      this.projects.touch(projectId);
      await this.snapshotTaskCheckpoint(bot, session);
      signal.throwIfAborted();
    }
    if (session.projectId && bot.permissions !== 'read-only') {
      const project = this.projects.get(session.projectId);
      starting.projectLeaseKey = await this.waitForProjectWriter(bot, session, project, signal);
      signal.throwIfAborted();
    }
    if (session.projectId) this.verifyProjectBoundary(bot, session);
    // Preparation can yield. Recheck immediately before committing delivery; no await below.
    if (opts.queuedId) {
      const item = bot.queue?.find(q => q.id === opts.queuedId);
      if (opts.initiation === 'supervision' && (!item?.supervision || !this.validSupervision(bot, item))) {
        if (item) this.dropSupervision(bot, item);
        return { outcome: 'done', reply: '' };
      }
      if (!item || bot.queue?.[0] !== item || item.text !== text || bot.queuePaused || bot.queueEditing) throw new Error('The queue changed before delivery.');
    }
    const delegation = opts.queuedId ? this.delegatedQueues.get(opts.queuedId) : undefined;
    if (opts.initiation === 'delegation' && (!delegation || !this.collaboration.valid(delegation.source))) throw new Error('Delegated queue authority expired; ask the user to renew this task.');
    if (delegation) { this.collaboration.delegate(delegation.source, bot, session); this.stopRevokedCollaboration(); }
    if (session.contract?.ticketId && !this.agentTickets().some(t => t.id === session.contract!.ticketId)) throw new Error('This task belongs to a private or removed ticket board.');
    const inheritedInitiation = ['peer', 'handoff', 'supervision', 'delegation', 'coordination'].includes(opts.initiation);
    const scopedGrant = opts.initiation === 'user' || inheritedInitiation ? this.collaboration.get(bot, session) : undefined;
    if (inheritedInitiation && !scopedGrant) throw new Error('Originating task authority expired before execution; ask the user to renew it.');
    if (handoff) session.requestedBy = { ...handoff.from, exchangeId: handoff.exchangeId, handoff: true };
    // A turn is runtime activity. It moves the assignment to running unless the assignment is held on the user
    // (an explicit wait or blocker, a stop, a declined approval): only the user's own turn, a dispatch of the
    // work, or the owner reporting running releases that.
    const releases = ['user', 'handoff', 'delegation', 'setup'].includes(opts.initiation);
    if (session.contract?.progress && (releases || !heldForUser(session.contract.progress))) this.workState(bot, session, 'running');
    const history = workConversation((this.state.messages[botId] ?? []).filter(m => m.sessionId === session.id), this.state.bots, this.state.messages);
    // A reply belongs to work this agent already started, so it doesn't name the task or set its objective.
    const isReply = incoming.some(m => m.peer?.replyTo);
    // Another agent's message names the task by what it says, not by Relay's framing around it.
    const topic = incoming.length && !handoff ? incoming.map(m => m.text).join('\n') : text;
    if (opts.initiation !== 'supervision' && opts.initiation !== 'coordination' && !session.checkpoint.objective && !opts.kickoff && !isReply) session.checkpoint.objective = topic.slice(0, 2000);
    if (opts.initiation !== 'supervision' && opts.initiation !== 'coordination' && (session.title === 'New task' || session.title === 'Current task') && !isReply) session.title = opts.kickoff ? 'Setup' : (topic.trim() || attachments.map(a => a.name).join(', ')).replace(/\s+/g, ' ').slice(0, 70);
    if (scopedGrant) this.collaboration.refresh(bot, session);
    this.stopRevokedCollaboration();
    const ownership = this.ownershipLines(bot, session);
    const packet = [contextPacket(bot, session, undefined, ownership), this.memoryContext(bot, text)].filter(Boolean).join('\n\n');
    const recoveryContext = contextPacket(bot, session, history, ownership);
    const adapter = this.adapterFor(bot);
    const stateful = NATIVE_RUNTIMES.has(adapter);
    const attachmentCost = attachments.reduce((n, a) => n + (a.mime === 'text/plain' ? a.size : 4000), 0);
    if (!stateful && text.length + attachmentCost + packet.length + effectiveInstructions(bot).length > HISTORY_CHARS) throw new Error('This message, attachments, and saved context exceed the API context budget. Shorten the message, attachments, checkpoint, or instructions.');
    const bounded = boundedHistory(history.filter(m => !incoming.includes(m)), Math.max(0, HISTORY_CHARS - text.length - attachmentCost - packet.length - effectiveInstructions(bot).length), bot.name);
    const runId = starting.id;
    const historyNotice = !stateful && bounded.limited && !session.historyLimited;
    session.historyLimited = !stateful && bounded.limited;
    const now = Date.now();
    if (opts.kickoff) this.putMessage({ id: randomUUID(), botId, role: 'event', text: `${bot.name} will ask a few questions to set itself up.`, createdAt: now });
    else if (incoming.length) {
      // Messages that waited while the user switched tasks belong to the task they are answered in.
      for (const m of incoming) if (m.sessionId !== session.id) { m.sessionId = session.id; this.putMessage(m); }
    } else if (opts.initiation === 'coordination') {
      this.putMessage({ id: randomUUID(), botId, sessionId: session.id, role: 'event', text, createdAt: now, runId,
        internal: { kind: 'coordination', planId: opts.coordinationPlanId ?? session.plan?.id ?? '' } });
    } else {
      const message: Message = { id: randomUUID(), botId, sessionId: session.id, role: 'user', text, createdAt: now, runId,
        ...(attachments.length ? { attachments } : {}),
        ...(mentions.length ? { mentions } : {}) };
      if (opts.queuedId) {
        const pending = bot.queue?.find(q => q.id === opts.queuedId);
        if (opts.initiation === 'supervision' && (!pending?.supervision || !this.validSupervision(bot, pending))) {
          if (pending) this.dropSupervision(bot, pending);
          return { outcome: 'done', reply: '' };
        }
        const queue = bot.queue!, index = queue.findIndex(q => q.id === opts.queuedId);
        if (index !== 0 || bot.queuePaused || bot.queueEditing) throw new Error('The queue changed before delivery.');
        const [item] = queue.splice(index, 1), list = this.state.messages[botId] ??= [];
        if (item.supervision || item.initiation === 'delegation') message.role = 'event';
        if (item.supervision) message.internal = { kind: 'supervision', ...item.supervision };
        const supervised = item.supervision && this.state.bots.find(b => b.id === item.supervision!.ownerId)
          ?.sessions?.find(s => s.id === item.supervision!.ownerSessionId)?.contract?.progress;
        const previousCheck = supervised?.nextCheckAt;
        if (supervised) { supervised.followups++; supervised.nextCheckAt = now + SUPERVISION_INTERVAL; }
        list.push(message);
        try { saveState(this.state, true); }
        catch (e) { if (supervised) { supervised.followups--; supervised.nextCheckAt = previousCheck!; } list.pop(); queue.splice(index, 0, item); throw e; }
        // Durable intent before vendor execution: at most once automatic dispatch, never automatic replay.
        this.emit({ type: 'message', message }); this.putBot(bot);
        this.delegatedQueues.delete(item.id);
        if (item.todo) this.startedTodo(bot, item.todo);
      } else this.putMessage(message);
    }

    const latest = new Map(incoming.map(m => [m.peer!.agent.id, m] as const));
    const run: ActiveRun = { userInitiated: opts.initiation === 'user', id: runId, abort: starting.abort, toolAbort: new AbortController(), approvals: new Map(), projectLeaseKey: starting.projectLeaseKey,
      notifications: 0, uiDrafts: [], memoryWrites: 0, sends: 0, taskSessionId: session.id,
      collaboration: opts.initiation === 'user'
        ? this.collaboration.root(bot, session, this.writableFolders(bot))
        : ['peer', 'handoff', 'supervision', 'delegation', 'coordination'].includes(opts.initiation) ? this.collaboration.get(bot, session) : undefined,
      ...(delegation ? { ceiling: delegation.ceiling, inbound: { hop: delegation.hop, latest: new Map<string, Message>() } } : {}),
      ...(incoming.length ? { inbound: { hop: Math.max(...incoming.map(m => m.peer!.hop)), latest } } : {}),
      ...(opts.coordinationPlanId ? { coordinationPlanId: opts.coordinationPlanId } : {}),
      // A plan resume continues its own goal; any other turn is about what it was just asked.
      ...(opts.initiation === 'coordination' ? (session.plan?.goal ? { request: session.plan.goal } : {})
        : opts.initiation === 'supervision' || opts.kickoff ? {} : { request: topic }),
      // Messaging the agent that handed over this task needs no extra approval; replies never do (sendMessage).
      mentioned: new Set([...mentions.map(m => m.id), ...(handoff ? [handoff.from.id] : [])]) };
    if (incoming.length) {
      const capabilities = incoming.map(m => this.peerCapabilities.get(m.peer!.messageId));
      if (capabilities.some(c => !c)) throw new Error('Message execution authority expired; ask the user to restart this task.');
      const caps = capabilities as NonNullable<typeof capabilities[number]>[];
      run.ceiling = { permissions: caps.reduce((mode, cap) => lesserPermission(mode, cap.permissions), bot.permissions ?? 'standard'),
        folders: caps[0].folders.filter(f => caps.every(cap => cap.folders.some(root => insideFolder(root, f)))),
        connections: caps[0].connections.filter(id => caps.every(cap => cap.connections.includes(id))) };
    }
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
        case 'image': {
          // Native runtime image (e.g. Codex imageGeneration): same cards, persistence and download as connectors.
          try {
            this.images.observeNative(botId, { id: 'relay:native', name: e.service }, { key: `relay:native:${e.id}`, prompt: e.image.alt, images: [e.image] },
              { service: e.service, chatModel: e.chatModel });
          } catch (err) { console.error('Native image card failed:', err); }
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
    this.runs.set(botId, run);
    this.startingTurns.delete(botId);
    let outcome: RunOutcome = { outcome: 'done', reply: '' };
    try {
      signal.throwIfAborted();
      if (run.collaboration) run.collaboration.permissions = this.executionBot(bot).permissions ?? 'standard';
      if (historyNotice) this.putMessage({ id: randomUUID(), botId, role: 'event', text: 'Older messages are outside the task API history budget. The saved checkpoint and recent turns remain in context; the full transcript is kept here.', createdAt: Date.now(), runId });
      // A turn the user starts moves on from agents that never answered. A plan resume keeps whoever is still out.
      if (!incoming.length && !(opts.initiation === 'coordination' && session.plan?.outstanding.length)) delete bot.waitingOn;
      // Any run start, including one another agent's message started, moves the agent to the top of the sidebar.
      Object.assign(bot, { status: 'working', lastActivityAt: now });
      this.putBot(bot);

      const kind = bot.runtime === 'codex' || bot.runtime === 'claude-code' ? undefined : bot.runtime;
      const skillName = !incoming.length && !handoff && !opts.kickoff ? this.invokedSkill(bot, text) : null;
      const mcp = this.mcp;
      const relay = mcp && this.hasRelayTools(bot)
        ? [
          stateful && this.environments ? ENVIRONMENT_INSTRUCTIONS : '',
          stateful && bot.setup === 'pending' ? setupInstructions(bot, MAX_AGENT_SKILLS - (bot.skills?.length ?? 0)) : '',
          stateful ? '' : 'Use the Relay functions listed for this turn. For work that requires a shell or direct file access, ask a workspace-capable teammate.',
          this.skills.instructionsFor(bot),
          stateful ? this.connections.instructions(bot.id) : '',
          this.agentInstructions(bot, run), this.reportInstructions(bot),
          stateful ? this.folderInstructions(bot) : '',
          NOTIFY_INSTRUCTIONS,
          stateful ? MEDIA_INSTRUCTIONS : '',
          'When the user asks for a recurring task or reminder, use list_routines and manage_routine. Saving and changing routines asks the user for approval. Use a five-field cron expression with an IANA time zone for calendar schedules (ask if the time is ambiguous); interval for elapsed minutes, once for a future timestamp, webhook for local POST events. Routines run locally only while Relay is open. Never claim a routine is saved without a successful tool result.',
          stateful && this.state.settings.intelligentUi ? UI_INSTRUCTIONS : '',
          this.memoryEnabled() ? MEMORY_INSTRUCTIONS : '',
        ].filter(Boolean).join('\n\n')
        : undefined;
      const executionBot = this.executionBot(bot);
      const asYou = speakAs(bot);
      const user = this.state.settings.userName || 'the user';
      const User = this.state.settings.userName || 'The user';
      const senders = [...latest.values()].map(m => m.peer!.agent.name);
      let prompt = handoff
        ? `${asYou} ${handoff.from.name}, another agent on your Relay team, handed this task off to you while working for ${user}. You own it now and work on it directly with ${user}, who reads this chat: address your progress, findings, questions and decisions to ${user}, not to ${handoff.from.name}. A structured task checkpoint and recent conversation excerpts have been loaded into your task context. ${relay ? `Message ${handoff.from.name} with send_message only for what only they know, such as their own records or intent. When the task is done, send ${handoff.from.name} a short note with send_message.` : `Relay sends your final reply to ${handoff.from.name} as your report.`}\n\n${text}`
        : incoming.length
          ? `${asYou} ${listNames(senders.map(name => ({ id: name, name })))}, ${senders.length > 1 ? 'other agents' : 'another agent'} on your Relay team, sent you ${incoming.length > 1 ? 'these messages' : 'this message'} while working for ${user}. ${User} reads this chat: everything you write here goes to ${user}, not to ${senders.length > 1 ? 'them' : senders[0]}. ${relay ? `To answer ${senders.length > 1 ? 'an agent' : senders[0]}, call send_message; don't reply to a message that needs no answer.` : `Relay sends your reply to ${senders.length > 1 ? 'them' : senders[0]}.`}\n\n${text}`
          : text;
      if (opts.initiation === 'supervision') prompt += '\n\nThis is an internal coordination prompt. Use acknowledge_review with the exact ownerId/sessionId/revision from list_work and waiting=true when you acknowledge a review and explicitly wait on the user. Do not post this prompt or repeat unchanged status in chat. Preserve substantive results, blockers and actual approval requests.';
      if (opts.initiation === 'user') {
        const pending = this.consumePlanForUser(bot, session);
        if (pending) prompt += `\n\n${pending}`;
      }
      if (mentions.length && relay) {
        prompt += `\n\n[Relay: the user @mentioned ${mentions.map(m => m.name).join(', ')}. Message them with the send_message tool. Write each message as yourself, addressing that agent as "you" — not in the third person. Give them the context they need since they can't see this chat. Their replies arrive later as new messages, so tell ${user} who you asked and finish your turn.]`;
      }
      signal.throwIfAborted();
      // Without Relay's tools this agent can't message anyone, so Relay sends the user's message to the mentioned agents itself.
      if (mentions.length && !relay) {
        const sent = mentions.flatMap(m => {
          const to = this.state.bots.find(b => b.id === m.id);
          if (!to) return [];
          const id = this.postPeer(bot, to, mentionForwardText(text, m, this.state.bots), { hop: 1, initiatedBy: 'user', runId: run.id });
          this.noteDelegation(bot, to, id, 'user');
          return [m.name];
        });
        if (sent.length) prompt += `\n\n[Relay: the user @mentioned other agents, so Relay sent ${listNames(sent.map(name => ({ id: name, name })))} this message. Their replies will arrive in this chat later.]`;
      }
      if (skillName && relay) prompt += `\n\n${skillInvocationNote(skillName)}`;
      await adapter.run({
        attachments,
        registrationId: usesChatGPT(bot, this.state) ? this.state.accounts.openai.registrationId : undefined,
        runtimeBinding: session.runtimeBinding,
        bot: { ...executionBot, cwd: this.workingFolder(bot), instructions: [effectiveInstructions(bot), engineInstructions(bot, this.state), permissionInstructions(executionBot.permissions), packet].filter(Boolean).join('\n\n') }, history: stateful ? history : bounded.history, recoveryContext, prompt, signal: run.abort.signal, emit: handle,
        relay: mcp && relay && stateful ? { mcpUrl: mcp.urlFor(bot.id), instructions: relay } : undefined,
        provider: kind ? this.state.providers[kind] : undefined,
        apiKey: kind ? getKey(kind) : undefined,
        apiRelay: mcp && relay && adapter.relayToolLoop ? { instructions: relay, connect: () => mcp.connectLocal(bot.id) } : undefined,
        writableFolders: () => this.writableFolders(bot),
        projectReadAllowed: target => this.trustedProjectRead(bot, target),
        instructionEditPolicy: target => this.instructionEditPolicy(bot, target),
        requestApproval: ({ title, detail, folder }) => new Promise<boolean>((resolve, reject) => {
          if (run.collaboration && !this.collaboration.valid(run.collaboration)) { reject(new Error('Task collaboration was revoked.')); return; }
          const requestId = randomUUID();
          // An outside-folder change can widen Auto to that folder for the rest of the task, so one answer covers the work.
          const offer = folder && this.executionBot(bot).permissions === 'auto' && !tooBroad(folder) ? folder : undefined;
          const m: Message = { id: randomUUID(), botId, role: 'approval', text: '', createdAt: Date.now(), runId: run.id, approval: { requestId, title, detail, status: 'pending',
            ...(offer ? { canRemember: true, rememberLabel: `Allow ${path.basename(offer)} for this task`, rememberHint: `Don't ask again while this task is open when ${bot.name} changes files in ${offer}` } : {}) } };
          if (current) handle({ type: 'text-break' });
          this.putMessage(m);
          bot.status = 'waiting'; this.workState(bot, session, 'waiting', 'Waiting for user approval', 'approval-wait', 'approval'); this.putBot(bot);
          const finish = (ok: boolean, keep?: boolean) => {
            if (m.approval!.status !== 'pending') return;
            run.approvals.delete(requestId);
            if (ok && keep && offer) { this.grantFolder(bot, offer); m.approval!.remembered = true; }
            m.approval!.status = run.abort.signal.aborted ? 'expired' : ok ? 'approved' : 'denied';
            this.workState(bot, session, ok ? 'running' : 'blocked', ok ? undefined : 'Approval was declined or stopped; do not retry', ok ? 'approval-resume' : 'lifecycle', ok ? undefined : run.abort.signal.aborted ? 'stopped' : 'declined');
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
      if (run.projectLeaseKey) releaseProjectLease(this.state, run.projectLeaseKey, botId, session.id);
      if (outcome.outcome === 'stopped') {
        if (run.collaborationRevoked && session.contract?.progress) session.contract.progress.escalated = true;
        this.workState(bot, session, 'blocked', run.collaborationRevoked ? 'Task collaboration was revoked; ask the user to renew authority before resuming' : 'The user stopped this run; resume only when asked', 'lifecycle', run.collaborationRevoked ? 'revoked' : 'stopped');
      }
      else if (outcome.outcome === 'error' && session.contract?.progress?.state !== 'blocked') this.workState(bot, session, 'error', outcome.error);
      else if (session.contract?.progress?.state === 'running') this.workState(bot, session, bot.waitingOn?.length ? 'waiting' : 'idle-unfinished', bot.waitingOn?.length ? 'Waiting for another agent' : 'The turn ended without a result submitted for review', 'lifecycle', bot.waitingOn?.length ? 'agent' : undefined);
      if (run.coordinationPlanId) {
        if (outcome.outcome === 'done') this.finishCoordination(bot, run, reply);
        else {
          const plan = bot.sessions?.find(s => s.plan?.id === run.coordinationPlanId)?.plan;
          if (plan) { plan.blockedOnUser = true; delete plan.wake; delete plan.reentry; }
        }
      }
      this.reconcileWork();
      outcome.queueRedirect = this.queueRedirects.get(botId) === run.id;
      this.queueRedirects.delete(botId);
      if (outcome.outcome !== 'done' && !outcome.queueRedirect) this.pauseQueue(bot, outcome.outcome === 'stopped' ? 'Stopped' : 'Last run failed', false);
      setImmediate(() => this.flushInbox());
      bot.lastActivityAt = Date.now();
      bot.lastRun = { outcome: outcome.outcome, at: bot.lastActivityAt, id: run.id };
      bot.unread = true; // the renderer clears this immediately if the Bot is open
      this.putBot(bot);
      saveState(this.state, true);
    }
    return outcome;
  }

  // ---- Agent-to-agent messages (@mentions): Relay MCP tools list_agents, send_message and handoff_task ----

  private workState(owner: Bot, session: TaskSession, state: WorkState, reason?: string, cause: WorkTransitionCause = 'lifecycle', detail?: WorkDetail) {
    const contract = session.contract, progress = contract?.progress;
    if (!contract || !progress || workClosed(progress.state)) return;
    // Runtime activity is not a withdrawal of submitted evidence or its explicit review wait.
    if (progress.state === 'review' && cause !== 'explicit-report' && cause !== 'review-decision') return;
    if (!transitionProgress(progress, state, reason, Date.now(), cause, detail)) return;
    const text = `${owner.name}: ${contract.deliverable} — ${state}${reason ? `. ${reason}` : ''}`;
    // The assignment/revision id makes restart reconciliation and repeated callbacks idempotent.
    const supervisor = this.state.bots.find(b => b.id === contract.coordinatorId);
    for (const target of [owner, ...(supervisor && supervisor.id !== owner.id ? [supervisor] : [])]) {
      const targetSessionId = target.id === owner.id ? session.id : progress.supervisorSessionId;
      if (!targetSessionId || !target.sessions?.some(s => s.id === targetSessionId)) continue;
      this.putMessage({ id: `work:${progress.id}:${progress.revision}:${target.id}`, botId: target.id,
        sessionId: targetSessionId,
        role: 'event', text, createdAt: progress.updatedAt,
        workLifecycle: { assignmentId: progress.id, ownerId: owner.id, ownerSessionId: session.id,
          targetSessionId,
          revision: progress.revision, state, cause } });
    }
    this.putBot(owner);
    this.pruneSupervision();
    saveState(this.state, true);
  }

  listWork(agentId: string) {
    return this.state.bots.flatMap(owner => (owner.sessions ?? []).flatMap(session => {
      const c = session.contract;
      if (!c?.progress || (c.ownerId !== agentId && c.coordinatorId !== agentId)) return [];
      if (c.ticketId && !this.agentTickets().some(t => t.id === c.ticketId)) return [];
      const ticket = c.ticketId ? this.tickets.find(c.ticketId)?.key : undefined;
      // `status` is the assignment in plain words; `ownerBusy` is runtime activity, which is a separate thing.
      return [{ owner: owner.name, ownerId: owner.id, sessionId: session.id, deliverable: c.deliverable, acceptance: c.acceptance, ...(ticket ? { ticket } : {}), ...(c.fromSessionId ? { fromSessionId: c.fromSessionId } : {}), ...c.progress,
        status: workStatus(c.progress).label, closed: workClosed(c.progress.state), ownerBusy: this.turnInProgress(owner.id, session.id) }];
    }));
  }

  /** Marks one open assignment superseded (by `replacement`) or canceled. Evidence fields are left untouched. */
  private closeWork(owner: Bot, session: TaskSession, actorId: string, reason: string, replacement?: { owner: Bot; session: TaskSession }) {
    const c = session.contract!, p = c.progress!;
    // Queued deliveries of the closed assignment are withdrawn; nothing of it runs later.
    const queued = this.handoffs.filter(h => h.to === owner.id && h.sessionId === session.id);
    this.handoffs = this.handoffs.filter(h => !queued.includes(h));
    for (const handoff of queued) this.cancelHandoff(owner, handoff, `This assignment was ${replacement ? 'superseded' : 'canceled'}; the queued handoff was withdrawn.`);
    if (c.ticketId && owner.queue?.some(q => q.todo?.todoId === c.ticketId && q.sessionId === session.id)) owner.queue = owner.queue.filter(q => !(q.todo?.todoId === c.ticketId && q.sessionId === session.id));
    const rp = replacement?.session.contract!.progress;
    const label = replacement ? `Superseded by ${replacement.owner.name}'s "${replacement.session.contract!.deliverable}". ${reason}` : `Canceled. ${reason}`;
    this.workState(owner, session, replacement ? 'superseded' : 'canceled', label.slice(0, 4000), 'review-decision');
    p.closure = { by: actorId, at: Date.now(), reason, ...(replacement && rp ? { replacement: { ownerId: replacement.owner.id, sessionId: replacement.session.id, assignmentId: rp.id } } : {}) };
    delete p.reviewWait; delete p.escalated;
    delete session.requestedBy;
    if (rp) rp.supersedes = [...(rp.supersedes ?? []).filter(s => s.assignmentId !== p.id), { ownerId: owner.id, sessionId: session.id, assignmentId: p.id }];
    this.putBot(owner);
  }

  /**
   * Closes an interrupted or replaced assignment without accepting it (resolve_work, or the user from Delegated work).
   * Its result, evidence and gaps stay as they were. 'superseded' names the assignment that replaced it: that one
   * takes over the ticket link, and only its acceptance through review_work marks the ticket done. Nothing here
   * accepts work or bypasses a review.
   */
  resolveWork(actorId: string, ownerId: string, sessionId: string, input: WorkResolution) {
    const user = this.state.settings.userName || 'the user';
    if (input?.resolution !== 'superseded' && input?.resolution !== 'canceled') throw new Error('Choose superseded or canceled.');
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason || reason.length > 4000) throw new Error('Explain why this assignment is being closed (up to 4,000 characters).');
    const owner = this.bot(ownerId), session = owner.sessions?.find(s => s.id === sessionId), c = session?.contract, p = c?.progress;
    if (!session || !c || !p) throw new Error('There is no assignment on that task. Use ownerId and sessionId from list_work.');
    if (workClosed(p.state)) throw new Error(`This assignment is already ${p.state}.`);
    if (actorId !== 'user') {
      const run = this.runs.get(actorId), actor = this.bot(actorId);
      if (!run || run.abort.signal.aborted) throw new Error('An active run is required.');
      if (actorId === ownerId || c.coordinatorId !== actorId) throw new Error(`Only the coordinator of this assignment or ${user} can close it.`);
      if (!this.collaboration.get(actor, activeSession(actor))) throw new Error('Task authority expired; ask for a fresh user turn.');
    }
    if (this.turnInProgress(ownerId, sessionId)) throw new Error(`${owner.name} is working on this assignment right now. Stop that turn or wait for it to end, then close it.`);
    const original = c.ticketId ? (actorId === 'user' ? this.tickets.find(c.ticketId) : this.agentTickets().find(t => t.id === c.ticketId)) : undefined;
    if (c.ticketId && !original && actorId !== 'user') throw new Error('The linked ticket is on a board agents cannot use. Ask the user to close this assignment.');
    let replacement: { owner: Bot; session: TaskSession } | undefined;
    if (input.resolution === 'superseded') {
      const ref = input.replacement;
      const other = ref && this.state.bots.find(b => b.id === ref.ownerId), task = other?.sessions?.find(s => s.id === ref!.sessionId);
      const rc = task?.contract, rp = rc?.progress;
      if (!other || !task || !rc || !rp) throw new Error('Name the assignment that replaced this one (replacement ownerId and sessionId from list_work).');
      if (task === session) throw new Error('An assignment cannot supersede itself.');
      if (rp.state === 'superseded' || rp.state === 'canceled') throw new Error('The replacement was itself closed without acceptance. Choose the assignment that carries the work now.');
      if (actorId !== 'user' && rc.coordinatorId !== actorId) throw new Error('You can only name a replacement that you coordinate.');
      if (original) {
        if (rc.ticketId && rc.ticketId !== original.id) throw new Error(`The replacement is linked to ${this.tickets.find(rc.ticketId)?.key ?? 'another ticket'}, not ${original.key}. Close this assignment as canceled, or pick the assignment that replaces it.`);
        if (ticketClosed(original.status) && rp.state !== 'complete') throw new Error(`${original.key} is ${original.status}. Reopen it before moving it to unfinished work.`);
        if (actorId !== 'user' && original.assigneeId !== other.id && !this.managesTodos(actorId) && original.coordinatorId !== actorId)
          throw new Error(`${original.key} would move to ${other.name}. Only its coordinator, the agent that keeps the tickets, or ${user} can reassign it.`);
      }
      replacement = { owner: other, session: task };
    }
    this.closeWork(owner, session, actorId, reason, replacement);
    const rp = replacement?.session.contract!.progress;
    if (replacement && rp) {
      if (original) {
        const rc = replacement.session.contract!;
        if (!rc.ticketId) { rc.ticketId = original.id; rc.updatedAt = Date.now(); }
        // The ticket follows the work. The closed assignment keeps its own record, so its evidence is not dropped.
        if (original.assigneeId !== replacement.owner.id) this.tickets.update(original.id, { assigneeId: replacement.owner.id }, actorId);
        if (rp.state === 'complete') { if (!this.openWork(original.id).length) this.tickets.update(original.id, { status: 'done' }, actorId); }
        else if (rp.state === 'review' && original.status !== 'review') this.tickets.update(original.id, { status: 'review' }, actorId);
        this.collaboration.refresh(replacement.owner, replacement.session);
      }
      this.putBot(replacement.owner);
    }
    this.pruneSupervision();
    this.putBot(owner); saveState(this.state, true);
    return replacement
      ? `Closed as superseded by ${replacement.owner.name}'s assignment; its evidence is kept.${original ? this.tickets.find(original.id)?.status === 'done' ? ` ${original.key} is done: the replacement was already accepted.` : ` ${original.key} now follows the replacement and closes when that is accepted with review_work.` : ''}`
      : `Closed as canceled; its evidence is kept.${original ? ` ${original.key} was not changed.` : ''}`;
  }

  acknowledgeReview(agentId: string, ownerId: string, sessionId: string, revision: number, waiting: boolean, reason: string) {
    const run = this.runs.get(agentId);
    if (!run || run.abort.signal.aborted) throw new Error('An active run is required.');
    const owner = this.bot(ownerId), session = owner.sessions?.find(s => s.id === sessionId), c = session?.contract, p = c?.progress;
    if (!c || !p || c.coordinatorId !== agentId || ownerId === agentId
      || p.supervisorSessionId !== activeSession(this.bot(agentId)).id) throw new Error('Only the assigned coordinator task can acknowledge this review.');
    if (!this.collaboration.get(this.bot(agentId), activeSession(this.bot(agentId)))) throw new Error('Task authority expired.');
    if (p.state !== 'review' || p.revision !== revision) throw new Error('The submitted review revision changed. Inspect list_work again.');
    if (c.ticketId) {
      const ticket = this.agentTicket(c.ticketId);
      if (ticket.assigneeId !== ownerId || ticketClosed(ticket.status)) throw new Error('The linked ticket changed owner or is closed.');
    }
    if (typeof waiting !== 'boolean' || typeof reason !== 'string' || !reason.trim() || reason.length > 4000) throw new Error('Provide waiting and a reason of 1–4,000 characters.');
    if (waiting) p.reviewWait = { revision, reason: reason.trim(), supervisorSessionId: p.supervisorSessionId! };
    else { delete p.reviewWait; p.nextCheckAt = Date.now() + SUPERVISION_INTERVAL; p.followups = 0; delete p.escalated; }
    this.pruneSupervision();
    this.putBot(owner); saveState(this.state, true);
    return waiting ? 'Review acknowledged; reminders paused for this assignment revision while waiting on the user.' : 'Review reminders resumed for this assignment revision.';
  }

  reportWork(agentId: string, input: WorkProgressInput) {
    if (!this.runs.has(agentId) || this.runs.get(agentId)!.abort.signal.aborted) throw new Error('An active run is required.');
    const owner = this.bot(agentId), session = activeSession(owner), contract = session.contract;
    if (!contract || contract.ownerId !== agentId) throw new Error('Record a task contract before reporting progress.');
    const p = progressInput(input);
    if (workClosed(contract.progress?.state)) throw new Error(`This deliverable is ${contract.progress!.state}. Start a new task for new work.`);
    contract.progress ??= newProgress(randomUUID(), 'running', this.state.bots.find(b => b.id === contract.coordinatorId)?.activeSessionId);
    if (p.state === 'review' && contract.ticketId) {
      const ticket = this.agentTicket(contract.ticketId);
      if (ticket.assigneeId !== agentId || ticketClosed(ticket.status)) throw new Error('This ticket is no longer yours or is closed.');
    }
    const progress = contract.progress;
    // Repeating the same wait does not notify again.
    const notifiedRevision = progress.state === p.state && progress.reason === p.reason && progress.detail === p.waitingOn && progress.cause === 'explicit-report' ? progress.revision : -1;
    if (progress.state === 'review' && p.state !== 'review'
      && !(p.reopenReview && p.reason && this.runs.get(agentId)?.userInitiated))
      throw new Error('Submitted review is preserved. Reopen only for an explicit user implementation request with reopenReview=true and a reason, or coordinator-requested changes via review_work.');
    // Evidence updates are distinct revisions, even when the lifecycle state stays the same.
    if (p.state === 'review' && (progress.result !== p.result || progress.evidence !== p.evidence || progress.gaps !== p.gaps)) progress.reason = undefined;
    Object.assign(progress, { ...(p.result ? { result: p.result } : {}), ...(p.evidence ? { evidence: p.evidence } : {}), ...(p.gaps ? { gaps: p.gaps } : {}) });
    this.workState(owner, session, p.state, p.reason ?? (p.state === 'review' ? 'Result ready for acceptance review' : undefined), 'explicit-report', p.waitingOn);
    // A wait on the user is the user's move, so it goes to their inbox instead of sitting silently in a worker's chat.
    if ((p.state === 'waiting' || p.state === 'blocked') && p.waitingOn === 'user' && progress.revision !== notifiedRevision) {
      const text = `${owner.name} is ${p.state === 'waiting' ? 'waiting on you' : 'blocked and needs you'}: ${p.reason}`;
      this.addNotification({ kind: 'ping', botId: owner.id, agentName: owner.name, title: text.slice(0, 300), body: text, sessionId: session.id, createdAt: Date.now() });
    }
    if ((p.state === 'waiting' || p.state === 'blocked') && session.plan) {
      const active = this.runs.get(agentId);
      if (active) active.userWait = true;
      session.plan.blockedOnUser = true;
      delete session.plan.wake;
      delete session.plan.reentry;
    }
    if ((p.state === 'review' || p.state === 'blocked') && contract.ticketId) this.tickets.update(contract.ticketId, { status: p.state }, agentId);
    this.putBot(owner); saveState(this.state, true);
    this.reconcileWork();
    return p.state === 'review' ? 'Submitted for review. The coordinator or user must accept the evidence before this work is complete.' : `Recorded ${p.state}.`;
  }

  reviewWork(reviewerId: string, ownerId: string, sessionId: string, accept: boolean, reason?: string) {
    if (typeof accept !== 'boolean') throw new Error('Choose whether to accept this work.');
    if (reviewerId !== 'user' && !this.runs.has(reviewerId)) throw new Error('An active run is required.');
    const owner = this.bot(ownerId), session = owner.sessions?.find(s => s.id === sessionId), c = session?.contract, p = c?.progress;
    if (!session || !c || !p || p.state !== 'review') throw new Error(p && workClosed(p.state) ? `This work is already ${p.state}.` : 'This work has not been submitted for review.');
    // Only a turn on this same assignment can still change what is being reviewed; the owner being busy elsewhere cannot.
    if (this.turnInProgress(ownerId, sessionId)) throw new Error(`${owner.name} is working on this assignment right now. Review it when that turn ends; the submitted evidence stays as it is.`);
    if (reviewerId !== 'user' && (reviewerId !== c.coordinatorId || reviewerId === ownerId)) throw new Error('Only the coordinator or user can accept this work.');
    if (reviewerId !== 'user') {
      const reviewer = this.bot(reviewerId), task = activeSession(reviewer), run = this.runs.get(reviewerId)!;
      if (run.abort.signal.aborted || task.id !== p.supervisorSessionId || run.taskSessionId !== task.id
        || !this.collaboration.get(reviewer, task)) throw new Error('Only the authorized coordinator task can review this work.');
    }
    if (!p.result || !p.evidence || !p.gaps) throw new Error('A result, verification evidence and remaining gaps are required.');
    if (!accept && (!reason?.trim() || reason.length > 4000)) throw new Error('Explain the changes required (up to 4,000 characters).');
    const ticket = c.ticketId ? reviewerId === 'user' ? this.tickets.get(c.ticketId) : this.agentTicket(c.ticketId) : undefined;
    if (ticket && (ticket.assigneeId !== ownerId || ticketClosed(ticket.status))) throw new Error('The linked ticket changed owner or is closed; resolve that before review.');
    this.workState(owner, session, accept ? 'complete' : 'blocked', accept ? 'Accepted after review' : reason!.trim(), 'review-decision', accept ? undefined : 'changes-requested');
    if (ticket && accept) {
      // The accepted evidence is the ticket's deliverable. Earlier attempts at it that were interrupted or abandoned
      // are superseded by it, evidence kept. One with its own submission still waits for its own review.
      for (const stale of this.openWork(ticket.id)) {
        if (stale.session.contract!.progress!.state === 'review' || this.turnInProgress(stale.owner.id, stale.session.id)) continue;
        this.closeWork(stale.owner, stale.session, reviewerId, 'The ticket was completed by an assignment accepted after review.', { owner, session });
      }
    }
    if (ticket) this.tickets.update(ticket.id, { status: !accept ? 'blocked' : this.openWork(ticket.id).length ? 'review' : 'done' }, reviewerId);
    if (accept) delete session.requestedBy;
    this.putBot(owner); saveState(this.state, true);
  }

  /** Reconcile persisted assignments; only supervisors are nudged, never replay worker commands. */
  private reconcileWork(startup = false, now = Date.now()) {
    this.pruneSupervision();
    for (const lease of Object.values(this.state.projectLeases ?? {})) {
      if (this.turnInProgress(lease.botId, lease.sessionId)) lease.expiresAt = now + PROJECT_LEASE_TTL_MS;
    }
    reconcileProjectLeases(this.state, now);
    const tasks = this.state.bots.flatMap(owner => (owner.sessions ?? []).filter(session => session.contract?.progress).map(session => ({ owner, session })));
    if (this.workCursor >= tasks.length) this.workCursor = 0;
    const batch = tasks.slice(this.workCursor, this.workCursor + 100);
    this.workCursor = this.workCursor + 100 >= tasks.length ? 0 : this.workCursor + 100;
    for (const { owner, session } of batch) {
      const c = session.contract, p = c?.progress;
      if (!c || !p || workClosed(p.state)) continue;
      if (c.ticketId) {
        const ticket = this.tickets.find(c.ticketId);
        if (!ticket || ticket.assigneeId !== owner.id || ticketClosed(ticket.status) || !this.agentTickets().includes(ticket)) continue;
      }
      // No run survives a restart: work recorded as running, or as waiting on an approval card that expired with
      // its run, is unfinished rather than still in progress.
      const orphaned = !this.turnInProgress(owner.id) && (p.state === 'running' || (p.state === 'waiting' && p.cause === 'approval-wait') || (p.state === 'queued'
        && !this.handoffs.some(h => h.sessionId === session.id)
        && !owner.queue?.some(q => c.ticketId && q.todo?.todoId === c.ticketId)));
      if (orphaned)
        this.workState(owner, session, 'idle-unfinished', 'Relay restarted before this assignment finished. Review before resuming; no worker command was replayed.', 'lifecycle', 'interrupted');
      if (this.turnInProgress(owner.id) || !['idle-unfinished', 'error', 'review'].includes(p.state)) continue;
      if (p.reviewWait?.revision === p.revision) continue;
      if (!startup && p.followups > 0 && now < p.nextCheckAt) continue;
      const supervisor = this.state.bots.find(b => b.id === c.coordinatorId && b.id !== owner.id);
      if (supervisor?.queue?.some(q => q.supervision?.assignmentId === p.id)) continue;
      if (p.escalated) continue;
      if (!supervisor || supervisor.activeSessionId !== p.supervisorSessionId || p.followups >= MAX_FOLLOWUPS) {
        p.escalated = true;
        const text = `Needs your attention: ${owner.name}'s ${c.deliverable} is ${p.state}. ${p.followups >= MAX_FOLLOWUPS ? 'Automatic supervisor follow-up reached its limit.' : 'The coordinator is unavailable or working in another task.'}`;
        this.putMessage({ id: `work:${p.id}:escalation`, botId: owner.id, sessionId: session.id, role: 'event', text, createdAt: now });
        this.addNotification({ kind: 'ping', botId: owner.id, agentName: owner.name, title: 'Delegated work needs attention', body: text, sessionId: session.id, createdAt: now });
        this.putBot(owner); saveState(this.state, true);
        continue;
      }
      const supervisorTask = supervisor.sessions?.find(s => s.id === p.supervisorSessionId);
      const authority = supervisorTask && this.collaboration.get(supervisor, supervisorTask);
      if (!authority || owner.activeSessionId !== session.id) continue;
      // Paused queues and approval decisions are never bypassed. A follow-up remains durable in the normal queue.
      if ((supervisor.queue?.length ?? 0) >= 10) continue;
      const text = `Relay supervision: ${owner.name} owns "${c.deliverable}" (task ${session.id}). State: ${p.state}. ${p.reason ?? ''}\nAcceptance: ${c.acceptance ?? 'Check the agreed scope.'}\n${p.result ? `Result: ${p.result}\nEvidence: ${p.evidence}\nGaps: ${p.gaps}` : 'No completion evidence has been submitted.'}\nYou coordinate this work. Inspect it with list_work. Review evidence with review_work when ready, or resolve the unfinished work. Respect explicit waits, stopped runs and declined approvals; do not retry rejected actions. This is follow-up ${p.followups + 1} of ${MAX_FOLLOWUPS}.`;
      const item: QueuedMessage = { id: `supervision:${p.id}:${p.followups + 1}`, botId: supervisor.id, text, mentions: [],
        sessionId: p.supervisorSessionId!, configuration: activeSession(supervisor).configuration, createdAt: now,
        supervision: { assignmentId: p.id, revision: p.revision, ownerId: owner.id, ownerSessionId: session.id,
          coordinatorId: supervisor.id, coordinatorSessionId: p.supervisorSessionId!, authorityId: authority.id,
          snapshot: this.supervisionSnapshot(c) } };
      if (!this.validSupervision(supervisor, item)) continue;
      p.nextCheckAt = now + SUPERVISION_INTERVAL;
      (supervisor.queue ??= []).push(item);
      try { saveState(this.state, true); } catch (e) { supervisor.queue!.pop(); throw e; }
      this.putBot(supervisor); this.putBot(owner);
      setImmediate(() => this.flushInbox());
    }
  }

  private findAgent(target: string): Bot | undefined {
    const byId = this.state.bots.find(b => b.id === target.trim());
    if (byId) return byId;
    const key = target.trim().replace(/^@/, '').toLowerCase();
    const named = this.state.bots.filter(b => b.name.trim().toLowerCase() === key);
    if (named.length > 1) throw new Error(`More than one agent is named "${target}". Use the id from list_agents.`);
    return named[0];
  }

  /**
   * The send_message tool (Grok Bot's SendGrokBotAgentMessage): a one-way message to another agent. It lands in both
   * chats and starts a turn for the recipient once it's free; nothing comes back in this call. Writing to an agent the
   * user didn't mention needs approval, unless it answers an agent that messaged first.
   */
  async sendMessage(fromId: string, p: { agent: string; message: string; reply_to?: string }): Promise<string> {
    const run = this.runs.get(fromId);
    if (!run || run.abort.signal.aborted) throw new Error('Agents can only send messages while working on a request.');
    if (!this.collaboration.valid(run.collaboration)) throw new Error('Task collaboration authority is missing or revoked; ask for a fresh user turn.');
    const from = this.bot(fromId);
    const to = this.findAgent(p.agent);
    const user = this.state.settings.userName || 'the user';
    if (!to) throw new Error(`There's no agent named "${p.agent}". Call list_agents to see your team.`);
    if (to.id === fromId) throw new Error("That's you. Choose another agent.");
    const text = p.message?.trim() ?? '';
    if (!text) throw new Error('Write the message for the other agent.');
    if (text.length > 16000) throw new Error('Keep the message under 16,000 characters.');
    if (run.sends >= MAX_PEER_SENDS) throw new Error(`You already sent ${MAX_PEER_SENDS} messages in this turn. Put anything else in your reply to ${user}.`);
    // Writing back to the agent that handed over this task answers the handoff message: that is the report.
    const owed = activeSession(from).requestedBy;
    const parent = p.reply_to ? this.peerCopy(fromId, p.reply_to)
      : run.inbound?.latest.get(to.id) ?? (owed?.handoff && owed.id === to.id && owed.exchangeId ? this.peerCopy(fromId, owed.exchangeId) : undefined);
    const validReply = !!parent && parent.peer?.direction === 'in' && parent.sessionId === activeSession(from).id
      && (run.inbound?.latest.get(to.id)?.id === parent.id || (owed?.handoff && owed.id === to.id && owed.exchangeId === parent.peer.messageId));
    if (p.reply_to && (!parent || parent.peer!.direction !== 'in' || parent.sessionId !== activeSession(from).id || parent.peer!.agent.id !== to.id || !validReply)) throw new Error(`There's no message from ${to.name} with that id in your chat. Leave reply_to out to start a new conversation.`);
    const hop = (run.inbound?.hop ?? 0) + 1;
    if (hop > MAX_PEER_HOPS) {
      this.putMessage({ id: randomUUID(), botId: fromId, role: 'event', text: `Stopped ${from.name} from messaging ${to.name}: the agents exchanged ${MAX_PEER_HOPS} messages without you.`, createdAt: Date.now(), runId: run.id });
      throw new Error(`You and other agents have exchanged ${MAX_PEER_HOPS} messages without ${user}. Don't message ${to.name} again; tell ${user} where things stand and what you need.`);
    }
    const initiatedBy = validReply ? 'reply'
      : run.mentioned.has(to.id) ? 'user'
      : this.primaryId === fromId && this.state.settings.primaryDelegation !== false ? 'primary'
      : this.isAllowedHandoffTarget(from, to) ? 'role'
      : this.state.settings.taskCollaboration === 'authorized-task' && (this.primaryId !== fromId || this.state.settings.primaryDelegation !== false) && this.collaboration.valid(run.collaboration) ? 'task' : 'agent';
    if (initiatedBy === 'agent') await this.authorize(fromId, `${from.name} wants to message ${to.name}`, text);
    if (this.runs.get(fromId) !== run || run.abort.signal.aborted || activeSession(from).id !== run.taskSessionId) throw new Error('The task changed before sending.');
    if (run.collaboration && !this.collaboration.valid(run.collaboration)) throw new Error('Task collaboration was revoked.');
    if (run.sends >= MAX_PEER_SENDS) throw new Error('The shared message/handoff budget is exhausted.');
    run.sends++;
    run.breakText?.();
    const id = this.postPeer(from, to, text, { threadId: parent?.peer!.threadId, replyTo: parent?.peer!.messageId, hop, initiatedBy, runId: run.id });
    // Writing back to the agent that handed over this task is the report.
    const session = activeSession(from);
    if (session.requestedBy?.id === to.id) { delete session.requestedBy; this.putBot(from); }
    if (this.noteDelegation(from, to, id, initiatedBy))
      return `Sent to ${to.name} (message id ${id}). ${to.name} reads it in their own turn. Relay resumes you when the replies you are combining are in, or when the wait expires, so finish this turn. Your own text goes to ${user}.`;
    return `Sent to ${to.name} (message id ${id}). ${to.name} reads it in their own turn; any reply arrives in your chat later as a new message, so don't wait for it now. Your own text goes to ${user}.`;
  }

  private sameCollaboration(a: CollaborationGrant | undefined, b: CollaborationGrant) {
    if (!a) return false;
    const root = (g: CollaborationGrant) => { while (g.parent) g = g.parent; return g; };
    return root(a) === root(b);
  }

  /** The copy of an agent message in `botId`'s chat, by the shared message id (or that copy's own id). */
  private peerCopy(botId: string, id: string): Message | undefined {
    return (this.state.messages[botId] ?? []).find(m => m.role === 'peer' && (m.peer!.messageId === id || m.id === id));
  }

  /**
   * Writes one agent message to both chats and queues it for the recipient. `deliver: false` leaves starting the
   * recipient's turn to the caller (a task handoff opens its own task first). Returns the shared message id.
   */
  private postPeer(from: Bot, to: Bot, text: string, o: { threadId?: string; replyTo?: string; hop: number; initiatedBy: PeerMessageInfo['initiatedBy']; runId?: string; handoff?: HandoffInfo; toSessionId?: string; deliver?: boolean }): string {
    if (!this.state.bots.includes(to)) throw new Error('The recipient was removed before delivery.');
    const messageId = randomUUID(), now = Date.now();
    const effective = this.executionBot(from);
    if (this.peerCapabilities.size >= 4096) this.peerCapabilities.delete(this.peerCapabilities.keys().next().value!);
    this.peerCapabilities.set(messageId, { permissions: effective.permissions ?? 'standard', folders: this.writableFolders(from), connections: effective.mcpConnectionIds ?? [] });
    const sendingRun = this.runs.get(from.id);
    const source = sendingRun ? sendingRun.collaboration : this.collaboration.get(from, activeSession(from));
    if (!source || !this.collaboration.valid(source)) throw new Error('Task message authority expired. Ask the user to restart this task.');
    let target: CollaborationGrant | undefined;
    if (source && this.collaboration.valid(source)) {
      let task = o.toSessionId ? to.sessions!.find(s => s.id === o.toSessionId)! : to.sessions!.find(s => this.collaboration.get(to, s, true)?.id === source.id || this.sameCollaboration(this.collaboration.get(to, s, true), source));
      if (!task) {
        task = { id: randomUUID(), title: text.replace(/\s+/g, ' ').slice(0, 70), createdAt: now,
          configuration: configuration(to, this.state), checkpoint: emptyCheckpoint(), carryover: '', projectId: source.projectId,
          trustedProjectId: from.sessions?.find(s => s.id === source.sessionId)?.trustedProjectId };
        to.sessions!.push(task);
      }
      o.toSessionId = task.id;
      // Replying to an ancestor keeps its grant, rather than forming an authority cycle.
      target = this.collaboration.get(to, task, true) ?? this.collaboration.delegate(source, to, task);
      this.collaboration.stamp(messageId, source, target);
    }
    const shared = { messageId, threadId: o.threadId ?? messageId, ...(o.replyTo ? { replyTo: o.replyTo } : {}), hop: o.hop, initiatedBy: o.initiatedBy, ...(target ? { taskScope: { id: target.id, sourceSessionId: source!.sessionId, targetSessionId: target.sessionId, projectId: target.projectId ?? (activeSession(from).contract?.ticketId ? this.tickets.find(activeSession(from).contract!.ticketId!)?.projectId : undefined) } } : {}), ...(o.handoff ? { handoff: o.handoff } : {}) };
    this.putMessage({ id: messageId, botId: from.id, role: 'peer', text, createdAt: now, ...(o.runId ? { runId: o.runId } : {}),
      peer: { ...shared, agent: { id: to.id, name: to.name }, direction: 'out' } });
    const copy: Message = { id: randomUUID(), botId: to.id, sessionId: o.toSessionId ?? activeSession(to).id, role: 'peer', text, createdAt: now,
      peer: { ...shared, agent: { id: from.id, name: from.name }, direction: 'in' } };
    this.putMessage(copy);
    // A new conversation waits for an answer; any message back from the other agent is that answer.
    if (!o.replyTo && !from.waitingOn?.some(a => a.id === to.id)) from.waitingOn = [...(from.waitingOn ?? []), { id: to.id, name: to.name }];
    if (to.waitingOn?.some(a => a.id === from.id)) to.waitingOn = to.waitingOn.filter(a => a.id !== from.id);
    if (!to.waitingOn?.length) delete to.waitingOn;
    to.unread = true;
    this.putBot(from); this.putBot(to);
    if (o.deliver !== false) {
      if (this.holdReply(to, from, copy)) this.armCoordination();
      else { this.inbox.push({ to: to.id, messageId: copy.id }); this.flushInbox(); }
    }
    return messageId;
  }

  /** One turn for everything other agents sent while this agent was busy. */
  private async deliverPeerMessages(bot: Bot, ids: string[]) {
    const candidates = (this.state.messages[bot.id] ?? []).filter(m => ids.includes(m.id) && m.peer);
    const incoming = candidates.filter(m => {
      if (!m.peer!.taskScope) { this.peerFailed(bot, [m], 'Message task authority expired; resend from a current authorized task.'); return false; }
      const proof = this.collaboration.delivery(m.peer!.messageId, bot.id, m.sessionId!);
      if (!proof) { this.peerFailed(bot, [m], 'Task collaboration expired or was revoked.'); return false; }
      return true;
    });
    // Different task scopes never share a prompt or authority. Leave other deliveries queued.
    const first = incoming[0];
    if (first) {
      const rest = incoming.filter(m => m.sessionId !== first.sessionId);
      for (const m of rest) this.inbox.push({ to: bot.id, messageId: m.id });
      incoming.splice(0, incoming.length, ...incoming.filter(m => m.sessionId === first.sessionId));
      if (first.peer!.taskScope && bot.activeSessionId !== first.sessionId) {
        this.pauseQueue(bot, 'Task collaboration received');
        this.activateTask(bot, bot.sessions!.find(s => s.id === first.sessionId)!); this.putBot(bot);
      }
    }
    if (!incoming.length) return;
    const text = incoming.map(m => `${m.peer!.agent.name} sent you this message (id ${m.peer!.messageId}${m.peer!.replyTo ? ', a reply to your message' : ''}):\n\n${m.text}`).join('\n\n---\n\n').slice(0, 16000);
    try { this.afterPeerRun(bot, incoming, await this.execute(bot.id, text, { peer: incoming, initiation: 'peer' })); }
    catch (e) { this.peerFailed(bot, incoming, (e as Error).message || String(e)); }
  }

  /**
   * An agent without Relay tools can't call send_message, so its answer to a new message goes back for it. Replies
   * get no automatic answer, which would only bounce between the agents.
   */
  private afterPeerRun(bot: Bot, incoming: Message[], result: RunOutcome) {
    if (this.hasRelayTools(bot) || result.outcome !== 'done' || !result.reply.trim()) return;
    for (const m of incoming) {
      const sender = this.state.bots.find(b => b.id === m.peer!.agent.id);
      if (!sender || m.peer!.replyTo || m.peer!.hop >= MAX_PEER_HOPS) continue;
      this.postPeer(bot, sender, result.reply.trim().slice(0, 16000), { threadId: m.peer!.threadId, replyTo: m.peer!.messageId, hop: m.peer!.hop + 1, initiatedBy: 'reply' });
      const session = activeSession(bot);
      if (session.requestedBy?.id === sender.id) { delete session.requestedBy; this.putBot(bot); }
    }
  }

  /** The recipient couldn't start a turn: say so in its chat and on each sender's copy. */
  private peerFailed(bot: Bot, incoming: Message[], error: string) {
    this.putMessage({ id: randomUUID(), botId: bot.id, role: 'error', text: `Couldn't read ${incoming.length > 1 ? 'messages from other agents' : `${incoming[0].peer!.agent.name}'s message`}: ${error}`, createdAt: Date.now() });
    for (const m of incoming) {
      const sent = this.peerCopy(m.peer!.agent.id, m.peer!.messageId);
      if (sent) { sent.peer = { ...sent.peer!, error }; this.putMessage(sent); }
    }
  }

  /** Record a primary-agent ask that this task will combine. Replies do not open a plan. */
  private noteDelegation(from: Bot, to: Bot, messageId: string, initiatedBy: PeerMessageInfo['initiatedBy']) {
    if (this.primaryId !== from.id || initiatedBy === 'reply') return false;
    const session = activeSession(from);
    const now = Date.now();
    const plan = session.plan ?? {
      id: randomUUID(), goal: this.planGoal(from, session), outstanding: [], held: [], holdUntil: now + coordinationHoldMs(), reentries: 0,
    };
    plan.outstanding = plan.outstanding.filter(o => o.agentId !== to.id);
    plan.outstanding.push({ agentId: to.id, messageId });
    plan.holdUntil = now + coordinationHoldMs();
    delete plan.wake;
    delete plan.stopped;
    session.plan = plan;
    this.putBot(from);
    this.armCoordination();
    return true;
  }

  /**
   * What a plan is for: the request the delegating turn was answering. The task's checkpoint objective is only what
   * the task started with, and a long-lived task has usually moved on, so it is the last resort.
   */
  private planGoal(bot: Bot, session: TaskSession) {
    const fallback = 'Combine the delegated results into one answer.';
    const request = this.runs.get(bot.id)?.request?.trim();
    if (request) return request.slice(0, 2000);
    const user = [...(this.state.messages[bot.id] ?? [])].reverse().find(m => m.role === 'user' && m.sessionId === session.id && !m.internal);
    return (user?.text.trim() || session.checkpoint.objective.trim() || fallback).slice(0, 2000);
  }

  /** The recipient still has this work in hand: it is running, or the ask is waiting for it to be free. */
  private inFlight(agentId: string) {
    return this.turnInProgress(agentId) || this.dispatching.has(agentId) || this.inbox.some(r => r.to === agentId) || this.handoffs.some(h => h.to === agentId);
  }

  /** Keep a reply on the primary's plan instead of starting a turn, until the set is complete or the hold expires. */
  private holdReply(to: Bot, from: Bot, copy: Message) {
    if (this.primaryId !== to.id || !copy.peer) return false;
    // The reply belongs to the plan whose ask it answers, or failing that the plan of the task it was delivered to.
    // An older plan on another task that asked the same agent must not swallow it.
    const asked = (s: TaskSession) => s.plan?.outstanding.find(o => o.agentId === from.id);
    const sessions = to.sessions ?? [];
    const session = sessions.find(s => { const o = asked(s); return !!o && (o.messageId === copy.peer!.replyTo || o.messageId === copy.peer!.threadId); })
      ?? sessions.find(s => !!asked(s) && s.id === copy.sessionId);
    const plan = session?.plan;
    if (!plan) return false;
    const ask = asked(session!)!;
    plan.outstanding = plan.outstanding.filter(o => o.agentId !== from.id);
    plan.held.push({ agentId: from.id, messageId: copy.peer.messageId, copyId: copy.id, askId: ask.messageId });
    plan.heldSince ??= Date.now();
    if (!plan.stopped && plan.outstanding.length === 0) {
      plan.wake = true;
      plan.reentries = 0;
      delete plan.blockedOnUser;
    }
    this.putBot(to);
    return true;
  }

  /** Fold held replies into the user's turn and drop the plan. The user is driving this task now. */
  private consumePlanForUser(bot: Bot, session: TaskSession) {
    const plan = session.plan;
    if (!plan) return '';
    delete session.plan;
    this.armCoordination();
    const lines = plan.held.flatMap(h => {
      const message = (this.state.messages[bot.id] ?? []).find(m => m.id === h.copyId);
      return message ? [`${message.peer?.agent.name ?? 'An agent'} replied:\n${message.text}`] : [];
    });
    return lines.length ? `[Relay: replies that arrived for your coordination plan:\n\n${lines.join('\n\n---\n\n')}]` : '';
  }

  private armCoordination() {
    clearTimeout(this.coordinationTimer);
    let due: number | undefined;
    const now = Date.now();
    for (const bot of this.state.bots) for (const session of bot.sessions ?? []) {
      const plan = session.plan;
      if (!plan || plan.wake || plan.reentry || plan.blockedOnUser || plan.stopped || !plan.outstanding.length) continue;
      if (!this.collaboration.get(bot, session, true)) continue;
      if (plan.holdUntil <= now) continue;
      if (due === undefined || plan.holdUntil < due) due = plan.holdUntil;
    }
    if (due !== undefined) {
      this.coordinationTimer = setTimeout(() => {
        try { this.releaseCoordination(); } catch (e) { console.error('Coordination resume failed:', e); }
      }, Math.max(0, due - Date.now()));
      this.coordinationTimer.unref?.();
    }
    this.pumpCoordination();
  }

  /** Resume plans whose hold has expired. `now` lets a test move the clock. */
  releaseCoordination(now = Date.now()) {
    for (const bot of this.state.bots) for (const session of bot.sessions ?? []) {
      const plan = session.plan;
      if (!plan || plan.wake || plan.reentry || plan.stopped || plan.blockedOnUser) continue;
      if (!this.collaboration.get(bot, session, true)) continue;
      if (now < plan.holdUntil) continue;
      if (!plan.outstanding.length && !plan.held.length && !plan.shown?.length) { delete session.plan; continue; }
      plan.holdUntil = now + coordinationHoldMs();
      // An agent that is still working is not late, and prompting the primary about it only produces status noise.
      // Replies already in are still shown after a bounded wait, once per batch, in case one of them cannot wait.
      const working = plan.outstanding.some(o => this.inFlight(o.agentId));
      const overdue = plan.held.length > 0 && now - (plan.heldSince ?? now) >= coordinationMaxHeldMs();
      if (working && !overdue) continue;
      plan.wake = true;
    }
    this.armCoordination();
  }

  /**
   * After a restart no run or authority survives, so an open plan cannot resume on its own. Say so once, in the
   * primary's chat, instead of leaving the user waiting on a combined answer that is not coming.
   */
  private interruptPlans() {
    for (const bot of this.state.bots) for (const session of bot.sessions ?? []) {
      const plan = session.plan;
      if (!plan || plan.interrupted || this.collaboration.get(bot, session, true)) continue;
      plan.interrupted = true;
      delete plan.wake; delete plan.reentry;
      const names = [...new Set(plan.outstanding.map(o => this.nameOf(o.agentId)))];
      if (!names.length && !plan.held.length) { delete session.plan; this.putBot(bot); continue; }
      plan.blockedOnUser = true;
      const saved = plan.held.length ? `${plan.held.length === 1 ? 'One reply is' : `${plan.held.length} replies are`} saved and will be included. ` : '';
      this.putMessage({ id: randomUUID(), botId: bot.id, sessionId: session.id, role: 'event', createdAt: Date.now(),
        text: `Relay restarted while ${bot.name} was ${names.length ? `waiting on ${names.join(', ')}` : 'combining replies'}. ${saved}Nothing resumes on its own: send ${bot.name} a message to continue.` });
      this.putBot(bot);
    }
  }

  private pumpCoordination() {
    for (const bot of this.state.bots) {
      if (this.turnInProgress(bot.id) || this.dispatching.has(bot.id)) continue;
      const session = (bot.sessions ?? []).find(s => s.plan && (s.plan.wake || s.plan.reentry) && !s.plan.stopped && this.collaboration.get(bot, s, true));
      if (!session?.plan) continue;
      const reentry = !!session.plan.reentry && !session.plan.wake;
      session.plan.wake = false;
      session.plan.reentry = false;
      void this.deliverCoordination(bot, session, reentry).catch(e => console.error('Coordination resume failed:', e));
    }
  }

  private async deliverCoordination(bot: Bot, session: TaskSession, reentry: boolean) {
    const plan = session.plan;
    if (!plan || this.turnInProgress(bot.id) || this.dispatching.has(bot.id)) {
      if (plan) { if (reentry) plan.reentry = true; else plan.wake = true; }
      return;
    }
    if (!this.collaboration.get(bot, session, true)) return;
    this.dispatching.add(bot.id);
    const held = plan.held.splice(0);
    const heldSince = plan.heldSince;
    delete plan.heldSince;
    plan.shown = [...(plan.shown ?? []), ...held];
    try {
      if (bot.activeSessionId !== session.id) {
        this.pauseQueue(bot, 'Coordination plan resumed');
        this.activateTask(bot, session);
        this.putBot(bot);
      }
      const names = new Map(this.state.bots.map(b => [b.id, b.name]));
      const incoming = (plan.shown ?? []).flatMap(h => {
        const message = (this.state.messages[bot.id] ?? []).find(m => m.id === h.copyId);
        return message ? [message] : [];
      });
      const user = this.state.settings.userName || 'the user';
      const working = [...new Set(plan.outstanding.filter(o => this.inFlight(o.agentId)).map(o => names.get(o.agentId) ?? 'an agent'))];
      const quiet = [...new Set(plan.outstanding.filter(o => !this.inFlight(o.agentId)).map(o => names.get(o.agentId) ?? 'an agent'))];
      // Each reply is shown with the ask it answers, in the primary's own words, so the prompt stands on its own.
      const sent = (id?: string) => { const ask = id ? (this.state.messages[bot.id] ?? []).find(m => m.id === id) : undefined; return ask ? ask.text.replace(/\s+/g, ' ').trim().slice(0, 300) : ''; };
      const asks = new Map((plan.shown ?? []).map(h => [h.copyId, sent(h.askId)]));
      const results = incoming.map(m => `${m.peer!.agent.name} replied (message ${m.peer!.messageId})${asks.get(m.id) ? ` to your ask "${asks.get(m.id)}"` : ''}:\n\n${m.text}`);
      const outstanding = [...working, ...quiet];
      const text = [
        'Relay coordination:',
        `Goal: ${plan.goal}`,
        results.length ? results.join('\n\n---\n\n') : 'No replies have arrived yet.',
        outstanding.length ? `Still outstanding: ${outstanding.join(', ')}.` : `Everyone has replied. Combine these results into one answer for ${user}.`,
        working.length ? `Still working: ${working.join(', ')}. Relay resumes you when they answer, so do not wait in this turn and do not send a status update. Act on a reply above only if it cannot wait for the rest; otherwise end this turn without writing anything.` : '',
        quiet.length ? `No answer came from ${quiet.join(', ')}: their turn ended without a reply. Continue with what you have, ask them again with send_message, or call wait_for_user with a reason if you need ${user}. Do not send a status update.` : '',
        reentry ? 'You stopped before finishing this plan. Continue it, or call wait_for_user. Do not repeat a status update.' : '',
        'This is an internal coordination prompt. Do not quote it. Stay quiet unless you have the combined answer or you are blocked on the user.',
      ].filter(Boolean).join('\n\n').slice(0, 16000);
      await this.execute(bot.id, text, { initiation: 'coordination', coordinationPlanId: plan.id });
    } catch (e) {
      plan.shown = (plan.shown ?? []).filter(item => !held.some(h => h.copyId === item.copyId));
      plan.held.unshift(...held);
      if (heldSince !== undefined) plan.heldSince = heldSince;
      plan.blockedOnUser = true;
      delete plan.wake;
      delete plan.reentry;
      throw e;
    } finally {
      this.dispatching.delete(bot.id);
      setImmediate(() => this.flushInbox());
    }
  }

  private finishCoordination(bot: Bot, run: ActiveRun, reply: string) {
    const session = bot.sessions?.find(s => s.plan?.id === run.coordinationPlanId);
    const plan = session?.plan;
    if (!plan || plan.stopped) return;
    if (run.userWait || plan.blockedOnUser) {
      plan.blockedOnUser = true;
      delete plan.wake;
      delete plan.reentry;
      this.putBot(bot);
      return;
    }
    const outstanding = plan.outstanding.length > 0;
    const spoke = reply.trim().length > 0;
    if (run.sends > 0) { this.putBot(bot); this.armCoordination(); return; }
    if (!outstanding && spoke) { delete session!.plan; this.putBot(bot); this.armCoordination(); return; }
    if (outstanding && plan.outstanding.some(o => this.inFlight(o.agentId))) {
      // Someone is still working, so staying quiet was the right answer. Keep holding; their reply resumes the plan.
      plan.holdUntil = Date.now() + coordinationHoldMs();
      this.putBot(bot);
      this.armCoordination();
      return;
    }
    if (!outstanding && plan.reentries < 1) {
      // Every reply is in and the primary said nothing: one more chance to give the combined answer.
      plan.reentries += 1;
      plan.reentry = true;
      this.putBot(bot);
      return;
    }
    if (outstanding) {
      // The agents still owed a reply have gone quiet and the primary did not act on it. That is the user's call now.
      plan.blockedOnUser = true;
      delete plan.wake;
      delete plan.reentry;
      const names = [...new Set(plan.outstanding.map(o => this.state.bots.find(b => b.id === o.agentId)?.name ?? 'an agent'))];
      if (!spoke) this.putMessage({ id: randomUUID(), botId: bot.id, sessionId: session!.id, role: 'event',
        text: `${names.join(', ')} did not answer ${bot.name}. Automatic resume stopped until they reply or you send a message.`,
        createdAt: Date.now() });
      this.putBot(bot);
      this.armCoordination();
      return;
    }
    delete session!.plan;
    this.putBot(bot);
    this.armCoordination();
  }

  /** Starts a turn for each agent with messages waiting, once it isn't busy. */
  private flushInbox() {
    this.pumpCoordination();
    for (const bot of this.state.bots) void this.dispatch(bot.id).catch(e => console.error('Queue dispatch failed:', e));
  }

  /** For a task another agent handed over: who the work is for, and how to report when it's done. */
  private reportInstructions(bot: Bot): string {
    const by = activeSession(bot).requestedBy;
    if (!by?.handoff) return '';
    const user = this.state.settings.userName || 'the user';
    return `${by.name} handed you this task; you own it and work on it with ${user} in this chat. Use report_work to record waiting or blocked with a reason. Submit the result with report_work state review, including result, evidence of verification and remaining gaps (say none if there are none). The coordinator or user accepts the result with review_work; a final reply or send_message does not mark the assignment complete. You may send ${by.name} a short report with send_message, but do not claim completion before acceptance.`;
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

  waitForUser(agentId: string, reason: string): string {
    const run = this.runs.get(agentId);
    if (!run || run.abort.signal.aborted) throw new Error('You can only wait on the user while working on a request.');
    const bot = this.bot(agentId);
    const session = activeSession(bot);
    const plan = session.plan;
    if (!plan) throw new Error('No coordination plan is open on this task.');
    const body = reason.replace(/\s+/g, ' ').trim();
    if (!body || body.length > 4000) throw new Error('Give a reason of 1–4,000 characters.');
    run.userWait = true;
    plan.blockedOnUser = true;
    delete plan.wake;
    delete plan.reentry;
    this.putMessage({ id: randomUUID(), botId: agentId, sessionId: session.id, role: 'event', text: `${bot.name} is waiting on you: ${body}`, createdAt: Date.now(), runId: run.id });
    this.putBot(bot);
    this.armCoordination();
    const user = this.state.settings.userName || 'the user';
    return `Recorded. Relay will not resume this plan until ${user} replies or the remaining agents answer.`;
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

  /** A project whose tickets agents may use; a private board is the user's alone. */
  private ticketProject(target: string) {
    const project = this.findProject(target);
    if (!ticketsShared(project)) throw new Error(`${project.name}'s ticket board is private to ${this.state.settings.userName || 'the user'}.`);
    return project;
  }

  /** A ticket filed into a project without the Tickets module brings the module in, so the ticket shows on its page. */
  private showTickets(ticket: Ticket) {
    this.collaboration.revokeUnavailableTickets();
    this.stopRevokedCollaboration();
    const project = this.state.projects.find(p => p.id === ticket.projectId);
    const modules = project && withTicketsModule(project);
    if (modules) { project!.modules = modules; this.projects.notifyChanged(); }
    return ticket;
  }

  /** Tickets agents can see: those in no project, or in a project whose board they share. */
  private agentTickets() {
    const hidden = new Set(this.state.projects.filter(p => !ticketsShared(p)).map(p => p.id));
    return this.tickets.list().filter(t => !t.projectId || !hidden.has(t.projectId));
  }

  private agentTicket(id: string) {
    const ticket = this.tickets.find(id);
    // Same answer whether the key is unknown or on a private board, but clear that signing in would not change it.
    if (!ticket || !this.agentTickets().includes(ticket)) throw new Error(`There's no ticket ${id} that agents can use: it doesn't exist, or it is on a board the user keeps private. This is not a sign-in or permission prompt problem, so don't retry. Call list_tickets to see the tickets you can use.`);
    return ticket;
  }

  /** An agent id, or 'user' when the name is the person using Relay. */
  private resolveAssignee(target: string): string {
    const agent = this.findAgent(target);
    if (agent) return agent.id;
    const key = target.trim().replace(/^@/, '').toLowerCase();
    const user = this.state.settings.userName.trim().toLowerCase();
    if (key === 'user' || (user && key === user)) return 'user';
    throw new Error(`There's no agent named "${target}". Call list_agents to see your team.`);
  }

  private ticketView(t: Ticket) {
    const name = (id?: string) => !id ? undefined : this.nameOf(id);
    const parts = this.tickets.list().filter(x => x.parentId === t.id);
    return { key: t.key, id: t.id, project: this.state.projects.find(p => p.id === t.projectId)?.name, type: t.type, title: t.title, status: t.status, priority: t.priority,
      labels: t.labels.length ? t.labels : undefined, assignee: name(t.assigneeId), coordinator: name(t.coordinatorId),
      scope: t.scope, interfaces: t.interfaces, acceptance: t.acceptance,
      partOf: t.parentId ? this.tickets.find(t.parentId)?.key : undefined, parts: parts.length ? parts.map(x => `${x.key} (${name(x.assigneeId) ?? 'unassigned'})`) : undefined,
      notes: t.notes || undefined, addedBy: t.createdBy === 'user' ? 'user' : name(t.createdBy), updated: new Date(t.updatedAt).toISOString() };
  }

  /** An agent's name, the user's name for 'user', or a placeholder for an agent that was removed. */
  private nameOf(id: string): string {
    return id === 'user' ? (this.state.settings.userName || 'the user') : this.state.bots.find(b => b.id === id)?.name ?? 'a removed agent';
  }

  /** The active task's work contract as context lines, with the linked ticket's current scope when it has one. */
  private ownershipLines(bot: Bot, session: TaskSession): string[] | undefined {
    const waits = this.listWork(bot.id).filter(w => w.ownerId !== bot.id && w.reviewWait?.revision === w.revision
      && w.reviewWait.supervisorSessionId === session.id).slice(0, 100)
      .map(w => ({ ownerId: w.ownerId, sessionId: w.sessionId, revision: w.revision, reason: w.reviewWait!.reason }));
    const lines = session.contract ? contractLines(session.contract, id => this.nameOf(id), id => this.tickets.find(id)?.key, bot.id) : [];
    if (waits.length) lines.push(`Reviews explicitly waiting on the user: ${JSON.stringify(waits)}. If the current user reply resolves a listed wait, use acknowledge_review with waiting=false for that exact ownerId/sessionId/revision. Leave unrelated waits paused. New evidence revisions automatically resume reminders.`);
    return lines.length ? lines : undefined;
  }

  listTickets(agentId: string, f: { project?: string; status?: TicketStatus; assignee?: string; label?: string; text?: string } = {}) {
    if (!this.runs.has(agentId)) throw new Error('You can only read tickets while working on a request.');
    const project = f.project ? this.ticketProject(f.project) : undefined;
    const assignee = f.assignee ? this.resolveAssignee(f.assignee) : undefined;
    const text = f.text?.trim().toLowerCase(), label = f.label?.trim().toLowerCase();
    const order = (t: Ticket) => TICKET_STATUSES.indexOf(t.status) * 10 + TICKET_PRIORITIES.indexOf(t.priority);
    const tickets = this.agentTickets().filter(t => (!project || t.projectId === project.id) && (!f.status || t.status === f.status)
      && (!assignee || t.assigneeId === assignee) && (!label || t.labels.includes(label))
      && (!text || `${t.key} ${t.title} ${t.notes}`.toLowerCase().includes(text)))
      .sort((a, b) => order(a) - order(b) || b.updatedAt - a.updatedAt);
    return JSON.stringify({ youManage: this.managesTodos(agentId), total: tickets.length, tickets: tickets.slice(0, 200).map(t => this.ticketView(t)) });
  }

  listProjectTodos(agentId: string, target?: string) {
    if (!this.runs.has(agentId)) throw new Error('You can only read project tasks while working on a request.');
    const view = (p: Project) => ({ project: p.name, folder: p.path, tasks: this.tickets.list().filter(t => t.projectId === p.id).map(t => this.ticketView(t)) });
    return JSON.stringify({ youManage: this.managesTodos(agentId), projects: (target ? [this.ticketProject(target)] : this.state.projects.filter(ticketsShared)).map(view) });
  }

  manageTicket(agentId: string, p: { action: 'add' | 'update' | 'remove'; id?: string; project?: string | null; title?: string; notes?: string; status?: TicketStatus;
    type?: TicketType; priority?: TicketPriority; labels?: string[]; assignee?: string | null; dispatch?: boolean;
    coordinator?: string | null; scope?: string; interfaces?: string; acceptance?: string; part_of?: string | null }) {
    if (!this.runs.has(agentId)) throw new Error('You can only change tickets while working on a request.');
    const manager = this.managesTodos(agentId);
    const primary = this.primaryId ? this.bot(this.primaryId).name : '';
    const user = this.state.settings.userName || 'the user';
    const project = p.project ? this.ticketProject(p.project) : undefined;
    const assigneeId = p.assignee === undefined ? undefined : p.assignee === null || p.assignee === '' ? null : this.resolveAssignee(p.assignee);
    const coordinatorId = p.coordinator === undefined ? undefined : p.coordinator === null || p.coordinator === '' ? null : this.resolveAssignee(p.coordinator);
    const parentId = p.part_of === undefined ? undefined : p.part_of === null || p.part_of === '' ? null : this.agentTicket(p.part_of).id;
    const fields: TicketInput = { title: p.title, notes: p.notes, status: p.status, type: p.type, priority: p.priority, labels: p.labels, assigneeId,
      coordinatorId, scope: p.scope, interfaces: p.interfaces, acceptance: p.acceptance, parentId };
    const where = (t: Ticket) => this.state.projects.find(x => x.id === t.projectId)?.name ?? 'no project';
    if (p.action === 'add') {
      if (!manager) throw new Error(`${primary} (the primary agent) keeps the tickets. Ask them to add it.`);
      // Whoever plans delegated work tracks it unless they name another coordinator.
      if (coordinatorId === undefined && assigneeId && assigneeId !== agentId) fields.coordinatorId = agentId;
      const ticket = this.showTickets(this.tickets.add({ ...fields, status: p.status ?? (project ? 'todo' : 'inbox'), projectId: project?.id }, agentId));
      if (p.dispatch && this.sendable(ticket)) {
        const sent = this.sendTicket(ticket.id, agentId);
        return `Added ${ticket.key} to ${where(ticket)} and ${sent === 'already' ? 'left it with' : 'dispatched it to'} ${this.bot(ticket.assigneeId!).name}${sent === 'already' ? ', who already has it' : ''}.`;
      }
      return `Added ${ticket.key} to ${where(ticket)}${ticket.status === 'inbox' ? `'s Inbox for ${user} to triage` : ''}.`;
    }
    if (!p.id) throw new Error('Pass the ticket key or id from list_tickets.');
    const ticket = this.agentTicket(p.id);
    if (p.action === 'remove') {
      if (!manager) throw new Error(`Only ${primary} (the primary agent) can remove tickets.`);
      this.tickets.remove(ticket.id);
      return `Removed ${ticket.key} from ${where(ticket)}.`;
    }
    // Other agents keep their own tickets current: status and notes only. Ownership, scope and acceptance are the coordinator's.
    if (!manager && (ticket.assigneeId !== agentId || [p.title, p.type, p.priority, p.labels, p.project, assigneeId, coordinatorId, p.scope, p.interfaces, p.acceptance, parentId].some(v => v !== undefined)))
      throw new Error(`You can only update the status and notes of tickets assigned to you. ${primary} (the primary agent) manages the rest.`);
    // Only the user takes a ticket out of the Inbox.
    if ((ticket.status === 'inbox' && ((p.status && p.status !== 'inbox') || p.dispatch)) || (ticket.status !== 'inbox' && p.status === 'inbox'))
      throw new Error(`The Inbox is ${user}'s to triage: ${ticket.key} ${ticket.status === 'inbox' ? 'is waiting there for them' : "can't be moved back into it"}.`);
    const previousOwner = ticket.assigneeId;
    if (p.status === 'done') this.assertWorkAccepted(ticket.id);
    if (coordinatorId === undefined && assigneeId && assigneeId !== agentId && !ticket.coordinatorId) fields.coordinatorId = agentId;
    const updated = this.showTickets(this.tickets.update(ticket.id, { ...fields, ...(p.project !== undefined ? { projectId: project?.id ?? null } : {}) }, agentId));
    this.ownerChanged(updated, previousOwner);
    if (p.dispatch && this.sendable(updated)) {
      const sent = this.sendTicket(updated.id, agentId);
      return sent === 'already'
        ? `Updated ${updated.key}. ${this.bot(updated.assigneeId!).name} already has it (queued, in a handoff, or in progress), so it wasn't sent again.`
        : `Updated ${updated.key} and dispatched it to ${this.bot(updated.assigneeId!).name}.`;
    }
    return `Updated ${updated.key}${updated.key !== ticket.key ? ` (was ${ticket.key})` : ''}.`;
  }

  /** The older project-scoped tool: same rules, with the project naming where the task is. */
  manageProjectTodo(agentId: string, p: { project: string; action: 'add' | 'update' | 'remove'; id?: string; title?: string; notes?: string; status?: TicketStatus; assignee?: string | null; dispatch?: boolean }) {
    if (!this.runs.has(agentId)) throw new Error('You can only change project tasks while working on a request.');
    const project = this.ticketProject(p.project);
    if (p.action === 'add') return this.manageTicket(agentId, { ...p, project: project.id });
    if (p.id && this.tickets.find(p.id) && this.agentTicket(p.id).projectId !== project.id) throw new Error(`${this.tickets.get(p.id).key} isn't in ${project.name}.`);
    return this.manageTicket(agentId, { ...p, project: undefined });
  }

  private sendable(t: Ticket) { return !!t.assigneeId && t.assigneeId !== 'user' && !ticketClosed(t.status) && t.status !== 'inbox' && this.agentTickets().includes(t); }

  /** User edits. Giving an open ticket to an agent messages them with it. */
  addTicket(input: TicketInput, session?: { botId: string; sessionId: string }) {
    const bot = session && this.state.bots.find(b => b.id === session.botId);
    const links = bot?.sessions?.some(s => s.id === session!.sessionId) ? [{ kind: 'session' as const, botId: bot.id, sessionId: session!.sessionId }] : [];
    const ticket = this.showTickets(this.tickets.add(input, 'user', links));
    if (this.sendable(ticket)) this.sendTicket(ticket.id);
    return ticket;
  }

  /**
   * A ticket changed hands: the previous owner's task stops claiming it and they're told, and any copy still waiting in
   * their queue is dropped so the deliverable is never worked on twice. Nothing here dispatches the new owner.
   */
  private ownerChanged(ticket: Ticket, previousOwner: string | undefined, quiet = false) {
    if (!previousOwner || previousOwner === ticket.assigneeId || previousOwner === 'user') return;
    const bot = this.state.bots.find(b => b.id === previousOwner);
    if (!bot) return;
    let changed = false;
    const sessions = new Set((bot.sessions ?? []).filter(s => s.contract?.ticketId === ticket.id).map(s => s.id));
    const handoffs = this.handoffs.filter(h => h.to === bot.id && (h.ticketId === ticket.id || sessions.has(h.sessionId)));
    this.handoffs = this.handoffs.filter(h => !handoffs.includes(h));
    for (const handoff of handoffs) this.cancelHandoff(bot, handoff, `${ticket.key} was reassigned; this queued handoff was canceled.`);
    for (const session of bot.sessions ?? []) if (session.contract?.ticketId === ticket.id) { delete session.contract; changed = true; }
    const queued = bot.queue?.filter(q => q.todo?.todoId === ticket.id) ?? [];
    if (queued.length) { bot.queue = bot.queue!.filter(q => !queued.includes(q)); changed = true; }
    if (changed) this.putBot(bot);
    if (!quiet && (changed || bot.sessions?.some(s => s.id === bot.activeSessionId))) this.putMessage({ id: randomUUID(), botId: bot.id, sessionId: bot.activeSessionId, role: 'event',
      text: `${ticket.key} is now owned by ${ticket.assigneeId ? this.nameOf(ticket.assigneeId) : 'nobody'}; ${bot.name} no longer owns it.`, createdAt: Date.now() });
  }

  /** Quick capture: straight to the Inbox, linked to the chat it came from. */
  captureTicket(title: string, projectId?: string, session?: { botId: string; sessionId: string }) {
    const bot = session && this.state.bots.find(b => b.id === session.botId);
    const links = bot?.sessions?.some(s => s.id === session!.sessionId) ? [{ kind: 'session' as const, botId: bot.id, sessionId: session!.sessionId }] : [];
    return this.showTickets(this.tickets.add({ title, status: 'inbox', projectId: projectId || undefined }, 'user', links));
  }

  updateTicket(id: string, input: TicketInput) {
    if (input.status === 'done') this.assertWorkAccepted(id);
    const before = this.tickets.get(id).assigneeId;
    const ticket = this.showTickets(this.tickets.update(id, input, 'user'));
    this.ownerChanged(ticket, before);
    if (ticket.assigneeId !== before && this.sendable(ticket)) this.sendTicket(ticket.id);
    return ticket;
  }

  removeTicket(id: string) { this.tickets.remove(id); }
  /** Assignments on a ticket that still need acceptance. Superseded and canceled ones were closed and no longer gate it. */
  private openWork(ticketId: string) {
    return this.state.bots.flatMap(owner => (owner.sessions ?? []).filter(s => s.contract?.ticketId === ticketId && s.contract.progress && !workClosed(s.contract.progress.state)).map(session => ({ owner, session })));
  }
  private assertWorkAccepted(ticketId: string) {
    const open = this.openWork(ticketId);
    if (!open.length) return;
    const names = open.slice(0, 3).map(({ owner, session }) => `${owner.name} (${workStatus(session.contract!.progress!).label.toLowerCase()})`).join(', ');
    throw new Error(`Submit this assignment with report_work and accept its evidence with review_work before marking the ticket done. Still open: ${names}. An interrupted or replaced assignment can be closed with resolve_work, which keeps its evidence.`);
  }
  mergeTicket(id: string, into: string) { return this.tickets.merge(id, into, 'user'); }

  /**
   * Queues the ticket for its assignee, behind anything they're already doing. Delivery marks it in progress. Returns
   * 'already' (and queues nothing) when the owner already has it: waiting in their queue, in a handoff they haven't
   * reported on, or in the task they're running now.
   */
  sendTicket(id: string, delegatedBy?: string): 'queued' | 'already' {
    const ticket = this.tickets.get(id);
    if (!ticket.assigneeId || ticket.assigneeId === 'user') throw new Error('Assign the ticket to an agent first.');
    if (ticketClosed(ticket.status)) throw new Error(ticket.status === 'canceled' ? 'This ticket is canceled. Reopen it first.' : 'This ticket is done. Reopen it first.');
    if (ticket.status === 'inbox') throw new Error('Accept the ticket from the Inbox first.');
    if (!this.agentTickets().includes(ticket)) throw new Error('This project’s ticket board is private. Share it with agents to send them tickets.');
    const bot = this.bot(ticket.assigneeId);
    if (this.holdsTicket(bot, ticket.id)) return 'already';
    this.submitPrompt(bot.id, this.ticketBrief(ticket, delegatedBy), [], { todoId: ticket.id, ...(ticket.projectId ? { projectId: ticket.projectId } : {}) }, [], delegatedBy);
    return 'queued';
  }

  /** Whether `bot` already has `ticketId` in hand: queued, handed over and not reported on, or running now. */
  private holdsTicket(bot: Bot, ticketId: string): boolean {
    if (bot.queue?.some(q => q.todo?.todoId === ticketId)) return true;
    if (this.handoffs.some(h => h.to === bot.id && bot.sessions?.find(s => s.id === h.sessionId)?.contract?.ticketId === ticketId)) return true;
    if (bot.sessions?.some(s => s.contract?.ticketId === ticketId && s.requestedBy?.handoff)) return true;
    return this.turnInProgress(bot.id) && bot.sessions?.find(s => s.id === bot.activeSessionId)?.contract?.ticketId === ticketId;
  }

  private ticketBrief(ticket: Ticket, delegatedBy?: string) {
    const user = this.state.settings.userName || 'The user';
    const project = this.state.projects.find(p => p.id === ticket.projectId);
    const kind = ticket.type[0].toUpperCase() + ticket.type.slice(1);
    const parent = ticket.parentId ? this.tickets.find(ticket.parentId) : undefined;
    const ownership = [
      `You are the responsible owner of ${ticket.key}.${ticket.coordinatorId ? ` ${this.nameOf(ticket.coordinatorId)} coordinates it and tracks the outcome.` : ''}`,
      parent ? `It is one part of ${parent.key} (${parent.title}); other parts belong to their own owners.` : '',
      ticket.scope ? `In scope: ${ticket.scope}` : '',
      ticket.interfaces ? `Files and interfaces: ${ticket.interfaces}` : '',
      ticket.acceptance ? `Acceptance criteria: ${ticket.acceptance}` : '',
      'If parts of it belong to another role, hand them off or ask the coordinator to split the ticket rather than absorbing them.',
    ].filter(Boolean);
    return [
      `${delegatedBy ? this.bot(delegatedBy).name : user} assigned you ${ticket.key}${project ? ` in the ${project.name} project (folder: ${project.path})` : ''}.`,
      '', `${kind}: ${ticket.title}`, ...(ticket.priority !== 'normal' ? [`Priority: ${ticket.priority}`] : []), ...(ticket.notes ? ['', ticket.notes] : []), '',
      ...ownership, '',
      `Keep it current with manage_ticket (id ${ticket.key}): add a short note when you learn something or change course, and mark it done, or blocked with what you need, when you stop.`,
    ].join('\n');
  }

  /** The ticket as a work contract for its owner's task. */
  private ticketContract(ticket: Ticket, ownerId: string, base?: WorkContract): WorkContract {
    const coordinatorId = ticket.coordinatorId ?? base?.coordinatorId ?? 'user';
    return { ...base, ...(!base?.progress || workClosed(base.progress.state) ? { progress: newProgress(randomUUID(), 'queued', this.state.bots.find(b => b.id === coordinatorId)?.activeSessionId) } : {}), deliverable: base?.deliverable ?? ticket.title, ownerId, scope: ticket.scope ?? base?.scope ?? ticket.title, ticketId: ticket.id,
      coordinatorId,
      ...(ticket.interfaces ? { interfaces: ticket.interfaces } : {}), ...(ticket.acceptance ? { acceptance: ticket.acceptance } : {}), updatedAt: Date.now() };
  }

  /** Bind ownership before constructing runtime context; a different deliverable gets a separate task. */
  private prepareTicketTask(bot: Bot, item: QueuedMessage) {
    const ticket = this.tickets.get(item.todo!.todoId);
    let session = bot.sessions!.find(s => s.id === item.sessionId)!;
    // A closed assignment keeps its record (evidence, how it was closed); the ticket's next attempt gets its own task.
    if (session.contract && (session.contract.ticketId !== ticket.id || workClosed(session.contract.progress?.state))) {
      session = { id: randomUUID(), title: ticket.title.slice(0, 70), createdAt: Date.now(),
        configuration: configuration(bot, this.state), checkpoint: emptyCheckpoint(), carryover: '',
        ...(session.folders ? { folders: [...session.folders] } : {}) };
      bot.sessions!.push(session);
    }
    this.activateTask(bot, session);
    item.sessionId = session.id;
    // Only a trusted local project binds the task to project execution; an untrusted or remote
    // project's ticket still runs as ordinary work with the folder named in its brief.
    const ticketProject = ticket.projectId ? this.state.projects.find(p => p.id === ticket.projectId) : undefined;
    if (ticketProject && !ticketProject.location && validProjectFolderTrust(ticketProject, ticketProject.folderTrust)) session.projectId = ticketProject.id;
    if (session.projectId === ticketProject?.id) { const areas = claimAreasFromText(ticket.interfaces); if (areas.length) session.claims = areas; }
    session.contract = this.ticketContract(ticket, bot.id, session.contract);
    this.putBot(bot);
  }

  /**
   * The assignee has picked the ticket up: move it to in progress unless someone already moved it on, and record the
   * ownership on the task it runs in (unless that task already owns a different deliverable).
   */
  private startedTodo(bot: Bot, ref: TodoRef) {
    const ticket = this.tickets.find(ref.todoId);
    if (!ticket || ticket.assigneeId !== bot.id) return;
    if (ticket.status === 'todo' || ticket.status === 'backlog') this.tickets.update(ticket.id, { status: 'doing' }, bot.id);
    const session = activeSession(bot);
    if (!session.contract || session.contract.ticketId === ticket.id) { session.contract = this.ticketContract(ticket, bot.id, session.contract); this.putBot(bot); }
  }

  listAgents(agentId: string) {
    return this.state.bots.filter(b => b.id !== agentId).map(b => {
      const scope = roleScope(b.role);
      return { id: b.id, name: b.name, role: b.label || undefined, ...(this.primaryId === b.id ? { primary: true } : {}),
        ...(scope.responsibilities ? { responsibilities: scope.responsibilities } : {}), ...(scope.handsOff ? { handsOff: scope.handsOff } : {}), busy: this.turnInProgress(b.id) };
    });
  }

  /** "Product Designer: user flows, … Hands off: production code …", for rosters. */
  private roleSummary(bot: Bot, limit = 220): string {
    const scope = roleScope(bot.role);
    const text = [scope.responsibilities, scope.handsOff && `Hands off: ${scope.handsOff}`].filter(Boolean).join(' ');
    return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
  }

  /** In Auto, tells the agent where it can change files freely and how to ask for another folder. */
  private folderInstructions(bot: Bot): string {
    bot = this.executionBot(bot);
    // A remote project task: the project's files exist only on its server. Local file tools would silently
    // act on this computer, so send the agent to ssh_exec for every project read, edit and test.
    const session0 = activeSession(bot);
    const remoteProject = session0.projectId ? this.state.projects.find(p => p.id === session0.projectId && p.location) : undefined;
    if (remoteProject) {
      return `This task works on ${remoteProject.name}, whose folder ${remoteProject.path} is on its server, not on this computer. Reach it only with the Relay ssh_exec tool (through list_app_tools/call_app_tool): read, edit and test there, never with local file or shell tools, which act on this computer. Commands default to ${remoteProject.path}; each command runs in its own shell, so cd, exported variables and background jobs do not carry over — chain them in one command or pass cwd. Every command asks ${this.state.settings.userName || 'the user'} for approval. Relay takes no checkpoints of the server, so check the result of each change before building on it.`;
    }
    const project = this.trustedTaskProject(bot);
    const worktree = this.taskWorktree(bot);
    const user = this.state.settings.userName || 'the user';
    const into = project?.integrationBranch ?? 'the recorded integration branch';
    const isolated = worktree && project ? `This task works in its own Git worktree of ${project.name}: ${worktree.executionPath}, on branch ${worktree.branch}, started from commit ${worktree.baseCommit!.slice(0, 7)}. That branch is a separate checkout. Make every change there, not in the shared checkout ${project.folderTrust!.root} (you may read it). Test your changes, then commit them on ${worktree.branch}. Relay merges that branch into ${into} after review; it does not push. Never push, merge or switch branches. ${user} reviews before that merge. Dependencies such as node_modules are not copied into the worktree; install them there before building or testing.` : '';
    const session = activeSession(bot);
    const claims = worktree && project && session.projectId ? `This task claims ${this.taskClaimAreas(bot, session).join(', ') || 'the whole project'} in ${project.name}. Other tasks may work in parallel outside claimed areas. Claims are logical ownership, not a filesystem lock: stay inside yours, and call claim_areas before editing anywhere else.` : '';
    const instructionPolicy = project ? `Editing AGENTS.md or CLAUDE.md in ${project.name}: ${project.instructionFilePolicy === 'never' ? 'never allowed for agents; leave those files alone and tell the user if they need a change' : project.instructionFilePolicy === 'ask' ? 'ask the user first; Relay will prompt before such an edit' : 'allowed under the usual permission rules'}.` : '';
    if (bot.permissions !== 'auto') return [isolated, claims, instructionPolicy, project
      ? `For this task, you may read files in the trusted project ${project.name} folder ${project.folderTrust!.root} without asking. Relay handles approval for edits and commands; read-only stays read-only. Trust is checked live and may be revoked.`
      : ''].filter(Boolean).join(' ');
    const [own, ...extra] = this.writableFolders(bot);
    return [isolated, claims, instructionPolicy, `Your working folder is ${own}${extra.length ? `; for this task you may also change files in ${extra.join(', ')}` : ''}. You can change files there without asking ${user}.`,
      'When a task\'s files are somewhere else (for example a repository the user or another agent names), call the Relay tool use_folder with that folder before you edit anything, so the user approves it once instead of every change.'].filter(Boolean).join(' ');
  }

  /** Tells an agent who else is on the team and how @mentions and handoffs work. */
  private agentInstructions(bot: Bot, run: ActiveRun): string {
    const others = this.state.bots.filter(b => b.id !== bot.id);
    if (!others.length) return '';
    const roster = others.slice(0, 30).map(b => {
      const summary = this.roleSummary(b);
      return `- ${b.name}${b.label ? ` (${b.label})` : ''}${this.primaryId === b.id ? ' [primary agent]' : ''}${summary ? `: ${summary}` : ''}`;
    });
    const user = this.state.settings.userName || 'the user';
    const own = roleScope(bot.role);
    const ownRole = bot.label
      ? `Your role is ${bot.label}.${own.responsibilities ? ` You own: ${own.responsibilities}` : ' It has no recorded responsibilities; go by its title and instructions.'}${own.handsOff ? ` You hand off: ${own.handsOff}` : ''}`
      : 'You have no role, so judge fit by what you were asked to do and what the other agents\' roles cover.';
    const coordinator = this.primaryId && this.primaryId !== bot.id ? this.bot(this.primaryId).name : undefined;
    if (this.primaryId === bot.id) {
      return [
        `You are ${user}'s primary agent: their main point of contact on this Relay team, coordinating work with the other agents.`,
        ownRole,
        'The other agents on your team (not you):', ...roster,
        'For requests that fit other agents\' roles, break the work into parts and delegate each part to the best-fitting agent: send_message for a part you will combine yourself (one call per agent), handoff_task to transfer ownership of a task with a structured checkpoint and working folder access. Their replies arrive as new messages; when they are in, check and combine them into one answer.',
        'send_message work you will combine is a plan on this task. Finish the turn after you tell the user who you asked. Relay resumes you, with an internal prompt, when every reply is in or the wait expires. Stay quiet on that prompt unless you have the combined answer. If you need the user before then, call wait_for_user with a reason. Do not ask the user to check on the other agents.',
        `Do work yourself when it fits your own role, when no agent's responsibilities cover it, or when ${user} asks you to; a quick answer is fine, but don't take on substantial specialist work only to save a handoff. When you delegate, you coordinate: record one owner per deliverable (handoff_task scope and acceptance, or a ticket with assignee, scope and acceptance; split mixed work into linked tickets with part_of) and check the result against it. Agents can't see your chat or each other, so give each one self-contained context. Say who you delegated to.`,
        roleFitInstructions(user),
        DELEGATION_INSTRUCTIONS(user),
        this.state.settings.primaryDelegation !== false
          ? `${user} has allowed you to delegate without asking each time.`
          : `${user} approves each delegation, so delegate only when it clearly helps.`,
        this.state.settings.taskCollaboration === 'authorized-task' ? 'Task collaboration is enabled: specialists may contact teammates within this task; message provenance is validated and tool access retains the sender permission ceiling. Additional folders and connectors still require their own authorization.' : 'New-contact approval mode is enabled for specialists.',
        this.todoInstructions(true),
      ].filter(Boolean).join('\n');
    }
    const allowedTargets = others.filter(o => this.isAllowedHandoffTarget(bot, o)).map(o => o.name);
    return [
      ownRole,
      'The other agents on your Relay team (not you). You can message them with send_message or transfer a task with handoff_task:',
      ...roster,
      this.state.settings.taskCollaboration === 'authorized-task' && this.collaboration.valid(run.collaboration)
        ? 'You may contact teammates for routine collaboration on this authorized task without contact approval. Relay validates task provenance. This grants no folders, connectors or execution permissions; recipient execution retains the sender permission ceiling. Use handoff_task to transfer ownership; additional folder access still requires approval.'
        : "When the user @mentions an agent, message that agent. New contacts need approval unless your role permits them; replies must answer incoming messages in this run and task.",
      roleFitInstructions(user, coordinator),
      DELEGATION_INSTRUCTIONS(user),
      allowedTargets.length ? `Your role is pre-authorized to message or hand off tasks to: ${allowedTargets.join(', ')}.` : '',
      this.todoInstructions(this.managesTodos(bot.id)),
    ].filter(Boolean).join('\n');
  }

  /** How an agent uses tickets; the managing agent also gets a one-line overview of each project and the Inbox. */
  private todoInstructions(manager: boolean): string {
    const tickets = this.agentTickets();
    const projects = this.state.projects.filter(ticketsShared);
    if (!projects.length && !tickets.length) return '';
    if (!manager) return 'Relay keeps tickets: stories, bugs, tasks and spikes with keys like REL-12 (list_tickets). When you start, finish or get blocked on a ticket assigned to you, update its status and notes with manage_ticket.';
    const user = this.state.settings.userName || 'the user';
    const overview = projects.slice(0, 20).map(p => {
      const open = tickets.filter(t => t.projectId === p.id && !ticketClosed(t.status) && t.status !== 'inbox');
      const unassigned = open.filter(t => !t.assigneeId).length;
      return `- ${p.name} (${p.ticketPrefix ?? 'no tickets yet'}): ${open.length} open${unassigned ? `, ${unassigned} unassigned` : ''}`;
    });
    const inbox = tickets.filter(t => t.status === 'inbox').length;
    return [
      `You keep the tickets (${user} reads them on the Tickets page and project pages to see where things stand when switching between work). Projects:`, ...overview,
      ...(inbox ? [`Inbox: ${inbox} ticket${inbox === 1 ? '' : 's'} waiting for ${user} to triage. Leave those to them.`] : []),
      "When work is planned, add tickets with manage_ticket and assign the best-fitting agent (pass dispatch: true to immediately queue the ticket for them, or hand it over with send_message / handoff_task), or assign the user by name when they should do it themselves; mark tickets backlog, todo, doing, review, blocked, done, or canceled as they move, with a short note on where things stand. Keep titles short and outcome-focused, set type (story, bug, task, or spike) and priority when they aren't a normal task; check list_tickets before adding so you don't duplicate.",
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
    const effective = this.executionBot(from);
    if (effective.permissions !== 'auto') return [];
    const allowed = this.writableFolders(from);
    const folders = [...(from.cwd ? [from.cwd] : []), ...(activeSession(from).folders ?? [])].filter(f => allowed.some(root => insideFolder(root, f)));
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

  /**
   * Asynchronous structured task handoff (`handoff_task` MCP tool): creates a dedicated task session on the target
   * agent with a structured checkpoint, recent conversation excerpts, and inherited folder permissions, then starts
   * (or queues if busy) the target agent and returns immediately so the caller is never blocked.
   */
  async handoffTask(fromId: string, p: HandoffRequest, _signal?: AbortSignal): Promise<string> {
    const run = this.runs.get(fromId);
    if (!run || run.abort.signal.aborted) throw new Error('Agents can only hand off tasks while working on a request.');
    if (!this.collaboration.valid(run.collaboration)) throw new Error('Task collaboration authority is missing or revoked; ask for a fresh user turn.');
    const from = this.bot(fromId);
    const user = this.state.settings.userName || 'the user';
    const to = this.findAgent(p.agent);
    if (!to) throw new Error(`There's no agent named "${p.agent}". Call list_agents to see your team. If nobody on the team can take this work, tell ${this.primaryId && this.primaryId !== fromId ? `${this.bot(this.primaryId).name} (the coordinator) or ` : ''}${user} instead of doing it yourself.`);
    if (to.id === fromId) throw new Error("That's you. Choose another agent.");
    if (run.sends >= MAX_PEER_SENDS) throw new Error('The shared message/handoff budget is exhausted.');
    const objective = p.objective?.trim() || '';
    if (!objective) throw new Error('Provide an objective for the handoff.');
    const hop = (run.inbound?.hop ?? 0) + 1;
    if (hop > MAX_PEER_HOPS) throw new Error(`You and other agents have exchanged ${MAX_PEER_HOPS} messages without ${user}. Tell them where things stand instead of handing this off.`);
    // Everything is validated before asking for approval, so a refusal or a denied approval changes nothing.
    let ownership = this.handoffOwnership(from, to, p);
    const fromSessionId = activeSession(from).id;
    const ownershipStamp = () => JSON.stringify({ owner: ownership.ticket?.assigneeId, status: ownership.ticket?.status,
      contract: { ...ownership.contract, updatedAt: undefined } });
    const approvedOwnership = ownershipStamp();
    const boundaryStamp = () => JSON.stringify({ folders: this.inheritableFolders(from), target: configuration(to, this.state), targetTask: to.activeSessionId, targetFolders: this.writableFolders(to) });
    const approvedBoundary = boundaryStamp();
    const initiatedBy = run.mentioned.has(to.id) ? 'user'
      : this.primaryId === fromId && this.state.settings.primaryDelegation !== false ? 'primary'
      : this.isAllowedHandoffTarget(from, to) ? 'role'
      : this.state.settings.taskCollaboration === 'authorized-task' && (this.primaryId !== fromId || this.state.settings.primaryDelegation !== false) && this.collaboration.valid(run.collaboration) ? 'task' : 'agent';
    const { checkpoint, summaryText, promptText } = this.buildHandoffPayload(from, p, ownership.contract, to);
    if (initiatedBy === 'agent') {
      await this.authorize(fromId, `${from.name} wants to hand off a task to ${to.name}`, summaryText);
      if (this.runs.get(fromId) !== run || run.abort.signal.aborted || activeSession(from).id !== fromSessionId)
        throw new Error('The task changed while approval was pending. Review the handoff again.');
      ownership = this.handoffOwnership(from, to, p);
      if (ownershipStamp() !== approvedOwnership) throw new Error('Ticket ownership or scope changed while approval was pending. Review the handoff again.');
    }
    const folderDelta = to.permissions === 'read-only' ? [] : this.inheritableFolders(from).filter(f => !this.writableFolders(to).some(root => insideFolder(root, f)));
    if (folderDelta.length) await this.authorize(fromId, `Share task folders with ${to.name}?`, folderDelta.join('\n'));
    if (this.runs.get(fromId) !== run || run.abort.signal.aborted || activeSession(from).id !== fromSessionId) throw new Error('The task changed before handoff.');
    if (run.collaboration && !this.collaboration.valid(run.collaboration)) throw new Error('Task collaboration was revoked.');
    ownership = this.handoffOwnership(from, to, p);
    if (ownershipStamp() !== approvedOwnership) throw new Error('Ownership changed before handoff.');
    if (!this.state.bots.includes(to) || boundaryStamp() !== approvedBoundary) throw new Error('The recipient or folder access changed while approval was pending. Review the handoff again.');
    if (run.sends >= MAX_PEER_SENDS) throw new Error('The shared message/handoff budget is exhausted.');
    run.sends++;
    run.breakText?.();
    const { session: targetSession, inheritedFolders, queued } = this.stageHandoffSession(from, to, checkpoint, promptText, run.id, initiatedBy, summaryText, hop, ownership.contract);
    this.applyHandoffOwnership(from, to, ownership);
    const owns = `${to.name} now owns ${ownership.ticket ? ownership.ticket.key : 'this deliverable'}${ownership.contract.retained ? `; you kept: ${ownership.contract.retained}` : ''}.`;
    return queued
      ? `Handed off task "${targetSession.title}" to ${to.name}${inheritedFolders.length ? ` (shared folder access: ${inheritedFolders.join(', ')})` : ''}. ${owns} ${to.name} is finishing another turn and will pick this task up next. Their report arrives in your chat as a message when the task is done.`
      : `Handed off task "${targetSession.title}" to ${to.name}${inheritedFolders.length ? ` (shared folder access: ${inheritedFolders.join(', ')})` : ''}. ${owns} ${to.name} is working on it with ${user} in a dedicated task. Their report arrives in your chat as a message when the task is done.`;
  }

  /**
   * The delegate_task tool: split a structured subtask off this project task for another agent.
   * Unlike handoff_task, the delegator keeps its own task and worktree; the recipient gets a
   * parallel subtask in the same project (its own worktree on first run, its own area claims),
   * with a work contract the delegator supervises through report_work/review_work.
   */
  async delegateTask(fromId: string, p: HandoffRequest & { areas?: string[] }): Promise<string> {
    const run = this.runs.get(fromId);
    if (!run || run.abort.signal.aborted) throw new Error('Agents can only delegate tasks while working on a request.');
    if (!this.collaboration.valid(run.collaboration)) throw new Error('Task collaboration authority is missing or revoked; ask for a fresh user turn.');
    const from = this.bot(fromId);
    const user = this.state.settings.userName || 'the user';
    const fromSession = activeSession(from);
    const projectId = fromSession.projectId ?? fromSession.trustedProjectId;
    const project = projectId ? this.state.projects.find(x => x.id === projectId) : undefined;
    if (!project) throw new Error('Delegate from a project task: bind this task to a project first (Start task, Work in a project, or a @project mention). To hand your own task over instead, use handoff_task.');
    if (project.location) throw new Error(`${project.name} is a remote project, and remote work can't be split into worktree subtasks. Message the other agent directly with send_message, or hand the whole task over with handoff_task.`);
    const to = this.findAgent(p.agent);
    if (!to) throw new Error(`There's no agent named "${p.agent}". Call list_agents to see your team.`);
    if (to.id === fromId) throw new Error("That's you. Choose another agent.");
    if (run.sends >= MAX_PEER_SENDS) throw new Error('The shared message/handoff budget is exhausted.');
    const objective = p.objective?.trim() || '';
    if (!objective) throw new Error('Provide an objective for the delegation.');
    const hop = (run.inbound?.hop ?? 0) + 1;
    if (hop > MAX_PEER_HOPS) throw new Error(`You and other agents have exchanged ${MAX_PEER_HOPS} messages without ${user}. Tell them where things stand instead of delegating more.`);
    const input = cleanContractInput({ deliverable: p.deliverable, scope: p.scope, interfaces: p.interfaces, acceptance: p.acceptance });
    const claims = normalizeClaimAreas(p.areas);
    const deliverable = input.deliverable ?? objective.slice(0, CONTRACT_FIELD_LIMIT);
    const pending = this.handoffs.some(h => h.to === to.id && h.from.id === from.id && to.sessions?.find(s => s.id === h.sessionId)?.checkpoint.objective === objective.slice(0, 2000));
    if (pending) throw new Error(`You already delegated "${objective.slice(0, 80)}" to ${to.name}; it's waiting for them. Don't delegate it twice.`);
    const contract: WorkContract = {
      deliverable, ownerId: to.id, coordinatorId: from.id,
      scope: input.scope ?? objective.slice(0, CONTRACT_FIELD_LIMIT),
      ...(input.interfaces ? { interfaces: input.interfaces } : {}),
      ...(input.acceptance ? { acceptance: input.acceptance } : {}),
      fromSessionId: fromSession.id, updatedAt: Date.now(),
    };
    const initiatedBy = run.mentioned.has(to.id) ? 'user'
      : this.primaryId === fromId && this.state.settings.primaryDelegation !== false ? 'primary'
      : this.isAllowedHandoffTarget(from, to) ? 'role'
      : this.state.settings.taskCollaboration === 'authorized-task' && (this.primaryId !== fromId || this.state.settings.primaryDelegation !== false) && this.collaboration.valid(run.collaboration) ? 'task' : 'agent';
    const { checkpoint, summaryText, promptText } = this.buildHandoffPayload(from, { objective, ...(p.message ? { message: p.message } : {}) }, contract, to);
    if (initiatedBy === 'agent') {
      await this.authorize(fromId, `${from.name} wants to delegate project work to ${to.name}`, summaryText);
      if (this.runs.get(fromId) !== run || run.abort.signal.aborted || activeSession(from).id !== fromSession.id)
        throw new Error('The task changed while approval was pending. Review the delegation again.');
    }
    run.sends++;
    run.breakText?.();
    const { session: targetSession, queued } = this.stageHandoffSession(from, to, checkpoint, promptText, run.id, initiatedBy, summaryText, hop, contract, { moveWorktree: false, inheritFolders: false });
    const areas = claims.length ? claims : claimAreasFromText(input.interfaces);
    if (areas.length) { targetSession.claims = areas; this.putBot(to); }
    const assignment = contract.progress?.id ?? targetSession.id;
    return `Delegated "${deliverable}" to ${to.name} as a subtask of your ${project.name} task (assignment ${assignment})${areas.length ? `, claiming ${areas.join(', ')}` : ''}. ${to.name} works on it in their own worktree and reports to you; review it with list_work and review_work.${queued ? ` ${to.name} is finishing another turn and will pick it up next.` : ''} You keep your own task and worktree.`;
  }
  /**
   * Checks a handoff's ownership and builds its contract, before anything is staged. Refuses: handing a task straight
   * back to the agent that handed it over (a loop), moving a ticket someone else owns, and handing over work the
   * recipient already has.
   */
  private handoffOwnership(from: Bot, to: Bot, p: HandoffRequest, byUser = false): { contract: WorkContract; ticket?: Ticket; previousOwner?: string } {
    const input = cleanContractInput({ deliverable: p.deliverable, scope: p.scope, retained: p.retained, interfaces: p.interfaces, acceptance: p.acceptance });
    const fromSession = activeSession(from);
    if (!byUser && fromSession.requestedBy?.handoff && fromSession.requestedBy.id === to.id)
      throw new Error(`${to.name} handed this task to you, so don't hand it back. Finish your part, or tell ${to.name} with send_message what's blocking you and what you need; they decide what happens next.`);
    let ticket: Ticket | undefined;
    if (p.ticket) {
      ticket = byUser ? this.tickets.get(p.ticket) : this.agentTicket(p.ticket);
      if (ticketClosed(ticket.status)) throw new Error(`${ticket.key} is ${ticket.status}. Reopen it before handing it off.`);
      if (ticket.status === 'inbox') throw new Error(`${ticket.key} is waiting in the Inbox for ${this.state.settings.userName || 'the user'} to triage.`);
      const conflict = byUser ? undefined : ownershipConflict(ticket, from.id, to.id, this.managesTodos(from.id), id => this.nameOf(id));
      if (conflict) throw new Error(conflict);
      if (this.holdsTicket(to, ticket.id)) throw new Error(`${to.name} already has ${ticket.key} (queued, in a handoff, or in progress). Wait for their report instead of handing it over again.`);
    } else {
      const objective = p.objective.trim();
      const pending = this.handoffs.some(h => h.to === to.id && h.from.id === from.id && to.sessions?.find(s => s.id === h.sessionId)?.checkpoint.objective === objective.slice(0, 2000));
      if (pending) throw new Error(`You already handed "${objective.slice(0, 80)}" to ${to.name}; it's waiting for them. Don't hand it over twice.`);
    }
    const deliverable = input.deliverable ?? ticket?.title ?? p.objective.trim().slice(0, CONTRACT_FIELD_LIMIT);
    const contract: WorkContract = {
      deliverable, ownerId: to.id,
      // The ticket's coordinator tracks it; otherwise whoever delegated does (they also get the report).
      coordinatorId: ticket?.coordinatorId ?? (byUser ? 'user' : from.id),
      scope: input.scope ?? ticket?.scope ?? (p.remaining?.trim() || p.objective.trim()).slice(0, CONTRACT_FIELD_LIMIT),
      ...(input.retained ? { retained: input.retained } : {}),
      ...((input.interfaces ?? ticket?.interfaces) ? { interfaces: input.interfaces ?? ticket?.interfaces } : {}),
      ...((input.acceptance ?? ticket?.acceptance) ? { acceptance: input.acceptance ?? ticket?.acceptance } : {}),
      ...(ticket ? { ticketId: ticket.id } : {}),
      fromSessionId: fromSession.id, updatedAt: Date.now(),
    };
    return { contract, ticket, previousOwner: ticket?.assigneeId };
  }

  /** After a handoff is staged: the ticket follows its new owner, and the sender keeps only what it retained. */
  private applyHandoffOwnership(from: Bot, to: Bot, o: { contract: WorkContract; ticket?: Ticket; previousOwner?: string }) {
    const fromSession = activeSession(from);
    if (o.ticket) {
      const fields: TicketInput = {};
      if (o.ticket.assigneeId !== to.id) fields.assigneeId = to.id;
      if (!o.ticket.coordinatorId && o.contract.coordinatorId) fields.coordinatorId = o.contract.coordinatorId;
      if (Object.keys(fields).length) this.tickets.update(o.ticket.id, fields, from.id);
      // The sender is told by its own tool result; anyone else who owned it hears about it in their chat.
      this.ownerChanged(o.ticket, o.previousOwner, o.previousOwner === from.id);
    }
    const retained = o.contract.retained;
    const base = fromSession.contract;
    if (o.ticket && base?.ticketId === o.ticket.id) {
      // The ticket moved on; the sender owns only the part it kept, if any.
      if (retained) fromSession.contract = { ...base, scope: retained, ticketId: undefined, updatedAt: Date.now() };
      else delete fromSession.contract;
    } else if (retained) {
      fromSession.contract = { ...(base ?? { deliverable: o.contract.deliverable, ownerId: from.id,
        ...(this.primaryId && this.primaryId !== from.id ? { coordinatorId: this.primaryId } : {}) }), scope: retained, updatedAt: Date.now() };
    }
    this.collaboration.refresh(from, fromSession);
    const transferred = to.sessions?.find(s => s.contract === o.contract);
    if (transferred) this.collaboration.refresh(to, transferred);
    this.putBot(from);
  }

  /** Records the ownership of the calling agent's current task (set_task_contract). An exception is escalated, never silent. */
  setTaskContract(agentId: string, p: WorkContractInput & { ticket?: string }): string {
    const run = this.runs.get(agentId);
    if (!run || run.abort.signal.aborted) throw new Error('You can only record task ownership while working on a request.');
    const bot = this.bot(agentId);
    const user = this.state.settings.userName || 'the user';
    const input = cleanContractInput(p);
    const session = activeSession(bot);
    const ticket = p.ticket ? this.agentTicket(p.ticket) : session.contract?.ticketId ? this.tickets.find(session.contract.ticketId) : undefined;
    if (ticket && p.ticket) {
      if (ticket.assigneeId && ticket.assigneeId !== agentId)
        throw new Error(`${ticket.key} is owned by ${this.nameOf(ticket.assigneeId)}.${ticket.coordinatorId ? ` ${this.nameOf(ticket.coordinatorId)} coordinates it.` : ''} Ask the coordinator to reassign or split it; don't claim it.`);
      if (!ticket.assigneeId && !this.managesTodos(agentId)) throw new Error(`${ticket.key} has no owner yet. Ask ${this.primaryId ? this.bot(this.primaryId).name : user} to assign it to you first.`);
    }
    const previous = session.contract;
    const deliverable = input.deliverable ?? previous?.deliverable ?? (session.checkpoint.objective || session.title).slice(0, CONTRACT_FIELD_LIMIT);
    const coordinatorId = previous?.coordinatorId ?? ticket?.coordinatorId ?? (this.primaryId && this.primaryId !== agentId ? this.primaryId : undefined);
    const contract: WorkContract = { ...previous, deliverable, ownerId: agentId, scope: input.scope ?? previous?.scope ?? deliverable,
      ...(coordinatorId ? { coordinatorId } : {}),
      ...(input.interfaces ? { interfaces: input.interfaces } : {}), ...(input.acceptance ? { acceptance: input.acceptance } : {}),
      ...(input.exception ? { exception: input.exception } : {}), ...(ticket ? { ticketId: ticket.id } : {}), updatedAt: Date.now() };
    session.contract = contract;
    if (!previous) this.collaboration.refresh(bot, session);
    this.stopRevokedCollaboration();
    if (ticket && !ticket.assigneeId) this.tickets.update(ticket.id, { assigneeId: agentId }, agentId);
    this.putBot(bot);
    const newException = !!input.exception && input.exception !== previous?.exception;
    if (newException) {
      // Out-of-role work is visible to whoever tracks it: an event in the coordinator's chat and a notification for the user.
      const text = `${bot.name} is taking on work outside their role: ${contract.scope.slice(0, 300)}. Reason: ${input.exception!.slice(0, 300)}`;
      run.breakText?.();
      this.putMessage({ id: randomUUID(), botId: agentId, role: 'event', text: `Recorded an exception to role fit. Reason: ${input.exception}`, createdAt: Date.now(), runId: run.id });
      if (coordinatorId && coordinatorId !== 'user' && coordinatorId !== agentId && this.state.bots.some(b => b.id === coordinatorId))
        this.putMessage({ id: randomUUID(), botId: coordinatorId, role: 'event', text, createdAt: Date.now() });
      this.addNotification({ kind: 'ping', botId: agentId, agentName: bot.name, title: text.slice(0, 300), body: text, createdAt: Date.now(), sessionId: session.id });
    }
    return `Recorded: you own "${deliverable}"${ticket ? ` (${ticket.key})` : ''}${coordinatorId ? `, coordinated by ${this.nameOf(coordinatorId)}` : ''}.${newException ? ` The exception was shared with ${coordinatorId && coordinatorId !== 'user' && coordinatorId !== agentId ? `${this.nameOf(coordinatorId)} and ` : ''}${user}.` : ''}`;
  }

  /** User-initiated task handoff from the ChatView UI ("Hand off task to…"). The user may move any ticket. */
  async userHandoffTask(fromBotId: string, toBotId: string, input: Partial<TaskCheckpoint> & WorkContractInput & { message?: string; ticket?: string } = {}): Promise<{ sessionId: string }> {
    const from = this.bot(fromBotId);
    const to = this.bot(toBotId);
    if (from.id === to.id) throw new Error('Choose a different agent to hand off to.');
    const fromSession = activeSession(from);
    const history = (this.state.messages[from.id] ?? []).filter(m => m.sessionId === fromSession.id);
    const defaultObjective = input.objective?.trim()
      || fromSession.checkpoint.objective
      || [...history].reverse().find(m => m.role === 'user')?.text.slice(0, 500)
      || fromSession.title;
    const request: HandoffRequest = { ...input, agent: to.id, objective: defaultObjective };
    this.collaboration.root(from, fromSession, this.writableFolders(from));
    const ownership = this.handoffOwnership(from, to, request, true);
    const { checkpoint, summaryText, promptText } = this.buildHandoffPayload(from, request, ownership.contract, to);
    const { session } = this.stageHandoffSession(from, to, checkpoint, promptText, undefined, 'user', summaryText, 1, ownership.contract);
    this.applyHandoffOwnership(from, to, ownership);
    return { sessionId: session.id };
  }

  private buildHandoffPayload(from: Bot, p: { objective: string; decisions?: string; files?: string; completed?: string; remaining?: string; message?: string }, contract?: WorkContract, to?: Bot) {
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
      ...(contract ? ['', ...contractLines(contract, id => this.nameOf(id), id => this.tickets.find(id)?.key)] : []),
      extraMessage ? `\n${extraMessage}` : '',
    ].filter(Boolean);
    const summaryText = summaryLines.join('\n').slice(0, 16000);
    const promptLines = [
      `Task handoff from ${from.name}: ${checkpoint.objective}`,
      checkpoint.remaining ? `What remains to do: ${checkpoint.remaining}` : '',
      checkpoint.completed ? `Already completed: ${checkpoint.completed}` : '',
      checkpoint.decisions ? `Decisions & constraints: ${checkpoint.decisions}` : '',
      checkpoint.files ? `Relevant files: ${checkpoint.files}` : '',
      ...(contract ? ['', 'Work ownership:', ...contractLines(contract, id => this.nameOf(id), id => this.tickets.find(id)?.key, to?.id)] : []),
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
    initiatedBy: 'user' | 'agent' | 'primary' | 'role' | 'task',
    summaryText: string,
    hop: number,
    contract?: WorkContract,
    opts?: { moveWorktree?: boolean; inheritFolders?: boolean },
  ): { session: TaskSession; inheritedFolders: string[]; queued: boolean } {
    if (contract?.ticketId && !this.agentTickets().some(t => t.id === contract.ticketId)) throw new Error('This ticket board is private; share it before handing work to agents.');
    const fromSession = activeSession(from);
    const fromHistory = (this.state.messages[from.id] ?? []).filter(m => m.sessionId === fromSession.id);
    const inheritedFolders = opts?.inheritFolders === false || to.permissions === 'read-only' ? [] : this.inheritableFolders(from);
    const title = checkpoint.objective.replace(/\s+/g, ' ').slice(0, 70) || 'Handed-off task';
    const session: TaskSession = {
      id: randomUUID(),
      title,
      createdAt: Date.now(),
      parentId: fromSession.id,
      projectId: fromSession.projectId,
      trustedProjectId: fromSession.trustedProjectId,
      ...(fromSession.workspaceMode === 'worktree' && to.permissions !== 'read-only' ? { workspaceMode: 'worktree' as const } : {}),
      configuration: configuration(to, this.state),
      checkpoint,
      carryover: recentExcerpts(fromHistory, from.name) || fromSession.carryover || '',
      ...(inheritedFolders.length ? { folders: inheritedFolders } : {}),
      ...(contract ? { contract } : {}),
    };
    if (contract) contract.progress = newProgress(randomUUID(), 'queued', contract.coordinatorId === from.id ? fromSession.id : this.state.bots.find(b => b.id === contract.coordinatorId)?.activeSessionId);
    // The recipient continues the same work, so the worktree (and its branch) moves with it.
    if (opts?.moveWorktree !== false && session.workspaceMode === 'worktree' && fromSession.workspace?.mode === 'git-worktree' && !this.worktreeBusy.has(fromSession.id)) {
      session.workspace = fromSession.workspace;
      delete fromSession.workspace;
      this.putBot(from);
    }
    to.sessions!.push(session);
    // The fingerprint must describe the staged task (its project and workspace), not the
    // recipient's current one, or delivery would drift into a continuation and lose its grant.
    const previousActive = to.activeSessionId;
    try { to.activeSessionId = session.id; session.configuration = configuration(to, this.state); } finally { to.activeSessionId = previousActive; }
    const isBusy = this.turnInProgress(to.id);
    // The handoff is an agent message whose card carries the checkpoint; the recipient's copy opens its new task.
    const handoff: HandoffInfo = { sessionId: session.id, checkpoint, ...(contract ? { contract } : {}), ...(inheritedFolders.length ? { folders: inheritedFolders } : {}), ...(isBusy ? { queued: true } : {}) };
    const exchangeId = this.postPeer(from, to, summaryText, { hop, initiatedBy, runId, handoff, toSessionId: session.id, deliver: false });
    session.requestedBy = { id: from.id, name: from.name, exchangeId, handoff: true };
    const copy = (this.state.messages[to.id] ?? []).find(m => m.peer?.messageId === exchangeId)!;
    const handoffItem: QueuedHandoff = { to: to.id, ...(contract?.ticketId ? { ticketId: contract.ticketId } : {}), from: { id: from.id, name: from.name }, exchangeId, sessionId: session.id, prompt: promptText, messageId: copy.id };
    this.putBot(to);
    // Apply ownership in the caller before delivery, including when the recipient is idle.
    this.handoffs.push(handoffItem);
    setImmediate(() => this.flushInbox());
    return { session, inheritedFolders, queued: isBusy };
  }

  private cancelHandoff(to: Bot, handoff: QueuedHandoff, reason: string) {
    const session = to.sessions?.find(s => s.id === handoff.sessionId);
    if (session) delete session.requestedBy;
    for (const botId of [to.id, handoff.from.id]) {
      const card = this.peerCopy(botId, handoff.exchangeId);
      if (card?.peer) {
        card.peer = { ...card.peer, error: reason, ...(card.peer.handoff ? { handoff: { ...card.peer.handoff, queued: false } } : {}) };
        this.putMessage(card);
      }
    }
    this.putMessage({ id: randomUUID(), botId: to.id, sessionId: handoff.sessionId, role: 'event', text: reason, createdAt: Date.now() });
    this.putBot(to);
  }

  private async runQueuedHandoff(to: Bot, handoff: QueuedHandoff) {
    const session = to.sessions?.find(s => s.id === handoff.sessionId);
    if (!session) return;
    const ticketId = handoff.ticketId ?? session.contract?.ticketId;
    if (ticketId) {
      const ticket = this.tickets.find(ticketId);
      if (!ticket || ticket.assigneeId !== to.id || !this.sendable(ticket)) {
        this.cancelHandoff(to, handoff, 'This ticket is no longer available for you; the queued handoff was canceled.');
        return;
      }
    }
    const delivery = this.peerCopy(to.id, handoff.exchangeId);
    if (delivery?.peer?.taskScope && !this.collaboration.delivery(handoff.exchangeId, to.id, session.id)) {
      this.cancelHandoff(to, handoff, 'Task collaboration expired or was revoked.'); return;
    }
    if (to.activeSessionId !== session.id) {
      this.pauseQueue(to, `New task handed off from ${handoff.from.name}`);
      this.activateTask(to, session);
      this.putBot(to);
    }
    const card = this.peerCopy(handoff.from.id, handoff.exchangeId);
    if (card?.peer?.handoff?.queued) {
      card.peer = { ...card.peer, handoff: { ...card.peer.handoff, queued: false } };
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
    const incoming = (this.state.messages[to.id] ?? []).filter(m => m.id === handoff.messageId);
    try {
      const result = await this.execute(to.id, handoff.prompt, { initiation: 'handoff', peer: incoming, handoff: { from: handoff.from, exchangeId: handoff.exchangeId } });
      this.afterPeerRun(to, incoming, result);
    } catch (e) {
      this.peerFailed(to, incoming, (e as Error).message || String(e));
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
    if (patch.taskCollaboration !== undefined && !['authorized-task', 'new-contact'].includes(patch.taskCollaboration)) throw new Error('Invalid collaboration policy');
    if ((patch.taskCollaboration !== undefined && patch.taskCollaboration !== this.state.settings.taskCollaboration) || patch.primaryDelegation === false) { this.collaboration.clear(); this.stopRevokedCollaboration(); }
    if (patch.theme !== undefined && !['light', 'dark', 'system'].includes(patch.theme)) throw new Error('Invalid theme.');
    if (patch.fontFamily !== undefined) {
      if (typeof patch.fontFamily !== 'string' || patch.fontFamily.length > 100 || /[\x00-\x1f\x7f]/.test(patch.fontFamily)) throw new Error('Invalid font family.');
      patch = { ...patch, fontFamily: patch.fontFamily.trim() };
    }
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

  /** Saves an SSH server for the Settings screen. Saving does not open a connection. */
  saveSshConnection(input: unknown, id?: string) {
    const { connections, saved } = applySshConnection(this.state.sshConnections ?? [], input, id);
    this.state.sshConnections = connections;
    this.emit({ type: 'ssh-connections', connections });
    this.persist();
    return saved;
  }

  removeSshConnection(id: string) {
    if (!(this.state.sshConnections ?? []).some(c => c.id === id)) throw new Error('SSH connection not found.');
    this.state.sshConnections = this.state.sshConnections.filter(c => c.id !== id);
    this.emit({ type: 'ssh-connections', connections: this.state.sshConnections });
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

/** What a trusted project folder allows under each mode, for the task event when the user binds one. */
function permissionInFolder(permissions: PermissionMode | undefined): string {
  return permissions === 'auto' ? 'The agent can read, edit and run non-risky commands there without asking.'
    : permissions === 'read-only' ? 'The agent can read files there; it stays read-only.'
    : 'The agent can read and search files there without asking; edits and commands still ask.';
}

/** Told on every turn, so a continued thread follows the mode in effect now. */
function permissionInstructions(permissions: PermissionMode | undefined): string {
  const mode = permissions ?? 'standard';
  switch (mode) {
    case 'standard':
      // Relay itself shows an approval card for each edit or command; telling the agent to "ask" made runtimes
      // request escalation (and ask in chat) for reads the sandbox or folder trust already allowed.
      return 'Your permissions are Standard approvals. Relay asks the user for you before each edit or command, so just make the call; do not ask in chat first or request extra permissions for reading files.';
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
