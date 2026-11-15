// Types shared by the main process (coordinator, adapters, store) and the renderer.
import type {
  SandboxActionId, SandboxChecklist, SandboxCommandPreview, SandboxEngine, SandboxInstallEvent, SandboxInstallOptions, SandboxInstallStart,
  SandboxPreferences, SandboxResumeResult, SandboxSetupSaved, SandboxStartVmResult, SandboxTestResult, SandboxSetupProgress,
} from './sandbox';

export const AVATAR_SHAPES = ['circle', 'square', 'triangle', 'rectangle', 'diamond', 'heart', 'cloud'] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];
export const DEFAULT_AVATAR_SHAPE: AvatarShape = 'circle';
/** Shapes from earlier sets, mapped to the closest current shape (saved agents migrate on load). */
export const LEGACY_AVATAR_SHAPES: Record<string, AvatarShape> = {
  oval: 'circle', blob: 'circle', clover: 'cloud', flower: 'cloud', teardrop: 'triangle',
  tablet: 'rectangle', wedge: 'triangle', house: 'triangle', sparkle: 'diamond', star: 'diamond', hex: 'square',
};

export const AVATAR_EYES = ['beads', 'wide', 'sleepy', 'googly'] as const;
export type AvatarEyes = (typeof AVATAR_EYES)[number];
export const AVATAR_GLASSES = ['none', 'round', 'square'] as const;
export type AvatarGlasses = (typeof AVATAR_GLASSES)[number];
export const AVATAR_PROPS = ['none', 'beanie', 'tophat', 'cap', 'crown', 'sprout', 'headphones', 'antenna'] as const;
export type AvatarProp = (typeof AVATAR_PROPS)[number];
/** Personality presets: each sets how the character moves, blinks, watches the user and reacts. */
export const AVATAR_TEMPERAMENTS = ['curious', 'steady', 'shy', 'calm', 'upbeat', 'dramatic'] as const;
export type AvatarTemperament = (typeof AVATAR_TEMPERAMENTS)[number];

export const AVATAR_COLORS = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'violet', 'magenta', 'gray'] as const;
export type AvatarColor = (typeof AVATAR_COLORS)[number];

/** A custom avatar color as `#rrggbb`. */
export type HexColor = `#${string}`;
/** An agent's character. Fields after `color` are optional so avatars saved before they existed keep loading. */
export interface AvatarSpec {
  shape: AvatarShape; color: AvatarColor | HexColor;
  eyes?: AvatarEyes; glasses?: AvatarGlasses; prop?: AvatarProp; temperament?: AvatarTemperament;
  /** The prop's accent color; unset picks one that suits the character's color. */
  propColor?: AvatarColor | HexColor;
}

/** Throws unless every field of an avatar is one Relay knows (colors end up in CSS and the renderer). */
export function assertAvatar(a: AvatarSpec) {
  const has = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
  if (!has(AVATAR_COLORS, a.color) && !isHexColor(a.color)) throw new Error('Invalid avatar color');
  if (!has(AVATAR_SHAPES, a.shape)) throw new Error('Invalid avatar shape');
  if (a.eyes !== undefined && !has(AVATAR_EYES, a.eyes)) throw new Error('Invalid avatar eyes');
  if (a.glasses !== undefined && !has(AVATAR_GLASSES, a.glasses)) throw new Error('Invalid avatar glasses');
  if (a.prop !== undefined && !has(AVATAR_PROPS, a.prop)) throw new Error('Invalid avatar prop');
  if (a.propColor !== undefined && !has(AVATAR_COLORS, a.propColor) && !isHexColor(a.propColor)) throw new Error('Invalid avatar prop color');
  if (a.temperament !== undefined && !has(AVATAR_TEMPERAMENTS, a.temperament)) throw new Error('Invalid avatar personality');
}

export const isHexColor = (c: string): c is HexColor => /^#[0-9a-f]{6}$/i.test(c);

/** Accepts `#rgb`, `rgb`, `#rrggbb` or `rrggbb`; returns lowercase `#rrggbb` or null. */
export function normalizeHex(input: string): HexColor | null {
  let s = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map(ch => ch + ch).join('');
  return /^[0-9a-f]{6}$/i.test(s) ? (`#${s.toLowerCase()}` as HexColor) : null;
}

/** Agent runtimes own their loop and tools; API providers only supply inference. */
export type RuntimeKind = 'codex' | 'claude-code' | 'anthropic' | 'openai' | 'xai' | 'muse';
export type ProviderKind = 'anthropic' | 'openai' | 'xai' | 'muse';

export const RUNTIME_INFO: Record<RuntimeKind, { title: string; kind: 'agent' | 'api'; description: string; comingSoon?: boolean }> = {
  'codex': { title: 'Codex', kind: 'agent', description: 'Isolated local Codex agent using your Relay ChatGPT connection.' },
  'claude-code': { title: 'Claude Code', kind: 'agent', description: 'Local Claude Code agent via the Agent SDK. Uses your Claude sign-in.' },
  'anthropic': { title: 'Claude', kind: 'api', description: 'Chat with Claude using your Claude account or an API key.' },
  'openai': { title: 'OpenAI', kind: 'api', description: 'Chat with OpenAI models using your ChatGPT account or an API key.' },
  'xai': { title: 'Grok (xAI)', kind: 'api', description: 'xAI API at api.x.ai with an API key.', comingSoon: true },
  'muse': { title: 'Muse', kind: 'api', description: 'Muse provider. Configure its base URL and protocol.', comingSoon: true },
};

export type BotStatus = 'idle' | 'working' | 'waiting' | 'error';

// ---- Skills (Agent Skills format: a folder with SKILL.md). Stored only in Relay's app directory. ----

export const MAX_AGENT_SKILLS = 12;

export type SkillOrigin = 'catalog' | 'git' | 'folder' | 'import' | 'agent';

export interface SkillInfo {
  /** Folder name in Relay's skill library; unique. */
  id: string;
  name: string;
  description: string;
  origin: SkillOrigin;
  source?: { label: string; repo?: string; path?: string; commit?: string };
  /** For agent-authored skills: the agent's name and id. Private to that agent until shared. */
  author?: string;
  ownerAgentId?: string;
  /** Drafts are agent-authored skills (or edits) waiting for the user's approval. */
  status: 'active' | 'draft';
  /** A draft that proposes changes to this existing skill. */
  updatesSkillId?: string;
  license?: string;
  hasScripts: boolean;
  installedAt: number;
  version: number;
}

export interface SkillSource {
  id: string;
  label: string;
  /** GitHub `owner/repo` or a full Git URL. */
  repo: string;
  /** Folder inside the repo that contains one folder per skill. */
  path: string;
  trusted: boolean;
  builtIn: boolean;
  syncedAt?: number;
  commit?: string;
  error?: string;
}

export interface CatalogEntry {
  /** `${sourceId}/${skillFolder}`; the folder is `category/skill` when the source groups skills into categories. */
  key: string;
  sourceId: string;
  sourceLabel: string;
  name: string;
  description: string;
  trusted: boolean;
  license?: string;
  /** The category folder the skill sits in, for sources laid out as skills/<category>/<skill>. */
  category?: string;
  /** Library id when already installed. */
  installedId?: string;
}

export interface SkillSuggestion {
  /** Catalog key, library id, or `create:<name>` for a skill the agent thinks it should write. */
  key: string;
  kind: 'install' | 'enable' | 'create';
  name: string;
  description: string;
  reason: string;
}

export interface SkillScoutStatus { state: 'running' | 'done' | 'error'; at: number; detail?: string }

export interface SkillDetail { info: SkillInfo; content: string; files: string[]; dir: string }
/** A catalog skill read straight from its source checkout, before it is installed. */
export interface CatalogSkillDetail { entry: CatalogEntry; content: string; files: string[] }

export const PERMISSION_MODES = ['standard', 'auto', 'read-only'] as const;
export type PermissionMode = typeof PERMISSION_MODES[number];
/** Picker options for agent and role permissions (Details panel, role editor). */
export const PERMISSION_OPTIONS: { value: PermissionMode; label: string; hint: string }[] = [
  { value: 'standard', label: 'Standard approvals', hint: 'Asks before commands and edits' },
  { value: 'auto', label: 'Auto', hint: 'Asks only before risky actions' },
  { value: 'read-only', label: 'Read only', hint: 'Never changes anything' },
];
export interface RoleTemplate {
  id: string;
  title: string;
  instructions: string;
  defaultSkills: string[];
  preferredRuntime?: RuntimeKind;
  preferredModel?: string;
  permissions: PermissionMode;
  handoffTargets: string[];
  /** What this role owns and delivers. Guidance for routing work, never a tool restriction. Absent on older roles. */
  responsibilities?: string;
  /** Work this role leaves to others or hands off (e.g. "production code goes to engineering"). Absent on older roles. */
  handsOff?: string;
  builtIn?: boolean;
  adHoc?: boolean;
}
export type RoleInput = Omit<RoleTemplate, 'id' | 'builtIn' | 'adHoc'>;

