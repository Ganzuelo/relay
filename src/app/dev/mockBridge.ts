// Sample data for opening the new renderer in a plain browser (no Electron preload). Design and layout work only:
// every other call rejects, apart from the two switches, sending, and the project, agent and settings calls (noted below), so nothing here can be mistaken for a working feature.
import type { AppEvent, AppState, Bot, MemoryFact, MemoryInput, Message, NewAgentInit, Project, ProjectGit, ProviderConfig, ProviderKind, QueueCommand, RelayApi, RoleTemplate, RuntimeKind, RuntimeModel } from '../../shared/types';
import { withPinnedAgent, withoutPinnedAgent } from '../../shared/sidebarOrder';
import { choiceOptions, greeting, modelFamilies, pendingChoice, PICK_AN_OPTION, roleDone, roleQuestion, versionQuestion } from '../../shared/onboarding';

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
  { id: 'l12-memory', role: 'memory', runId: 'r2', createdAt: minutes(5.55), text: 'Use existing shadcn components for UI changes.', memory: { action: 'saved', factId: 42, content: 'Use existing shadcn components for UI changes.', category: 'preference' } },
  { id: 'l13', role: 'approval', runId: 'r2', createdAt: minutes(5.5), approval: { requestId: 'q2', title: 'Luna wants to run a command', detail: 'git commit -am "Keep the day when a due date moves into a shorter month (TRK-142)"', status: 'pending' } },
  // AgentUI preview samples: a native calculator (inputs update the payment locally), a sortable table, and a form.
  { id: 'l14', role: 'ui', runId: 'r3', createdAt: minutes(4), text: 'Mortgage calculator', ui: { title: 'Mortgage calculator', html: '', spec: { root: { type: 'stack', children: [
    { type: 'stat', label: 'Per month', variant: 'lg', format: 'currency:USD:0', expr: 'rate == 0 ? round(price * 0.8 / (term * 12)) : round(price * 0.8 * (rate / 1200) / (1 - pow(1 + rate / 1200, 0 - term * 12)))' },
    { type: 'input', name: 'price', label: 'Home price', variant: 'number', value: 450000, min: 0 },
    { type: 'slider', name: 'rate', label: 'Interest rate', min: 2, max: 9, step: 0.05, value: 6.5, format: 'percent:2' },
    { type: 'segmented', name: 'term', label: 'Term (years)', options: ['15', '30'], value: '30' },
    { type: 'chart', variant: 'bar', label: 'Balance by year (sample)', labels: ['Now', 'Year 5', 'Year 10'], data: [360000, 310000, 240000], format: 'currency:USD:0' },
    { type: 'button', label: 'How much house can I afford?', action: { kind: 'prompt', prompt: 'How much house can I afford?' } },
  ] } } } },
  { id: 'l15', role: 'table', runId: 'r3', createdAt: minutes(3), text: 'Largest cities', table: { title: 'Largest cities', source: 'Preview sample data', columns: ['City', 'Population'], rows: [['Lisbon', 545923], ['Porto', 237591], ['Braga', 193324]] } },
  { id: 'l15b', role: 'ui', runId: 'r3', createdAt: minutes(2.5), text: 'Weekend in Lisbon', ui: { title: 'Weekend in Lisbon', html: '', spec: { root: { type: 'stack', children: [
    { type: 'weather', label: 'Lisbon', caption: 'Preview sample data — not a live forecast', rows: [['Fri', 24, 17, 10, 'sun'], ['Sat', 23, 16, 40, 'rain'], ['Sun', 25, 17, 5, 'sun']] },
    { type: 'map', label: 'Alfama', text: 'Old town, Lisbon', caption: 'Sample: 20 min by tram', action: { kind: 'link', url: 'https://www.google.com/maps/dir/?api=1&destination=Alfama%2C%20Lisbon' } },
    { type: 'steps', children: [
      { type: 'step', label: 'Arrive and check in', caption: 'Fri 15:00', icon: 'plane', text: 'Drop bags, then walk the old town.' },
      { type: 'step', label: 'Dinner in Alfama', caption: 'Fri 20:00', icon: 'utensils', text: 'Book ahead in the sample plan.' },
    ] },
  ] } } } },
  { id: 'l16', role: 'form', runId: 'r3', createdAt: minutes(2), text: 'Trip details', form: { title: 'Trip details', intro: 'A few answers, sent as one reply.', submitLabel: 'Send details', fields: [
    { id: 'where', label: 'Destination', required: true, placeholder: 'Where to?' },
    { id: 'nights', label: 'Nights', type: 'number', min: 1, max: 30, default: 3 },
    { id: 'pace', label: 'Pace', type: 'select', options: ['Slow', 'Packed'], default: 'Slow' },
    { id: 'car', label: 'Need a car', type: 'checkbox' },
  ] } },
] as Omit<Message, 'botId' | 'sessionId'>[]).map(m => ({ ...m, botId: 'a1', sessionId: 's1' }));

// Roles for the New agent form: one prefers a runtime and model, and they cover all three permission modes.
const roles: RoleTemplate[] = [
  { id: 'r1', title: 'Software Engineer', instructions: 'Writes and fixes production code. Keeps changes small and covered by tests.', defaultSkills: [], permissions: 'standard', handoffTargets: ['Reviewer'], builtIn: true },
  { id: 'r2', title: 'Reviewer', instructions: 'Reviews changes for correctness and clarity. Never edits code itself.', defaultSkills: [], permissions: 'read-only', handoffTargets: [], preferredRuntime: 'claude-code', preferredModel: 'claude-opus-5-5', builtIn: true },
  { id: 'r3', title: 'Researcher', instructions: 'Finds and compares sources, then writes a short summary with links.', defaultSkills: [], permissions: 'auto', handoffTargets: [], builtIn: true },
];

