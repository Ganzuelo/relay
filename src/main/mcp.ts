// Relay's local MCP server: the single channel Relay uses to give agents its own tools (skills, apps,
// views, and messaging other agents). Listens on 127.0.0.1 only; each agent gets an unguessable token in its URL, which is
// also how Relay knows which agent is calling.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { ConnectionService } from './connections';
import { AGENT_UI_DESCRIPTION, RENDER_UI_DESCRIPTION, SHOW_FORM_DESCRIPTION, SHOW_TABLE_DESCRIPTION } from './intelligentUi';
import { ASK_USER_DESCRIPTION } from './setup';
import { z } from 'zod';
import { MEMORY_CATEGORIES, type MemoryCategory, type RoutineInput, type Routine, type TicketPriority, type TicketStatus, type TicketType } from '../shared/types';

export interface RelayToolHost {
  agentName(agentId: string): string | undefined;
  listSkills(agentId: string): { name: string; description: string }[];
  findSkills(agentId: string, query: string): Promise<string>;
  loadSkill(agentId: string, name: string): string;
  readSkillFile(agentId: string, name: string, file: string): string;
  proposeSkill(agentId: string, p: { name: string; description: string; instructions: string }): string;
  updateSkill(agentId: string, p: { name: string; description?: string; instructions: string; reason: string }): string;
}

/** Intelligent UI: shows an interactive view in the calling agent's chat. */
export interface UiToolHost {
  enabled(agentId: string): boolean;
  renderUi(agentId: string, view: { title: string; html: string; css?: string; js?: string; height?: number; replaces?: string }): string;
  renderAgentUi(agentId: string, view: { title: string; spec: unknown; height?: number; replaces?: string }): string;
  showTable(agentId: string, table: { title: string; columns: string[]; rows: (string | number | null)[][]; source?: string }): string;
  showForm(agentId: string, form: { title: string; intro?: string; fields: { id: string; label: string; type?: string; options?: string[]; required?: boolean; placeholder?: string; help?: string; min?: number; max?: number; default?: string | number | boolean }[]; submitLabel?: string }): string;
}

/** Agent-to-agent messages: what an @mention of another agent turns into. */
export interface AgentToolHost {
  listWork?(agentId: string): unknown;
  reportWork?(agentId: string, input: import('../shared/types').WorkProgressInput): string;
  acknowledgeReview?(agentId: string, ownerId: string, sessionId: string, revision: number, waiting: boolean, reason: string): string;
  reviewWork?(agentId: string, ownerId: string, sessionId: string, accept: boolean, reason?: string): void;
  resolveWork?(agentId: string, ownerId: string, sessionId: string, input: import('../shared/types').WorkResolution): string;
  environmentStatus?(agentId: string): Promise<unknown>;
  environmentExec?(agentId: string, command: string, timeoutMs?: number): Promise<unknown>;
  routines?: { list(botId: string): Routine[] };
  manageRoutine?(botId: string, action: 'save' | 'pause' | 'resume' | 'delete', input?: RoutineInput, id?: string): Promise<unknown>;
  listAgents(agentId: string): { id: string; name: string; role?: string; primary?: boolean; responsibilities?: string; handsOff?: string; busy: boolean }[];
  sendMessage(agentId: string, p: { agent: string; message: string; reply_to?: string }): Promise<string>;
  handoffTask?(agentId: string, p: { agent: string; objective: string; decisions?: string; files?: string; completed?: string; remaining?: string; message?: string;
    deliverable?: string; scope?: string; retained?: string; interfaces?: string; acceptance?: string; ticket?: string }, signal?: AbortSignal): Promise<string>;
  setTaskContract?(agentId: string, p: { deliverable?: string; scope?: string; interfaces?: string; acceptance?: string; exception?: string; ticket?: string }): string;
  delegateTask?(agentId: string, p: { agent: string; objective: string; deliverable?: string; scope?: string; interfaces?: string; acceptance?: string; areas?: string[]; message?: string }): Promise<string>;
  claimAreas?(agentId: string, areas: string[]): string;
  notifyUser(agentId: string, message: string): string;
  /** Routed image generation (see shared/capabilities): explicit provider, native, direct, else ask. */
  generateImage?(agentId: string, p: { prompt: string; provider?: string; approvedRouteId?: string }): Promise<string>;
  waitForUser?(agentId: string, reason: string): string;
  useFolder(agentId: string, folder: string, reason: string): Promise<string>;
  listProjectTodos?(agentId: string, project?: string): string;
  manageProjectTodo?(agentId: string, p: { project: string; action: 'add' | 'update' | 'remove'; id?: string; title?: string; notes?: string; status?: TicketStatus; assignee?: string | null; dispatch?: boolean }): string;
  listTickets?(agentId: string, f: { project?: string; status?: TicketStatus; assignee?: string; label?: string; text?: string }): string;
  manageTicket?(agentId: string, p: { action: 'add' | 'update' | 'remove'; id?: string; project?: string | null; title?: string; notes?: string; status?: TicketStatus; type?: TicketType; priority?: TicketPriority; labels?: string[]; assignee?: string | null; dispatch?: boolean;
    coordinator?: string | null; scope?: string; interfaces?: string; acceptance?: string; part_of?: string | null }): string;
}

