import type { Bot, Message, ProviderConfig, ProviderKind, ProviderTestResult } from '../../shared/types';

/** Normalized events an adapter emits while a run is in progress. */
export type RunEvent =
  | { type: 'text-delta'; text: string }
  /** Ends the current assistant message so the next text starts a new bubble. */
  | { type: 'text-break' }
  | { type: 'tool'; id: string; name: string; detail: string; status: 'running' | 'done' | 'error'; output?: string }
  | { type: 'session'; ref: string; binding?: import('../../shared/types').TaskSession['runtimeBinding'] }
  | { type: 'context'; compacted?: boolean; inputTokens?: number; contextWindow?: number }
  | { type: 'notice'; text: string }
  /** A native runtime image generation item (e.g. Codex `imageGeneration`), for Relay's image cards. */
  | { type: 'image'; id: string; service: string; chatModel?: string; image: import('../../shared/image').ObservedImage }
  /** A render_ui call as written so far (runtimes that stream tool input). `id` is the tool call id. */
  | { type: 'ui-draft'; id: string; draft: import('../intelligentUi').UiDraft };

/** `folder`: the action is outside the agent's writable folders; the user may allow that folder for the rest of the task. */
export interface ApprovalRequest { title: string; detail: string; folder?: string }

export interface RunContext {
  bot: Bot;
  /** Prior user/assistant messages, oldest first, excluding the new prompt. */
  history: Message[];
  prompt: string;
  attachments?: import('../../shared/types').Attachment[];
  /** Bounded checkpoint and excerpts for a missing or unavailable vendor session. */
  recoveryContext?: string;
  /** Captured at dispatch. A runtime must never substitute a different account. */
  registrationId?: string;
  runtimeBinding?: import('../../shared/types').TaskSession['runtimeBinding'];
  signal: AbortSignal;
  emit(event: RunEvent): void;
  /** Resolves true when the user approves. Rejects if the run is aborted. */
  requestApproval(request: ApprovalRequest): Promise<boolean>;
  /** Folders Auto mode may change without asking: the working folder plus any the user allowed for this task. Read live; it can grow mid-run. */
  writableFolders?(): string[];
  /** Live application-owned project consent; directory trust never authorizes shell execution. */
  projectReadAllowed?(target: string): boolean;
  /** The active task's project policy for editing AGENTS.md/CLAUDE.md ('allow' | 'ask' | 'never'), or undefined when the target is not governed. */
  instructionEditPolicy?(target: string): import('../../shared/types').InstructionFilePolicy | undefined;
  provider?: ProviderConfig;
  apiKey?: string;
  /** Relay's own tools (skills, later handoffs), for runtimes that can connect to an MCP server. */
  relay?: { mcpUrl: string; instructions: string };
  /** In-process access to this agent's Relay tools for direct API turns. */
  apiRelay?: { instructions: string; connect(): Promise<import('@modelcontextprotocol/sdk/client/index.js').Client> };
  /** A one-off call (e.g. skill selection): don't create or resume a vendor session. */
  ephemeral?: boolean;
}

/**
 * Relay tools a runtime may call without its own prompt. Relay enforces each tool's rules and asks for approval
 * itself where one is needed. On Claude Code a name missing here prompts the user on every call in Standard and is
 * refused in Read only, so the two lists below must cover every tool mcp.ts registers (`npm run test:harness`).
 */
export const RELAY_TOOLS = ['environment_status', 'environment_exec', 'list_skills', 'find_skills', 'load_skill', 'read_skill_file', 'propose_skill', 'update_skill', 'list_apps', 'list_app_tools', 'call_app_tool', 'generate_image', 'render_ui', 'render_agent_ui', 'show_table', 'show_form', 'list_agents', 'send_message', 'handoff_task', 'delegate_task', 'notify_user', 'wait_for_user', 'use_folder', 'list_project_tasks', 'manage_project_task', 'list_tickets', 'manage_ticket', 'list_work', 'report_work', 'acknowledge_review', 'list_routines', 'manage_routine', 'remember', 'recall', 'session_search', 'update_memory', 'forget_memory', 'rate_memory'];
/**
 * Relay tools that keep the runtime's own prompt on purpose: accepting or closing someone's work, and changing what a
 * task is allowed to deliver or touch (docs/project-folder-trust.md). Codex accepts every Relay tool call without a prompt of its own (codex.ts, mcpElicitationResult), so there Relay's
 * own checks are the only gate.
 */
export const RELAY_TOOLS_ASK = ['review_work', 'resolve_work', 'set_task_contract', 'claim_areas'];

export const withRelayInstructions = (base: string | undefined, ctx: RunContext) =>
  [base, ctx.relay?.instructions ?? ctx.apiRelay?.instructions].filter(Boolean).join('\n\n') || undefined;

export interface Adapter {
  /** The adapter can execute Relay function calls during a stateless API turn. */
  relayToolLoop?: boolean;
  /** Capabilities this runtime actually declares (evidence-based; see shared/capabilities). */
  capabilities?: import('../../shared/capabilities').CapabilityRoute[];
  run(ctx: RunContext): Promise<void>;
  /** Reads the runtime catalog without creating a conversation or running a turn. */
  listModels?(): Promise<import('../../shared/types').RuntimeModel[]>;
}

export interface ProviderAdapter extends Adapter {
  test(config: ProviderConfig, apiKey: string | undefined): Promise<ProviderTestResult>;
}

export type ProviderAdapters = Record<ProviderKind, ProviderAdapter>;
