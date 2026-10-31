import { useCallback, useEffect, useRef, useState } from 'react';
import type { Project, RuntimeKind } from '../shared/types';
import { api } from './lib/ui';
import { useAppState } from './lib/useAppState';
import { useAppearance } from './lib/appearance';
import { playChime } from './lib/sound';
import { Sidebar } from './components/Sidebar';
import { ChatView } from './components/ChatView';
import { DetailsPanel } from './components/DetailsPanel';
import { SettingsDialog, type SettingsSection } from './components/SettingsDialog';
import { SearchPalette } from './components/SearchPalette';
import { NewChat } from './components/NewChat';
import { ConnectDialog, type ConnectView } from './components/ConnectApps';
import { SkillBrowser, SkillViewer } from './components/Skills';
import { Onboarding } from './components/Onboarding';
import { PrimaryAgentDialog } from './components/PrimaryAgent';
import { ProjectPage, confirmLeaveProjectPage, useMissingFolders } from './components/Projects';
import { matchesShortcut, QuickCapture, TicketsPage } from './components/Tickets';
import { ApprovalModal } from './components/Notifications';
import type { ProjectTask } from '../shared/projectActivity';

const NO_PROJECTS: Project[] = [];

type Overlay = { kind: 'settings'; section?: SettingsSection } | { kind: 'search' } | { kind: 'connect'; view: ConnectView; initial?: RuntimeKind } | null;