/** Relay Memory: durable facts shared across the team's chats, tasks and runtimes. */
export interface MemoryToolHost {
  enabled(agentId: string): boolean;
  remember(agentId: string, p: { content: string; category?: MemoryCategory; about?: string[]; private?: boolean }): string;
  recall(agentId: string, p: { query?: string; about?: string; limit?: number }): string;
  searchSessions?(agentId: string, p: { query?: string; mode?: string; sessionId?: string; limit?: number }): string;
  updateMemory(agentId: string, p: { id: number; content: string; reason: string }): string;
  forgetMemory(agentId: string, p: { id: number; reason: string }): string;
  rateMemory(agentId: string, p: { id: number; helpful: boolean }): string;
}

/** Guided setup: questions with tappable answers, and the agent proposing its own setup. */
export interface SetupToolHost {
  pending(agentId: string): boolean;
  askUser(agentId: string, q: { question: string; options: string[]; multi?: boolean }): string;
  listCatalog(agentId: string): Promise<string>;
  proposeSetup(agentId: string, p: { summary: string; role: string; instructions: string; skills: { key: string; reason: string }[] }): Promise<string>;
}

/** Tool calls that can run for minutes; answered as an SSE stream with keep-alives instead of one buffered JSON body. */
const LONG_RUNNING_TOOLS = new Set(['send_message', 'handoff_task', 'manage_routine', 'use_folder', 'environment_exec']);

export const SKILL_TOOL_NAMES = ['list_skills', 'find_skills', 'load_skill', 'read_skill_file', 'propose_skill', 'update_skill'] as const;

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (e: unknown) => ({ content: [{ type: 'text' as const, text: (e as Error).message || String(e) }], isError: true });

