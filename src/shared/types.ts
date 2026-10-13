// Types shared by the main process (coordinator, adapters, store) and the renderer.

export const AVATAR_SHAPES = ['blob', 'cloud', 'square', 'sparkle', 'clover', 'heart', 'flower', 'teardrop', 'tablet', 'wedge', 'house', 'star', 'hex'] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];

// Order and names match Grok Bot's avatar editor swatches.
export const AVATAR_COLORS = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'violet', 'magenta', 'gray'] as const;
export type AvatarColor = (typeof AVATAR_COLORS)[number];

/** A custom avatar color as `#rrggbb`. */
export type HexColor = `#${string}`;
export interface AvatarSpec { shape: AvatarShape; color: AvatarColor | HexColor }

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
  'codex': { title: 'Codex', kind: 'agent', description: 'Local Codex agent via app-server. Uses your Codex sign-in.' },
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
  /** `${sourceId}/${skillFolder}` */
  key: string;
  sourceId: string;
  sourceLabel: string;
  name: string;
  description: string;
  trusted: boolean;
  license?: string;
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

export type PermissionMode = 'standard' | 'read-only';
export interface RoleTemplate {
  id: string;
  title: string;
  instructions: string;
  defaultSkills: string[];
  preferredRuntime?: RuntimeKind;
  preferredModel?: string;
  permissions: PermissionMode;
  handoffTargets: string[];
  builtIn?: boolean;
  adHoc?: boolean;
}
export type RoleInput = Omit<RoleTemplate, 'id' | 'builtIn' | 'adHoc'>;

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
  /** Configuration fingerprint prevents resuming a thread with stale role or permissions. */
  configuration: string;
  checkpoint: TaskCheckpoint;
  /** Bounded excerpts, explicitly not a generated summary. */
  carryover: string;
  compactedAt?: number;
  inputTokens?: number;
  contextWindow?: number;
  historyLimited?: boolean;
}

export interface Bot {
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
  status: BotStatus;
  /** Enabled skill ids from the library (max MAX_AGENT_SKILLS). */
  skills?: string[];
  skillSuggestions?: SkillSuggestion[];
  skillScout?: SkillScoutStatus;
  unread: boolean;
  createdAt: number;
  lastActivityAt: number;
}

export type MessageRole = 'user' | 'assistant' | 'event' | 'tool' | 'approval' | 'error' | 'skill' | 'ui';

/** An interactive view an agent rendered (Intelligent UI). Shown in a sandboxed iframe served from relay-ui://widget/<message id>. */
export interface UiView { title: string; html: string; css?: string; js?: string; height?: number }

/** An agent's proposal to save a new skill or change one; resolved from the chat card or the Skills tab. */
export interface SkillProposalInfo { skillId: string; name: string; kind: 'new' | 'update'; status: 'pending' | 'approved' | 'discarded' }

export interface ToolInfo { name: string; detail: string; status: 'running' | 'done' | 'error'; output?: string }
export interface ApprovalInfo { requestId: string; title: string; detail: string; status: 'pending' | 'approved' | 'denied' | 'expired' }

export interface Message {
  id: string;
  botId: string;
  role: MessageRole;
  text: string;
  createdAt: number;
  sessionId?: string;
  runId?: string;
  streaming?: boolean;
  tool?: ToolInfo;
  approval?: ApprovalInfo;
  skill?: SkillProposalInfo;
  ui?: UiView;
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
  /** 'suggest': agents propose skills for the user to add. 'auto-trusted': skills from trusted sources are added automatically. */
  skillAutonomy: 'suggest' | 'auto-trusted';
  /** Agents may answer with interactive views (charts, calculators, explorable diagrams). */
  intelligentUi: boolean;
  accent: 'bot' | 'blue';
  spellcheck: boolean;
  userName: string;
}

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint?: boolean;
}
export interface McpConnectionInput {
  name: string;
  transport: 'http' | 'stdio';
  url?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  enabled: boolean;
}
export interface McpCredentials {
  headers: Record<string, string>;
  env: Record<string, string>;
}
export interface McpConnection extends McpConnectionInput {
  id: string;
  hasCredentials: boolean;
  status: 'untested' | 'connecting' | 'connected' | 'error' | 'disabled';
  detail?: string;
  tools: McpToolInfo[];
}