/**
 * Who is responsible for one deliverable and what "done" means (docs/ownership.md). One owner per deliverable; a
 * coordinator tracks the outcome when the work was delegated. Lives on the owner's task session; a linked ticket's
 * assignee is the same owner.
 */
export interface WorkContract {
  /** Execution and review history for this deliverable, independent of the agent's runtime status. */
  progress?: WorkProgress;
  deliverable: string;
  /** The agent responsible for the deliverable (the session's agent). */
  ownerId: string;
  /** The agent (or 'user') tracking the outcome. */
  coordinatorId?: string;
  /** The work this owner is doing. */
  scope: string;
  /** What the delegating agent kept for itself, when it split mixed work. */
  retained?: string;
  /** Files, components, APIs or other interfaces the work touches or must respect. */
  interfaces?: string;
  acceptance?: string;
  ticketId?: string;
  /** Why the owner is doing substantial work outside its role's responsibilities (user override, no fitting agent…). */
  exception?: string;
  /** The task session it was handed over from. */
  fromSessionId?: string;
  updatedAt: number;
}
export type WorkContractInput = Partial<Pick<WorkContract, 'deliverable' | 'scope' | 'retained' | 'interfaces' | 'acceptance' | 'exception'>>;

/** 'superseded' and 'canceled' close an assignment without acceptance: its evidence stays, and it never counts as done. */
export type WorkState = 'queued' | 'running' | 'waiting' | 'blocked' | 'error' | 'idle-unfinished' | 'review' | 'complete' | 'superseded' | 'canceled';
/** What a waiting, blocked or unfinished assignment is held on. Set by Relay at the transition, never read from message text. */
export type WorkDetail = 'approval' | 'user' | 'agent' | 'stopped' | 'declined' | 'revoked' | 'changes-requested' | 'interrupted';
/** Another assignment, by its owner and task session. */
export interface WorkRef { ownerId: string; sessionId: string; assignmentId: string }
/** Closing an interrupted or replaced assignment without accepting it. */
export interface WorkResolution { resolution: 'superseded' | 'canceled'; reason: string; replacement?: { ownerId: string; sessionId: string } }
export type WorkTransitionCause = 'approval-wait' | 'approval-resume' | 'explicit-report' | 'lifecycle' | 'review-decision';
/** Persisted diagnostic event; automatic lifecycle transitions are presentation state, not conversation. */
export interface WorkLifecycle {
  assignmentId: string;
  ownerId: string;
  ownerSessionId: string;
  targetSessionId: string;
  revision: number;
  state: WorkState;
  cause: WorkTransitionCause;
}
export interface WorkProgress {
  reviewWait?: { revision: number; reason: string; supervisorSessionId: string };
  cause?: WorkTransitionCause;
  detail?: WorkDetail;
  /** How a superseded or canceled assignment was closed. Result, evidence and gaps are kept as they were. */
  closure?: { by: string; at: number; reason: string; replacement?: WorkRef };
  /** Assignments this one replaced. Accepting this one is what closes their ticket. */
  supersedes?: WorkRef[];
  id: string;
  state: WorkState;
  revision: number;
  reason?: string;
  result?: string;
  evidence?: string;
  gaps?: string;
  supervisorSessionId?: string;
  followups: number;
  nextCheckAt: number;
  escalated?: boolean;
  updatedAt: number;
}
export interface WorkProgressInput {
  /** Explicit implementation request in a user-initiated turn; never inferred from message wording. */
  reopenReview?: boolean;
  state: 'running' | 'waiting' | 'blocked' | 'review';
  /** For waiting or blocked: who can release it. Without it, the hold is kept until the user or the owner releases it. */
  waitingOn?: 'user' | 'agent';
  reason?: string;
  result?: string;
  evidence?: string;
  gaps?: string;
}

export interface RoleSkillChoice {
  key: string;
  name: string;
  description: string;
  reason: string;
}
/** Role name and skill scope proposed while creating an agent. */
export interface RoleDecision {
  title: string;
  instructions: string;
  permissions: PermissionMode;
  /** Set when an existing role already fits and should be reused. */
  matchedRoleId?: string;
  /** 'model' when a connected runtime named it; 'library' when existing roles and skills were enough. */
  source: 'model' | 'library';
  skills: RoleSkillChoice[];
}
export interface RoleDecisionRequest {
  description: string;
  roles: Pick<RoleTemplate, 'id' | 'title' | 'instructions' | 'permissions' | 'defaultSkills'>[];
  skills: { key: string; name: string; description: string }[];
}

export interface TaskCheckpoint {
  objective: string;
  decisions: string;
  files: string;
  completed: string;
  remaining: string;
}
export interface TaskSession {
  id: string;
  title: string;
  createdAt: number;
  parentId?: string;
  sessionRef?: string;
  /** Old shared Codex thread retained for reference; never resumed by the isolated runtime. */
  legacySessionRef?: string;
  runtimeBinding?: { version: 1; registrationId: string; namespace: string };
  /** Configuration fingerprint. A permission-only difference keeps this thread; other differences start a continuation. */
  configuration: string;
  checkpoint: TaskCheckpoint;
  /** Bounded excerpts, explicitly not a generated summary. */
  carryover: string;
  compactedAt?: number;
  inputTokens?: number;
  contextWindow?: number;
  historyLimited?: boolean;
  /** Project and execution folder belong to the task, not the agent's defaults. */
  projectId?: string;
  /** A trusted local project the user chose for this task. Its folder trust applies only while that trust stays valid. */
  trustedProjectId?: string;
  /** 'worktree': the task works in its own Git worktree of the trusted project (created on its first run) instead of the shared checkout. Absent means the shared checkout, unless the project isolates coding tasks. */
  workspaceMode?: 'worktree';
  /** Project-relative areas this task claims while writing (logical ownership). Absent: the whole project. */
  claims?: string[];
  workspace?: ProjectWorkspace;
  /** Folders outside the working folder that the user let the agent change for this task (Auto doesn't ask there). */
  folders?: string[];
  /** The agent that handed over this task and is owed a report, with its "Checking with…" card. Cleared once the report is sent. */
  requestedBy?: AgentRef & { exchangeId?: string; handoff?: boolean };
  /** Ownership of the deliverable this task works on. Carried into continuations. */
  contract?: WorkContract;
  /**
   * Open combine-plan for the primary agent. Replies stay here until every recipient has answered
   * or the hold expires, then Relay resumes this task. A user message consumes it.
   */
  plan?: CoordinationPlan;
}
/** Replies the primary is combining. Process authority is separate and is not stored here. */
export interface CoordinationPlan {
  id: string;
  /** What the combined answer is for. */
  goal: string;
  /** Recipients that have not answered. One entry per agent; `messageId` is the outbound ask. */
  outstanding: { agentId: string; messageId: string }[];
  /** Recipient copies of replies kept off the wake path until the plan resumes. `askId` is the ask it answers. */
  held: { agentId: string; messageId: string; copyId: string; askId?: string }[];
  /** Replies already included in a resume, kept so a continuation still has them. */
  shown?: { agentId: string; messageId: string; copyId: string; askId?: string }[];
  /** When the oldest reply in `held` arrived. Held replies are shown after a bounded wait even if others still work. */
  heldSince?: number;
  /** Relay restarted while this plan was open and said so once. Only the user resumes it. */
  interrupted?: boolean;
  /** Next time Relay checks this plan. It resumes then only if nobody it waits on is still working. */
  holdUntil: number;
  /** Automatic continuations already used for the current wake. */
  reentries: number;
  /** `wait_for_user` or a stop. Silence does not resume; a full set of replies still can, unless stopped. */
  blockedOnUser?: boolean;
  /** The user stopped the run. Held replies wait for the user's next message. */
  stopped?: boolean;
  /** Resume as soon as this agent is idle. */
  wake?: boolean;
  /** The last resume stopped unfinished and may run once more. */
  reentry?: boolean;
}

