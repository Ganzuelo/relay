import { NotificationBell } from './Notifications';
import { useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { AppState, Bot } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { UserAvatar } from './UserAvatar';
import { Menu, type MenuItem } from './Menu';
import { Modal } from './Modal';
import { NewProjectDialog, ProjectsSection } from './Projects';
import { ticketsBadge } from './Tickets';
import { SidebarSection } from './SidebarSection';
import { agentProject, type ProjectTask } from '../../shared/projectActivity';
import { activityOrder, sortSidebarAgents } from '../../shared/sidebarOrder';
import { useReorderAnimation } from '../lib/useReorderAnimation';
import { agentPhase } from '../../shared/agentPhase';

function preview(state: AppState, bot: Bot) {
  const list = state.messages[bot.id] ?? [];
  const phase = agentPhase(bot, state.bots, list[list.length - 1]?.streaming === true);
  if (phase.label) return phase.label;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m.role === 'assistant' || m.role === 'user') return m.text.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
    // Grok Bot's sent/received agent message previews: "Messaged Jim: …", "Message from Jim: …".
    if (m.role === 'peer' && m.peer) {
      const name = state.bots.find(b => b.id === m.peer!.agent.id)?.name ?? m.peer.agent.name;
      return `${m.peer.direction === 'in' ? 'Message from' : 'Messaged'} ${name}: ${m.text.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim()}`;
    }
    if (m.role === 'error') return m.text;
  }
  return '';
}

interface Props {
  state: AppState;
  selectedId: string | null;
  onSelect(id: string): void;
  onSearch(): void;
  onNewAgent(): void;
  onSettings(): void;
  /** Mark an agent unread; the open chat keeps it unread until the user opens it again. */
  onMarkUnread(id: string): void;
  onChoosePrimary(mode: 'intro' | 'choose'): void;
  selectedProjectId: string | null;
  /** Projects whose folder is missing on disk. */
  missingFolders: Set<string>;
  onOpenProject(id: string): void;
  onOpenTask(task: ProjectTask): void;
  onStartProjectTask(project: import('../../shared/types').Project): void;
  /** The Tickets page (tickets across projects) is open. */
  ticketsSelected: boolean;
  onOpenTickets(): void;
  onNewTicket(): void;
}

type RowMenu = { botId: string; anchor: HTMLElement; point: { x: number; y: number } };