export interface AppState {
  mcpConnections: McpConnection[];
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
}

export type AppEvent =
  | { type: 'mcp-connections'; connections: McpConnection[] }
  | { type: 'roles'; roles: RoleTemplate[] }
  | { type: 'bot'; bot: Bot }
  | { type: 'bot-removed'; botId: string }
  | { type: 'message'; message: Message }
  | { type: 'message-delta'; botId: string; messageId: string; delta: string }
  | { type: 'providers'; providers: AppState['providers'] }
  | { type: 'runtimes'; runtimes: AppState['runtimes'] }
  | { type: 'accounts'; accounts: AppState['accounts'] }
  | { type: 'skills'; skills: SkillInfo[] }
  | { type: 'skill-sources'; sources: SkillSource[] }
  | { type: 'settings'; settings: Settings };

export interface ProviderTestResult { ok: boolean; detail: string; models?: string[] }

/** The API exposed to the renderer through the preload bridge. */
export interface RelayApi {
  saveMcpConnection(input: McpConnectionInput, id?: string, credentials?: McpCredentials | null): Promise<McpConnection>;
  testMcpConnection(id: string): Promise<void>;
  removeMcpConnection(id: string): Promise<void>;
  setAgentMcpConnection(botId: string, id: string, enabled: boolean): Promise<void>;
  deleteRole(roleId: string): Promise<void>;
  saveRole(input: RoleInput, id?: string): Promise<RoleTemplate>;
  assignRole(botId: string, roleId: string | null): Promise<Bot>;
  getState(): Promise<AppState>;
  createBot(init?: Partial<Pick<Bot, 'name' | 'runtime' | 'avatar'>>): Promise<Bot>;
  updateBot(botId: string, patch: Partial<Omit<Bot, 'id' | 'createdAt'>>): Promise<Bot>;
  deleteBot(botId: string): Promise<void>;
  markRead(botId: string): Promise<void>;
  sendPrompt(botId: string, text: string): Promise<void>;
  interrupt(botId: string): Promise<void>;
  resetSession(botId: string): Promise<void>;
  startTask(botId: string, carryContext: boolean): Promise<void>;
  switchTask(botId: string, sessionId: string): Promise<void>;
  saveTaskContext(botId: string, title: string, checkpoint: TaskCheckpoint, memoryNotes: string): Promise<void>;
  respondApproval(botId: string, requestId: string, approve: boolean): Promise<void>;
  updateProvider(kind: ProviderKind, patch: Partial<Pick<ProviderConfig, 'baseUrl' | 'protocol' | 'defaultModel' | 'authMode'>>): Promise<void>;
  refreshAccounts(): Promise<AppState['accounts']>;
  /** Opens the ChatGPT sign-in page in the browser and resolves when sign-in finishes. */
  signInOpenAI(): Promise<AccountStatus>;
  signOutOpenAI(): Promise<AccountStatus>;
  setProviderKey(kind: ProviderKind, key: string | null): Promise<void>;
  testProvider(kind: ProviderKind): Promise<ProviderTestResult>;
  detectRuntimes(): Promise<AppState['runtimes']>;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  chooseDirectory(): Promise<string | null>;
  // Skills
  getSkillCatalog(refresh?: boolean): Promise<CatalogEntry[]>;
  readSkill(skillId: string): Promise<SkillDetail>;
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
  discardSkillDraft(skillId: string): Promise<void>;
  addSkillSource(repo: string, path?: string): Promise<SkillSource>;
  removeSkillSource(sourceId: string): Promise<void>;
  onEvent(listener: (event: AppEvent) => void): () => void;
}