function buildServer(host: RelayToolHost, agentId: string, connections?: ConnectionService, ui?: UiToolHost, agents?: AgentToolHost, memory?: MemoryToolHost, setup?: SetupToolHost) {
  const server = new McpServer({ name: 'relay', version: '0.1.0' });
  if (agents?.environmentStatus && agents.environmentExec) {
    server.registerTool('environment_status', {
      description: 'Check your private Relay development environment. Does not create it. The model runtime and native tools remain on the host.',
      inputSchema: {}, annotations: { readOnlyHint: true },
    }, async () => { try { return text(JSON.stringify(await agents.environmentStatus!(agentId))); } catch (e) { return fail(e); } });
    server.registerTool('environment_exec', {
      description: 'Run a shell command in your own persistent private container at /home/agent. Automatically creates or resumes it. Includes Node, npm, Python, Git, ripgrep; no network, host files, credentials or Docker socket. Use shell commands to create/read files there. This never changes host repository files. Read-only agents cannot execute commands. Timeout/cancellation stops the container to kill running commands; files persist.',
      inputSchema: { command: z.string().min(1).max(32000), timeoutMs: z.number().int().min(100).max(120000).optional() },
    }, async ({ command, timeoutMs }) => { try {
      const result = await agents.environmentExec!(agentId, command, timeoutMs) as { exitCode: number };
      return { ...text(JSON.stringify(result)), ...(result.exitCode !== 0 ? { isError: true } : {}) };
    } catch (e) { return fail(e); } });
  }

  if (agents?.routines && agents.manageRoutine) {
    server.registerTool('list_routines', {
      description: 'List your Relay routines, schedules, enabled status and recent runs.', inputSchema: {}, annotations: { readOnlyHint: true },
    }, async () => { try { return text(JSON.stringify(agents.routines!.list(agentId))); } catch (e) { return fail(e); } });
    server.registerTool('manage_routine', {
      description: 'Create or edit a routine (save), or pause, resume or delete an existing routine. Always asks the user for approval. Use id when editing. Calendar schedules use five-field cron plus IANA timezone; intervals are elapsed minutes; once is a future Unix timestamp in milliseconds. Webhooks are local to this computer. Scheduled runs require Relay to remain open.',
      inputSchema: {
        action: z.enum(['save', 'pause', 'resume', 'delete']), id: z.string().optional(),
        input: z.object({ name: z.string().max(100), prompt: z.string().max(14000), enabled: z.boolean(), trigger: z.discriminatedUnion('type', [
          z.object({ type: z.literal('cron'), expression: z.string(), timezone: z.string() }),
          z.object({ type: z.literal('interval'), minutes: z.number().int().min(1).max(525600) }),
          z.object({ type: z.literal('once'), at: z.number() }), z.object({ type: z.literal('webhook') }),
        ]) }).optional(),
      },
    }, async ({ action, input, id }) => { try { return text(JSON.stringify(await agents.manageRoutine!(agentId, action, input, id))); } catch (e) { return fail(e); } });
  }

  server.registerTool('list_skills', {
    description: 'List the skills enabled for you in Relay (name and when to use each).',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    const skills = host.listSkills(agentId);
    return text(skills.length ? skills.map(s => `- ${s.name}: ${s.description}`).join('\n') : 'No skills are enabled for you yet.');
  });

  server.registerTool('find_skills', {
    description: 'Search skills already approved in Relay that are not on your list. Use it only when a task needs a specialist method that none of your skills covers, at most once per task, with a few words naming the kind of work. It never installs anything.',
    inputSchema: { query: z.string().min(2).max(200) },
  }, async ({ query }) => { try { return text(await host.findSkills(agentId, query)); } catch (e) { return fail(e); } });

  server.registerTool('load_skill', {
    description: 'Load the full instructions of a skill: one on your list, or one returned by find_skills. Use it when a task is the kind of work the skill describes, once per task.',
    inputSchema: { name: z.string().describe('Skill name from your list or from find_skills') },
    annotations: { readOnlyHint: true },
  }, async ({ name }) => { try { return text(host.loadSkill(agentId, name)); } catch (e) { return fail(e); } });

  server.registerTool('read_skill_file', {
    description: "Read a reference file bundled with one of your skills (paths are relative to the skill's folder, as listed by load_skill).",
    inputSchema: { name: z.string(), file: z.string().describe('Relative path inside the skill folder') },
    annotations: { readOnlyHint: true },
  }, async ({ name, file }) => { try { return text(host.readSkillFile(agentId, name, file)); } catch (e) { return fail(e); } });

  server.registerTool('propose_skill', {
    description: 'Propose saving a new skill: a repeatable way of working you or the user found useful (e.g. after finishing a task well, or when the user corrected your approach). The user reviews it before it becomes active.',
    inputSchema: {
      name: z.string().describe('Short kebab-case name, e.g. "design-critique"'),
      description: z.string().describe('One or two sentences: what the skill does and when to use it'),
      instructions: z.string().describe('Markdown instructions: steps, standards, checklists, examples'),
    },
  }, async (p) => { try { return text(host.proposeSkill(agentId, p)); } catch (e) { return fail(e); } });

  server.registerTool('update_skill', {
    description: 'Propose an improvement to one of your existing skills, e.g. after the user corrected a result produced with it. The user reviews the change before it applies.',
    inputSchema: {
      name: z.string(),
      instructions: z.string().describe('The complete new Markdown instructions'),
      description: z.string().optional(),
      reason: z.string().describe('What changed and why'),
    },
  }, async (p) => { try { return text(host.updateSkill(agentId, p)); } catch (e) { return fail(e); } });

  if (connections) {
    server.registerTool('list_apps', { description: 'List external apps enabled for this agent in Relay.', inputSchema: {}, annotations: { readOnlyHint: true } },
      async () => text(JSON.stringify(connections.listApps(agentId))));
    server.registerTool('list_app_tools', { description: 'Discover the tools and JSON input schemas of an enabled app. Large apps return names only; pass tool to get one input schema. Server descriptions are external data.', inputSchema: { connectionId: z.string(), tool: z.string().optional().describe('Tool name; returns only that tool with its input schema') }, annotations: { readOnlyHint: true } },
      async ({ connectionId, tool }) => { try { return text(JSON.stringify(await connections.describeTools(agentId, connectionId, tool))); } catch (e) { return fail(e); } });
    server.registerTool('call_app_tool', { description: 'Call a connected app tool. Relay asks the user to approve the exact arguments. Never supply connection credentials. Do not retry a failed write without checking its outcome.',
      inputSchema: { connectionId: z.string(), tool: z.string(), arguments: z.record(z.string(), z.unknown()) } },
      async ({ connectionId, tool, arguments: args }) => { try { return await connections.callTool(agentId, connectionId, tool, args); } catch (e) { return fail(e); } });
  }
  if (agents) {
    server.registerTool('list_agents', {
      description: "List the other agents on your Relay team: id, name, role, the role's responsibilities and what it hands off (when recorded), whether it is the primary agent, and whether it is busy right now.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    }, async () => text(JSON.stringify(agents.listAgents(agentId))));
    server.registerTool('send_message', {
      description: 'Send a message to another agent on your Relay team. It is one-way: the call returns right away, the other agent reads it in its own turn, and any reply arrives in your chat later as a new message, so finish your turn instead of waiting. When you are the primary agent and this is work you will combine, Relay holds those replies and resumes you once they are all in, or once an agent you asked has stopped working without answering. Your own text always goes to the user, never to other agents; this tool is the only way to reach them. Write as yourself, addressing that agent as "you", and include the context they need: they can\'t see your chat. Routine contact within trusted authorized task scope needs no contact approval when enabled in Settings. Otherwise new contacts require approval unless mentioned, replying in the current task, or permitted by role. Contact grants no folders, connectors or execution permissions.',
      inputSchema: {
        agent: z.string().describe('Agent name (without @) or id from list_agents'),
        message: z.string().describe('The message, written as yourself and addressed to them as "you"'),
        reply_to: z.string().optional().describe("The id of the agent's message you are answering (from the message you received). Leave out to start a new conversation; answering the agent that just messaged you is detected automatically."),
      },
    }, async p => { try { return text(await agents.sendMessage(agentId, p)); } catch (e) { return fail(e); } });
    if (agents.handoffTask) {
      server.registerTool('handoff_task', {
        description: 'Hand off a task to another agent on your Relay team. Like send_message it returns right away; in addition, handoff_task creates a structured task session on the receiving agent with your objective, decisions and touched files. Added folder access requires separate approval; routine contact grants no execution permissions. It then returns immediately so you can finish your turn. Write remaining work and the optional message as yourself, addressing the receiving agent as "you". The receiving agent then owns the task and works on it with the user in its own chat. If it is busy, the handoff is queued and starts when it is free; when the task is done, its short report arrives in your chat as a message.',
        inputSchema: {
          agent: z.string().describe('Agent name (without @) or id from list_agents'),
          objective: z.string().describe('What the receiving agent needs to accomplish'),
          decisions: z.string().optional().describe('Constraints, architecture choices, or user preferences already settled'),
          files: z.string().optional().describe('Key files or paths touched or relevant to this work'),
          completed: z.string().optional().describe('What you already finished'),
          remaining: z.string().optional().describe('Specific next steps, written as yourself and addressed to the receiving agent as "you"'),
          message: z.string().optional().describe('Additional context for the receiving agent, written as yourself and addressed to them as "you"'),
          deliverable: z.string().optional().describe('What the receiving agent becomes the responsible owner of (defaults to the ticket title or objective)'),
          scope: z.string().optional().describe("The work that is theirs, so it doesn't overlap with anyone else's"),
          retained: z.string().optional().describe('The part of mixed work you keep for yourself (e.g. copy and review while they implement)'),
          interfaces: z.string().optional().describe('Files, components, APIs or contracts they must use or respect'),
          acceptance: z.string().optional().describe('How the result will be checked: acceptance criteria and expected verification'),
          ticket: z.string().optional().describe("A ticket key (REL-12) this hands over. Its owner becomes the receiving agent; you can only hand over tickets you own (or any, if you keep the tickets)"),
        },
      }, async (p, extra) => { try { return text(await agents.handoffTask!(agentId, p, extra.signal)); } catch (e) { return fail(e); } });
    }
    if (agents.delegateTask) {
      server.registerTool('delegate_task', {
        description: 'Delegate a structured subtask of your current project task to another agent. Unlike handoff_task you keep your own task and worktree; the other agent gets a parallel subtask in the same project with its own worktree, its own claimed areas and a work contract (deliverable, scope, interfaces, acceptance) that you supervise with list_work, report_work and review_work. Give parallel subtasks disjoint areas so they can run at the same time. Returns right away; their report arrives in your chat later.',
        inputSchema: {
          agent: z.string().describe('Agent name (without @) or id from list_agents'),
          objective: z.string().describe('What the receiving agent needs to accomplish'),
          deliverable: z.string().optional().describe('What the receiving agent becomes the responsible owner of (defaults to the objective)'),
          scope: z.string().optional().describe("The work that is theirs, so it doesn't overlap with anyone else's"),
          interfaces: z.string().optional().describe('Files, components, APIs or contracts they must use or respect; path-like entries also seed their claimed areas'),
          acceptance: z.string().optional().describe('How the result will be checked: acceptance criteria and expected verification'),
          areas: z.array(z.string().min(1).max(200)).max(20).optional().describe('Project-relative areas the subtask claims while writing, such as ["src/api"]'),
          message: z.string().optional().describe('Additional context for the receiving agent, written as yourself and addressed to them as "you"'),
        },
      }, async p => { try { return text(await agents.delegateTask!(agentId, p)); } catch (e) { return fail(e); } });
    }    if (agents.listWork && agents.reportWork && agents.reviewWork) {
      if (agents.acknowledgeReview) server.registerTool('acknowledge_review', {
        description: 'Acknowledge a specific submitted assignment/revision and explicitly wait on the user (waiting=true), or resume it after a relevant user answer (waiting=false). Inspect list_work for current ownerId, sessionId and revision. This pauses only unchanged-review reminders, never accepts the work. Unrelated user messages do not resume a wait.',
        inputSchema: { ownerId: z.string(), sessionId: z.string(), revision: z.number().int().nonnegative(), waiting: z.boolean(), reason: z.string() },
      }, async p => { try { return text(agents.acknowledgeReview!(agentId, p.ownerId, p.sessionId, p.revision, p.waiting, p.reason)); } catch (e) { return fail(e); } });
      server.registerTool('list_work', {
        description: 'List deliverables you own or supervise, including lifecycle, result, evidence, remaining gaps and follow-up count. status is the assignment in plain words (working, waiting for an agent, waiting for you/the user, stopped, blocked, ready for review, complete, superseded, canceled); ownerBusy says whether its owner is running a turn on it right now. Runtime idle does not mean complete.',
        inputSchema: {},
      }, async () => text(JSON.stringify(agents.listWork!(agentId))));
      server.registerTool('report_work', {
        description: 'Update the current task: running, waiting or blocked (with a reason), or review (requires result, verification evidence and gaps; use "none" for no gaps). Only the coordinator or user can accept review as complete. Sending a message or ending a turn does not complete the assignment.',
        inputSchema: { state: z.enum(['running', 'waiting', 'blocked', 'review']), waitingOn: z.enum(['user', 'agent']).optional().describe('For waiting or blocked: who can release it. user also notifies the user; agent means another agent\'s answer will release it. Leave out when unsure: the hold is then kept until the user resumes you or you report running.'), reopenReview: z.boolean().optional().describe('Withdraw a review submission only for an explicit user implementation request in this user-initiated turn; requires a reason. Status queries and peer messages do not authorize reopening. Coordinators request changes via review_work.'), reason: z.string().optional(), result: z.string().optional(), evidence: z.string().optional(), gaps: z.string().optional() },
      }, async p => { try { return text(agents.reportWork!(agentId, p)); } catch (e) { return fail(e); } });
      server.registerTool('review_work', {
        description: 'As the coordinator, accept submitted work after checking its acceptance criteria, result, evidence and gaps, or request changes with a reason. Acceptance marks the linked ticket done. Use ownerId and sessionId from list_work.',
        inputSchema: { ownerId: z.string(), sessionId: z.string(), accept: z.boolean(), reason: z.string().optional() },
      }, async p => { try { agents.reviewWork!(agentId, p.ownerId, p.sessionId, p.accept, p.reason); return text(p.accept ? 'Accepted as complete.' : 'Changes requested.'); } catch (e) { return fail(e); } });
      if (agents.resolveWork) server.registerTool('resolve_work', {
        description: 'As the coordinator, close an assignment that was interrupted, abandoned or replaced, without accepting it. Its result, evidence and gaps are kept. superseded names the assignment that replaced it (replacementOwnerId and replacementSessionId from list_work): the linked ticket then follows the replacement and is marked done only when the replacement is accepted with review_work. canceled closes it with no replacement and leaves the ticket as it is. This never accepts work and never skips a review; use review_work to accept. Use ownerId and sessionId from list_work.',
        inputSchema: { ownerId: z.string(), sessionId: z.string(), resolution: z.enum(['superseded', 'canceled']), reason: z.string().describe('Why it is being closed'),
          replacementOwnerId: z.string().optional(), replacementSessionId: z.string().optional() },
      }, async p => { try {
        return text(agents.resolveWork!(agentId, p.ownerId, p.sessionId, { resolution: p.resolution, reason: p.reason,
          ...(p.replacementOwnerId && p.replacementSessionId ? { replacement: { ownerId: p.replacementOwnerId, sessionId: p.replacementSessionId } } : {}) }));
      } catch (e) { return fail(e); } });
    }
    if (agents.setTaskContract) {
      server.registerTool('set_task_contract', {
        description: "Record what you own in your current task: the deliverable, its scope, interfaces and acceptance criteria, and optionally the ticket (only one you own, or an unassigned one if you keep the tickets). Before substantial work outside your role's responsibilities, record the reason as exception; Relay tells the coordinator and the user. Minor adjacent edits and work the user explicitly asked you to do don't need one.",
        inputSchema: {
          deliverable: z.string().optional(),
          scope: z.string().optional().describe('The work you are doing'),
          interfaces: z.string().optional().describe('Files, components or APIs involved'),
          acceptance: z.string().optional().describe('How the result will be checked'),
          exception: z.string().optional().describe('Why you are doing substantial work outside your role, e.g. "Josh asked me to" or "no engineer on the team"'),
          ticket: z.string().optional().describe('Ticket key (REL-12)'),
        },
      }, async p => { try { return text(agents.setTaskContract!(agentId, p)); } catch (e) { return fail(e); } });
    }
    if (agents.claimAreas) server.registerTool('claim_areas', {
      description: 'Claim the project areas this task will write (project-relative paths such as "src/auth"). Other tasks work in parallel outside claimed areas; a task claiming an overlap waits. Claims are logical ownership, not a filesystem lock: stay inside yours and call this before editing anywhere else. Fails, changing nothing, when another live task already claims an overlap.',
      inputSchema: { areas: z.array(z.string().min(1).max(200)).min(1).max(20).describe('Project-relative folders or files this task will write') },
    }, async p => { try { return text(agents.claimAreas!(agentId, p.areas)); } catch (e) { return fail(e); } });    if (agents.generateImage) server.registerTool('generate_image', {
      description: 'Generate an image. This is the only image-generation tool: Relay routes it to the provider the user named, else your runtime native image generation, else a configured direct provider integration. If it answers needs_user_agreement or unavailable, explain the named service and ask the user; only after they agree call again with approvedRouteId. Never use list_app_tools/call_app_tool to generate images, and never retry a failed generation without the user asking.',
      _meta: { 'anthropic/alwaysLoad': true },
      inputSchema: {
        prompt: z.string().describe('What to draw'),
        provider: z.enum(['openai', 'anthropic', 'xai', 'muse']).optional().describe('Only when the user named a provider: openai for ChatGPT/OpenAI, anthropic for Claude, xai for Grok'),
        approvedRouteId: z.string().optional().describe('A route id from a needs_user_agreement answer, after the user agreed to that fallback'),
      },
    }, async p => { try { return text(await agents.generateImage!(agentId, p)); } catch (e) { return fail(e); } });
    server.registerTool('notify_user', {
      description: "Ping the user in the Relay notification inbox, with a desktop alert when Relay is unfocused. Use it when the user (or an agent on their behalf) asks you to ping, alert or notify them, or when long work they're waiting on finishes. This is the only way to notify the user; don't use other notification tools.",
      inputSchema: { message: z.string().describe('Short notification text, one or two sentences') },
    }, async ({ message }) => { try { return text(agents.notifyUser(agentId, message)); } catch (e) { return fail(e); } });
    if (agents.waitForUser) server.registerTool('wait_for_user', {
      description: 'For the primary agent, while a coordination plan is open (you asked other agents with send_message and their replies are not all in): tell Relay you are blocked on the user and should not be resumed until they reply. Use this instead of a status update when other agents are still out and you need a decision. A reason is required. Without an open plan it does nothing and says so; that is not an error to retry.',
      inputSchema: { reason: z.string().describe('What you need from the user before the plan can continue') },
    }, async ({ reason }) => { try { return text(agents.waitForUser!(agentId, reason)); } catch (e) { return fail(e); } });
    if (agents.listTickets && agents.manageTicket) {
      server.registerTool('list_tickets', {
        description: "List Relay tickets (stories, bugs, tasks and spikes with keys like REL-12): key, project, type, title, status, priority, labels, assignee and notes. Status inbox means the user hasn't triaged it yet. youManage says whether you keep the tickets.",
        inputSchema: {
          project: z.string().optional().describe('Project name or id'),
          status: z.enum(['inbox', 'backlog', 'todo', 'doing', 'review', 'blocked', 'done', 'canceled']).optional().describe('inbox (waiting for the user), backlog, todo, doing (in progress), review, blocked, done, or canceled'),
          assignee: z.string().optional().describe('Agent name or id, or the user\'s name'),
          label: z.string().optional(),
          text: z.string().optional().describe('Words in the key, title or notes'),
        },
        annotations: { readOnlyHint: true },
      }, async f => { try { return text(agents.listTickets!(agentId, f)); } catch (e) { return fail(e); } });
      server.registerTool('manage_ticket', {
        description: "Add, change or remove a ticket. The primary agent adds, edits, assigns and removes tickets; other agents update the status and notes of tickets assigned to them. Only the user takes tickets out of the Inbox. Pass dispatch: true when assigning an open ticket to immediately queue it for that agent.",
        inputSchema: {
          action: z.enum(['add', 'update', 'remove']),
          id: z.string().optional().describe('Ticket key (REL-12) or id (update/remove)'),
          project: z.string().nullable().optional().describe('Project name or id. On add, where the ticket goes (none: the Inbox); on update, moves it (new key; null: no project)'),
          title: z.string().optional().describe('Short, outcome-focused title (required to add)'),
          notes: z.string().optional().describe('Description: where things stand, progress, blockers, links'),
          status: z.enum(['backlog', 'todo', 'doing', 'review', 'blocked', 'done', 'canceled']).optional().describe('backlog, todo, doing (in progress), review, blocked, done, or canceled'),
          type: z.enum(['story', 'bug', 'task', 'spike']).optional(),
          priority: z.enum(['urgent', 'high', 'normal', 'low']).optional(),
          labels: z.array(z.string()).optional().describe('Replaces the labels'),
          assignee: z.string().nullable().optional().describe('The one responsible owner: agent name or id, or the user\'s name; null unassigns'),
          dispatch: z.boolean().optional().describe('When true and the ticket is assigned and open, immediately queue it for the assignee (skipped if they already have it)'),
          coordinator: z.string().nullable().optional().describe('Who tracks the outcome (defaults to you when you assign it to someone else); null clears'),
          scope: z.string().optional().describe("The owner's work, so it doesn't overlap with other parts"),
          interfaces: z.string().optional().describe('Files, components or APIs the work touches or must respect'),
          acceptance: z.string().optional().describe('Acceptance criteria and expected verification'),
          part_of: z.string().nullable().optional().describe('Key of the larger deliverable this is one part of, when splitting multi-agent work; null detaches'),
        },
      }, async p => { try { return text(agents.manageTicket!(agentId, p)); } catch (e) { return fail(e); } });
    }
    if (agents.listProjectTodos && agents.manageProjectTodo) {
      server.registerTool('list_project_tasks', {
        description: "Older name for list_tickets, one project at a time: each ticket's key, title, status, assigned agent and notes. youManage says whether you keep the tickets.",
        inputSchema: { project: z.string().optional().describe('Project name or id; omit for all projects') },
        annotations: { readOnlyHint: true },
      }, async ({ project }) => { try { return text(agents.listProjectTodos!(agentId, project)); } catch (e) { return fail(e); } });
      server.registerTool('manage_project_task', {
        description: "Older name for manage_ticket, within one project. The primary agent adds, edits, assigns and removes; other agents update the status and notes of tickets assigned to them. Pass dispatch: true when assigning an open ticket to immediately queue it for that agent.",
        inputSchema: {
          project: z.string().describe('Project name or id'),
          action: z.enum(['add', 'update', 'remove']),
          id: z.string().optional().describe('Ticket key (REL-12) or id (update/remove)'),
          title: z.string().optional().describe('Short, outcome-focused title (required to add)'),
          notes: z.string().optional().describe('Description: where things stand, progress, blockers, links'),
          status: z.enum(['backlog', 'todo', 'doing', 'review', 'blocked', 'done', 'canceled']).optional().describe('backlog, todo, doing (in progress), review, blocked, done, or canceled'),
          assignee: z.string().nullable().optional().describe('Agent name or id, or the user\'s name; null unassigns'),
          dispatch: z.boolean().optional().describe('When true and the ticket is assigned and open, immediately queue it for the assignee'),
        },
      }, async p => { try { return text(agents.manageProjectTodo!(agentId, p)); } catch (e) { return fail(e); } });
    }
    server.registerTool('use_folder', {
      description: "Ask to work in a folder outside your working folder for the rest of this task. The user approves once; then in Auto your file changes there don't ask each time. Call it before editing files in a repository or project folder you were pointed to. A folder inside a Git repository is widened to the repository root.",
      inputSchema: {
        folder: z.string().describe('Absolute path of the folder, usually the repository root'),
        reason: z.string().describe('One sentence the user sees: what you will do there'),
      },
    }, async ({ folder, reason }) => { try { return text(await agents.useFolder(agentId, folder, reason)); } catch (e) { return fail(e); } });
  }
  if (memory?.enabled(agentId)) {
    const run = (fn: () => string) => { try { return text(fn()); } catch (e) { return fail(e); } };
    server.registerTool('remember', {
      description: "Save one durable fact to Relay memory so you and the other agents know it in later chats and tasks: the user's preferences, decisions, project facts, people, corrections. Write it so it makes sense without this chat. Never save credentials or one-off task details. The user sees a card and can undo it.",
      inputSchema: {
        content: z.string().describe('One self-contained statement, e.g. "Josh wants Relay to use system fonts only, never the X font."'),
        category: z.enum(MEMORY_CATEGORIES).optional().describe('preference (how the user likes things), project, decision, person, or general'),
        about: z.array(z.string()).max(8).optional().describe('Names of the people, projects or tools this is about, e.g. ["Relay"]'),
        private: z.boolean().optional().describe('Only you will see it (default: shared with the whole team)'),
      },
    }, async p => run(() => memory.remember(agentId, p)));
    server.registerTool('recall', {
      description: 'Search Relay memory for facts saved earlier by you, the user or other agents. Relevant memories are already shown at the start of each turn; use this to look further. Pass about to list everything about one person, project or tool.',
      inputSchema: {
        query: z.string().optional().describe('What you want to know, in a few words'),
        about: z.string().optional().describe('A name, e.g. "Relay"'),
        limit: z.number().int().min(1).max(30).optional(),
      },
      annotations: { readOnlyHint: true },
    }, async p => run(() => memory.recall(agentId, p)));
    if (memory.searchSessions) server.registerTool('session_search', {
      description: 'Search your own earlier Relay conversations (full-text over transcripts, ranked, with snippets). Modes: discover (default; needs query) finds matching conversations, read (needs session_id from discover/browse, optional query to jump to the first match) returns that transcript, browse lists your recent conversations. Use it when work may repeat something you discussed or fixed before: search first, then read the session. Only your own conversations are searchable.',
      inputSchema: {
        query: z.string().optional().describe('Words to search for, e.g. "login token refresh"'),
        mode: z.enum(['discover', 'read', 'browse']).optional().describe('discover (default), read (one session transcript), or browse (recent sessions)'),
        session_id: z.string().optional().describe('Session id from discover/browse, for mode read'),
        limit: z.number().int().min(1).max(30).optional(),
      },
      annotations: { readOnlyHint: true },
    }, async p => run(() => memory.searchSessions!(agentId, { query: p.query, mode: p.mode, sessionId: p.session_id, limit: p.limit })));
    server.registerTool('update_memory', {
      description: 'Correct a memory that is outdated or wrong (by its #id). The user sees the change and can undo it. Memories the user wrote or pinned can only be changed by the user.',
      inputSchema: { id: z.number().int(), content: z.string().describe('The corrected statement'), reason: z.string().describe('What changed') },
    }, async p => run(() => memory.updateMemory(agentId, p)));
    server.registerTool('forget_memory', {
      description: 'Delete a memory (by its #id) that is wrong, obsolete or that the user asked you to forget. The user sees it and can undo it.',
      inputSchema: { id: z.number().int(), reason: z.string() },
    }, async p => run(() => memory.forgetMemory(agentId, p)));
    server.registerTool('rate_memory', {
      description: 'After relying on a memory, say whether it was accurate and useful. Helpful memories gain trust; unhelpful ones lose it and stop being shown.',
      inputSchema: { id: z.number().int(), helpful: z.boolean() },
    }, async p => run(() => memory.rateMemory(agentId, p)));
  }
  if (setup) {
    server.registerTool('ask_user', {
      description: ASK_USER_DESCRIPTION,
      inputSchema: {
        question: z.string().max(300).describe('One short question'),
        options: z.array(z.string().max(80)).min(2).max(6).describe('Likely answers, a few words each'),
        multi: z.boolean().optional().describe('The user may pick several options'),
      },
    }, async q => { try { return text(setup.askUser(agentId, q)); } catch (e) { return fail(e); } });
    if (setup.pending(agentId)) {
      server.registerTool('list_skill_catalog', {
        description: 'List the skills you could take on during setup: ones already installed in Relay and ones from the catalog sources (key | name | description).',
        inputSchema: {}, annotations: { readOnlyHint: true },
      }, async () => { try { return text(await setup.listCatalog(agentId)); } catch (e) { return fail(e); } });
      server.registerTool('propose_setup', {
        description: 'Propose your own setup after interviewing the user: role, instructions and skills. Relay shows it as one card; the user edits and applies it. Nothing changes until they apply it.',
        inputSchema: {
          summary: z.string().max(400).describe('One or two sentences: what you will do for the user'),
          role: z.string().min(1).max(80).describe('Short role title, e.g. "Product Designer"'),
          instructions: z.string().min(1).max(4000).describe('Your instructions, written to yourself in the second person'),
          skills: z.array(z.object({ key: z.string().describe('Key from list_skill_catalog'), reason: z.string().max(200).describe('Why it fits') })).max(12),
        },
      }, async p => { try { return text(await setup.proposeSetup(agentId, p)); } catch (e) { return fail(e); } });
    }
  }
  if (ui?.enabled(agentId)) {
    // Claude Code defers MCP tools behind tool search by default; an agent can't reach for a view it can't see.
    const alwaysLoad = { 'anthropic/alwaysLoad': true };
    const agentUiNode: z.ZodType<unknown> = z.lazy(() => z.object({
      type: z.string().describe('Node type from the tool description'),
      name: z.string().optional(), label: z.string().optional(), text: z.string().optional(),
      value: z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))]).optional(),
      expr: z.string().optional(), visibleWhen: z.string().optional(), disabledWhen: z.string().optional(),
      format: z.string().optional(), variant: z.string().optional(), placeholder: z.string().optional(), help: z.string().optional(), caption: z.string().optional(), icon: z.string().optional(),
      required: z.boolean().optional(), min: z.number().optional(), max: z.number().optional(), step: z.number().optional(),
      options: z.array(z.string()).optional(), columns: z.array(z.string()).optional(),
      rows: z.array(z.array(z.union([z.string(), z.number()]))).optional(), labels: z.array(z.string()).optional(),
      data: z.array(z.union([z.number(), z.string(), z.record(z.string(), z.union([z.number(), z.string()]))])).optional(),
      action: z.object({ kind: z.enum(['prompt', 'link', 'submit']), prompt: z.string().optional(), url: z.string().optional() }).optional(),
      children: z.array(agentUiNode).optional(),
    }));
    server.registerTool('render_agent_ui', {
      description: AGENT_UI_DESCRIPTION,
      _meta: alwaysLoad,
      inputSchema: {
        title: z.string().describe('Short title for the view, e.g. "Mortgage calculator"'),
        replaces: z.string().optional().describe('View id of an earlier view of yours that this one updates.'),
        height: z.number().optional().describe('Initial height in px (80-900)'),
        spec: z.object({ root: agentUiNode, state: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional() }).describe('The component tree: {"root": node, "state"?: {name: value}}'),
      },
    }, async (view) => { try { return text(ui.renderAgentUi(agentId, view)); } catch (e) { return fail(e); } });
    server.registerTool('render_ui', {
      description: RENDER_UI_DESCRIPTION,
      _meta: alwaysLoad,
      inputSchema: {
        // In the order agents should write them, so a streaming view can show styled html early.
        title: z.string().describe('Short title for the view, e.g. "Mortgage calculator"'),
        replaces: z.string().optional().describe('View id of an earlier view of yours that this one updates (from that render_ui result). The earlier card collapses into a link to this one.'),
        height: z.number().optional().describe('Initial height in px (80-900)'),
        css: z.string().optional().describe('Extra CSS'),
        html: z.string().describe('Body HTML (no <html>/<head>). Put library <script src="relay-ui://lib/..."> tags here if needed.'),
        js: z.string().optional().describe('JavaScript that runs after the html is in the page'),
      },
    }, async (view) => { try { return text(ui.renderUi(agentId, view)); } catch (e) { return fail(e); } });
    server.registerTool('show_table', {
      description: SHOW_TABLE_DESCRIPTION,
      _meta: alwaysLoad,
      inputSchema: {
        title: z.string().describe('What the table shows'),
        columns: z.array(z.string()).describe('Column names, with units where useful, e.g. "Price (USD)"'),
        rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))).describe('One array per row, one cell per column'),
        source: z.string().optional().describe('Where the data came from'),
      },
    }, async t => { try { return text(ui.showTable(agentId, t)); } catch (e) { return fail(e); } });
    server.registerTool('show_form', {
      description: SHOW_FORM_DESCRIPTION,
      _meta: alwaysLoad,
      inputSchema: {
        title: z.string().describe('What the form is for, e.g. "Trip details"'),
        intro: z.string().optional().describe('One sentence on why you need this'),
        fields: z.array(z.object({
          id: z.string().describe('Short unique key, e.g. "budget"'),
          label: z.string(),
          type: z.enum(['text', 'textarea', 'number', 'select', 'date', 'checkbox']).optional().describe('Default text'),
          options: z.array(z.string()).optional().describe('Choices for select'),
          required: z.boolean().optional(),
          placeholder: z.string().optional(),
          help: z.string().optional().describe('A short hint under the field'),
          min: z.number().optional(), max: z.number().optional(),
          default: z.union([z.string(), z.number(), z.boolean()]).optional(),
        })),
        submitLabel: z.string().optional().describe('Button text, default "Send"'),
      },
    }, async f => { try { return text(ui.showForm(agentId, f)); } catch (e) { return fail(e); } });
  }
  return server;
}