export type InstructionFilePolicy = 'allow' | 'ask' | 'never';
export type RepositoryProvider = 'github' | 'gitlab' | 'bitbucket' | 'azure' | 'cursor' | 'other';
export interface RepositoryLink { originalInput?: string; url: string; provider?: RepositoryProvider }
export interface DeploymentLink { connectionId?: string; id: string; label: string; url: string; environment?: string; dashboardUrl?: string; provider: 'vercel' | 'github-pages' | 'other' }
export interface DeploymentConnectionInput { name: string; provider: 'vercel' | 'github-pages'; project?: string; teamId?: string; owner?: string; repo?: string }
export interface DeploymentConnection extends DeploymentConnectionInput { id: string; hasCredentials: boolean }
export interface DeploymentStatus { error?: string; connectionState?: 'connected' | 'disconnected' | 'unauthorized' | 'forbidden' | 'rate-limited' | 'not-found' | 'error'; stale?: boolean; lastSuccessAt?: number; branch?: string; checkedAt: number; state: 'ready' | 'building' | 'error' | 'unknown'; url?: string; detail?: string; deployments: { id: string; state: string; url?: string; createdAt?: number; environment?: string; branch?: string; commit?: string; message?: string }[] }
/** A section of the project page the user added. Order is page order; each kind appears once. */
export type ProjectModule =
  | { kind: 'repository' }
  /** `folders` are project-relative (`.` is the root's own files); absent scans the usual docs folders. */
  | { kind: 'docs'; folders?: string[] }
  /** A private board is the user's alone: agents can't list or change its tickets. */
  | { kind: 'tickets'; private?: boolean }
  | { kind: 'deployments' };
export type ProjectModuleKind = ProjectModule['kind'];
export interface Project {
  /** Explicit desktop consent; absent on legacy/imported projects. */
  folderTrust?: import('./projectTrust').ProjectFolderTrust;
  /** Changes on explicit consent, revoke and location changes; invalidates pending UI. */
  folderTrustRevision?: string;
  /** Absent on projects saved before modules: they show every module, as the page did then. */
  modules?: ProjectModule[];
  repository?: RepositoryLink | null;
  deploymentLinks?: DeploymentLink[];
  deploymentConnections?: DeploymentConnection[];
  id: string;
  name: string;
  /** Canonical selected folder, which may be a subfolder of the repository. */
  path: string;
  /** Absent for local folders. Remote paths must never be passed to host filesystem APIs. */
  location?: { type: 'ssh'; connectionId: string };
  instructions: string;
  instructionFilePolicy: InstructionFilePolicy;
  /** Lucide icon name from the renderer's PROJECT_ICONS; unknown names show `folder`. */
  icon: string;
  /** Accent for the project's tile, from the agent palette or a custom `#rrggbb`. */
  color: AvatarColor | HexColor;
  /** Pinned projects stay at the top of the Projects section. */
  pinned: boolean;
  /** Updated when a project task changes state; orders the Projects section. */
  lastActivityAt: number;
  createdAt: number;
  /** Ticket key prefix (REL in REL-42), 2–5 capital letters; set when the project gets its first ticket. */
  ticketPrefix?: string;
  /**
   * When true, each coding task gets its own branch and worktree. False shares the project folder.
   * Absent on a project loaded before this setting: on for a local Git folder, off otherwise.
   */
  isolateAgentTasks?: boolean;
  /** Local branch task work merges into. Recorded explicitly; never taken from the checkout at merge time. */
  integrationBranch?: string;
}
/** Projects saved before colors stored a tint index; each maps to the nearest agent color. */
export const LEGACY_PROJECT_TINTS: AvatarColor[] = ['black', 'blue', 'cyan', 'green', 'yellow', 'orange', 'magenta', 'violet'];
export const isAvatarColor = (c: unknown): c is AvatarColor | HexColor =>
  typeof c === 'string' && ((AVATAR_COLORS as readonly string[]).includes(c) || isHexColor(c));
export type TicketStatus = 'inbox' | 'backlog' | 'todo' | 'doing' | 'review' | 'blocked' | 'done' | 'canceled';
export const TICKET_STATUSES: TicketStatus[] = ['inbox', 'backlog', 'todo', 'doing', 'review', 'blocked', 'done', 'canceled'];
export type TicketType = 'story' | 'bug' | 'task' | 'spike';
export const TICKET_TYPES: TicketType[] = ['story', 'bug', 'task', 'spike'];
export type TicketPriority = 'urgent' | 'high' | 'normal' | 'low';
/** Highest first. `normal` is shown as Medium. */
export const TICKET_PRIORITIES: TicketPriority[] = ['urgent', 'high', 'normal', 'low'];
/** Done and canceled leave the open-ticket count. */
export const ticketClosed = (status: TicketStatus) => status === 'done' || status === 'canceled';
/** Key prefix of tickets without a project. */
export const GLOBAL_TICKET_PREFIX = 'RLY';
export type TicketLink =
  | { kind: 'session'; botId: string; sessionId: string }
  | { kind: 'branch'; name: string }
  | { kind: 'commit'; hash: string; subject: string }
  | { kind: 'ticket'; ticketId: string; relation: 'blocks' | 'related' | 'duplicate' };
