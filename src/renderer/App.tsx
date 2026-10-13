import { useCallback, useEffect, useState } from 'react';
import type { RuntimeKind } from '../shared/types';
import { api } from './lib/ui';
import { useAppState } from './lib/useAppState';
import { Sidebar } from './components/Sidebar';
import { ChatView } from './components/ChatView';
import { DetailsPanel } from './components/DetailsPanel';
import { Menu } from './components/Menu';
import { SettingsDialog } from './components/SettingsDialog';
import { SearchPalette } from './components/SearchPalette';
import { NewChat } from './components/NewChat';
import { ConnectApps } from './components/ConnectApps';
import { SkillBrowser, SkillViewer } from './components/Skills';

type Overlay = { kind: 'settings' } | { kind: 'search' } | { kind: 'connect'; initial?: RuntimeKind } | null;

export function App() {
  const state = useAppState();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newChat, setNewChat] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [accountMenu, setAccountMenu] = useState<HTMLElement | null>(null);
  // Skill dialogs stack above other overlays (the viewer can open from the browser).
  const [skillBrowser, setSkillBrowser] = useState<{ botId?: string } | null>(null);
  const [skillView, setSkillView] = useState<{ id: string; botId?: string } | null>(null);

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
  useEffect(() => { if (bot?.unread && !newChat) api().markRead(bot.id); }, [bot?.id, bot?.unread, newChat]);

  const openBot = useCallback((id: string) => { setSelectedId(id); setNewChat(false); }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOverlay({ kind: 'search' }); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); setNewChat(true); }
      if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); setOverlay({ kind: 'settings' }); }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);

  if (!state) return <div className="app app--loading" />;

  return (
    <div className="app">
      <Sidebar state={state} selectedId={newChat ? null : selectedId} onSelect={openBot}
        onSearch={() => setOverlay({ kind: 'search' })} onNewChat={() => setNewChat(true)}
        onAccount={setAccountMenu} onConnectApps={() => setOverlay({ kind: 'connect' })} />
      <main className="main">
        {newChat || !bot ? (
          <NewChat state={state} onOpenBot={openBot} onClose={() => bot && setNewChat(false)} />
        ) : (
          <ChatView bot={bot} messages={state.messages[bot.id] ?? []} accentMode={state.settings.accent} spellcheck={state.settings.spellcheck}
            detailsOpen={detailsOpen} onToggleDetails={() => setDetailsOpen(o => !o)}
            state={state} onViewSkill={id => setSkillView({ id, botId: bot.id })} />
        )}
      </main>
      {detailsOpen && bot && !newChat && (
        <DetailsPanel state={state} bot={bot} messages={state.messages[bot.id] ?? []} onClose={() => setDetailsOpen(false)}
          onOpenConnect={() => setOverlay({ kind: 'connect', initial: bot.runtime })}
          onBrowseSkills={() => setSkillBrowser({ botId: bot.id })} onViewSkill={id => setSkillView({ id, botId: bot.id })} />
      )}

      {accountMenu && (
        <Menu anchor={accountMenu} placement="above-start" width={228} onClose={() => setAccountMenu(null)} items={[
          { icon: 'plug', label: 'Agents & providers', chevron: true, onSelect: () => setOverlay({ kind: 'connect' }) },
          { icon: 'cube', label: 'Skills', onSelect: () => setSkillBrowser({}) },
          { icon: 'display', label: 'Computer', onSelect: () => setOverlay({ kind: 'settings' }) },
          { icon: 'settings-gear', label: 'Settings', onSelect: () => setOverlay({ kind: 'settings' }) },
          { separator: true },
          { icon: 'person-add', label: 'New agent', onSelect: () => setNewChat(true) },
        ]} />
      )}
      {overlay?.kind === 'settings' && <SettingsDialog state={state} onClose={() => setOverlay(null)} />}
      {overlay?.kind === 'search' && <SearchPalette state={state} onOpenBot={openBot} onOpenSettings={() => setOverlay({ kind: 'settings' })} onClose={() => setOverlay(o => (o?.kind === 'search' ? null : o))} />}
      {overlay?.kind === 'connect' && <ConnectApps state={state} initial={overlay.initial} onClose={() => setOverlay(null)} onBrowseSkills={() => setSkillBrowser({})} />}
      {skillBrowser && <SkillBrowser state={state} botId={skillBrowser.botId} onClose={() => setSkillBrowser(null)} onView={id => setSkillView({ id, botId: skillBrowser.botId })} />}
      {skillView && <SkillViewer state={state} skillId={skillView.id} botId={skillView.botId} onClose={() => setSkillView(null)} />}
    </div>
  );
}