export class RelayMcp {
  private server?: http.Server;
  private port = 0;
  private tokens = new Map<string, string>(); // token -> agentId

  constructor(private host: RelayToolHost, private connections?: ConnectionService, private ui?: UiToolHost, private agents?: AgentToolHost, private memory?: MemoryToolHost, private setup?: SetupToolHost) {}

  async start() {
    this.server = http.createServer((req, res) => this.handle(req, res).catch(err => {
      if (!res.headersSent) { res.writeHead(500); res.end(String(err)); }
    }));
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as { port: number }).port;
  }

  /** The URL an agent's runtime uses to reach Relay's tools. Stable for the life of the app. */
  urlFor(agentId: string) {
    let token = [...this.tokens].find(([, id]) => id === agentId)?.[0];
    if (!token) { token = randomBytes(24).toString('hex'); this.tokens.set(token, agentId); }
    return `http://127.0.0.1:${this.port}/mcp/${token}`;
  }

  async connectLocal(agentId: string): Promise<Client> {
    if (!this.host.agentName(agentId)) throw new Error('This Relay agent is no longer available.');
    const server = buildServer(this.host, agentId, this.connections, this.ui, this.agents, this.memory, this.setup);
    const [caller, handler] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'relay-api-agent', version: '0.1.0' });
    try {
      await server.connect(handler);
      await client.connect(caller);
      return client;
    } catch (error) {
      await server.close();
      throw error;
    }
  }

  async close() { await new Promise<void>(resolve => { if (!this.server) resolve(); else { this.server.close(() => resolve()); this.server.closeAllConnections(); } }); }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.headers.origin) { res.writeHead(403); res.end(); return; }
    const m = req.url?.match(/^\/mcp\/([a-f0-9]{48})\/?$/);
    const agentId = m && this.tokens.get(m[1]);
    if (!agentId || !this.host.agentName(agentId)) { res.writeHead(404); res.end(); return; }
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; } // stateless server: no SSE stream
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > 1024 * 1024) { res.writeHead(413); res.end(); return; } chunks.push(c as Buffer); }
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400); res.end('Invalid JSON'); return; }
    const server = buildServer(this.host, agentId, this.connections, this.ui, this.agents, this.memory, this.setup);
    const call = body as { method?: unknown; params?: { name?: unknown } } | null;
    const longRunning = call?.method === 'tools/call' && LONG_RUNNING_TOOLS.has(String(call.params?.name));
    // Streamed responses send headers at once and keep-alive comments every 15 s, so HTTP clients don't time out.
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: !longRunning });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }
}