export function Sidebar({ state, selectedId, onSelect, onSearch, onNewAgent, onSettings, onMarkUnread, onChoosePrimary, selectedProjectId, missingFolders, onOpenProject, onOpenTask, onStartProjectTask, ticketsSelected, onOpenTickets, onNewTicket }: Props) {
  // Grok Bot: pinned agents sit in a compact tile grid (primary is auto-pinned); everyone else is a recency list.
  const primary = state.settings.primaryAgentId;
  const pins = state.settings.pinnedAgentIds ?? [];
  const pinned = (id: string) => pins.includes(id);
  const [menu, setMenu] = useState<RowMenu | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Bot | null>(null);
  const [adding, setAdding] = useState<HTMLElement | null>(null);
  const [newProject, setNewProject] = useState(false);
  // While the pointer or keyboard focus is in the list (or a row menu is open), activity doesn't reorder it, so
  // the row about to be clicked stays put; pinning still applies at once. The held order is released on leave.
  const [pointerIn, setPointerIn] = useState(false);
  const [focusIn, setFocusIn] = useState(false);
  const held = useRef<Map<string, number> | null>(null);
  const holding = pointerIn || focusIn || !!menu || !!renaming;
  const byActivity = activityOrder(state.bots);
  if (!holding) held.current = null;
  else if (!held.current) held.current = byActivity;
  const ordered = sortSidebarAgents(state.bots, pins, held.current ?? byActivity);
  const pinnedBots = ordered.filter(b => pinned(b.id));
  const listBots = ordered.filter(b => !pinned(b.id));
  // Agents slide to their new place when recent activity reorders them.
  const listRef = useRef<HTMLElement>(null);
  useReorderAnimation(listRef);

  // Right-click, Shift+F10 or the Menu key opens the agent's menu (Grok Bot's sidebar context menu).
  const openMenu = (bot: Bot, e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    setMenu({ botId: bot.id, anchor: e.currentTarget, point: { x: e.clientX, y: e.clientY } });
  };
  const menuKey = (bot: Bot, e: KeyboardEvent<HTMLElement>) => {
    if (!(e.shiftKey && e.key === 'F10') && e.key !== 'ContextMenu') return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ botId: bot.id, anchor: e.currentTarget, point: { x: r.left + 24, y: r.bottom - 6 } });
  };
  const items = (bot: Bot): MenuItem[] => {
    const isPrimary = bot.id === primary;
    const busy = bot.status === 'working' || bot.status === 'waiting';
    const isPinned = pinned(bot.id);
    const pin: MenuItem[] = [{ icon: isPinned ? 'pin-off' : 'pin', label: isPinned ? 'Unpin' : 'Pin', onSelect: () => { api().updateBot(bot.id, { pinned: !isPinned }); } }];
    const makePrimary: MenuItem[] = isPrimary ? [] : [{ icon: 'star', label: 'Make primary agent', onSelect: () => { api().setPrimaryAgent(bot.id); } }];
    return [
      ...pin,
      bot.unread
        ? { icon: 'mail-open', label: 'Mark as read', onSelect: () => { api().markRead(bot.id); } }
        : { icon: 'envelope', label: 'Mark as unread', onSelect: () => onMarkUnread(bot.id) },
      { separator: true },
      { icon: 'pencil', label: 'Rename', onSelect: () => setRenaming(bot.id) },
      { icon: 'pencil-square', label: 'New task', disabled: busy, hint: busy ? `${bot.name} is working. Stop it first.` : undefined,
        onSelect: () => { onSelect(bot.id); api().startTask(bot.id, false); } },
      ...makePrimary,
      { separator: true },
      isPrimary
        ? { icon: 'arrow-left-right', label: 'Replace with a different agent', onSelect: () => onChoosePrimary('choose') }
        : { icon: 'trash', label: 'Delete agent…', danger: true, onSelect: () => setDeleting(bot) },
    ];
  };
  const menuBot = menu && state.bots.find(b => b.id === menu.botId);

  return (
    <aside className="sidebar">
      <div className="sidebar__list">
        {pinnedBots.length > 0 && (
          <div className="pin-grid" role="group" aria-label="Pinned agents">
            {pinnedBots.map(bot => {
              const selected = bot.id === selectedId;
              if (renaming === bot.id) return (
                <div key={bot.id} className={'pin-tile is-renaming' + (selected ? ' is-selected' : '')}>
                  <span className="pin-tile__avatar"><BotAvatar bot={bot} messages={state.messages[bot.id]} size={60} /></span>
                  <RenameField bot={bot} className="field pin-tile__rename" onDone={() => setRenaming(null)} />
                </div>
              );
              return (
                <button key={bot.id} type="button" className={'pin-tile' + (selected ? ' is-selected' : '') + (menu?.botId === bot.id ? ' is-menu-open' : '')}
                  onClick={() => onSelect(bot.id)} onContextMenu={e => openMenu(bot, e)} onKeyDown={e => menuKey(bot, e)}
                  aria-haspopup="menu" aria-label={agentAria(bot, primary, true)}>
                  <span className="pin-tile__avatar">
                    <BotAvatar bot={bot} messages={state.messages[bot.id]} size={60} />
                    {bot.id === primary && <span className="pin-tile__primary" title="Primary agent"><Icon name="star" size={10} filled /></span>}
                    {bot.unread && (!selected || bot.status === 'idle') && <span className="unread-dot pin-tile__unread" />}
                  </span>
                  <span className="pin-tile__name">{bot.name}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="sidebar__actions">
          <button className={'icon-button icon-button--ghost' + (adding ? ' is-active' : '')} aria-label="Add" title="Add" data-tooltip aria-haspopup="menu" aria-expanded={!!adding}
            onClick={e => setAdding(adding ? null : e.currentTarget)}><Icon name="plus" size={18} /></button>
          <TicketsButton state={state} selected={ticketsSelected} onOpen={onOpenTickets} />
          <NotificationBell state={state} onOpenBot={onSelect} />
          <button className="icon-button icon-button--ghost" aria-label="Search" title="Search" data-tooltip onClick={onSearch}><Icon name="search" size={18} /></button>
        </div>
        <SidebarSection name="Agents" storageKey="relay.sidebar.agents.collapsed" action={
          <button type="button" className="icon-button icon-button--ghost icon-button--small" aria-label="New agent" title="New agent" onClick={onNewAgent}><Icon name="plus" size={16} /></button>
        }>
        <nav className="sidebar__group" aria-label="Agents" ref={listRef}
          onPointerEnter={() => setPointerIn(true)} onPointerLeave={() => setPointerIn(false)}
          // Only keyboard focus holds the order; a clicked row keeps focus after the click and shouldn't freeze it.
          onFocus={e => setFocusIn((e.target as HTMLElement).matches(':focus-visible'))} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusIn(false); }}>
          {listBots.map(bot => {
            const avatar = (
              <span className="bot-row__avatar">
                <BotAvatar bot={bot} messages={state.messages[bot.id]} size={36} />
              </span>
            );
            const project = agentProject(state, bot);
            if (renaming === bot.id) return (
              <div key={bot.id} data-reorder-key={bot.id}>
                <div className={'bot-row is-renaming' + (bot.id === selectedId ? ' is-selected' : '')}>
                  {avatar}
                  <RenameField bot={bot} onDone={() => setRenaming(null)} />
                </div>
              </div>
            );
            return (
              <div key={bot.id} data-reorder-key={bot.id}>
                <button className={'bot-row' + (bot.id === selectedId ? ' is-selected' : '') + (menu?.botId === bot.id ? ' is-menu-open' : '')} onClick={() => onSelect(bot.id)}
                  onContextMenu={e => openMenu(bot, e)} onKeyDown={e => menuKey(bot, e)} aria-haspopup="menu"
                  aria-label={agentAria(bot, primary, false, project?.name)}>
                  {avatar}
                  <span className="bot-row__text">
                    <span className="bot-row__title">
                      <span className="bot-row__name">{bot.name}</span>
                      {bot.label && <span className="chip">{bot.label}</span>}
                      {project && (
                        // A span, not a button: the row is already a button. Clicking it opens the project instead of the chat.
                        <span className="chip chip--project" role="link" tabIndex={-1} title={`Open ${project.name}`}
                          onClick={e => { e.stopPropagation(); onOpenProject(project.id); }}>{project.name}</span>
                      )}
                    </span>
                    <span className={'bot-row__preview' + (bot.status === 'error' ? ' is-error' : '')}>{preview(state, bot)}</span>
                  </span>
                  {bot.unread && (bot.id !== selectedId || bot.status === 'idle') && <span className="unread-dot" />}
                </button>
              </div>
            );
          })}
          {state.bots.length === 0 && <p className="sidebar__hint">No agents yet. Press + to create one.</p>}
        </nav>
        </SidebarSection>
        <ProjectsSection state={state} selectedProjectId={selectedProjectId} missing={missingFolders} onOpenProject={onOpenProject} onOpenTask={onOpenTask} onStartProjectTask={onStartProjectTask} />
      </div>
      {adding && <Menu anchor={adding} placement="below-start" onClose={() => setAdding(null)} items={[
        { icon: 'bot', label: 'New agent', onSelect: onNewAgent },
        { icon: 'board', label: 'New ticket', onSelect: onNewTicket },
        { icon: 'folder', label: 'New project', onSelect: () => setNewProject(true) },
      ]} />}
      {newProject && <NewProjectDialog connections={state.sshConnections} onClose={() => setNewProject(false)} onCreated={id => { setNewProject(false); onOpenProject(id); }} />}
      <div className="sidebar__footer">
        <div className="account-button">
          <UserAvatar settings={state.settings} size={36} />
          <span className="account-button__text">
            <span className="account-button__name">{state.settings.userName || 'You'}</span>
            {state.settings.userOrg && <span className="account-button__org">{state.settings.userOrg}</span>}
          </span>
        </div>
        <button className="icon-button icon-button--ghost sidebar__settings" aria-label="Settings" title="Settings (Ctrl+,)" onClick={onSettings}><Icon name="settings-gear" size={18} /></button>
      </div>
      {menu && menuBot && <Menu anchor={menu.anchor} point={menu.point} placement="below-start" className="context-menu" width={220}
        items={items(menuBot)} onClose={() => {
          // Return focus to the row only if closing the menu left it nowhere (Escape or a menu item), not after a click elsewhere.
          const anchor = menu.anchor;
          requestAnimationFrame(() => { if (document.activeElement === document.body && anchor.isConnected) anchor.focus(); });
          setMenu(null);
        }} />}
      {deleting && <DeleteAgentDialog bot={deleting} onClose={() => setDeleting(null)} />}
    </aside>
  );
}

function agentAria(bot: Bot, primary: string | undefined, isPinned: boolean, project?: string) {
  return bot.name + (bot.id === primary ? ', Primary agent' : '') + (isPinned ? ', Pinned' : '') + (project ? `, in ${project}` : '') + (bot.unread ? ', Unread activity' : '');
}

/** Renames an agent in place: Enter or leaving the field saves, Escape cancels. */
function RenameField({ bot, onDone, className = 'field bot-row__rename' }: { bot: Bot; onDone(): void; className?: string }) {
  const [name, setName] = useState(bot.name);
  const [done, setDone] = useState(false);
  const finish = (save: boolean) => {
    if (done) return;
    setDone(true);
    const next = name.trim().slice(0, 40);
    if (save && next && next !== bot.name) api().updateBot(bot.id, { name: next }).catch(() => {});
    onDone();
  };
  return (
    <input className={className} autoFocus value={name} maxLength={40} aria-label={`Rename ${bot.name}`}
      onFocus={e => e.currentTarget.select()} onChange={e => setName(e.target.value)} onBlur={() => finish(true)}
      onKeyDown={e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') { e.preventDefault(); finish(false); } }} />
  );
}

function DeleteAgentDialog({ bot, onClose }: { bot: Bot; onClose(): void }) {
  const [error, setError] = useState('');
  const remove = () => api().deleteBot(bot.id).then(onClose, e => setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
  return (
    <Modal className="confirm-dialog" onClose={onClose} ariaLabel={`Delete ${bot.name}`}>
      <h2 className="confirm-dialog__title">Delete {bot.name}?</h2>
      <p className="confirm-dialog__text">This removes the agent and its chat history from Relay. Memories it saved stay in Settings › Memory.</p>
      {error && <p className="confirm-dialog__error" role="alert">{error}</p>}
      <div className="confirm-dialog__actions">
        <button className="pill-button" autoFocus onClick={onClose}>Cancel</button>
        <button className="pill-button pill-button--danger" onClick={remove}>Delete</button>
      </div>
    </Modal>
  );
}

const MARKS: Record<string, { bg: string; fg: string; text: string }> = {
  'codex': { bg: '#f5f5f5', fg: '#121212', text: '>_' },
  'claude-code': { bg: '#d97757', fg: '#fff', text: '✳' },
  'anthropic': { bg: '#d97757', fg: '#fff', text: 'A' },
  'openai': { bg: '#f5f5f5', fg: '#121212', text: '◎' },
  'xai': { bg: '#000', fg: '#fff', text: 'X' },
  'muse': { bg: '#905afb', fg: '#fff', text: 'M' },
};

/** Simple monogram tiles; original brand logos are not bundled. */
export function ProviderMark({ kind, size = 42 }: { kind: string; size?: number }) {
  const m = MARKS[kind] ?? { bg: '#1f1f1f', fg: '#f5f5f5', text: '?' };
  return (
    <span className="provider-mark" style={{ width: size, height: size, background: m.bg, color: m.fg, fontSize: size * 0.42, borderRadius: size * 0.24 }}>
      {m.text}
    </span>
  );
}

/** Opens the Tickets page; the badge counts what needs the user plus what waits in the Inbox. */
function TicketsButton({ state, selected, onOpen }: { state: AppState; selected: boolean; onOpen(): void }) {
  const count = ticketsBadge(state);
  return (
    <button className={'icon-button icon-button--ghost notification-bell tickets-button' + (selected ? ' is-active' : '')} onClick={onOpen} aria-current={selected ? 'page' : undefined}
      aria-label={count ? `Tickets, ${count} need${count === 1 ? 's' : ''} you` : 'Tickets'} title="Tickets" data-tooltip>
      <Icon name="board" size={18} />
      {count > 0 && <span className="notification-badge" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
    </button>
  );
}