const sample = {
  // Some saved memories, so Settings shows the count and Delete all.
  notifications: [
    { id: 'n1', kind: 'approval', botId: 'a1', agentName: 'Luna', title: 'Luna wants to run a command', body: 'Commit the due date fix.', createdAt: minutes(5.5), sessionId: 's1', messageId: 'l13', approval: lunaMessages.find(m => m.id === 'l13')!.approval },
    { id: 'n2', kind: 'ping', botId: 'a2', agentName: 'Maryjane', title: 'Review ready', body: 'The review is ready for you.', createdAt: minutes(2), sessionId: 's3' },
    { id: 'n3', kind: 'ping', botId: 'a3', agentName: 'Ares', title: 'Research complete', body: 'Your research summary is ready.', createdAt: minutes(12), readAt: minutes(10) },
  ], sshConnections: [], roles, messages: { a1: lunaMessages }, memoryCount: 3,
  tickets: [
    { id: 't1', key: 'TRK-142', aliases: [], projectId: 'p1', type: 'bug', title: 'Due date picker skips months', notes: 'Picking the 31st jumps back a month.', status: 'doing', priority: 'high', labels: ['bills'], assigneeId: 'a1', links: [], createdBy: 'user', createdAt: now - 86400000, updatedAt: now - 3600000, updatedBy: 'user' },
    { id: 't2', key: 'TRK-143', aliases: [], projectId: 'p1', type: 'task', title: 'Add recurring bills', notes: '', status: 'todo', priority: 'normal', labels: [], links: [], createdBy: 'user', createdAt: now - 86400000, updatedAt: now - 7200000, updatedBy: 'user' },
  ],
  routines: [
    { id: 'rt1', botId: 'a1', name: 'Morning tracker check', prompt: 'Check Tracker for failing tests and report anything new.', enabled: true, trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'America/New_York' }, createdAt: now - 86400000, updatedAt: now - 3600000, nextRunAt: now + 3600000, runs: [{ id: 'run1', source: 'schedule', startedAt: now - 3600000, finishedAt: now - 3540000, status: 'done' }] },
    { id: 'rt2', botId: 'a3', name: 'Inbox heartbeat', prompt: 'Look for urgent messages and summarise them.', enabled: false, trigger: { type: 'interval', minutes: 30 }, createdAt: now - 86400000, updatedAt: now - 7200000, runs: [] },
  ],
  skills: [
    { id: 'review-checklist', name: 'Review checklist', description: 'Review a change for correctness, clarity and test coverage.', origin: 'catalog', source: { label: 'Anthropic', repo: 'anthropics/skills', path: 'skills/review-checklist', commit: 'abc1234' }, status: 'active', hasScripts: false, installedAt: now, version: 1 },
    { id: 'draft-triage', name: 'Triage incoming issues', description: 'Sort new issues by severity and owner.', origin: 'agent', author: 'Luna', ownerAgentId: 'a1', status: 'draft', hasScripts: false, installedAt: now, version: 1 },
  ],
  skillSources: [
    { id: 'anthropic', label: 'Anthropic', repo: 'anthropics/skills', path: 'skills', trusted: true, builtIn: true, commit: 'abc1234' },
    { id: 'openai', label: 'OpenAI', repo: 'openai/skills', path: 'skills', trusted: true, builtIn: true, commit: 'def5678' },
  ],
  projects: [
    // A folderTrust marks a trusted folder in the preview; Homelab is untrusted so the New task form shows the trust step.
    { id: 'p1', name: 'Tracker', path: 'C:/Projects/tracker', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'blue', pinned: true, lastActivityAt: now, createdAt: now, integrationBranch: 'main', folderTrust: { preview: true }, deploymentLinks: [{ id: 'dl1', label: 'Tracker web', url: 'https://tracker.example.com', provider: 'vercel', environment: 'Production' }] },
    { id: 'p2', name: 'Relay', path: 'C:/Projects/relay', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'green', pinned: false, lastActivityAt: now - 1, createdAt: now, folderTrust: { preview: true } },
    { id: 'p3', name: 'Homelab', path: 'C:/Projects/homelab', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'violet', pinned: false, lastActivityAt: now - 2, createdAt: now },
  ],
  bots: [
    // Luna is the primary agent (not deletable) and remembered Linear's get_issue in the approval above.
    { id: 'a1', name: 'Luna', label: 'Software Engineer', role: roles[0], permissions: 'standard', runtime: 'codex', model: 'gpt-sol-6.1', status: 'waiting', unread: false, avatar: { shape: 'square', color: 'blue' }, createdAt: now, lastActivityAt: now,
      mcpConnectionIds: ['m1', 'm2'], appGrants: { m1: ['get_issue', 'list_issues'] }, skills: ['review-checklist'],
      activeSessionId: 's1', sessions: [session('s1', 'Fix bill due date selection', 'p1'), session('s2', 'Add recurring bills', 'p1', 200)] },
    { id: 'a2', name: 'Maryjane', label: 'Reviewer', role: roles[1], permissions: 'read-only', runtime: 'claude-code', model: 'claude-opus-5-5', status: 'waiting', unread: true, avatar: { shape: 'circle', color: 'orange' }, createdAt: now, lastActivityAt: now - 1,
      activeSessionId: 's3', sessions: [session('s3', 'Review the permissions engine', 'p2', 12)] },
    { id: 'a3', name: 'Ares', label: 'Researcher', role: roles[2], permissions: 'auto', runtime: 'claude-code', status: 'idle', unread: false, avatar: { shape: 'diamond', color: 'violet' }, createdAt: now, lastActivityAt: now - 2,
      instructions: 'Cite every source. Prefer primary documentation over blog posts.', mcpConnectionIds: ['m1'],
      activeSessionId: 's4', sessions: [session('s4', 'Compare sandbox options', undefined, 3000)] },
  ],
  mcpConnections: [
    { id: 'm1', name: 'Linear', transport: 'http', url: 'https://mcp.linear.app/mcp', auth: 'oauth', presetId: 'linear', enabled: true, hasCredentials: false, signedIn: true, status: 'connected', tools: [
      { name: 'get_issue', description: 'Get one issue by id.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, readOnlyHint: true },
      { name: 'list_issues', description: 'List issues in a project.', inputSchema: { type: 'object', properties: {} }, readOnlyHint: true },
    ] },
    { id: 'm2', name: 'GitHub', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', auth: 'headers', presetId: 'github', enabled: true, hasCredentials: true, status: 'error', detail: 'Sign in again', tools: [] },
    { id: 'm3', name: 'Context7', transport: 'http', url: 'https://mcp.context7.com/mcp', auth: 'headers', presetId: 'context7', enabled: false, hasCredentials: false, status: 'disabled', tools: [] },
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
    const bot = state.bots.find(b => b.id === botId)!;
    if (busy(bot)) throw new Error('Error invoking remote method \'startProjectTask\': Error: Stop this agent before changing tasks or context.');
    if (p.location) {
      // Remote project: no folder trust; the agent must already be granted the project's SSH connection.
      if (!bot.mcpConnectionIds?.includes(p.location.connectionId)) throw remote('startProjectTask', `${bot.name} doesn't have access to ${p.name} yet. Give it access in Project settings, under Agent access.`);
      const task = session(crypto.randomUUID(), 'New task', projectId);
      putBot({ ...bot, activeSessionId: task.id, sessions: [task, ...(bot.sessions ?? [])] });
      putProjects(state.projects.map(x => (x.id === projectId ? { ...x, lastActivityAt: Date.now() } : x)));
      return { sessionId: task.id };
    }
    if (!p.folderTrust) throw new Error(`Trust the ${p.name} folder first, from the project's Folder access.`);
    const task = { ...session(crypto.randomUUID(), 'New task', projectId), trustedProjectId: projectId };
    putBot({ ...bot, activeSessionId: task.id, sessions: [task, ...(bot.sessions ?? [])] });
    putProjects(state.projects.map(x => (x.id === projectId ? { ...x, lastActivityAt: Date.now() } : x)));
    return { sessionId: task.id };
  },
};

/**
 * Remote (SSH) projects in the preview: saved servers, a one-level folder browser on a fake server, and
 * creating a remote project (which also creates its backing SSH connection, hidden from Plugins).
 * Nothing connects anywhere; checkSshProject just resolves the folder as typed.
 */
const sshCalls: Partial<Record<keyof RelayApi, unknown>> = {
  listSshConnections: async () => state.sshConnections,
  saveSshConnection: async (input: { displayName: string; hostname: string; port?: number; identityFile?: string }, id?: string) => {
    await pause(200);
    const at = input.hostname.indexOf('@');
    const saved = { id: id ?? crypto.randomUUID(), displayName: input.displayName, host: at === -1 ? input.hostname : input.hostname.slice(at + 1),
      ...(at > 0 ? { username: input.hostname.slice(0, at) } : {}), ...(input.port ? { port: input.port } : {}), ...(input.identityFile ? { identityFile: input.identityFile } : {}) };
    state = { ...state, sshConnections: id ? state.sshConnections.map(c => (c.id === id ? saved : c)) : [...state.sshConnections, saved] };
    emit({ type: 'ssh-connections', connections: state.sshConnections });
    return saved;
  },
  removeSshConnection: async (id: string) => {
    state = { ...state, sshConnections: state.sshConnections.filter(c => c.id !== id) };
    emit({ type: 'ssh-connections', connections: state.sshConnections });
  },
  listSshServers: async () => state.sshConnections.map(c => ({ server: { host: c.host, ...(c.username ? { username: c.username } : {}), ...(c.port ? { port: c.port } : {}), ...(c.identityFile ? { identityFile: c.identityFile } : {}) }, source: 'project' as const, label: c.displayName, detail: 'Saved connection' })),
  checkSshProject: async (_server: unknown, folder: string) => { await pause(300); return { path: folder.startsWith('~/') ? `/home/preview/${folder.slice(2)}` : folder }; },
  trustSshServer: async () => { await pause(200); },
  browseSshFolder: async (_server: unknown, folder?: string) => {
    await pause(300);
    const path = !folder || folder === '~' ? '/home/preview' : folder.startsWith('~/') ? `/home/preview/${folder.slice(2)}` : folder;
    return { path, home: '/home/preview', folders: [{ name: 'tracker', git: true }, { name: 'notes', git: false }], truncated: false };
  },
  createSshProject: async (input: Pick<Project, 'name' | 'path' | 'instructions' | 'instructionFilePolicy'>, server: { host: string; username?: string; port?: number; identityFile?: string }) => {
    await pause(400);
    const connectionId = crypto.randomUUID();
    const connection = { id: connectionId, name: input.name, transport: 'ssh' as const, ssh: server, enabled: true, hasCredentials: false, status: 'connected' as const, tools: [{ name: 'ssh_exec', description: 'Run a shell command on this server.', inputSchema: { type: 'object', properties: {} } }] };
    state = { ...state, mcpConnections: [...state.mcpConnections, connection] };
    emit({ type: 'mcp-connections', connections: state.mcpConnections });
    const created = { icon: 'folder', color: 'black', ...input, id: crypto.randomUUID(), pinned: false, createdAt: Date.now(), lastActivityAt: Date.now(), location: { type: 'ssh', connectionId } } as unknown as Project;
    added.add(created.id);
    putProjects([...state.projects, created]);
    return created;
  },
  testMcpConnection: async (id: string) => {
    await pause(300);
    state = { ...state, mcpConnections: state.mcpConnections.map(c => (c.id === id ? { ...c, status: 'connected' as const } : c)) };
    emit({ type: 'mcp-connections', connections: state.mcpConnections });
  },
  updateProject: async (id: string, patch: Partial<Project>) => {
    const updated = { ...project(id), ...patch } as Project;
    putProjects(state.projects.map(p => (p.id === id ? updated : p)));
    return updated;
  },
  removeProject: async (id: string) => {
    const p = project(id);
    putProjects(state.projects.filter(x => x.id !== id));
    if (p.location) {
      state = { ...state, mcpConnections: state.mcpConnections.filter(c => c.id !== p.location!.connectionId) };
      emit({ type: 'mcp-connections', connections: state.mcpConnections });
    }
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

/** The scripted first chat, as the main process tells it (coordinator.answerOnboarding). */
function scripted(bot: Bot, drafts: ReturnType<typeof greeting>) {
  const now = Date.now();
  drafts.forEach((d, i) => putMessage({ ...d, id: crypto.randomUUID(), sessionId: bot.activeSessionId, createdAt: now + i } as Message));
}
function answerOnboarding(bot: Bot, text: string) {
  const answer = text.trim();
  const card = pendingChoice(bot, state.messages[bot.id] ?? []);
  if (!card?.ui?.choice || !choiceOptions(card).includes(answer)) throw remote('submitPrompt', PICK_AN_OPTION);
  putMessage({ ...card, ui: { ...card.ui, choice: { ...card.ui.choice, answer } } });
  putMessage({ id: crypto.randomUUID(), botId: bot.id, sessionId: bot.activeSessionId, role: 'user', text: answer, createdAt: Date.now() });
  if (bot.onboarding === 'model') {
    const runtime = modelFamilies(state).find(f => f.label === answer)!.runtime;
    putBot({ ...bot, runtime, model: undefined, onboarding: 'version' });
    void pause(300).then(() => {
      const version = versionQuestion(bot, answer, MODELS[runtime] ?? []);
      if (version.length) { scripted(bot, version); return; }
      putBot({ ...agent(bot.id), onboarding: 'role' });
      scripted(bot, roleQuestion(bot, answer, state.roles, state.bots));
    });
    return;
  }
  if (bot.onboarding === 'version') {
    putBot({ ...bot, model: card.ui.choice.values?.[answer], onboarding: 'role' });
    scripted(bot, roleQuestion(bot, answer, state.roles, state.bots));
    return;
  }
  const role = state.roles.find(r => !r.adHoc && r.title === answer);
  putBot({ ...bot, onboarding: undefined, ...(role ? { label: role.title, role: { ...role }, permissions: role.permissions } : { setup: 'pending' as const }) });
  if (role) scripted(bot, [roleDone(bot, role.title)]);
  else putMessage({ id: crypto.randomUUID(), botId: bot.id, sessionId: bot.activeSessionId, role: 'event', text: `${bot.name} will ask a few questions to set itself up.`, createdAt: Date.now() });
}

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
    const families = init.onboarding && !role ? modelFamilies(state) : [];
    if (init.onboarding && !role && !families.length) throw remote('createBot', 'Set up a model first: sign in to Claude or ChatGPT, or install Claude Code or Codex.');
    if (families.length) Object.assign(created, { runtime: families[0].runtime, model: undefined, onboarding: 'model' });
    state = { ...state, bots: [created, ...state.bots], messages: { ...state.messages, [id]: [] } };
    emit({ type: 'bot', bot: created });
    if (created.onboarding) { scripted(created, greeting(created, state.settings.userName, state)); return created; }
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
    if (patch.pinned !== undefined) {
      state = { ...state, settings: { ...state.settings, pinnedAgentIds: patch.pinned ? withPinnedAgent(state.settings.pinnedAgentIds, botId) : withoutPinnedAgent(state.settings.pinnedAgentIds, botId) } };
      emit({ type: 'settings', settings: state.settings });
    }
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
  undoMemory: async (botId: string, messageId: string) => {
    await pause(150);
    const message = state.messages[botId]?.find(m => m.id === messageId && m.role === 'memory');
    if (message?.memory && !message.memory.undone) putMessage({ ...message, memory: { ...message.memory, undone: true } });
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
  createPrimaryAgent: async () => {
    await pause(200);
    const taken = new Set(state.bots.map(b => b.name.trim().toLowerCase()));
    let name = 'Relay Agent';
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `Relay Agent ${n}`;
    const created = await (agentCalls.createBot as (init: { name: string; avatar: { shape: 'circle'; color: 'black' } }) => Promise<Bot>)({ name, avatar: { shape: 'circle', color: 'black' } });
    state = { ...state, settings: { ...state.settings, primaryAgentId: created.id, primaryIntroSeen: true } };
    emit({ type: 'settings', settings: state.settings });
    return created;
  },
};

const sampleTools = (name: string) => [
  { name: 'list_items', description: `List items from ${name}.`, inputSchema: { type: 'object', properties: {} }, readOnlyHint: true },
  { name: 'create_item', description: `Create an item in ${name}.`, inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } },
];
const putConnections = () => emit({ type: 'mcp-connections', connections: state.mcpConnections });

/** Plugin lifecycle in the preview: save (credentials are kept/replaced/cleared as in the main process), test, OAuth, remove. */
const mcpCalls: Partial<Record<keyof RelayApi, unknown>> = {
  saveMcpConnection: async (input: Record<string, unknown> & { enabled: boolean; name: string }, id?: string, credentials?: { headers: Record<string, string>; env: Record<string, string> } | null) => {
    await pause(250);
    const hasCredentials = credentials === undefined
      ? (id ? !!state.mcpConnections.find(c => c.id === id)?.hasCredentials : false)
      : !!credentials && !!(Object.keys(credentials.headers).length + Object.keys(credentials.env).length);
    if (id) {
      state = { ...state, mcpConnections: state.mcpConnections.map(c => (c.id === id ? { ...c, ...input, hasCredentials, status: input.enabled ? 'untested' as const : 'disabled' as const, detail: undefined } : c)) };
      putConnections();
      return state.mcpConnections.find(c => c.id === id)!;
    }
    const created = { ...input, id: crypto.randomUUID(), hasCredentials, status: input.enabled ? 'untested' as const : 'disabled' as const, tools: [] };
    state = { ...state, mcpConnections: [...state.mcpConnections, created as never] };
    putConnections();
    return created;
  },
  testMcpConnection: async (id: string) => {
    await pause(400);
    state = { ...state, mcpConnections: state.mcpConnections.map(c => (c.id === id ? { ...c, status: 'connected' as const, detail: undefined, tools: c.tools.length ? c.tools : sampleTools(c.name) } : c)) };
    putConnections();
  },
  signInMcpConnection: async (id: string) => {
    await pause(400);
    state = { ...state, mcpConnections: state.mcpConnections.map(c => (c.id === id ? { ...c, signedIn: true, status: 'connected' as const, detail: undefined, tools: c.tools.length ? c.tools : sampleTools(c.name) } : c)) };
    putConnections();
  },
  cancelMcpSignIn: async (id: string) => {
    state = { ...state, mcpConnections: state.mcpConnections.map(c => (c.id === id ? { ...c, status: 'untested' as const, detail: undefined } : c)) };
    putConnections();
  },
  signOutMcpConnection: async (id: string) => {
    await pause(200);
    state = { ...state, mcpConnections: state.mcpConnections.map(c => (c.id === id ? { ...c, signedIn: false, status: 'untested' as const, tools: [] } : c)) };
    putConnections();
  },
  removeMcpConnection: async (id: string) => {
    await pause(200);
    state = { ...state, mcpConnections: state.mcpConnections.filter(c => c.id !== id) };
    putConnections();
    for (const bot of state.bots) if (bot.mcpConnectionIds?.includes(id)) putBot({ ...bot, mcpConnectionIds: bot.mcpConnectionIds.filter(x => x !== id) });
  },
};

const CATALOG = [
  { key: 'anthropic/review-checklist', sourceId: 'anthropic', sourceLabel: 'Anthropic', name: 'Review checklist', description: 'Review a change for correctness, clarity and test coverage.', trusted: true, installedId: 'review-checklist' },
  { key: 'anthropic/code-review', sourceId: 'anthropic', sourceLabel: 'Anthropic', name: 'Code review', description: 'A structured pass over a diff: bugs first, then style.', trusted: true },
  { key: 'openai/web-research', sourceId: 'openai', sourceLabel: 'OpenAI', name: 'Web research', description: 'Gather and compare web sources with citations.', trusted: true },
];
const putSkills = () => emit({ type: 'skills', skills: state.skills });
const putSources = () => emit({ type: 'skill-sources', sources: state.skillSources });
const skillContent = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nFollow these steps:\n\n1. Read the task carefully.\n2. Do the work in small steps.\n3. Check the result before reporting.`;

/** Skills library in the preview: catalog, install, agent assignment, drafts, sources and local installs. */
const skillCalls: Partial<Record<keyof RelayApi, unknown>> = {
  getSkillCatalog: async () => CATALOG.map(c => ({ ...c, installedId: state.skills.some(s => s.id === c.installedId) ? c.installedId : undefined })),
  readSkill: async (skillId: string) => {
    const info = state.skills.find(s => s.id === skillId);
    if (!info) throw remote('readSkill', 'Skill not found.');
    return { info, content: skillContent(info.name, info.description), files: ['SKILL.md'], dir: `preview/skills/${info.id}` };
  },
  readCatalogSkill: async (key: string) => {
    const entry = CATALOG.find(c => c.key === key);
    if (!entry) throw remote('readCatalogSkill', 'Catalog skill not found.');
    return { entry, content: skillContent(entry.name, entry.description), files: ['SKILL.md'] };
  },
  installSkill: async (key: string, enableForBotId?: string) => {
    await pause(250);
    const entry = CATALOG.find(c => c.key === key);
    if (!entry) throw remote('installSkill', 'Catalog skill not found.');
    const id = key.slice(key.indexOf('/') + 1);
    let info = state.skills.find(s => s.id === id);
    if (!info) {
      info = { id, name: entry.name, description: entry.description, origin: 'catalog', source: { label: entry.sourceLabel, path: `skills/${id}` }, status: 'active', hasScripts: false, installedAt: Date.now(), version: 1 } as never;
      state = { ...state, skills: [...state.skills, info!] };
      putSkills();
    }
    if (enableForBotId) await (skillCalls.setAgentSkill as (b: string, s: string, e: boolean) => Promise<void>)(enableForBotId, id, true);
    return info;
  },
  setAgentSkill: async (botId: string, skillId: string, enabled: boolean) => {
    const bot = agent(botId);
    const ids = new Set(bot.skills ?? []);
    if (enabled && !ids.has(skillId) && ids.size >= 12) throw remote('setAgentSkill', 'An agent can have at most 12 skills.');
    if (enabled) ids.add(skillId); else ids.delete(skillId);
    putBot({ ...bot, skills: [...ids] });
  },
  uninstallSkill: async (skillId: string) => {
    await pause(200);
    state = { ...state, skills: state.skills.filter(s => s.id !== skillId) };
    putSkills();
    for (const bot of state.bots) if (bot.skills?.includes(skillId)) putBot({ ...bot, skills: bot.skills.filter(id => id !== skillId) });
  },
  approveSkillDraft: async (skillId: string) => {
    const draft = state.skills.find(s => s.id === skillId);
    state = { ...state, skills: state.skills.map(s => (s.id === skillId ? { ...s, status: 'active' as const, version: s.version + 1 } : s)) };
    putSkills();
    // A newly approved skill goes straight onto the agent that wrote it, as in the main process.
    if (draft?.ownerAgentId && !draft.updatesSkillId) await (skillCalls.setAgentSkill as (b: string, s: string, e: boolean) => Promise<void>)(draft.ownerAgentId, skillId, true);
    // Resolved proposal cards flip to their outcome.
    for (const [botId, list] of Object.entries(state.messages)) for (const m of list) if (m.skill?.skillId === skillId && m.skill.status === 'pending') putMessage({ ...m, skill: { ...m.skill, status: 'approved' } });
  },
  scoutSkills: async (botId: string) => {
    const bot = agent(botId);
    putBot({ ...bot, skillScout: { state: 'running', at: Date.now() } });
    await pause(500);
    const fresh = agent(botId);
    putBot({ ...fresh, skillScout: { state: 'done', at: Date.now() }, skillSuggestions: [
      { key: 'anthropic/code-review', kind: 'install' as const, name: 'Code review', description: 'A structured pass over a diff: bugs first, then style.', reason: `Fits ${fresh.label || fresh.name}: structured reviews for every change.` },
      { key: 'create:Daily standup notes', kind: 'create' as const, name: 'Daily standup notes', description: 'A short standup summary from recent work.', reason: 'No library skill covers standup notes yet.' },
    ].filter(s => !(fresh.skills ?? []).includes(s.key.slice(s.key.indexOf('/') + 1))) });
  },
  acceptSkillSuggestion: async (botId: string, key: string) => {
    await pause(250);
    const bot = agent(botId);
    const suggestion = bot.skillSuggestions?.find(s => s.key === key);
    putBot({ ...bot, skillSuggestions: (bot.skillSuggestions ?? []).filter(s => s.key !== key) });
    if (!suggestion) return;
    if (suggestion.kind === 'create') {
      const id = suggestion.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (!state.skills.some(s => s.id === id)) {
        state = { ...state, skills: [...state.skills, { id, name: suggestion.name, description: suggestion.description, origin: 'agent', author: bot.name, ownerAgentId: botId, status: 'draft', hasScripts: false, installedAt: Date.now(), version: 1 } as never] };
        putSkills();
      }
    } else if (key.includes('/')) await (skillCalls.installSkill as (k: string, b?: string) => Promise<unknown>)(key, botId);
    else await (skillCalls.setAgentSkill as (b: string, s: string, e: boolean) => Promise<void>)(botId, key, true);
  },
  dismissSkillSuggestion: async (botId: string, key: string) => {
    const bot = agent(botId);
    putBot({ ...bot, skillSuggestions: (bot.skillSuggestions ?? []).filter(s => s.key !== key) });
  },
  discardSkillDraft: async (skillId: string) => {
    state = { ...state, skills: state.skills.filter(s => s.id !== skillId) };
    putSkills();
  },
  addSkillSource: async (repo: string, path = 'skills') => {
    await pause(250);
    const saved = { id: crypto.randomUUID(), label: repo, repo, path, trusted: false, builtIn: false };
    state = { ...state, skillSources: [...state.skillSources, saved] };
    putSources();
    return saved;
  },
  removeSkillSource: async (sourceId: string) => {
    state = { ...state, skillSources: state.skillSources.filter(s => s.id !== sourceId) };
    putSources();
  },
  importLocalSkills: async () => {
    await pause(250);
    if (state.skills.some(s => s.id === 'imported-skill')) return [];
    const info = { id: 'imported-skill', name: 'Imported skill', description: 'Imported from this computer in the preview.', origin: 'import', status: 'active', hasScripts: false, installedAt: Date.now(), version: 1 } as never;
    state = { ...state, skills: [...state.skills, info] };
    putSkills();
    return [info];
  },
  installSkillFromFolder: async (enableForBotId?: string) => {
    await pause(250);
    let info = state.skills.find(s => s.id === 'folder-skill');
    if (!info) {
      info = { id: 'folder-skill', name: 'Folder skill', description: 'Installed from a folder in the preview.', origin: 'folder', status: 'active', hasScripts: false, installedAt: Date.now(), version: 1 } as never;
      state = { ...state, skills: [...state.skills, info!] };
      putSkills();
    }
    if (enableForBotId) await (skillCalls.setAgentSkill as (b: string, s: string, e: boolean) => Promise<void>)(enableForBotId, 'folder-skill', true);
    return info;
  },
};

const putRoutines = () => emit({ type: 'routines', routines: state.routines });

/** Routines in the preview: list state is live; save/enable/delete/run update it as the main process does. */
const routineCalls: Partial<Record<keyof RelayApi, unknown>> = {
  saveRoutine: async (botId: string, input: { name: string; prompt: string; enabled: boolean; trigger: unknown }, id?: string) => {
    await pause(250);
    if (!input.name?.trim()) throw remote('saveRoutine', 'Give the routine a name (up to 100 characters).');
    if (!input.prompt?.trim()) throw remote('saveRoutine', 'Add instructions (up to 14,000 characters).');
    if (id) {
      state = { ...state, routines: state.routines.map(r => (r.id === id ? { ...r, ...input, trigger: input.trigger as never, updatedAt: Date.now() } : r)) };
      putRoutines();
      return state.routines.find(r => r.id === id)!;
    }
    const created = { ...input, trigger: input.trigger as never, id: crypto.randomUUID(), botId, createdAt: Date.now(), updatedAt: Date.now(), runs: [] };
    state = { ...state, routines: [created as never, ...state.routines] };
    putRoutines();
    return created;
  },
  setRoutineEnabled: async (id: string, enabled: boolean) => {
    state = { ...state, routines: state.routines.map(r => (r.id === id ? { ...r, enabled, updatedAt: Date.now(), pauseReason: undefined } : r)) };
    putRoutines();
  },
  deleteRoutine: async (id: string) => {
    state = { ...state, routines: state.routines.filter(r => r.id !== id) };
    putRoutines();
  },
  runRoutine: async (id: string) => {
    await pause(200);
    state = { ...state, routines: state.routines.map(r => (r.id === id ? { ...r, runs: [{ id: crypto.randomUUID(), source: 'test' as const, startedAt: Date.now(), finishedAt: Date.now(), status: 'done' as const }, ...r.runs] } : r)) };
    putRoutines();
  },
  getRoutineWebhook: async (id: string) => ({ url: `http://127.0.0.1:0/routine/${id}`, key: 'preview-secret' }),
};

let memories: MemoryFact[] = [
  { id: 42, content: 'Use existing shadcn components for UI changes.', category: 'preference', trust: 1, uses: 3, helpful: 3, unhelpful: 0, about: [], pinned: true, private: false, createdAt: now - 86400000, updatedAt: now - 3600000 },
  { id: 43, content: 'Tracker deploys from the main branch only.', category: 'project', trust: 0.8, uses: 2, helpful: 2, unhelpful: 0, about: ['Tracker'], pinned: false, private: false, authorId: 'a1', authorName: 'Luna', createdAt: now - 86400000, updatedAt: now - 7200000 },
  { id: 44, content: 'Ares prefers primary sources over blog posts.', category: 'general', trust: 0.6, uses: 1, helpful: 1, unhelpful: 0, about: ['Ares'], pinned: false, private: true, authorId: 'a3', authorName: 'Ares', createdAt: now - 86400000, updatedAt: now - 10800000 },
];
let nextMemoryId = 45;
const putMemories = () => { state = { ...state, memoryCount: memories.length }; emit({ type: 'memories', count: memories.length }); };

/** Memory browser in the preview: list/search, add/edit/pin/delete, and clear. */
const memoryCalls: Partial<Record<keyof RelayApi, unknown>> = {
  listMemories: async (query?: string) => {
    const q = (query ?? '').trim().toLowerCase();
    return memories.filter(m => !q || `${(m as { content: string }).content} ${(m as { about: string[] }).about.join(' ')} ${(m as { category: string }).category}`.toLowerCase().includes(q));
  },
  saveMemory: async (input: MemoryInput, id?: number) => {
    await pause(150);
    if (id) {
      memories = memories.map(m => ((m as { id: number }).id === id ? { ...m, ...input, userEdited: true, updatedAt: Date.now() } : m));
      putMemories();
      return memories.find(m => (m as { id: number }).id === id)!;
    }
    const fact = { ...input, id: nextMemoryId++, trust: 1, uses: 0, helpful: 0, unhelpful: 0, about: [], createdAt: Date.now(), updatedAt: Date.now() } as never;
    memories = [fact, ...memories];
    putMemories();
    return fact;
  },
  deleteMemory: async (id: number) => { memories = memories.filter(m => (m as { id: number }).id !== id); putMemories(); },
  clearMemories: async () => { await pause(200); memories = []; putMemories(); },
};

/** Role templates in the preview: save and delete, with the live roles event. */
const roleCalls: Partial<Record<keyof RelayApi, unknown>> = {
  saveRole: async (input: Record<string, unknown>, id?: string) => {
    await pause(200);
    if (id) {
      state = { ...state, roles: state.roles.map(r => (r.id === id ? { ...r, ...input } as never : r)) };
      emit({ type: 'roles', roles: state.roles });
      return state.roles.find(r => r.id === id)!;
    }
    const saved = { ...input, id: crypto.randomUUID() } as never;
    state = { ...state, roles: [...state.roles, saved] };
    emit({ type: 'roles', roles: state.roles });
    return saved;
  },
  deleteRole: async (id: string) => {
    state = { ...state, roles: state.roles.filter(r => r.id !== id) };
    emit({ type: 'roles', roles: state.roles });
  },
};

const putTickets = () => emit({ type: 'tickets', tickets: state.tickets });
let ticketSeq = 144;
let deploymentConnections: { id: string; name: string; provider: string; project?: string; teamId?: string; owner?: string; repo?: string; hasCredentials: boolean }[] = [];

/** Project modules in the preview: docs listing, ticket editing, deployment links and status. */
const moduleCalls: Partial<Record<keyof RelayApi, unknown>> = {
  projectDocs: async () => {
    await pause(200);
    return [
      { path: 'docs/setup.md', title: 'Setup', modifiedAt: now - 3600000 },
      { path: 'README.md', title: 'Tracker', modifiedAt: now - 7200000 },
    ];
  },
  projectDocFolders: async () => [{ path: '.', count: 1 }, { path: 'docs', count: 1 }],
  openProjectDoc: async () => { await pause(100); },
  addTicket: async (input: Record<string, unknown> & { title: string }) => {
    await pause(200);
    const created = { aliases: [], type: 'task', notes: '', status: 'backlog', priority: 'normal', labels: [], links: [], createdBy: 'user', updatedBy: 'user',
      ...input, id: crypto.randomUUID(), key: `TRK-${ticketSeq++}`, createdAt: Date.now(), updatedAt: Date.now() };
    state = { ...state, tickets: [created as never, ...state.tickets] };
    putTickets();
    return created;
  },
  updateTicket: async (id: string, input: Record<string, unknown>) => {
    await pause(150);
    state = { ...state, tickets: state.tickets.map(t => (t.id === id ? { ...t, ...input, updatedAt: Date.now() } : t)) };
    putTickets();
    return state.tickets.find(t => t.id === id)!;
  },
  removeTicket: async (id: string) => { state = { ...state, tickets: state.tickets.filter(t => t.id !== id) }; putTickets(); },
  sendTicket: async () => { await pause(150); return 'queued'; },
  listDeploymentConnections: async () => deploymentConnections,
  saveDeploymentConnection: async (_projectId: string, input: Record<string, unknown>, id?: string, token?: string | null) => {
    await pause(200);
    const saved = { ...input, id: id ?? crypto.randomUUID(), hasCredentials: token ? true : !!deploymentConnections.find(c => c.id === id)?.hasCredentials };
    deploymentConnections = id ? deploymentConnections.map(c => (c.id === id ? saved as never : c)) : [...deploymentConnections, saved as never];
    return saved;
  },
  removeDeploymentConnection: async (_projectId: string, id: string) => { deploymentConnections = deploymentConnections.filter(c => c.id !== id); },
  deploymentStatus: async () => {
    await pause(300);
    return { checkedAt: Date.now(), state: 'ready', url: 'https://tracker.example.com', branch: 'main', deployments: [{ id: 'd1', state: 'ready', url: 'https://tracker.example.com', createdAt: now - 3600000, environment: 'Production', branch: 'main', commit: 'a41c9e2f', message: 'Keep the day when a due date moves' }] };
  },
  discoverDeploymentResourcesWithToken: async () => ({ resources: [{ id: 'prj_tracker', name: 'tracker', project: 'prj_tracker' }] }),
  discoverDeploymentResources: async () => ({ resources: [{ id: 'prj_tracker', name: 'tracker', project: 'prj_tracker' }] }),
};

const notificationCalls: Partial<RelayApi> = {
  markRead: async agentId => {
    const agent = state.bots.find(a => a.id === agentId);
    if (agent) putBot({ ...agent, unread: false });
  },
  markNotificationRead: async id => {
    state = { ...state, notifications: state.notifications.map(n => !id || n.id === id ? { ...n, readAt: n.readAt ?? Date.now() } : n) };
    emit({ type: 'notifications', notifications: state.notifications });
  },
  dismissNotification: async id => {
    if (state.notifications.find(n => n.id === id)?.approval?.status === 'pending') throw new Error('Resolve this approval before dismissing it.');
    state = { ...state, notifications: state.notifications.map(n => n.id === id ? { ...n, dismissedAt: Date.now() } : n) };
    emit({ type: 'notifications', notifications: state.notifications });
  },
  respondApproval: async (agentId, requestId, approve, remember) => {
    const message = state.messages[agentId]?.find(m => m.approval?.requestId === requestId);
    const approval = message?.approval ?? state.notifications.find(n => n.botId === agentId && n.approval?.requestId === requestId)?.approval;
    if (!approval || approval.status !== 'pending') throw new Error('This approval is no longer pending.');
    const resolved = { ...approval, status: approve ? 'approved' as const : 'denied' as const, remembered: !!remember };
    if (message) putMessage({ ...message, approval: resolved });
    state = { ...state, notifications: state.notifications.map(n => n.botId === agentId && n.approval?.requestId === requestId ? { ...n, approval: resolved, readAt: Date.now(), dismissedAt: Date.now() } : n) };
    emit({ type: 'notifications', notifications: state.notifications });
  },
  switchTask: async (agentId, sessionId) => {
    const agent = state.bots.find(a => a.id === agentId);
    if (!agent?.sessions?.some(s => s.id === sessionId)) throw new Error('Task not found.');
    if (busy(agent)) throw new Error('Stop this agent before opening a different task.');
    putBot({ ...agent, activeSessionId: sessionId });
  },
};

export const mockBridge = new Proxy({} as RelayApi, {
  get(_target, name) {
    if (typeof name === 'string' && name in notificationCalls) return notificationCalls[name as keyof RelayApi];
    if (name === 'getState') return async () => state;
    if (name === 'applySetup' || name === 'dismissSetup') return async (botId: string, messageId: string, approval?: Parameters<RelayApi['applySetup']>[2]) => {
      const message = state.messages[botId]?.find(m => m.id === messageId);
      if (!message?.setup) throw new Error('Setup proposal not found.');
      putMessage({ ...message, setup: { ...message.setup,
        ...(approval ? { role: approval.role, instructions: approval.instructions } : {}),
        status: name === 'applySetup' ? 'applied' : 'dismissed',
      } });
    };
    if (typeof name === 'string' && name in moduleCalls) return moduleCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in memoryCalls) return memoryCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in roleCalls) return roleCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in routineCalls) return routineCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in skillCalls) return skillCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in mcpCalls) return mcpCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in sshCalls) return sshCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in projectCalls) return projectCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in agentCalls) return agentCalls[name as keyof RelayApi];
    if (typeof name === 'string' && name in settingsCalls) return settingsCalls[name as keyof RelayApi];
    if (name === 'onEvent') return (listener: (event: AppEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
    if (name === 'updateSettings') return async (patch: Partial<AppState['settings']>) => {
      state = { ...state, settings: { ...state.settings, ...patch } };
      emit({ type: 'settings', settings: state.settings });
    };
    // Sending works on the sample data so the composer and queue can be tried: a busy agent queues the message,
    // an idle one "answers" with a short scripted turn. "Steer" and delete on the queue count as sending.
    if (name === 'submitPrompt' || name === 'sendPrompt') return async (botId: string, text: string) => {
      const bot = state.bots.find(b => b.id === botId)!;
      if (bot.onboarding) { answerOnboarding(bot, text); return; }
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
