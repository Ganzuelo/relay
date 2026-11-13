// Sample data for opening the new renderer in a plain browser (no Electron preload). Design and layout work only:
// every other call rejects, apart from the two switches, sending, and the project, agent and settings calls (noted below), so nothing here can be mistaken for a working feature.
import type { AppEvent, AppState, Bot, Message, NewAgentInit, Project, ProjectGit, ProviderConfig, ProviderKind, QueueCommand, RelayApi, RoleTemplate, RuntimeKind, RuntimeModel } from '../../shared/types';

const now = Date.now();
const session = (id: string, title: string, projectId?: string, minutesAgo = 0) => ({ id, title, createdAt: now - minutesAgo * 60_000, configuration: '', carryover: '', projectId,
  checkpoint: { objective: '', decisions: '', files: '', completed: '', remaining: '' } });

// Luna's current task, covering what the conversation view draws: day separators, user messages, a markdown reply,
// tool runs (with output, one failed), a remembered and a pending approval. Luna is waiting on the pending one.
const minutes = (n: number) => now - n * 60_000;
const lunaMessages: Message[] = ([
  { id: 'l1', role: 'user', createdAt: minutes(26 * 60), text: 'The due date picker on new bills jumps back a month when I pick the 31st. Can you fix it?' },
  { id: 'l2', role: 'assistant', runId: 'r1', createdAt: minutes(26 * 60 - 0.2), text: 'Looking at it. The picker builds the date with `setMonth`, which **overflows** in short months:\n\n- 31 January plus one month becomes 3 March\n- the form then snaps back to the month before\n\nI\'ll check the tests first.' },
  { id: 'l3', role: 'tool', runId: 'r1', createdAt: minutes(26 * 60 - 0.5), tool: { name: 'Bash', detail: 'npm test -- dueDate', status: 'done', output: ' FAIL  src/bills/dueDate.test.ts\n  ✕ keeps the 31st in a 30-day month (4 ms)\n\n  Expected: 2026-04-30\n  Received: 2026-05-01\n\nTests: 1 failed, 11 passed, 12 total' } },
  { id: 'l4', role: 'tool', runId: 'r1', createdAt: minutes(26 * 60 - 0.7), tool: { name: 'Read', detail: 'src/bills/dueDate.ts', status: 'done', output: 'export function nextDue(date: Date) {\n  const next = new Date(date);\n  next.setMonth(next.getMonth() + 1);\n  return next;\n}' } },
  { id: 'l5', role: 'tool', runId: 'r1', createdAt: minutes(26 * 60 - 1.1), tool: { name: 'Edit', detail: 'src/bills/dueDate.ts', status: 'done' } },
  { id: 'l6', role: 'assistant', runId: 'r1', createdAt: minutes(26 * 60 - 1.4), text: 'Fixed. `nextDue` now clamps to the last day of the month:\n\n```ts\nconst last = new Date(y, m + 2, 0).getDate();\nreturn new Date(y, m + 1, Math.min(day, last));\n```\n\nThe failing test passes now.' },
  { id: 'l7', role: 'user', createdAt: minutes(7), text: 'Nice. Check the Linear issue is the same bug, run the full suite and commit it.' },
  { id: 'l8', role: 'approval', runId: 'r2', createdAt: minutes(6.8), approval: { requestId: 'q1', title: 'Luna wants to use Linear: get_issue', detail: '{ "id": "TRK-142" }', status: 'approved', canRemember: true, remembered: true } },
  { id: 'l9', role: 'tool', runId: 'r2', createdAt: minutes(6.6), tool: { name: 'mcp__relay__call_app_tool', detail: '{"tool":"get_issue","name":"Linear"}', status: 'done', output: 'TRK-142 · Due date picker skips months · Todo' } },
  { id: 'l10', role: 'tool', runId: 'r2', createdAt: minutes(6.3), tool: { name: 'Bash', detail: 'npm run lint', status: 'error', output: 'src/bills/dueDate.ts\n  14:9  error  \'last\' is never reassigned. Use \'const\' instead  prefer-const\n\n✖ 1 problem (1 error, 0 warnings)' } },
  { id: 'l11', role: 'tool', runId: 'r2', createdAt: minutes(6), tool: { name: 'Bash', detail: 'npm test', status: 'done', output: 'Test Files  31 passed (31)\n     Tests  214 passed (214)\n  Duration  4.82s' } },
  { id: 'l12', role: 'assistant', runId: 'r2', createdAt: minutes(5.6), text: 'TRK-142 is the same bug. I fixed the lint error and all **214** tests pass. Committing needs your OK.' },
  { id: 'l13', role: 'approval', runId: 'r2', createdAt: minutes(5.5), approval: { requestId: 'q2', title: 'Luna wants to run a command', detail: 'git commit -am "Keep the day when a due date moves into a shorter month (TRK-142)"', status: 'pending' } },
] as Omit<Message, 'botId' | 'sessionId'>[]).map(m => ({ ...m, botId: 'a1', sessionId: 's1' }));