/** A story, bug, task, or spike, in a project or not (see docs/tickets.md). Assigning an open one to an agent messages them. */
export interface Ticket {
  /** Stable id; the key changes when a ticket moves to another project. */
  id: string;
  /** "REL-42". Numbers are never reused. */
  key: string;
  /** Earlier keys, still resolvable. */
  aliases: string[];
  /** Absent: no project yet. */
  projectId?: string;
  type: TicketType;
  title: string;
  notes: string;
  /** 'inbox' waits for the user to triage it. */
  status: TicketStatus;
  priority: TicketPriority;
  labels: string[];
  /** Files copied into Relay, same as chat attachments. */
  attachments?: Attachment[];
  /** An agent id, or 'user' when the person using Relay is doing it. The deliverable's one responsible owner. */
  assigneeId?: string;
  /** Who tracks the outcome when the work is delegated: an agent id or 'user'. */
  coordinatorId?: string;
  /** What the owner delivers, files/interfaces it must respect, and when it's done. */
  scope?: string;
  interfaces?: string;
  acceptance?: string;
  /** The larger deliverable this ticket is one part of (split multi-agent work). */
  parentId?: string;
  links: TicketLink[];
  /** 'user', or the id of the agent who added it. */
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  /** Who last changed it: 'user' or an agent id. */
  updatedBy: string;
}
export type TicketInput = Partial<Pick<Ticket, 'title' | 'notes' | 'status' | 'type' | 'priority' | 'labels' | 'attachments' | 'scope' | 'interfaces' | 'acceptance'>> & {
  assigneeId?: string | null;
  coordinatorId?: string | null;
  /** null detaches it from its parent deliverable. */
  parentId?: string | null;
  /** null takes it out of its project. Moving gives it a new key and keeps the old one as an alias. */
  projectId?: string | null;
};
export interface GitCommit { hash: string; subject: string; author: string; at: number }
export interface GitBranch {
  name: string;
  current: boolean;
  last: GitCommit;
  /** Commits ahead of/behind the base branch; absent for the base itself. */
  ahead?: number;
  behind?: number;
  /** A Relay task worktree branch (relay/task/…). */
  relayTask: boolean;
}
/** A project's Git state for the project page; `error` is set (and the rest empty) when it can't be read. */
export interface ProjectGit {
  repo: boolean;
  error?: string;
  current?: string;
  base?: string;
  /** Changed and untracked files in the project folder. */
  uncommitted: number;
  branches: GitBranch[];
  /** Total local branches; `branches` holds the most recent ones. */
  branchCount: number;
  /** Latest commits on the current branch. */
  recent: GitCommit[];
  /** The `origin` remote as a web page link, when it's an http(s) or SSH URL; `label` is e.g. owner/repo. */
  remote?: { url: string; label: string; github: boolean };
}
/** One uncommitted change; `path` is relative to the repository root, `from` is a rename's old path. */
export interface GitChange { path: string; from?: string; kind: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict'; staged: boolean }
/** A Markdown file in the project: in its root or in a docs-like folder. `path` is relative, with forward slashes. */
export interface ProjectDoc { path: string; title: string; modifiedAt: number }
export type ProjectInput = Pick<Project, 'name' | 'path' | 'instructions' | 'instructionFilePolicy'> & Partial<Pick<Project, 'icon' | 'color' | 'location' | 'repository' | 'deploymentLinks' | 'modules'>>;
export type ProjectPatch = Partial<ProjectInput & Pick<Project, 'pinned' | 'isolateAgentTasks' | 'integrationBranch'>>;
/** A project as listed for the sidebar, with whether its folder is still on disk. */
export interface ProjectInfo extends Project { folderMissing: boolean; folderTrustValid: boolean }
/** What a task's worktree changed relative to the commit it started from, for review before merging. */
export interface TaskWorkspaceChanges {
  branch: string;
  baseCommit: string;
  worktreePath: string;
  /** Commits on the task branch since the base. */
  commits: number;
  /** Tracked files that differ from the base, committed or not. */
  files: { status: string; path: string }[];
  /** New files the agent hasn't committed. Merging does not commit them. */
  untracked: string[];
  /** Uncommitted or untracked work is still in the worktree. */
  dirty: boolean;
  /** The project's recorded integration branch, shown before anything is merged. */
  integrationBranch: string;
  diff: string;
  diffTruncated: boolean;
}
export interface ProjectWorkspace {
  id: string;
  projectId: string;
  mode: 'git-worktree' | 'shared-serialized' | 'read-only';
  projectPath: string;
  executionPath: string;
  /** Canonical common Git directory, or the selected non-Git folder. */
  resourceKey: string;
  repositoryRoot?: string;
  worktreePath?: string;
  branch?: string;
  baseCommit?: string;
  /** Uncommitted content in the original checkout was deliberately not imported. */
  sourceDirty?: boolean;
  createdAt: number;
}

export interface Attachment {
  id: string;
  name: string;
  size: number;
  mime: string;
}

export interface QueuedMessage {
  /** Set by coordinator entrypoints. Missing legacy origin never renews task authority. */
  initiation?: 'user' | 'delegation';
  /** Trusted internal follow-up. Identity, instruction snapshot and process-local authority are revalidated at delivery. */
  supervision?: { assignmentId: string; revision: number; ownerId: string; ownerSessionId: string; coordinatorId: string; coordinatorSessionId: string; authorityId: string; snapshot: string };
  attachments?: Attachment[];
  id: string; botId: string; text: string; mentions: AgentRef[];
  sessionId: string; configuration: string; createdAt: number; error?: string;
  /** Set when the message hands a ticket to the agent; delivering it marks the ticket in progress. */
  todo?: TodoRef;
}
/** `todoId` is the ticket's id; `projectId` is where it was when it was sent. */
export interface TodoRef { projectId?: string; todoId: string }
export type QueueCommand =
  | { action: 'resume' }
  | { action: 'clear' }
  | { action: 'delete' | 'rebind' | 'send-now'; id: string }
  | { action: 'move'; id: string; index: number }
  | { action: 'hold'; id: string; token: string }
  | { action: 'cancel'; id: string; token: string }
  | { action: 'edit'; id: string; token: string; text: string; mentions: string[] };

export interface Bot {
  queue?: QueuedMessage[];
  queuePaused?: { reason: string; at: number };
  queueEditing?: { id: string; token: string };
  id: string;
  name: string;
  label: string;
  /** Snapshot: editing a reusable template never silently changes an assigned agent. */
  role?: RoleTemplate;
  /** Enabled skills contributed by the role, excluding manual additions. */
  roleSkillIds?: string[];
  permissions?: PermissionMode;
  avatar: AvatarSpec;
  runtime: RuntimeKind;
  model?: string;
  /** Working directory for agent runtimes. */
  cwd?: string;
  instructions?: string;
  /** Vendor session reference (Codex thread id, Claude Code session id) for resume. */
  sessionRef?: string;
  activeSessionId?: string;
  sessions?: TaskSession[];
  memoryNotes?: string;
  mcpConnectionIds?: string[];
  /** Read-only app tools the user chose to always allow for this agent: connection id -> tool names. */
  appGrants?: Record<string, string[]>;
  status: BotStatus;
  /** Enabled skill ids from the library (max MAX_AGENT_SKILLS). */
  skills?: string[];
  skillSuggestions?: SkillSuggestion[];
  skillScout?: SkillScoutStatus;
  unread: boolean;
  /** True when this agent's id is in settings.pinnedAgentIds. Kept in sync for the sidebar and saved profiles. */
  pinned?: boolean;
  /** Guided setup after creation: 'pending' while the agent interviews the user and proposes its setup. */
  setup?: 'pending' | 'done';
  /** Scripted first chat: the step waiting on the user's pick (model family, version, then role). The composer is locked until it ends. */
  onboarding?: 'model' | 'version' | 'role';
  /** Agents this agent messaged that haven't replied yet (send_message). Live only; cleared on load. */
  waitingOn?: AgentRef[];
  /** How the latest run ended; avatars react only to a new 'done' or 'error', never to a stop or a chat switch. */
  lastRun?: { outcome: 'done' | 'stopped' | 'error'; at: number; id?: string };
  createdAt: number;
  lastActivityAt: number;
}

/** What a new agent starts with. A role is applied up front, so the first session already carries it. */
export type NewAgentInit = Partial<Pick<Bot, 'name' | 'runtime' | 'model' | 'avatar' | 'cwd'>> & {
  roleId?: string;
  /** Start guided setup: the agent's first turn interviews the user (uses plan usage; Relay-tool runtimes only). */
  setup?: boolean;
  /** Start with the scripted first chat: a greeting, then picks for model family and role (see shared/onboarding). */
  onboarding?: boolean;
};

/** role 'question': a multiple-choice question from the agent; tapping an option sends it as the user's reply. */
export interface QuestionCard { question: string; options: string[]; multi?: boolean }

/** role 'setup': the agent's proposed setup for itself, applied in one step when the user approves it. */
export interface SetupProposal {
  summary: string;
  role: string;
  instructions: string;
  skills: { key: string; name: string; description: string; reason: string }[];
  status: 'pending' | 'applied' | 'dismissed';
}
/** What the user approved, after editing the proposal card. */
export interface SetupApproval { role: string; instructions: string; skillKeys: string[] }

export type MessageRole = 'user' | 'assistant' | 'event' | 'tool' | 'approval' | 'error' | 'skill' | 'ui' | 'table' | 'form' | 'agent' | 'peer' | 'memory' | 'question' | 'setup' | 'audio' | 'image';

// ---- Relay Memory: facts agents save and recall across chats, tasks and runtimes (memory.db). ----

export const MEMORY_CATEGORIES = ['preference', 'project', 'decision', 'person', 'general'] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export interface MemoryFact {
  id: number;
  /** One self-contained statement, e.g. "Josh wants system fonts only". */
  content: string;
  category: MemoryCategory;
  /** 0-1. Agent-saved facts start at 0.5 and move with rate_memory feedback; facts the user writes or edits are 1. */
  trust: number;
  /** Times the fact was shown to an agent. */
  uses: number;
  helpful: number;
  unhelpful: number;
  /** The agent that saved it; absent when the user wrote it. Name is a snapshot for display. */
  authorId?: string;
  authorName?: string;
  /** Only the author agent sees a private fact (the user always does). */
  private: boolean;
  /** Pinned facts are given to every agent at the start of every turn. */
  pinned: boolean;
  /** The user changed an agent-saved fact's wording; like facts the user wrote, only the user can change it now. */
  userEdited?: boolean;
  /** People, projects and tools the fact is about. */
  about: string[];
  createdAt: number;
  updatedAt: number;
  usedAt?: number;
}
export type MemoryInput = Pick<MemoryFact, 'content' | 'category' | 'pinned' | 'private'>;

/** The chat card for an agent saving, changing or forgetting a memory. `before` lets the user undo it. */
export interface MemoryNote {
  action: 'saved' | 'updated' | 'forgot';
  factId: number;
  content: string;
  category: MemoryCategory;
  private?: boolean;
  /** The fact as it was before an update or forget. */
  before?: MemoryFact;
  reason?: string;
  undone?: boolean;
}

/** Another agent, as referenced by @mentions and agent-to-agent messages. Name is a snapshot for display. */
export interface AgentRef { id: string; name: string }

/**
 * One agent asking another (Grok Bot's "Checking with {name}"). Shown in the asking agent's chat; the
 * request also lands in the other agent's chat as a message with `fromAgent`.
 */
export interface AgentExchange {
  agent: AgentRef;
  request: string;
  reply?: string;
  status: 'running' | 'done' | 'error';
  error?: string;
  /** 'user': the user @mentioned the agent. 'agent': the asking agent chose to (approved by the user). 'primary': the primary agent delegated. 'role': allowed by the asking agent's role handoffTargets. */
  initiatedBy: 'user' | 'agent' | 'primary' | 'role';
  /** Present when this exchange is a structured task handoff (`handoff_task` or user-initiated handoff). */
  handoff?: HandoffInfo;
}

/**
 * One message between two agents (Grok Bot's SendGrokBotAgentMessage): a one-way send, stored in both chats. A reply
 * is another send with `replyTo`. Neither agent's own text is ever part of it.
 */
export interface PeerMessageInfo {
  /** The other agent: the recipient on the sender's copy, the sender on the recipient's. */
  agent: AgentRef;
  direction: 'out' | 'in';
  /** Shared by both copies (the sender's copy has it as its own id). */
  messageId: string;
  /** The first message's messageId. */
  threadId: string;
  replyTo?: string;
  /** Agent messages in a row since a user turn (loop control). */
  hop: number;
  /** As AgentExchange.initiatedBy; 'reply' answers an agent that messaged first. */
  initiatedBy: 'user' | 'agent' | 'primary' | 'role' | 'reply' | 'task';
  taskScope?: { id: string; sourceSessionId: string; targetSessionId: string; projectId?: string };
  /** A structured task handoff (handoff_task or the "Hand off task to…" dialog). */
  handoff?: HandoffInfo;
  /** Why the recipient couldn't take it (sender's copy only). */
  error?: string;
}

export interface HandoffInfo {
  sessionId: string;
  checkpoint: TaskCheckpoint;
  /** Ownership the handoff transferred. Absent on handoffs from before work contracts. */
  contract?: WorkContract;
  folders?: string[];
  queued?: boolean;
}

/** An interactive view an agent rendered (Intelligent UI). Shown in a sandboxed iframe served from relay-ui://widget/<message id>. */
export interface UiView {
  title: string; html: string; css?: string; js?: string; height?: number;
  /** A newer version of this view (its message id): the card collapses into a link to it. */
  replacedBy?: string;
  /** AgentUI component tree (render_agent_ui): rendered natively with shared shadcn/ui components, no agent code in the host. When present, html/css/js stay empty. */
  spec?: import('./agentUi').AgentUiSpec;
  /** A required pick from the scripted first chat: no view actions, and once answered the chosen option stays marked. */
  choice?: { step: 'model' | 'version' | 'role'; answer?: string; /** Option label → the value it stands for (a version's model id). */ values?: Record<string, string> };
}

/** A data table an agent showed (show_table): rendered natively, sortable, copyable. */
export interface TableCard { title: string; columns: string[]; rows: (string | number)[][]; source?: string }

/** A form an agent asked the user to fill in (show_form). Submitting sends the answers as the user's next message. */
export interface FormCard { title: string; intro?: string; fields: FormField[]; submitLabel?: string }
export interface FormField {
  id: string; label: string; type: 'text' | 'textarea' | 'number' | 'select' | 'date' | 'checkbox';
  options?: string[]; required?: boolean; placeholder?: string; help?: string; min?: number; max?: number; default?: string | number | boolean;
}

/** An agent's proposal to save a new skill or change one; resolved from the chat card or the Skills tab. */
export interface SkillProposalInfo { skillId: string; name: string; kind: 'new' | 'update'; status: 'pending' | 'approved' | 'discarded' }

export interface ToolInfo { name: string; detail: string; status: 'running' | 'done' | 'error'; output?: string }
export interface ApprovalInfo {
  requestId: string; title: string; detail: string; status: 'pending' | 'approved' | 'denied' | 'expired';
  /** Offered for read-only app tools: the user may allow this exact tool for this agent from now on. */
  canRemember?: boolean;
  remembered?: boolean;
  /** Replaces "Always allow" when remembering means something else, e.g. allowing a folder for this task. */
  rememberLabel?: string;
  rememberHint?: string;
}

export interface Message {
  /** Trusted producer metadata; never inferred from authored text. */
  internal?: { kind: 'supervision'; assignmentId: string; revision: number } | { kind: 'coordination'; planId: string };
  attachments?: Attachment[];
  id: string;
  botId: string;
  role: MessageRole;
  workLifecycle?: WorkLifecycle;
  /** Derived presentation only; never persisted. */
  workIndicator?: { transitions: { text: string; createdAt: number; revision: number }[] };
  text: string;
  createdAt: number;
  sessionId?: string;
  runId?: string;
  streaming?: boolean;
  tool?: ToolInfo;
  approval?: ApprovalInfo;
  skill?: SkillProposalInfo;
  ui?: UiView;
  table?: TableCard;
  form?: FormCard;
  /** User messages: agents the user @mentioned. */
  mentions?: AgentRef[];
  /** A request from another agent (role 'user' in this agent's chat). */
  fromAgent?: AgentRef;
  /** All output of a turn answering another agent's message_agent call, or re-tagged by send_report (saved before send_message; read-only). */
  peerRunOf?: AgentRef & { exchangeId?: string };
  /** Incoming report: its recipient may answer the user, so this does not start a hidden peer run. */
  peerReport?: boolean;
  /** Incoming task handoff: the receiving agent now owns the task and works on it with the user, so its run stays visible. */
  peerHandoff?: boolean;
  /** role 'agent': this agent asking another one (saved before send_message; read-only). */
  exchange?: AgentExchange;
  /** role 'peer': a message to or from another agent. */
  peer?: PeerMessageInfo;
  /** role 'memory': the agent saved, changed or forgot a memory. */
  memory?: MemoryNote;
  question?: QuestionCard;
  setup?: SetupProposal;
  /** role 'audio': generated audio from a connector, played from Relay's local copy. */
  audio?: import('./audio').AudioCard;
  /** role 'image': a generated image from a connector, shown from Relay's local copy. */
  image?: import('./image').ImageCard;
}

export type MuseProtocol = 'openai-chat' | 'openai-responses' | 'anthropic';

/**
 * How a provider authenticates. 'account' uses a subscription sign-in through the vendor's own agent
 * (ChatGPT via Codex, Claude via Claude Code); 'apiKey' uses a developer API key.
 */
export type AuthMode = 'account' | 'apiKey';
export const ACCOUNT_PROVIDERS = ['openai', 'anthropic'] as const;

export interface AccountStatus {
  signedIn: boolean;
  email?: string;
  plan?: string;
  detail?: string;
  /** A browser sign-in is in progress. */
  pending?: boolean;
  registrationId?: string;
  planEnabled?: boolean;
  showPlanWelcome?: boolean;
  registrations?: { id: string; label: string; signedIn: boolean }[];
}

export interface ProviderConfig {
  kind: ProviderKind;
  /** Only for providers in ACCOUNT_PROVIDERS. Defaults to 'account'. */
  authMode?: AuthMode;
  baseUrl?: string;
  /** Muse only: which wire protocol its endpoint speaks. Unknown until the user confirms. */
  protocol?: MuseProtocol;
  defaultModel?: string;
  hasKey: boolean;
  status: 'unconfigured' | 'untested' | 'ok' | 'error';
  statusDetail?: string;
}

export interface RuntimeAvailability { available: boolean; version?: string; detail?: string }

export interface Settings {
  pluginMarketplaces?: import('./pluginMarketplaces').PluginMarketplace[];
  /** 'suggest': agents propose skills for the user to add. 'auto-trusted': skills from trusted sources are added automatically. */
  skillAutonomy: 'suggest' | 'auto-trusted';
  /** Agents may answer with interactive views (charts, calculators, explorable diagrams). */
  intelligentUi: boolean;
  accent: 'bot' | 'blue';
  theme?: 'light' | 'dark' | 'system';
  /** Empty uses the system font; otherwise a locally installed font family. */
  fontFamily?: string;
  spellcheck: boolean;
  userName: string;
  /** Organization or company shown under the name in the sidebar footer. */
  userOrg: string;
  userAvatar: UserAvatar;
  /** First-run onboarding (create your first agent) was finished or skipped. */
  onboarded: boolean;
  /** Grok Bot's "primary Bot": the user's main point of contact, which coordinates work with the other agents. */
  primaryAgentId?: string;
  /** Sidebar pin order (Grok Bot's pinnedAgentIds). Pinned agents stay in this order at the top of the list. */
  pinnedAgentIds?: string[];
  /** The primary agent may message other agents without asking each time (others always ask). */
  primaryDelegation: boolean;
  /** Enabled by default: trusted task provenance permits routine team contact, never broader tool access. */
  taskCollaboration?: 'authorized-task' | 'new-contact';
  /** The "Introducing your primary agent" dialog was shown (or a primary was chosen). */
  primaryIntroSeen: boolean;
  /** Relay Memory: agents save facts and are given relevant ones at the start of each turn. Off keeps saved memories but hides them from agents. */
  memory: boolean;
  /** Relay plays its own chime with agent notifications; off, they arrive silently. */
  notificationSound: boolean;
  /** Electron accelerator that opens quick capture from anywhere; '' turns the system-wide shortcut off. */
  captureShortcut: string;
}

/** The user's own avatar: an uploaded image (downscaled data URL) or initials on a color. */
export interface UserAvatar { color: string; image?: string }

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint?: boolean;
}
export interface McpConnectionInput {
  name: string;
  transport: 'http' | 'stdio' | 'ssh';
  /** SSH uses local OpenSSH authentication; only connection metadata is saved. */
  ssh?: { host: string; username?: string; port?: number; identityFile?: string };
  url?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  enabled: boolean;
  /** Remote servers only: saved headers, or browser sign-in (OAuth) run by Relay. */
  auth?: 'headers' | 'oauth';
  /** Suggested-service entry this connection was created from. */
  presetId?: string;
}
export interface McpCredentials {
  headers: Record<string, string>;
  env: Record<string, string>;
}
export interface SshHostKey { type: string; label: string; fingerprint: string }
/** A server the user can pick when adding a remote project: one already used by a project, or a Host alias from ~/.ssh/config. */
/** One level of a remote folder: `path` is absolute, `home` is the server's $HOME, and `git` marks folders holding a repository. */
export interface RemoteFolderListing { path: string; home: string; folders: { name: string; git: boolean }[]; truncated: boolean }
export interface SshServerChoice { server: NonNullable<McpConnectionInput['ssh']>; source: 'project' | 'config'; label: string; detail: string }
/** A server saved in Settings. A remote project copies these details into its own connection. */
export interface SshConnection {
  id: string;
  displayName: string;
  host: string;
  username?: string;
  port?: number;
  /** Set when authentication is a key file. Absent means the SSH agent or default keys. */
  identityFile?: string;
}
export interface SshConnectionInput {
  displayName: string;
  /** Hostname, or `user@host`. */
  hostname: string;
  port?: number;
  identityFile?: string;
}
export interface McpConnection extends McpConnectionInput {
  id: string;
  hasCredentials: boolean;
  /** OAuth connections: Relay holds a session for this service. */
  signedIn?: boolean;
  status: 'untested' | 'connecting' | 'connected' | 'error' | 'disabled';
  detail?: string;
  tools: McpToolInfo[];
}

