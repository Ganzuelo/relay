// Window-local state: where the user is and how the shell is arranged. Not shared with the main process.
import { relay } from '../bridge';
import { createStore } from './store';

/** `feature` names a registered feature; `id` is the item inside it (an agent, a project, a filter); `sub` a part of that item. */
export interface Route { feature: string; id?: string; sub?: string }

interface UiState { route: Route; back: Route[]; forward: Route[]; panelHidden: boolean; query: string; settingsSection: string | null; keptUnread: string | null }

const STORAGE_KEY = 'relay.shell';
function saved(): { panelHidden?: unknown } {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {}; } catch { return {}; }
}

const ui = createStore<UiState>({ route: { feature: 'agents' }, back: [], forward: [], panelHidden: saved().panelHidden === true, query: '', settingsSection: null, keptUnread: null });

ui.subscribe(() => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ panelHidden: ui.get().panelHidden })); } catch { /* The shell still works without storage. */ }
});

const same = (a: Route, b: Route) => a.feature === b.feature && a.id === b.id && a.sub === b.sub;
/** The panel's search box belongs to one feature, so it clears when the feature changes. */
const queryFor = (s: UiState, next: Route) => (next.feature === s.route.feature ? s.query : '');

export function navigate(route: Route) {
  if (route.feature === 'settings') { openSettings(route.id); return; }
  ui.set(s => (same(s.route, route) && !s.keptUnread ? s : { ...s, keptUnread: null, route, query: queryFor(s, route), back: [...s.back.slice(-49), s.route], forward: [] }));
}
/** Settings overlays the current workspace without entering navigation history. */
export function openSettings(section = 'you') { ui.set(s => ({ ...s, settingsSection: section })); }
export function closeSettings() { ui.set(s => ({ ...s, settingsSection: null })); }
export const useSettingsSection = () => ui.use(s => s.settingsSection);
export function goBack() {
  ui.set(s => {
    if (!s.back.length) return s;
    const route = s.back[s.back.length - 1];
    return { ...s, keptUnread: null, route, query: queryFor(s, route), back: s.back.slice(0, -1), forward: [s.route, ...s.forward] };
  });
}
export function goForward() {
  ui.set(s => {
    if (!s.forward.length) return s;
    const route = s.forward[0];
    return { ...s, keptUnread: null, route, query: queryFor(s, route), forward: s.forward.slice(1), back: [...s.back, s.route] };
  });
}
/** Shows or hides the panel beside the rail. */
export function togglePanel() { ui.set(s => ({ ...s, panelHidden: !s.panelHidden })); }
export function showPanel() { ui.set(s => (s.panelHidden ? { ...s, panelHidden: false } : s)); }
export function setQuery(query: string) { ui.set(s => ({ ...s, query })); }

export const useRoute = () => ui.use(s => s.route);
export const usePanelHidden = () => ui.use(s => s.panelHidden);
/** What is typed in the panel's search box, trimmed and lower-cased for matching. */
export const useQuery = () => ui.use(s => s.query).trim().toLowerCase();
export const useRawQuery = () => ui.use(s => s.query);
export const isActive = (route: Route, feature: string, id?: string) => route.feature === feature && (id === undefined || route.id === id);

/** Preserve an explicit unread choice until the next navigation, including reopening the same agent. */
export const useKeptUnread = () => ui.use(s => s.keptUnread);
export async function markAgentUnread(agentId: string) {
  ui.set(s => ({ ...s, keptUnread: agentId }));
  try { await relay().updateBot(agentId, { unread: true }); }
  catch (error) { ui.set(s => s.keptUnread === agentId ? { ...s, keptUnread: null } : s); throw error; }
}