// Roles for the New agent form: one prefers a runtime and model, and they cover all three permission modes.
const roles: RoleTemplate[] = [
  { id: 'r1', title: 'Software Engineer', instructions: 'Writes and fixes production code. Keeps changes small and covered by tests.', defaultSkills: [], permissions: 'standard', handoffTargets: ['Reviewer'], builtIn: true },
  { id: 'r2', title: 'Reviewer', instructions: 'Reviews changes for correctness and clarity. Never edits code itself.', defaultSkills: [], permissions: 'read-only', handoffTargets: [], preferredRuntime: 'claude-code', preferredModel: 'claude-opus-5-5', builtIn: true },
  { id: 'r3', title: 'Researcher', instructions: 'Finds and compares sources, then writes a short summary with links.', defaultSkills: [], permissions: 'auto', handoffTargets: [], builtIn: true },
];

const sample = {
  // Some saved memories, so Settings shows the count and Delete all (which rejects here).
  notifications: [], tickets: [], routines: [], sshConnections: [], roles, skills: [], skillSources: [], messages: { a1: lunaMessages }, memoryCount: 14,
  projects: [
    // A folderTrust marks a trusted folder in the preview; Homelab is untrusted so the New task form shows the trust step.
    { id: 'p1', name: 'Tracker', path: 'C:/Projects/tracker', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'blue', pinned: true, lastActivityAt: now, createdAt: now, integrationBranch: 'main', folderTrust: { preview: true } },
    { id: 'p2', name: 'Relay', path: 'C:/Projects/relay', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'green', pinned: false, lastActivityAt: now - 1, createdAt: now, folderTrust: { preview: true } },
    { id: 'p3', name: 'Homelab', path: 'C:/Projects/homelab', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'violet', pinned: false, lastActivityAt: now - 2, createdAt: now },
  ],
  bots: [
    // Luna is the primary agent (not deletable) and remembered Linear's get_issue in the approval above.
    { id: 'a1', name: 'Luna', label: 'Software Engineer', role: roles[0], permissions: 'standard', runtime: 'codex', model: 'gpt-sol-6.1', status: 'waiting', unread: false, avatar: { shape: 'square', color: 'blue' }, createdAt: now, lastActivityAt: now,
      mcpConnectionIds: ['m1', 'm2'], appGrants: { m1: ['get_issue', 'list_issues'] },
      activeSessionId: 's1', sessions: [session('s1', 'Fix bill due date selection', 'p1'), session('s2', 'Add recurring bills', 'p1', 200)] },
    { id: 'a2', name: 'Maryjane', label: 'Reviewer', role: roles[1], permissions: 'read-only', runtime: 'claude-code', model: 'claude-opus-5-5', status: 'waiting', unread: true, avatar: { shape: 'circle', color: 'orange' }, createdAt: now, lastActivityAt: now - 1,
      activeSessionId: 's3', sessions: [session('s3', 'Review the permissions engine', 'p2', 12)] },
    { id: 'a3', name: 'Ares', label: 'Researcher', role: roles[2], permissions: 'auto', runtime: 'claude-code', status: 'idle', unread: false, avatar: { shape: 'diamond', color: 'violet' }, createdAt: now, lastActivityAt: now - 2,
      instructions: 'Cite every source. Prefer primary documentation over blog posts.', mcpConnectionIds: ['m1'],
      activeSessionId: 's4', sessions: [session('s4', 'Compare sandbox options', undefined, 3000)] },
  ],
  mcpConnections: [
    { id: 'm1', name: 'Linear', transport: 'http', enabled: true, hasCredentials: true, status: 'connected', tools: [] },
    { id: 'm2', name: 'GitHub', transport: 'http', enabled: true, hasCredentials: true, status: 'error', detail: 'Sign in again', tools: [] },
    { id: 'm3', name: 'Context7', transport: 'http', enabled: false, hasCredentials: false, status: 'disabled', tools: [] },
  ],
  // ChatGPT is connected and Claude isn't signed in, so the runtime lists show both a ready and an unavailable choice.
  // Claude has an API key saved (account mode, so it isn't used), so Settings shows a saved and a missing key.
  providers: {
    openai: { kind: 'openai', authMode: 'account', hasKey: false, status: 'unconfigured' }, anthropic: { kind: 'anthropic', authMode: 'account', hasKey: true, status: 'untested' },
    xai: { kind: 'xai', hasKey: false, status: 'unconfigured' }, muse: { kind: 'muse', hasKey: false, status: 'unconfigured' },
  },
  runtimes: { codex: { available: true, version: 'codex-cli 0.98.0' }, claudeCode: { available: true, version: '2.4.1 (Claude Code)' } },
  accounts: {
    openai: { signedIn: true, planEnabled: true, email: 'you@example.com', plan: 'Plus', registrationId: 'g1', registrations: [{ id: 'g1', label: 'you@example.com', signedIn: true }] },
    anthropic: { signedIn: false },
  },
  settings: {
    userName: 'Josh', userOrg: 'Preview data', userAvatar: { color: '#3b6fd4' }, theme: 'dark', onboarded: true, primaryAgentId: 'a1',
    fontFamily: '', spellcheck: true, notificationSound: true, captureShortcut: 'CommandOrControl+Shift+K', memory: true, intelligentUi: true,
    skillAutonomy: 'suggest', primaryDelegation: true, taskCollaboration: 'authorized-task',
  },
} as unknown as AppState;

