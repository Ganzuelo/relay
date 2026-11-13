// Sample data for opening the new renderer in a plain browser (no Electron preload). Design and layout work only:
// every other call rejects, apart from the two switches noted below, so nothing here can be mistaken for a working feature.
import type { AppEvent, AppState, RelayApi } from '../../shared/types';

const now = Date.now();
const session = (id: string, title: string, projectId?: string, minutesAgo = 0) => ({ id, title, createdAt: now - minutesAgo * 60_000, configuration: '', carryover: '', projectId,
  checkpoint: { objective: '', decisions: '', files: '', completed: '', remaining: '' } });

const sample = {
  notifications: [], tickets: [], routines: [], sshConnections: [], roles: [], skills: [], skillSources: [], messages: {}, memoryCount: 0,
  projects: [
    { id: 'p1', name: 'Tracker', path: 'C:/Projects/tracker', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'blue', pinned: true, lastActivityAt: now, createdAt: now, integrationBranch: 'main' },
    { id: 'p2', name: 'Relay', path: 'C:/Projects/relay', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'green', pinned: false, lastActivityAt: now - 1, createdAt: now },
    { id: 'p3', name: 'Homelab', path: 'C:/Projects/homelab', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'violet', pinned: false, lastActivityAt: now - 2, createdAt: now },
  ],
  bots: [
    { id: 'a1', name: 'Luna', label: 'Software Engineer', runtime: 'codex', model: 'gpt-sol-6.1', status: 'working', unread: false, avatar: { shape: 'square', color: 'blue' }, createdAt: now, lastActivityAt: now,
      activeSessionId: 's1', sessions: [session('s1', 'Fix bill due date selection', 'p1'), session('s2', 'Add recurring bills', 'p1', 200)] },
    { id: 'a2', name: 'Maryjane', label: 'Reviewer', runtime: 'claude-code', model: 'claude-opus-5-5', status: 'waiting', unread: true, avatar: { shape: 'circle', color: 'orange' }, createdAt: now, lastActivityAt: now - 1,
      activeSessionId: 's3', sessions: [session('s3', 'Review the permissions engine', 'p2', 12)] },
    { id: 'a3', name: 'Ares', label: 'Researcher', runtime: 'claude-code', status: 'idle', unread: false, avatar: { shape: 'diamond', color: 'violet' }, createdAt: now, lastActivityAt: now - 2,
      activeSessionId: 's4', sessions: [session('s4', 'Compare sandbox options', undefined, 3000)] },
  ],
  mcpConnections: [
    { id: 'm1', name: 'Linear', transport: 'http', enabled: true, hasCredentials: true, status: 'connected', tools: [] },
    { id: 'm2', name: 'GitHub', transport: 'http', enabled: true, hasCredentials: true, status: 'error', detail: 'Sign in again', tools: [] },
    { id: 'm3', name: 'Context7', transport: 'http', enabled: false, hasCredentials: false, status: 'disabled', tools: [] },
  ],
  providers: {}, runtimes: { codex: { available: true }, claudeCode: { available: true } }, accounts: { openai: { signedIn: true }, anthropic: { signedIn: true } },
  settings: { userName: 'Josh', userOrg: 'Preview data', userAvatar: { color: '#3b6fd4' }, theme: 'dark', onboarded: true },
} as unknown as AppState;

// The two switches in the shell (theme, plugin on/off) work on the sample data so their states can be looked at.
let state = sample;
const listeners = new Set<(event: AppEvent) => void>();
const emit = (event: AppEvent) => { for (const listener of listeners) listener(event); };

export const mockBridge = new Proxy({} as RelayApi, {
  get(_target, name) {
    if (name === 'getState') return async () => state;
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
    return async () => { throw new Error(`${String(name)} needs the Relay app; this is the browser preview.`); };
  },
});