export function App() {
  const state = useAppState();
  useAppearance(state?.settings);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newChat, setNewChat] = useState(false);
  // The new-agent stepper, opened from the sidebar's + or the new-chat view; holds any name typed there.
  const [creating, setCreating] = useState<{ name: string } | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [overlay, setOverlay] = useState<Overlay>(null);
  // Skill dialogs stack above other overlays (the viewer can open from the browser).
  const [skillBrowser, setSkillBrowser] = useState<{ botId?: string } | null>(null);
  const [skillView, setSkillView] = useState<{ id: string; botId?: string } | null>(null);
  // Stacks above Settings, which can open it.
  const [primaryDialog, setPrimaryDialog] = useState<'intro' | 'choose' | null>(null);
  // The project page in the main pane, opened from the Projects section.
  const [projectId, setProjectId] = useState<string | null>(null);
  // The Tickets page (tickets across projects) in the main pane.
  const [ticketsPage, setTicketsPage] = useState(false);
  // Quick capture, defaulting to the project on screen.
  const [capture, setCapture] = useState<{ projectId?: string } | null>(null);

  // Default to the most recent Bot; fall back when the selected one is deleted.
  useEffect(() => {
    if (!state) return;
    if (!selectedId || !state.bots.some(b => b.id === selectedId)) {
      const first = [...state.bots].sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
      setSelectedId(first?.id ?? null);
      if (!first) setNewChat(true);
    }
  }, [state, selectedId]);

  const bot = state?.bots.find(b => b.id === selectedId) ?? null;
  // "Mark as unread" on the open chat sticks until the user opens that agent again.
  const [keptUnread, setKeptUnread] = useState<string | null>(null);
  useEffect(() => { if (bot?.unread && !newChat && keptUnread !== bot.id) api().markRead(bot.id); }, [bot?.id, bot?.unread, newChat, keptUnread]);

  // Dialog scrims dim the window; dim the native title bar overlay to match (Grok Bot's overlay tone).
  useEffect(() => {
    let last = '';
    const sync = () => {
      const scrims = document.querySelectorAll('.scrim');
      const top = scrims[scrims.length - 1];
      const m = top && getComputedStyle(top).backgroundColor.match(/rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)/);
      const a = m ? Number(m[4] ?? 1) : 0;
      const base = getComputedStyle(document.documentElement).backgroundColor.match(/[\d.]+/g) ?? ['18', '18', '18'];
      const ch = (i: number) => Math.round(Number(base[i - 1]) * (1 - a) + (m ? Number(m[i]) : 0) * a).toString(16).padStart(2, '0');
      const color = `#${ch(1)}${ch(2)}${ch(3)}`;
      if (color !== last) { last = color; api().setTitleBarColor(color); }
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    sync();
    return () => observer.disconnect();
  }, []);

  const openBot = useCallback((id: string) => { void confirmLeaveProjectPage().then(ok => { if (!ok) return; setSelectedId(id); setNewChat(false); setCreating(null); setKeptUnread(null); setProjectId(null); setTicketsPage(false); }); }, []);
  const projectIdRef = useRef<string | null>(null);
  projectIdRef.current = projectId;
  const openProject = useCallback((id: string) => { void (async () => { if (id !== projectIdRef.current && !(await confirmLeaveProjectPage())) return; setProjectId(id); setNewChat(false); setCreating(null); setTicketsPage(false); })(); }, []);
  const openTickets = useCallback(() => { void confirmLeaveProjectPage().then(ok => { if (!ok) return; setTicketsPage(true); setProjectId(null); setNewChat(false); setCreating(null); }); }, []);
  // A task row opens its agent's chat at that task; switching only applies to a different, idle task.
  const startProjectTask = useCallback((p: Project) => {
    if (!state) return;
    const botId = (state.settings.primaryAgentId && state.bots.some(b => b.id === state.settings.primaryAgentId) ? state.settings.primaryAgentId : state.bots[0]?.id);
    if (!botId) return;
    api().startProjectTask(p.id, botId).then(() => openBot(botId), () => openBot(botId));
  }, [state, openBot]);
  const openTask = useCallback((task: ProjectTask) => {
    if (task.bot.activeSessionId !== task.session.id && task.bot.status === 'idle') api().switchTask(task.bot.id, task.session.id).catch(() => {});
    openBot(task.bot.id);
  }, [openBot]);
  const project = state?.projects.find(p => p.id === projectId) ?? null;
  const missingFolders = useMissingFolders(state?.projects ?? NO_PROJECTS);
  useEffect(() => api().onEvent(e => { if (e.type === 'open-bot') openBot(e.botId); }), [openBot]);
  // What's on screen decides the capture's default project: the open project page, or the open chat's project task.
  const onScreen = useRef<() => string | undefined>(() => undefined);
  onScreen.current = () => {
    if (ticketsPage || creating || newChat) return undefined;
    if (projectId) return projectId;
    return bot?.sessions?.find(s => s.id === bot.activeSessionId)?.projectId;
  };
  const openCapture = useCallback(() => setCapture(c => c ?? { projectId: onScreen.current() }), []);
  useEffect(() => api().onEvent(e => { if (e.type === 'open-capture') openCapture(); }), [openCapture]);
  const captureShortcut = useRef('');
  captureShortcut.current = state?.settings.captureShortcut || 'CommandOrControl+Shift+K';
  const soundOn = useRef(true);
  soundOn.current = state?.settings.notificationSound !== false;
  useEffect(() => api().onEvent(e => { if (e.type === 'notification-alert' && soundOn.current) playChime(); }), []);

  // Grok Bot introduces the primary Bot once there is a team to coordinate; shown once, then from Settings.
  const primaryMissing = !!state && state.settings.onboarded && !state.settings.primaryIntroSeen && state.bots.length >= 2
    && !state.bots.some(b => b.id === state.settings.primaryAgentId);
  useEffect(() => { if (primaryMissing) setPrimaryDialog(d => d ?? 'intro'); }, [primaryMissing]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (matchesShortcut(e, captureShortcut.current)) { e.preventDefault(); openCapture(); return; }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); setOverlay({ kind: 'search' }); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); void confirmLeaveProjectPage().then(ok => { if (ok) setNewChat(true); }); }
      if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); setOverlay({ kind: 'settings' }); }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [openCapture]);

  useLaunchSplash(state != null);

  // The document splash covers this until the snapshot arrives. LoadingScreen is the fallback without it.
  if (!state) return document.getElementById('splash') ? null : <LoadingScreen />;

  // First run: the whole window walks the user through creating their first agent.
  if (!state.settings.onboarded && state.bots.length === 0) {
    return (
      <div className="app">
        <div className="titlebar" aria-hidden />
        <Onboarding state={state} onSetUp={runtime => setOverlay({ kind: 'connect', view: 'providers', initial: runtime })}
          onDone={id => { if (id) openBot(id); else setNewChat(true); }} />
        {overlay?.kind === 'connect' && <ConnectDialog key={overlay.view} state={state} view={overlay.view} initial={overlay.initial} onClose={() => setOverlay(null)} />}
        {overlay?.kind === 'settings' && <SettingsDialog state={state} onClose={() => setOverlay(null)} />}
      </div>
    );
  }

  return (
    <div className="app">
        <div className="titlebar" aria-hidden />
      <Sidebar state={state} selectedId={newChat || creating || project || ticketsPage ? null : selectedId} onSelect={openBot}
        ticketsSelected={ticketsPage && !newChat && !creating} onOpenTickets={openTickets} onNewTicket={openCapture}
        onSearch={() => setOverlay({ kind: 'search' })} onNewAgent={() => { void confirmLeaveProjectPage().then(ok => { if (!ok) return; setProjectId(null); setTicketsPage(false); setNewChat(false); setCreating({ name: '' }); }); }}
        onSettings={() => setOverlay({ kind: 'settings' })}
        onMarkUnread={id => { setKeptUnread(id); api().updateBot(id, { unread: true }); }} onChoosePrimary={setPrimaryDialog}
        selectedProjectId={newChat || creating ? null : project?.id ?? null} missingFolders={missingFolders} onOpenProject={openProject} onOpenTask={openTask} onStartProjectTask={startProjectTask} />
      <main className="main">
        {ticketsPage && !creating && !newChat ? (
          <TicketsPage state={state} onOpenAgent={openBot} onCapture={openCapture} />
        ) : project && !creating && !newChat ? (
          <ProjectPage key={project.id} state={state} project={project} folderMissing={missingFolders.has(project.id)} onOpenTask={openTask} onOpenAgent={openBot} />
        ) : creating ? (
          <Onboarding mode="new-agent" initialName={creating.name} state={state} onDone={id => id && openBot(id)} onCancel={() => setCreating(null)}
            onSetUp={runtime => setOverlay({ kind: 'connect', view: 'providers', initial: runtime })} />
        ) : newChat || !bot ? (
          <NewChat state={state} onOpenBot={openBot} onCreate={name => setCreating({ name })} onClose={() => bot && setNewChat(false)} />
        ) : (
          <ChatView bot={bot} messages={state.messages[bot.id] ?? []} accentMode={state.settings.accent} spellcheck={state.settings.spellcheck}
            detailsOpen={detailsOpen} onToggleDetails={() => setDetailsOpen(o => !o)}
            state={state} onViewSkill={id => setSkillView({ id, botId: bot.id })} onOpenBot={openBot}
            onReviewMemory={() => setOverlay({ kind: 'settings', section: 'memory' })} />
        )}
      </main>
      {detailsOpen && bot && !newChat && !creating && !project && !ticketsPage && (
        <DetailsPanel state={state} bot={bot} messages={state.messages[bot.id] ?? []}
          onChoosePrimary={setPrimaryDialog}
          onOpenConnect={() => setOverlay({ kind: 'connect', view: 'providers', initial: bot.runtime })}
          onBrowseSkills={() => setSkillBrowser({ botId: bot.id })} onViewSkill={id => setSkillView({ id, botId: bot.id })} />
      )}

      {overlay?.kind === 'settings' && <SettingsDialog key={overlay.section ?? 'general'} state={state} initialSection={overlay.section} onClose={() => setOverlay(null)} onChoosePrimary={setPrimaryDialog}
        onViewSkill={id => setSkillView({ id })} />}
      {overlay?.kind === 'search' && <SearchPalette state={state} onOpenBot={openBot} onOpenSettings={section => setOverlay({ kind: 'settings', section })} onClose={() => setOverlay(o => (o?.kind === 'search' ? null : o))} />}
      {overlay?.kind === 'connect' && <ConnectDialog key={overlay.view} state={state} view={overlay.view} initial={overlay.initial} onClose={() => setOverlay(null)} />}
      {skillBrowser && <SkillBrowser state={state} botId={skillBrowser.botId} onClose={() => setSkillBrowser(null)} onView={id => setSkillView({ id, botId: skillBrowser.botId })} />}
      {skillView && <SkillViewer state={state} skillId={skillView.id} botId={skillView.botId} onClose={() => setSkillView(null)} />}
      {capture && <QuickCapture state={state} projectId={capture.projectId} onClose={() => setCapture(null)} />}
      {primaryDialog && <PrimaryAgentDialog state={state} mode={primaryDialog} onClose={() => setPrimaryDialog(null)} onOpenBot={openBot} />}
      <ApprovalModal state={state} onOpenBot={openBot} />
    </div>
  );
}