// The two switches in the shell (theme, plugin on/off) work on the sample data so their states can be looked at.
let state = sample;
const listeners = new Set<(event: AppEvent) => void>();
const emit = (event: AppEvent) => { for (const listener of listeners) listener(event); };

const putBot = (bot: Bot) => { state = { ...state, bots: state.bots.map(b => (b.id === bot.id ? bot : b)) }; emit({ type: 'bot', bot }); };
function putMessage(message: Message) {
  const list = state.messages[message.botId] ?? [];
  const known = list.some(m => m.id === message.id);
  state = { ...state, messages: { ...state.messages, [message.botId]: known ? list.map(m => (m.id === message.id ? message : m)) : [...list, message] } };
  emit({ type: 'message', message });
}
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A short fake turn: the user's message, a tool run, then a reply streamed in small pieces. */
async function scriptedTurn(botId: string, text: string) {
  const bot = () => state.bots.find(b => b.id === botId)!;
  const base = { botId, sessionId: bot().activeSessionId, runId: crypto.randomUUID() };
  putMessage({ ...base, id: crypto.randomUUID(), role: 'user', text, createdAt: Date.now() });
  putBot({ ...bot(), status: 'working' });
  await pause(1500);
  const tool: Message = { ...base, id: crypto.randomUUID(), role: 'tool', text: '', createdAt: Date.now(), tool: { name: 'Bash', detail: 'git status --short', status: 'running' } };
  putMessage(tool);
  await pause(1500);
  putMessage({ ...tool, tool: { ...tool.tool!, status: 'done', output: ' M src/bills/dueDate.ts\n M src/bills/dueDate.test.ts' } });
  await pause(600);
  const reply: Message = { ...base, id: crypto.randomUUID(), role: 'assistant', text: '', createdAt: Date.now(), streaming: true };
  putMessage(reply);
  const words = `This is the browser preview, so nothing ran. You wrote: “${text.slice(0, 200)}”.\n\nIn the app, **${bot().name}** would answer here, streaming like this.`.split(/(?<= )/);
  let sent = '';
  for (const word of words) {
    await pause(60);
    sent += word;
    state = { ...state, messages: { ...state.messages, [botId]: state.messages[botId].map(m => (m.id === reply.id ? { ...m, text: sent } : m)) } };
    emit({ type: 'message-delta', botId, messageId: reply.id, delta: word });
  }
  putMessage({ ...reply, text: sent, streaming: false });
  putBot({ ...bot(), status: 'idle' });
}