export interface RelayNotification {
  id: string;
  kind: 'approval' | 'ping';
  botId: string;
  agentName: string;
  title: string;
  body: string;
  createdAt: number;
  readAt?: number;
  dismissedAt?: number;
  messageId?: string;
  sessionId?: string;
  approval?: ApprovalInfo;
}

/** A shadow-git checkpoint of a task folder, taken before an agent turn. The folder's real .git is never touched. */
export interface CheckpointInfo { id: string; folder: string; label: string; createdAt: number }
/** One writing task per repository at a time. Keyed by the workspace resourceKey in AppState.projectLeases. */
export interface ProjectWriterLease {
  /** Record key in AppState.projectLeases: one entry per claiming task, not per repository. */
  key: string;
  projectId: string;
  resourceKey: string;
  botId: string;
  sessionId: string;
  /** Project-relative areas claimed; absent means the whole project (exclusive). Logical ownership, not a filesystem lock. */
  areas?: string[];
  acquiredAt: number;
  expiresAt: number;
}
export interface AppState {
  notifications: RelayNotification[];
  projects: Project[];
  /** Live writer leases for project execution; reconciled on startup and while runs are live. */
  projectLeases?: Record<string, ProjectWriterLease>;
  /** Saved in tickets.json, not state.json. */
  tickets: Ticket[];
  routines: Routine[];
  mcpConnections: McpConnection[];
  /** SSH servers saved in Settings, used when a project folder is on another computer. */
  sshConnections: SshConnection[];
  roles: RoleTemplate[];
  bots: Bot[];
  messages: Record<string, Message[]>;
  providers: Record<ProviderKind, ProviderConfig>;
  runtimes: { codex: RuntimeAvailability; claudeCode: RuntimeAvailability };
  /** Subscription sign-ins: ChatGPT (through Codex) and Claude (through Claude Code). Not persisted; read live. */
  accounts: { openai: AccountStatus; anthropic: AccountStatus };
  /** Relay's skill library (installed + drafts). */
  skills: SkillInfo[];
  skillSources: SkillSource[];
  settings: Settings;
  /** Number of saved memories (the list itself is fetched with listMemories). */
  memoryCount: number;
}