/** Keep the launch mark on screen long enough to read as loading, measured from its first paint. */
const LAUNCH_SPLASH_MS = 600;

function useLaunchSplash(ready: boolean) {
  useEffect(() => {
    const splash = document.getElementById('splash');
    if (!splash || !ready) return;
    const shownAt = window.__relaySplashAt ?? performance.now();
    let fallback = 0;
    const remove = () => splash.remove();
    const dismiss = () => {
      splash.classList.add('is-done');
      splash.addEventListener('transitionend', event => {
        if (event.target === splash && event.propertyName === 'opacity') remove();
      });
      fallback = window.setTimeout(remove, 400);
    };
    const hold = window.setTimeout(dismiss, Math.max(0, LAUNCH_SPLASH_MS - (performance.now() - shownAt)));
    return () => { window.clearTimeout(hold); window.clearTimeout(fallback); };
  }, [ready]);
}

/** The app icon, with a pulse traveling its connector. The document splash is what launch shows; this covers a missing one. */
function LoadingScreen() {
  return (
    <div className="app app--loading" role="status" aria-label="Loading Relay">
      <div className="titlebar" aria-hidden />
      <div className="app-loading__tile">
        <svg className="app-loading__mark" viewBox="0 0 24 24" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <rect className="app-loading__node app-loading__node--from" width="8" height="8" x="3" y="3" rx="2" />
            <path className="app-loading__wire" d="M7 11v4a2 2 0 0 0 2 2h4" />
            <rect className="app-loading__node app-loading__node--to" width="8" height="8" x="13" y="13" rx="2" />
          </g>
          <path className="app-loading__signal" pathLength={1} d="M7 11v4a2 2 0 0 0 2 2h4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
        </svg>
      </div>
    </div>
  );
}