// Tracker's Git, so the Recent Git activity card has something to draw. Other sample projects reject (the error
// state); projects added in the preview are plain folders (the "not a Git repository" state).
const trackerGit: ProjectGit = {
  repo: true, current: 'fix/due-date-overflow', base: 'main', uncommitted: 2, branchCount: 3,
  remote: { url: 'https://github.com/example/tracker', label: 'example/tracker', github: true },
  branches: [
    { name: 'fix/due-date-overflow', current: true, relayTask: false, ahead: 3, behind: 1, last: { hash: 'a41c9e2', subject: 'Keep the day when a due date moves into a shorter month', author: 'Luna', at: minutes(6) } },
    { name: 'main', current: false, relayTask: false, last: { hash: '7d02b1f', subject: 'Merge recurring bills', author: 'Josh', at: minutes(60 * 5) } },
  ],
  recent: [
    { hash: 'a41c9e2', subject: 'Keep the day when a due date moves into a shorter month', author: 'Luna', at: minutes(6) },
    { hash: '3be7710', subject: 'Add a failing test for the 31st in 30-day months', author: 'Luna', at: minutes(26 * 60) },
    { hash: 'f0c2d48', subject: 'Show the due date in the bill list', author: 'Josh', at: minutes(30 * 60) },
    { hash: '7d02b1f', subject: 'Merge recurring bills', author: 'Josh', at: minutes(60 * 5) },
    { hash: 'c9a3e05', subject: 'Recurring bills: weekly and monthly schedules', author: 'Maryjane', at: minutes(60 * 50) },
    { hash: '18be6f3', subject: 'Store amounts in cents', author: 'Josh', at: minutes(60 * 80) },
    { hash: '0e44a7c', subject: 'First bill form', author: 'Josh', at: minutes(60 * 120) },
  ],
};
const added = new Set<string>();
let folders = 0;
const putProjects = (projects: Project[]) => { state = { ...state, projects }; emit({ type: 'projects', projects }); };
const project = (id: string) => { const p = state.projects.find(x => x.id === id); if (!p) throw new Error('Project not found.'); return p; };
const busy = (bot: Bot) => bot.status === 'working' || bot.status === 'waiting';