export type AppEvent =
  | { type: 'projects'; projects: Project[] }
  | { type: 'tickets'; tickets: Ticket[] }
  | { type: 'routines'; routines: Routine[] }
  | { type: 'mcp-connections'; connections: McpConnection[] }
  | { type: 'ssh-connections'; connections: SshConnection[] }
  | { type: 'roles'; roles: RoleTemplate[] }
  | { type: 'bot'; bot: Bot }
  | { type: 'bot-removed'; botId: string }
  | { type: 'message'; message: Message }
  | { type: 'message-delta'; botId: string; messageId: string; delta: string }
  /** A message the window showed but main never saved (an abandoned view draft). */
  | { type: 'message-removed'; botId: string; messageId: string }
  | { type: 'providers'; providers: AppState['providers'] }
  | { type: 'runtimes'; runtimes: AppState['runtimes'] }
  | { type: 'accounts'; accounts: AppState['accounts'] }
  | { type: 'skills'; skills: SkillInfo[] }
  | { type: 'skill-sources'; sources: SkillSource[] }
  | { type: 'settings'; settings: Settings }
  /** An agent pinged the user (notify_user): main shows a desktop notification. */
  | { type: 'notify'; botId: string; title: string; body: string; notificationId?: string }
  | { type: 'notifications'; notifications: RelayNotification[] }
  | { type: 'notification-alert'; notificationId: string }
  | { type: 'open-notification'; notificationId: string }
  /** Main asks the window to open an agent's chat (e.g. a notification was clicked). */
  | { type: 'open-bot'; botId: string }
  /** The quick-capture shortcut was pressed while another app was focused. */
  | { type: 'open-capture' }
  /** Saved memories changed (the review list refetches). */
  | { type: 'memories'; count: number }
  /** Progress of a sandbox runtime install action (setup wizard). */
  | { type: 'sandbox-install'; event: SandboxInstallEvent };

export interface ProviderTestResult { ok: boolean; detail: string; models?: string[] }

export interface RuntimeModel { value: string; label: string; description?: string; aliases?: string[] }
export interface ModelListResult { ok: boolean; models: RuntimeModel[]; detail?: string }

/** The API exposed to the renderer through the preload bridge. */
/** Ephemeral discovery authorization; never persist this request. */
export interface DeploymentDiscoveryInput {
  provider: 'vercel' | 'github-pages';
  teamId?: string;
  token: string;
  cursor?: string;
}
export interface DeploymentDiscoveryResult {
  resources: { id: string; name: string; project?: string; owner?: string; repo?: string }[];
  nextCursor?: string;
}

export interface WindowControlsState { enabled: boolean; maximized: boolean; fullscreen: boolean }