/** Adding projects and starting project tasks, enough to walk through both forms. The native trust dialog can't be shown, so trust is granted. */
const projectCalls: Partial<Record<keyof RelayApi, unknown>> = {
  chooseDirectory: async () => `C:/Projects/sample-app${++folders > 1 ? `-${folders}` : ''}`,
  listProjects: async () => state.projects.map(p => ({ ...p, folderMissing: false, folderTrustValid: !!p.folderTrust })),
  createProject: async (input: Pick<Project, 'name' | 'path' | 'instructions' | 'instructionFilePolicy'>) => {
    await pause(500);
    if (state.projects.some(p => p.path === input.path)) throw new Error('Error invoking remote method \'createProject\': Error: This folder is already a project.');
    const created = { icon: 'folder', color: 'black', ...input, id: crypto.randomUUID(), pinned: false, createdAt: Date.now(), lastActivityAt: Date.now(), folderTrust: { preview: true } } as unknown as Project;
    added.add(created.id);
    putProjects([...state.projects, created]);
    return created;
  },
  confirmProjectTrust: async (id: string) => {
    const trusted = { ...project(id), folderTrust: { preview: true }, folderTrustRevision: crypto.randomUUID() } as unknown as Project;
    putProjects(state.projects.map(p => (p.id === id ? trusted : p)));
    return trusted;
  },
  projectGit: async (id: string) => {
    await pause(600);
    if (id === 'p1') return trackerGit;
    if (added.has(id)) return { repo: false, uncommitted: 0, branches: [], branchCount: 0, recent: [] };
    throw new Error('Error invoking remote method \'projectGit\': Error: projectGit needs the Relay app; this is the browser preview.');
  },
  // The same refusals as the main process, then a fresh task on the agent bound to the project.
  startProjectTask: async (projectId: string, botId: string) => {
    const p = project(projectId);
    if (!p.folderTrust) throw new Error(`Trust the ${p.name} folder first, from the project's Folder access.`);
    const bot = state.bots.find(b => b.id === botId)!;
    if (busy(bot)) throw new Error('Error invoking remote method \'startProjectTask\': Error: Stop this agent before changing tasks or context.');
    const task = { ...session(crypto.randomUUID(), 'New task', projectId), trustedProjectId: projectId };
    putBot({ ...bot, activeSessionId: task.id, sessions: [task, ...(bot.sessions ?? [])] });
    putProjects(state.projects.map(x => (x.id === projectId ? { ...x, lastActivityAt: Date.now() } : x)));
    return { sessionId: task.id };
  },
};

const MODELS: Partial<Record<RuntimeKind, RuntimeModel[]>> = {
  'claude-code': [{ value: 'claude-opus-5-5', label: 'Claude Opus 5.5', description: 'Most capable, for hard and long tasks.', aliases: ['opus'] }, { value: 'claude-sonnet-5', label: 'Claude Sonnet 5', description: 'Fast and capable for everyday work.', aliases: ['sonnet'] }],
  'codex': [{ value: 'gpt-sol-6.1', label: 'GPT Sol 6.1', description: 'The default Codex model.' }, { value: 'gpt-sol-6.1-mini', label: 'GPT Sol 6.1 mini', description: 'Quicker and lighter.' }],
};
MODELS.anthropic = MODELS['claude-code'];
MODELS.openai = MODELS.codex;

const agent = (id: string) => { const b = state.bots.find(x => x.id === id); if (!b) throw new Error('Agent not found'); return b; };
const nameTaken = (name: string) => state.projects.some(p => p.name.toLowerCase() === name.trim().toLowerCase());
const remote = (call: string, message: string) => new Error(`Error invoking remote method '${call}': Error: ${message}`);

/** Creating, editing and deleting agents, with the main process's refusals, so New agent and Details can be walked through. */
const agentCalls: Partial<Record<keyof RelayApi, unknown>> = {
  listModels: async (runtime: RuntimeKind) => { await pause(400); return { ok: true, models: MODELS[runtime] ?? [] }; },
  createBot: async (init: NewAgentInit) => {
    await pause(500);
    const name = init.name?.trim().slice(0, 40) || 'New Agent';
    if (nameTaken(name)) throw remote('createBot', 'An agent cannot have the same name as a project.');
    const role = init.roleId ? state.roles.find(r => r.id === init.roleId) : undefined;
    if (init.roleId && !role) throw remote('createBot', 'Role not found');
    const id = crypto.randomUUID();
    const task = session(crypto.randomUUID(), 'New task');
    // The role is applied up front, then an explicit runtime or model wins over its preferences.
    const created: Bot = {
      id, name, label: role?.title ?? '', role: role && { ...role }, permissions: role?.permissions ?? 'standard',
      avatar: init.avatar ?? { shape: 'circle', color: 'blue' }, runtime: init.runtime ?? role?.preferredRuntime ?? 'claude-code',
      model: init.model ?? role?.preferredModel, status: 'idle', unread: false, createdAt: Date.now(), lastActivityAt: Date.now(),
      activeSessionId: task.id, sessions: [task],
    };
    state = { ...state, bots: [created, ...state.bots], messages: { ...state.messages, [id]: [] } };
    emit({ type: 'bot', bot: created });
    putMessage({ id: crypto.randomUUID(), botId: id, sessionId: task.id, role: 'event', text: `${name} is ready.`, createdAt: Date.now() });
    return created;
  },
  updateBot: async (botId: string, patch: Partial<Bot>) => {
    await pause(300);
    const bot = agent(botId);
    if (patch.name !== undefined && nameTaken(patch.name)) throw remote('updateBot', 'An agent cannot have the same name as a project.');
    const config = (['label', 'runtime', 'model', 'instructions', 'permissions', 'cwd'] as const).some(k => k in patch && patch[k] !== bot[k]);
    if (config && busy(bot)) throw remote('updateBot', 'Stop this agent before changing its configuration.');
    let next: Bot = { ...bot, ...patch };
    // A label naming a saved role applies it; another label is an ad hoc role; empty removes the role.
    if (patch.label !== undefined && patch.label.trim() !== bot.label.trim()) {
      const title = patch.label.trim();
      if (title.length > 80) throw remote('updateBot', 'Role titles must be 80 characters or fewer.');
      const role = state.roles.find(r => r.title.toLowerCase() === title.toLowerCase());
      next = { ...next, label: role?.title ?? title, role: role ? { ...role } : undefined, permissions: patch.permissions ?? role?.permissions ?? bot.permissions };
    }
    if (patch.runtime && patch.runtime !== bot.runtime && !('model' in patch)) next.model = undefined;
    putBot(next);
    return next;
  },
  deleteBot: async (botId: string) => {
    await pause(300);
    const bot = agent(botId);
    if (state.settings.primaryAgentId === botId) throw remote('deleteBot', `Choose a different primary agent before deleting ${bot.name}.`);
    const messages = { ...state.messages };
    delete messages[botId];
    state = { ...state, bots: state.bots.filter(b => b.id !== botId), messages };
    emit({ type: 'bot-removed', botId });
  },
  setAgentMcpConnection: async (botId: string, id: string, enabled: boolean) => {
    const bot = agent(botId);
    if (busy(bot)) throw remote('setAgentMcpConnection', 'Stop this agent before changing tasks or context.');
    const ids = new Set(bot.mcpConnectionIds ?? []);
    if (enabled) ids.add(id); else ids.delete(id);
    const appGrants = { ...bot.appGrants };
    // Turning a plugin off forgets its always-allowed tools, as the main process does.
    if (!enabled) delete appGrants[id];
    putBot({ ...bot, mcpConnectionIds: [...ids], appGrants });
  },
  resetAppGrants: async (botId: string, connectionId: string) => {
    const bot = agent(botId);
    const appGrants = { ...bot.appGrants };
    delete appGrants[connectionId];
    putBot({ ...bot, appGrants });
  },
};

const putProviders = (providers: AppState['providers']) => { state = { ...state, providers }; emit({ type: 'providers', providers }); };

/**
 * Enough of Settings to walk it: checking runtimes and sign-in (the samples come back unchanged), switching a
 * provider between account and API key, saving, testing and removing a fake key, and choosing the primary agent.
 * Signing in or out of ChatGPT, provider defaults and clearing memories still reject.
 */