export interface RelayApi {
  reviewWork(ownerId: string, sessionId: string, accept: boolean, reason?: string): Promise<void>;
  /** Close an interrupted or replaced assignment without accepting it; its evidence is kept. */
  resolveWork(ownerId: string, sessionId: string, input: WorkResolution): Promise<void>;
  listEnvironmentFiles(botId: string, folder: string): Promise<import('./environmentFiles').EnvironmentDirectory>;
  previewEnvironmentFile(botId: string, file: string): Promise<import('./environmentFiles').EnvironmentPreview>;
  uploadEnvironmentFile(botId: string, folder: string): Promise<string | null>;
  downloadEnvironmentFile(botId: string, file: string): Promise<boolean>;
  saveRoutine(botId: string, input: RoutineInput, id?: string): Promise<Routine>;
  setRoutineEnabled(id: string, enabled: boolean): Promise<void>;
  deleteRoutine(id: string): Promise<void>;
  runRoutine(id: string): Promise<void>;
  getRoutineWebhook(id: string): Promise<{ url: string; key: string }>;
  listModels(runtime: RuntimeKind): Promise<ModelListResult>;
  savePluginMarketplace(input: import('./pluginMarketplaces').PluginMarketplaceInput, id?: string): Promise<import('./pluginMarketplaces').PluginMarketplace>;
  removePluginMarketplace(id: string): Promise<void>;
  saveMcpConnection(input: McpConnectionInput, id?: string, credentials?: McpCredentials | null): Promise<McpConnection>;
  testMcpConnection(id: string): Promise<void>;
  /** Reads an SSH server's host keys so the user can confirm its fingerprint on first connection. */
  scanSshHostKey(id: string): Promise<{ host: string; keys: SshHostKey[] }>;
  /** Saves the confirmed host key to known_hosts, then tests the connection again. */
  trustSshHostKey(id: string, fingerprint: string): Promise<void>;
  /** Opens the service's sign-in page in the browser and waits (up to 5 minutes) for the redirect. */
  signInMcpConnection(id: string): Promise<void>;
  cancelMcpSignIn(id: string): Promise<void>;
  signOutMcpConnection(id: string): Promise<void>;
  removeMcpConnection(id: string): Promise<void>;
  setAgentMcpConnection(botId: string, id: string, enabled: boolean): Promise<void>;
  deleteRole(roleId: string): Promise<void>;
  saveRole(input: RoleInput, id?: string): Promise<RoleTemplate>;
  assignRole(botId: string, roleId: string | null): Promise<Bot>;
  /** Names a role and chooses its skill scope from a short description of the work. */
  suggestAgentRole(description: string): Promise<RoleDecision>;
  getState(): Promise<AppState>;
  createBot(init?: NewAgentInit): Promise<Bot>;
  updateBot(botId: string, patch: Partial<Omit<Bot, 'id' | 'createdAt'>>): Promise<Bot>;
  deleteBot(botId: string): Promise<void>;
  /** Makes an existing agent the primary agent. */
  setPrimaryAgent(botId: string): Promise<void>;
  /** Creates a new agent and makes it the primary agent. */
  createPrimaryAgent(): Promise<Bot>;
  markRead(botId: string): Promise<void>;
  /** `mentions`: ids of agents @mentioned in the text; this agent asks them during its answer. */
  importAttachments(files: { name: string; bytes: Uint8Array }[]): Promise<Attachment[]>;
  attachmentPreview(id: string): Promise<string>;
  /** Downloads a failed audio take again with this session's link; never asks the provider to generate. */
  retryAudioTake(botId: string, messageId: string, takeId: string): Promise<void>;
  /** Saves a copy of a ready audio take where the user chooses; false when they cancel. */
  downloadAudioTake(botId: string, messageId: string, takeId: string): Promise<boolean>;
  retryImage(botId: string, messageId: string, imageId: string): Promise<void>;
  downloadImage(botId: string, messageId: string, imageId: string): Promise<boolean>;
  /** Downloads a linked image in a message (validated in the main process) where the user chooses. */
  downloadImageUrl(url: string): Promise<boolean>;
  sendPrompt(botId: string, text: string, mentions?: string[], attachmentIds?: string[]): Promise<void>;
  submitPrompt(botId: string, text: string, mentions?: string[], attachmentIds?: string[]): Promise<void>;
  queueCommand(botId: string, command: QueueCommand): Promise<void>;
  interrupt(botId: string): Promise<void>;
  resetSession(botId: string): Promise<void>;
  startTask(botId: string, carryContext: boolean): Promise<void>;
  /** User-only: start a fresh task for an agent in a trusted local project (project execution). */
  startProjectTask(projectId: string, botId: string, areas?: string[]): Promise<{ sessionId: string }>;
  /** User-only shadow checkpoints for the active task's folder. */
  listTaskCheckpoints(botId: string): Promise<CheckpointInfo[]>;
  restoreTaskCheckpoint(botId: string, checkpointId: string): Promise<void>;
  /** User-only: binds the agent's current task to a trusted local project, or clears the binding with null. */
  setTaskProject(botId: string, projectId: string | null, mode?: 'shared' | 'worktree'): Promise<void>;
  taskWorkspaceChanges(botId: string): Promise<TaskWorkspaceChanges>;
  /** Commits the worktree's pending changes, merges its branch into the project checkout, then removes the worktree. */
  mergeTaskWorkspace(botId: string): Promise<string>;
  /** Removes the task's worktree and branch without merging. */
  discardTaskWorkspace(botId: string): Promise<string>;
  switchTask(botId: string, sessionId: string): Promise<void>;
  saveTaskContext(botId: string, title: string, checkpoint: TaskCheckpoint, memoryNotes: string): Promise<void>;
  handoffTask(fromBotId: string, toBotId: string, input?: Partial<TaskCheckpoint> & WorkContractInput & { message?: string; ticket?: string }): Promise<{ sessionId: string }>;
  markNotificationRead(id?: string): Promise<void>;
  dismissNotification(id: string): Promise<void>;
  respondApproval(botId: string, requestId: string, approve: boolean, remember?: boolean): Promise<void>;
  /** Forgets the always-allowed tools of one agent on one connection. */
  resetAppGrants(botId: string, connectionId: string): Promise<void>;
  updateProvider(kind: ProviderKind, patch: Partial<Pick<ProviderConfig, 'baseUrl' | 'protocol' | 'defaultModel' | 'authMode'>>): Promise<void>;
  refreshAccounts(): Promise<AppState['accounts']>;
  /** Opens the ChatGPT sign-in page in the browser and resolves when sign-in finishes. */
  signInOpenAI(add?: boolean): Promise<AccountStatus>;
  signOutOpenAI(): Promise<AccountStatus>;
  selectOpenAIAccount(id: string): Promise<AccountStatus>;
  cancelOpenAISignIn(): Promise<void>;
  setProviderKey(kind: ProviderKind, key: string | null): Promise<void>;
  testProvider(kind: ProviderKind): Promise<ProviderTestResult>;
  detectRuntimes(): Promise<AppState['runtimes']>;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  chooseDirectory(): Promise<string | null>;
  /** The path of a file or folder dropped on the page (empty when it has none). Synchronous. */
  pathForFile(file: File): string;
  // Projects
  discoverDeploymentResourcesWithToken(input: DeploymentDiscoveryInput): Promise<DeploymentDiscoveryResult>;
  discoverDeploymentResources(projectId: string, id: string, cursor?: string): Promise<DeploymentDiscoveryResult>;
  /** Pre-create local origin suggestion; absent, remote or unreadable folders return undefined. */
  suggestRepository(folder?: string, remote?: boolean): Promise<RepositoryLink | undefined>;
  listDeploymentConnections(projectId: string): Promise<DeploymentConnection[]>;
  /** Tokens travel only here: undefined preserves, null deletes, string replaces. Never include tokens in input. */
  saveDeploymentConnection(projectId: string, input: DeploymentConnectionInput, id?: string, token?: string | null): Promise<DeploymentConnection>;
  removeDeploymentConnection(projectId: string, id: string): Promise<void>;
  /** Provider failures resolve with connectionState/detail and an optional stale snapshot. Missing IDs reject. */
  deploymentStatus(projectId: string, id: string): Promise<DeploymentStatus>;
  listProjects(): Promise<ProjectInfo[]>;
  createProject(input: ProjectInput): Promise<Project>;
  createSshProject(input: ProjectInput, server: NonNullable<McpConnectionInput['ssh']>): Promise<Project>;
  /** Connects once before saving: returns the absolute remote folder, or a new server's host keys to confirm first. */
  checkSshProject(server: NonNullable<McpConnectionInput['ssh']>, folder: string): Promise<{ path: string } | { hostKey: { host: string; keys: SshHostKey[] } }>;
  /** Servers from existing remote projects (most recently active first), then Host aliases from ~/.ssh/config. */
  listSshServers(): Promise<SshServerChoice[]>;
  listSshConnections(): Promise<SshConnection[]>;
  saveSshConnection(input: SshConnectionInput, id?: string): Promise<SshConnection>;
  removeSshConnection(id: string): Promise<void>;
  /** Lists the folders inside `folder` (default ~) on the server, or returns a new server's host keys to confirm first. */
  browseSshFolder(server: NonNullable<McpConnectionInput['ssh']>, folder?: string): Promise<RemoteFolderListing | { hostKey: { host: string; keys: SshHostKey[] } }>;
  /** Saves a new server's confirmed host key to known_hosts. */
  trustSshServer(server: NonNullable<McpConnectionInput['ssh']>, fingerprint: string): Promise<void>;
  updateProject(id: string, patch: ProjectPatch): Promise<Project>;
  confirmProjectTrust(id: string): Promise<Project>;
  revokeProjectTrust(id: string): Promise<Project>;
  /** Adds the repository at `folder` to Git's global safe.directory list, for repositories another account owns (usual on network drives). */
  trustRepository(folder: string): Promise<void>;
  /** Repositories visible to the signed-in GitHub CLI account. `unavailable` means the CLI is missing or signed out. */
  listGithubRepos(): Promise<{ repos: { label: string; url: string }[]; status: 'ready' | 'unavailable' }>;
  /** Clones into a new folder named after the repository inside `parent`; returns that folder. */
  cloneRepository(source: string, parent: string): Promise<string>;
  /** Forgets the project in Relay; never touches its folder, branches or worktrees. */
  removeProject(id: string): Promise<void>;
  openProjectFolder(id: string): Promise<void>;
  // Tickets, edited by the user (agents use the Relay tools)
  addTicket(input: TicketInput & { title: string }, session?: { botId: string; sessionId: string }): Promise<Ticket>;
  /** Quick capture: always lands in the Inbox. */
  captureTicket(title: string, projectId?: string, session?: { botId: string; sessionId: string }): Promise<Ticket>;
  updateTicket(id: string, input: TicketInput): Promise<Ticket>;
  removeTicket(id: string): Promise<void>;
  /** Folds an Inbox ticket into another: its title and notes join the target's notes and its key becomes an alias. */
  mergeTicket(id: string, intoId: string): Promise<Ticket>;
  /** Messages the assignee with the ticket (queued behind anything they're doing). 'already' when they already have it
   * (queued, in a handoff, or in progress); nothing is sent twice. */
  sendTicket(id: string): Promise<'queued' | 'already'>;
  setTicketPrefix(projectId: string, prefix: string): Promise<void>;
  projectGit(id: string): Promise<ProjectGit>;
  /** Commits on `branch` that aren't on the base branch (or its latest commits when it is the base). */
  branchCommits(id: string, branch: string): Promise<GitCommit[]>;
  uncommittedChanges(id: string): Promise<{ changes: GitChange[]; total: number }>;
  projectDocs(id: string): Promise<ProjectDoc[]>;
  /** Folders with Markdown in a local project, for choosing the Docs module's folders. */
  projectDocFolders(id: string): Promise<{ path: string; count: number }[]>;
  openProjectDoc(id: string, path: string): Promise<void>;
  // Skills
  getSkillCatalog(refresh?: boolean): Promise<CatalogEntry[]>;
  readSkill(skillId: string): Promise<SkillDetail>;
  /** Previews a catalog entry's SKILL.md without installing it. */
  readCatalogSkill(key: string): Promise<CatalogSkillDetail>;
  /** Installs a catalog entry into the library; optionally enables it for an agent. */
  installSkill(catalogKey: string, enableForBotId?: string): Promise<SkillInfo>;
  installSkillFromFolder(enableForBotId?: string): Promise<SkillInfo | null>;
  importLocalSkills(): Promise<SkillInfo[]>;
  uninstallSkill(skillId: string): Promise<void>;
  setAgentSkill(botId: string, skillId: string, enabled: boolean): Promise<void>;
  scoutSkills(botId: string): Promise<void>;
  acceptSkillSuggestion(botId: string, key: string): Promise<void>;
  dismissSkillSuggestion(botId: string, key: string): Promise<void>;
  approveSkillDraft(skillId: string): Promise<void>;
  applySetup(botId: string, messageId: string, approval: SetupApproval): Promise<void>;
  dismissSetup(botId: string, messageId: string): Promise<void>;
  discardSkillDraft(skillId: string): Promise<void>;
  addSkillSource(repo: string, path?: string): Promise<SkillSource>;
  removeSkillSource(sourceId: string): Promise<void>;
  // Memory
  /** Saved memories, newest first; with a query, the best full-text matches. */
  listMemories(query?: string): Promise<MemoryFact[]>;
  /** Adds a memory written by the user, or edits one (`id`). */
  saveMemory(input: MemoryInput, id?: number): Promise<MemoryFact>;
  deleteMemory(id: number): Promise<void>;
  clearMemories(): Promise<void>;
  /** Reverts what a memory card in an agent's chat did (removes a saved fact, restores an updated or forgotten one). */
  undoMemory(botId: string, messageId: string): Promise<void>;
  /** Available in Electron; native controls remain on other platforms and the legacy renderer. */
  windowControls?: {
    getState(): Promise<WindowControlsState>;
    /** Opening grows the window upward to fit the window bar; resolves false when it can't grow (maximized or no room above). */
    setBarOpen(open: boolean): Promise<boolean>;
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    close(): Promise<void>;
    onState(listener: (state: WindowControlsState) => void): () => void;
  };
  /** Windows title bar overlay: the color behind the native window buttons (dimmed while a dialog is open). */
  setTitleBarColor(color: string): Promise<void>;
  // Agent sandbox runtime (setup wizard)
  /** Read-only dependency check. `startVms` (Windows) first starts Relay's relay-sandbox distro, like sandboxStartVm. */
  getSandboxChecklist(options?: { startVms?: boolean }): Promise<SandboxChecklist>;
  /**
   * Starts an install action; its progress arrives as 'sandbox-install' events. Executes by default in development;
   * RELAY_SANDBOX_INSTALL=dry-run previews without changes. Steps with `consent` (the docker group) are refused unless it's passed.
   */
  runSandboxInstall(actionId: SandboxActionId, options?: SandboxInstallOptions): Promise<SandboxInstallStart>;
  cancelSandboxInstall(runId: string): Promise<void>;
  /** The saved run, reconciled (restart or sign-in → resumed; a step left running → INTERRUPTED). Null when there's none. */
  sandboxGetState(): Promise<SandboxSetupSaved | null>;
  /** Re-checks, marks steps detection now sees as ok, removes relaunch hooks and says which step is next. */
  sandboxResume(): Promise<SandboxResumeResult>;
  /** "Start over": forgets the saved run (finished installs stay). */
  sandboxDiscardRun(): Promise<void>;
  /** Relay's own runtime (default) or the user's Docker Desktop (only if installed; confirm its licence first). */
  sandboxChooseEngine(engine: SandboxEngine): Promise<SandboxChecklist>;
  /** Q4/Q5 switches, open pending a product decision: Linux rootless vs rootful-sysbox, macOS Lima vs microsandbox. */
  sandboxSetPreferences(patch: Partial<Pick<SandboxPreferences, 'linuxMode' | 'macEngine'>>): Promise<SandboxPreferences>;
  /** Windows "Starting Linux…": boots relay-sandbox (90 s), keeps it running while Relay is open, then checks inside. */
  sandboxStartVm(): Promise<SandboxStartVmResult>;
  /** The exact commands behind an action, for the consent card. */
  sandboxGetCommands(actionId: SandboxActionId): Promise<SandboxCommandPreview>;
  /** The final probe-box test. Only describes the commands unless installs are live. */
  sandboxRunTest(): Promise<SandboxTestResult>;
  sandboxSetup(options?: SandboxInstallOptions): Promise<SandboxSetupProgress>;
  sandboxSetupStatus(): Promise<SandboxSetupProgress | null>;
  sandboxAvailable(): Promise<boolean>;
  onEvent(listener: (event: AppEvent) => void): () => void;
}

export type RoutineTrigger =
  | { type: 'cron'; expression: string; timezone: string }
  | { type: 'interval'; minutes: number }
  | { type: 'once'; at: number }
  | { type: 'webhook' };
export interface RoutineInput { name: string; prompt: string; trigger: RoutineTrigger; enabled: boolean }
export interface RoutineRun {
  id: string; source: 'schedule' | 'test' | 'webhook'; startedAt: number; finishedAt?: number;
  status: 'running' | 'done' | 'error' | 'stopped' | 'skipped'; detail?: string; sessionId?: string;
}
export interface Routine extends RoutineInput {
  id: string; botId: string; createdAt: number; updatedAt: number; nextRunAt?: number; runs: RoutineRun[];
  unreadRuns?: number;
  pauseReason?: string;
}