const settingsCalls: Partial<Record<keyof RelayApi, unknown>> = {
  detectRuntimes: async () => { await pause(600); return state.runtimes; },
  refreshAccounts: async () => { await pause(600); return state.accounts; },
  updateProvider: async (kind: ProviderKind, patch: Partial<ProviderConfig>) => {
    if (Object.keys(patch).some(k => k !== 'authMode')) throw remote('updateProvider', 'Only the sign-in method changes in the browser preview.');
    putProviders({ ...state.providers, [kind]: { ...state.providers[kind], authMode: patch.authMode } });
  },
  setProviderKey: async (kind: ProviderKind, key: string | null) => {
    await pause(300);
    putProviders({ ...state.providers, [kind]: { ...state.providers[kind], hasKey: !!key, status: key ? 'untested' : 'unconfigured', statusDetail: undefined } });
  },
  testProvider: async (kind: ProviderKind) => {
    await pause(700);
    const p = state.providers[kind];
    const result = p.hasKey ? { ok: true, detail: 'Preview: no request was sent.' } : { ok: false, detail: 'No API key saved.' };
    putProviders({ ...state.providers, [kind]: { ...p, status: result.ok ? 'ok' : 'error', statusDetail: result.detail } });
    return result;
  },
  setPrimaryAgent: async (botId: string) => {
    await pause(200);
    agent(botId);
    state = { ...state, settings: { ...state.settings, primaryAgentId: botId, primaryIntroSeen: true } };
    emit({ type: 'settings', settings: state.settings });
  },
};

export const mockBridge = new Proxy({} as RelayApi, {
  get(_target, name) {
    if (name === 'getState') return async () => state;
    if (typeof name === 'string' && name in projectCalls) return projectCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in agentCalls) return agentCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in settingsCalls) return settingsCalls[name as keyof RelayApi];
    if (name === 'onEvent') return (listener: (event: AppEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
    if (name === 'updateSettings') return async (patch: Partial<AppState['settings']>) => {
      state = { ...state, settings: { ...state.settings, ...patch } };
      emit({ type: 'settings', settings: state.settings });
    };
    if (name === 'saveMcpConnection') return async (input: { enabled: boolean }, id?: string) => {
      state = { ...state, mcpConnections: state.mcpConnections.map(c => (c.id === id ? { ...c, enabled: input.enabled, status: input.enabled ? 'connected' : 'disabled' } : c)) };
      emit({ type: 'mcp-connections', connections: state.mcpConnections });
      return state.mcpConnections.find(c => c.id === id)!;
    };
    // Sending works on the sample data so the composer and queue can be tried: a busy agent queues the message,
    // an idle one "answers" with a short scripted turn. "Steer" and delete on the queue count as sending.
    if (name === 'submitPrompt' || name === 'sendPrompt') return async (botId: string, text: string) => {
      const bot = state.bots.find(b => b.id === botId)!;
      if (name === 'submitPrompt' && (bot.status === 'working' || bot.status === 'waiting')) {
        putBot({ ...bot, queue: [...(bot.queue ?? []), { id: crypto.randomUUID(), botId, text, mentions: [], sessionId: bot.activeSessionId ?? '', configuration: '', createdAt: Date.now() }] });
      } else void scriptedTurn(botId, text);
    };
    if (name === 'queueCommand') return async (botId: string, command: QueueCommand) => {
      const bot = state.bots.find(b => b.id === botId)!;
      const item = 'id' in command ? bot.queue?.find(q => q.id === command.id) : undefined;
      if (!item || (command.action !== 'delete' && command.action !== 'send-now')) throw new Error(`Only Steer and delete work on the queue in the browser preview.`);
      putBot({ ...bot, queue: bot.queue!.filter(q => q.id !== item.id) });
      if (command.action === 'send-now') {
        // Steering ends the current turn: an approval still waiting expires.
        for (const m of state.messages[botId] ?? []) if (m.approval?.status === 'pending') putMessage({ ...m, approval: { ...m.approval, status: 'expired' } });
        void scriptedTurn(botId, item.text);
      }
    };
    return async () => { throw new Error(`${String(name)} needs the Relay app; this is the browser preview.`); };
  },
});
