import { useProjectFolderTrust } from './ProjectFolderAccess';
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import type { AppState, Project, ProjectInput, ProjectModule, ProjectPatch, SshConnection, SshHostKey } from '../../shared/types';
import { projectModules } from '../../shared/projectModules';
import { resolveRepository } from '../../shared/repository';
import { sshServerFromConnection } from '../../shared/sshConnection';
import { projectActivity, projectTasks, sortProjects, START_TASK_HINT, STATUS_TEXT, type ProjectTask } from '../../shared/projectActivity';
import { api, Icon, inkColor } from '../lib/ui';
import { PROJECT_ICONS, projectIcon } from '../lib/icons';
import { BotAvatar } from './BotAvatar';
import { ColorSwatches } from './ColorPicker';
import { Menu, type MenuItem } from './Menu';
import { Modal } from './Modal';
import { Callout } from './controls';
import { SidebarSection } from './SidebarSection';
import { ProjectSectionHeader } from './ProjectSectionHeader';
import { ProjectDocs, ProjectGitSection, useProjectGit } from './ProjectPanels';
import { ProjectTickets } from './Tickets';
import { AddModule, ModuleMenu } from './ProjectModules';
import { SshFields, type SshServer } from './SshFields';
import { SshConnectionDialog } from './SshConnections';
import { RemoteFolderBrowser } from './RemoteFolderBrowser';
import { ConnectionBadge, ConnectionProblem, HostKeyConfirm } from './McpConnections';
import { ProjectDeployments } from './ProjectDeployments';
import { ProjectSettings, createProjectSaveQueue, type ProjectSettingsFocus } from './ProjectSettings';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

let projectLeaveGuard: (() => Promise<boolean>) | null = null;
/** Resolves false when project settings still has edits the user chose to keep. */
export function confirmLeaveProjectPage(): Promise<boolean> {
  return projectLeaveGuard ? projectLeaveGuard() : Promise.resolve(true);
}
function setProjectLeaveGuard(guard: (() => Promise<boolean>) | null) {
  projectLeaveGuard = guard;
}
const folderName = (folder: string) => folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

/** Projects whose folder is no longer on disk; rechecked when projects change and when the window regains focus. */
export function useMissingFolders(projects: Project[]): Set<string> {
  const [missing, setMissing] = useState<Set<string>>(new Set());
  useEffect(() => {
    let live = true;
    const check = () => api().listProjects().then(list => { if (live) setMissing(new Set(list.filter(p => p.folderMissing).map(p => p.id))); }, () => {});
    check();
    window.addEventListener('focus', check);
    return () => { live = false; window.removeEventListener('focus', check); };
  }, [projects]);
  return missing;
}

/** Expanded projects, remembered on this computer. */
function useExpanded(): [Set<string>, (id: string) => void] {
  const key = 'relay.projects.expanded';
  const [ids, setIds] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(key) ?? '[]')); } catch { return new Set(); } });
  const toggle = (id: string) => setIds(prev => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    localStorage.setItem(key, JSON.stringify([...next]));
    return next;
  });
  return [ids, toggle];
}

/** A project's square tile: its icon in its color, over a muted wash of the same color. */
export function ProjectTile({ project, dot, size = 36, onClick, label, expanded }: { project: Pick<Project, 'icon' | 'color'>; dot?: 'working' | 'approval' | null; size?: number; onClick?(e: MouseEvent<HTMLButtonElement>): void; label?: string; expanded?: boolean }) {
  const body = (
    <>
      <Icon name={projectIcon(project.icon)} size={Math.round(size * 0.53)} strokeWidth={1.75} />
      {dot && <span className={'project-tile__dot is-' + dot} />}
    </>
  );
  const ink = inkColor(project.color);
  const style = { width: size, height: size, borderRadius: size * 10 / 36, color: ink, background: `color-mix(in srgb, ${ink} 22%, #1c1c1c)` };
  return onClick
    ? <button type="button" className="project-tile is-button" style={style} onClick={onClick} aria-label={label} aria-haspopup="dialog" aria-expanded={expanded}>{body}</button>
    : <span className="project-tile" style={style} aria-hidden>{body}</span>;
}

type RowMenu = { projectId: string; anchor: HTMLElement; point: { x: number; y: number } };

interface SectionProps {
  state: AppState;
  selectedProjectId: string | null;
  missing: Set<string>;
  onOpenProject(id: string): void;
  onOpenTask(task: ProjectTask): void;
  onStartProjectTask(project: Project): void;
}

export function ProjectsSection({ state, selectedProjectId, missing, onOpenProject, onOpenTask, onStartProjectTask }: SectionProps) {
  const projects = sortProjects(state, state.projects);
  const [expanded, toggle] = useExpanded();
  const [menu, setMenu] = useState<RowMenu | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [picking, setPicking] = useState<{ projectId: string; anchor: HTMLElement } | null>(null);
  const [removing, setRemoving] = useState<Project | null>(null);
  const [creating, setCreating] = useState(false);

  const openMenu = (project: Project, e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    setMenu({ projectId: project.id, anchor: e.currentTarget, point: { x: e.clientX, y: e.clientY } });
  };
  const menuKey = (project: Project, e: KeyboardEvent<HTMLElement>) => {
    if (!(e.shiftKey && e.key === 'F10') && e.key !== 'ContextMenu') return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ projectId: project.id, anchor: e.currentTarget, point: { x: r.left + 24, y: r.bottom - 6 } });
  };
  const items = (project: Project): MenuItem[] => [
    { icon: project.pinned ? 'pin-off' : 'pin', label: project.pinned ? 'Unpin' : 'Pin', onSelect: () => { api().updateProject(project.id, { pinned: !project.pinned }); } },
    { icon: 'pencil', label: 'Rename', onSelect: () => setRenaming(project.id) },
    { icon: 'palette', label: 'Change icon…', onSelect: () => menu && setPicking({ projectId: project.id, anchor: menu.anchor }) },
    { icon: 'pencil-square', label: 'Start task', disabled: !!project.location || missing.has(project.id) || !project.folderTrust || state.bots.length === 0, hint: project.location ? 'Remote project execution is not enabled yet' : missing.has(project.id) ? 'Folder not found' : !project.folderTrust ? 'Trust the folder first' : state.bots.length === 0 ? 'Create an agent first' : START_TASK_HINT, onSelect: () => onStartProjectTask(project) },
    { icon: 'folder-open', label: 'Open folder', disabled: missing.has(project.id), hint: missing.has(project.id) ? 'Folder not found' : undefined,
      onSelect: () => { api().openProjectFolder(project.id).catch(() => {}); } },
    { separator: true },
    { icon: 'trash', label: 'Remove project…', danger: true, onSelect: () => setRemoving(project) },
  ];
  const menuProject = menu && state.projects.find(p => p.id === menu.projectId);

  return (
    <>
      <SidebarSection name="Projects" storageKey="relay.sidebar.projects.collapsed" action={
        <button type="button" className="icon-button icon-button--ghost icon-button--small" aria-label="New project" title="New project" onClick={() => setCreating(true)}><Icon name="plus" size={16} /></button>
      }>
      {projects.map((project, i) => {
        // A hairline separates pinned projects from the rest, as for agents.
        const divider = project.pinned && i < projects.length - 1 && !projects[i + 1].pinned ? <div className="sidebar__divider" role="separator" /> : null;
        const activity = projectActivity(state, project);
        const isMissing = missing.has(project.id);
        const open = expanded.has(project.id) && activity.live.length > 0;
        const selected = project.id === selectedProjectId;
        const tile = <span className="bot-row__avatar"><ProjectTile project={project} dot={activity.dot} /></span>;
        if (renaming === project.id) return (
          <div key={project.id}>
            <div className={'bot-row project-row is-renaming' + (selected ? ' is-selected' : '')}>
              {tile}
              <ProjectRenameField project={project} onDone={() => setRenaming(null)} />
            </div>
            {divider}
          </div>
        );
        return (
          <div key={project.id} className="project-group">
            <div className="project-row__wrap">
              <button className={'bot-row project-row' + (selected ? ' is-selected' : '') + (menu?.projectId === project.id ? ' is-menu-open' : '') + (activity.live.length ? ' has-toggle' : '')}
                onClick={() => onOpenProject(project.id)} onContextMenu={e => openMenu(project, e)} onKeyDown={e => menuKey(project, e)} aria-haspopup="menu"
                aria-label={activity.label + (isMissing ? ', Folder not found' : '')}>
                {tile}
                <span className="bot-row__text">
                  <span className="bot-row__title"><span className="bot-row__name">{project.name}</span></span>
                  <span className={'bot-row__preview' + (isMissing ? ' is-error' : '')}>{isMissing ? 'Folder not found' : activity.subtitle}</span>
                </span>
                {activity.unread && !selected && <span className="unread-dot" />}
              </button>
              {activity.live.length > 0 && (
                <button className="project-row__toggle" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${project.name} tasks`} onClick={() => toggle(project.id)}>
                  <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
                </button>
              )}
            </div>
            {open && (
              <ul className="project-tasks" aria-label={`${project.name} live tasks`}>
                {activity.live.map(task => (
                  <li key={task.session.id}>
                    <button className="project-task" onClick={() => onOpenTask(task)} aria-label={`${task.session.title}, ${task.bot.name}, ${STATUS_TEXT[task.status!]}`}>
                      <BotAvatar bot={task.bot} messages={state.messages[task.bot.id]} size={20} />
                      <span className="project-task__text">
                        <span className="project-task__title">{task.session.title}</span>
                        <span className="project-task__meta">{task.bot.name} · {STATUS_TEXT[task.status!]}</span>
                      </span>
                      <span className={'status-dot is-' + task.status} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {divider}
          </div>
        );
      })}
      {projects.length === 0 && <p className="sidebar__hint">Group work on a folder. Press + to add a project.</p>}
      </SidebarSection>
      {menu && menuProject && <Menu anchor={menu.anchor} point={menu.point} placement="below-start" className="context-menu" width={220}
        items={items(menuProject)} onClose={() => {
          const anchor = menu.anchor;
          requestAnimationFrame(() => { if (document.activeElement === document.body && anchor.isConnected) anchor.focus(); });
          setMenu(null);
        }} />}
      {picking && <ProjectIconPopover project={state.projects.find(p => p.id === picking.projectId)} anchor={picking.anchor} onClose={() => setPicking(null)} />}
      {removing && <RemoveProjectDialog project={removing} onClose={() => setRemoving(null)} />}
      {creating && <NewProjectDialog connections={state.sshConnections} onClose={() => setCreating(false)} onCreated={id => { setCreating(false); onOpenProject(id); }} />}
    </>
  );
}

/** Renames a project in place: Enter or leaving the field saves, Escape cancels. A rejected name keeps the field open. */
function ProjectRenameField({ project, onDone }: { project: Project; onDone(): void }) {
  const [name, setName] = useState(project.name);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const finish = (save: boolean) => {
    if (saving) return;
    const next = name.trim();
    if (!save || !next || next === project.name) { onDone(); return; }
    setSaving(true);
    api().updateProject(project.id, { name: next }).then(onDone, e => {
      setSaving(false);
      const message = cleanError(e);
      setError(message);
      // Show the reason beside the field (a name clash, or @ in the name).
      input.current?.setCustomValidity(message);
      input.current?.reportValidity();
    });
  };
  return (
    <input ref={input} className={'field bot-row__rename' + (error ? ' is-invalid' : '')} autoFocus value={name} maxLength={40} aria-label={`Rename ${project.name}`}
      aria-invalid={!!error} onFocus={e => e.currentTarget.select()} onChange={e => { setName(e.target.value); setError(''); e.currentTarget.setCustomValidity(''); }}
      // Leaving a rejected name cancels the rename.
      onBlur={() => { if (error) onDone(); else finish(true); }}
      onKeyDown={e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') { e.preventDefault(); onDone(); } }} />
  );
}

const iconLabel = (name: string) => name.replace(/-\d+$/, '').replace(/-/g, ' ');

/** Search, the icon grid and the color swatches. Every pick applies immediately. */
function IconPicker({ icon, color, onChange }: { icon: string; color: Project['color']; onChange(patch: Pick<ProjectPatch, 'icon' | 'color'>): void }) {
  const [query, setQuery] = useState('');
  const current = projectIcon(icon);
  const q = query.trim().toLowerCase();
  const icons = q ? PROJECT_ICONS.filter(name => iconLabel(name).includes(q)) : PROJECT_ICONS;
  return (
    <div className="icon-picker">
      <label className="icon-picker__search">
        <Icon name="search" size={14} />
        <input autoFocus value={query} placeholder="Search icons" aria-label="Search icons" spellCheck={false} onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && icons.length) { e.preventDefault(); onChange({ icon: icons[0] }); } }} />
      </label>
      <div className="icon-picker__grid" role="radiogroup" aria-label="Icon">
        {icons.map(name => (
          <button key={name} type="button" role="radio" aria-checked={name === current} aria-label={iconLabel(name)} title={iconLabel(name)}
            className={'icon-picker__icon' + (name === current ? ' is-selected' : '')} style={name === current ? { color: inkColor(color) } : undefined} onClick={() => onChange({ icon: name })}>
            <Icon name={name} size={18} strokeWidth={1.75} />
          </button>
        ))}
        {icons.length === 0 && <p className="icon-picker__empty text-tertiary">No icons match “{query.trim()}”.</p>}
      </div>
      <div className="icon-picker__divider" />
      <ColorSwatches className="icon-picker__colors" noun="project color" value={color} onChange={c => onChange({ color: c })} />
    </div>
  );
}

/** The icon picker in a popover beside `anchor`. Closes on an outside press or Escape. */
function IconPopover({ anchor, icon, color, onChange, onClose }: { anchor: HTMLElement; icon: string; color: Project['color']; onChange(patch: Pick<ProjectPatch, 'icon' | 'color'>): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.getBoundingClientRect(), el = ref.current!;
      const w = el.offsetWidth, h = el.offsetHeight;
      // Below the anchor, or above it when there's no room.
      const top = a.bottom + 6 + h > innerHeight - 8 && a.top - 6 - h >= 8 ? a.top - 6 - h : a.bottom + 6;
      setPos({ left: Math.max(8, Math.min(a.left, innerWidth - w - 8)), top: Math.max(8, Math.min(top, innerHeight - h - 8)) });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(ref.current!);
    window.addEventListener('resize', place);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); };
  }, [anchor]);
  useEffect(() => {
    const down = (e: globalThis.MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose(); };
    // `.menu` on the popover keeps an open dialog underneath from also closing on this Escape.
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); anchor.focus(); } };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [anchor, onClose]);
  return (
    <div ref={ref} className="menu icon-popover" role="dialog" aria-label="Icon and color" style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}>
      <IconPicker icon={icon} color={color} onChange={onChange} />
    </div>
  );
}

/** Restyles a saved project from the sidebar or its page; each pick saves straight away. */
function ProjectIconPopover({ project, anchor, onClose, save }: { project: Project | undefined; anchor: HTMLElement; onClose(): void; save?(patch: Pick<ProjectPatch, 'icon' | 'color'>): Promise<unknown> }) {
  useEffect(() => { if (!project) onClose(); }, [project, onClose]);
  if (!project) return null;
  return <IconPopover anchor={anchor} icon={project.icon} color={project.color} onClose={onClose}
    onChange={patch => { void (save ? save(patch) : api().updateProject(project.id, patch)).catch(() => {}); }} />;
}

function RemoveProjectDialog({ project, onClose }: { project: Project; onClose(): void }) {
  const [error, setError] = useState('');
  const remove = () => api().removeProject(project.id).then(onClose, e => setError(cleanError(e)));
  return (
    <Modal className="confirm-dialog" onClose={onClose} ariaLabel={`Remove ${project.name}`}>
      <h2 className="confirm-dialog__title">Remove {project.name}?</h2>
      <p className="confirm-dialog__text">This removes the project from Relay. Its folder, files, branches and Git history stay exactly as they are.</p>
      {error && <p className="confirm-dialog__error" role="alert">{error}</p>}
      <div className="confirm-dialog__actions">
        <button className="pill-button" autoFocus onClick={onClose}>Cancel</button>
        <button className="pill-button pill-button--danger" onClick={remove}>Remove</button>
      </div>
    </Modal>
  );
}

/** Which field an error from ProjectService belongs to. */
function errorField(message: string): 'name' | 'path' | 'instructions' | 'form' {
  if (/name/i.test(message)) return 'name';
  if (/folder|repository|ENOENT|no such file/i.test(message)) return 'path';
  if (/instructions/i.test(message)) return 'instructions';
  return 'form';
}

type Source = 'folder' | 'clone' | 'ssh';
interface ConnectedRepo { label: string; url: string }

export function NewProjectDialog({ connections: liveConnections, onClose, onCreated }: { connections?: SshConnection[]; onClose(): void; onCreated(id: string): void }) {
  const [form, setForm] = useState<ProjectInput & { icon: string; color: Project['color'] }>({ name: '', path: '', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'black' });
  const [remoteFolder, setRemoteFolder] = useState('');
  const [place, setPlace] = useState<'local' | 'remote'>('local');
  const [pickedRepo, setPickedRepo] = useState<ConnectedRepo | null>(null);
  const [githubRepos, setGithubRepos] = useState<ConnectedRepo[]>([]);
  const [githubStatus, setGithubStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [repoQuery, setRepoQuery] = useState('');
  const [fetchedConnections, setFetchedConnections] = useState<SshConnection[]>([]);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [pendingConnection, setPendingConnection] = useState<SshConnection | null>(null);
  const [placeMenu, setPlaceMenu] = useState<HTMLElement | null>(null);
  const [addingConnection, setAddingConnection] = useState(false);
  const [nameEdited, setNameEdited] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<'name' | 'path' | 'repo' | 'instructions' | 'form', string>>>({});
  const [saving, setSaving] = useState(false);
  // Git refused the folder's repository because another account owns it; the user can trust it and retry.
  const [trustable, setTrustable] = useState(false);
  // Start from a folder on disk, or clone a repository into a new folder first.
  const [source, setSource] = useState<Source>('folder');
  const [repo, setRepo] = useState('');
  const [parent, setParent] = useState('');
  const [cloning, setCloning] = useState(false);
  const [styling, setStyling] = useState<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);
  // A new SSH server waiting for the user to confirm its fingerprint before the project is created.
  const [hostKey, setHostKey] = useState<{ host: string; keys: SshHostKey[] } | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const connections = liveConnections ?? fetchedConnections;
  const selected = connections.find(c => c.id === connectionId) ?? (pendingConnection?.id === connectionId ? pendingConnection : undefined) ?? (place === 'remote' ? connections[0] : undefined);
  const remoteServer = selected ? sshServerFromConnection(selected) : undefined;
  const set = (patch: Partial<ProjectInput>) => setForm(f => ({ ...f, ...patch }));
  const repoName = (text: string) => text.trim().replace(/\/+$/, '').split(/[/:]/).pop()?.replace(/\.git$/i, '') ?? '';
  const target = source === 'clone' && parent && repoName(repo) ? `${parent.replace(/[\\/]+$/, '')}\\${repoName(repo)}` : '';

  const applyFolder = (folder: string) => {
    set({ path: folder, ...(nameEdited ? {} : { name: folderName(folder).slice(0, 40) }) });
    setErrors(e => ({ ...e, path: undefined, ...(nameEdited ? {} : { name: undefined }) }));
    setTrustable(false);
  };
  const choose = async () => {
    const folder = await api().chooseDirectory();
    if (folder) applyFolder(folder);
  };
  const chooseParent = async () => {
    const folder = await api().chooseDirectory();
    if (folder) { setParent(folder); setErrors(x => ({ ...x, path: undefined })); }
  };
  const pickSource = (next: Source) => { setSource(next); setErrors({}); setTrustable(false); setDragging(false); setHostKey(null); };

  // A folder dropped on the zone is the project folder, or in clone mode where the clone goes.
  const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const drop = (e: DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault(); setDragging(false);
    if (saving || source === 'ssh') return;
    const item = Array.from(e.dataTransfer.items).find(i => i.kind === 'file');
    const file = e.dataTransfer.files[0];
    const folder = file && item?.webkitGetAsEntry()?.isDirectory ? api().pathForFile(file) : '';
    if (!folder) { setErrors(x => ({ ...x, path: 'Drop a folder, not a file.' })); return; }
    if (source === 'clone') { setParent(folder); setErrors(x => ({ ...x, path: undefined })); }
    else applyFolder(folder);
  };

  const trustServer = async (fingerprint: string) => {
    if (!remoteServer) { setErrors({ form: 'Choose an SSH connection.' }); return; }
    setSaving(true); setErrors({});
    try { await api().trustSshServer(remoteServer, fingerprint); setHostKey(null); await create(); }
    catch (e) { setSaving(false); setErrors({ form: cleanError(e) }); }
  };
  const pickPlace = (next: 'local' | 'remote') => {
    setPlace(next); setErrors({}); setTrustable(false); setDragging(false); setHostKey(null);
    if (next === 'remote') setSource('ssh');
    else if (source === 'ssh') setSource('folder');
  };
  const chooseLocal = () => {
    setPickedRepo(null);
    setRepo('');
    setSource('folder');
    pickPlace('local');
  };
  const pickConnectedRepo = (item: ConnectedRepo) => {
    setPickedRepo(item);
    setPlace('local');
    setSource('clone');
    setRepo(item.url);
    setRemoteFolder('');
    setErrors({});
    setTrustable(false);
    setDragging(false);
    setHostKey(null);
    if (!nameEdited) set({ name: repoName(item.label).slice(0, 40) });
  };
  const selectConnection = (connection: SshConnection) => {
    if (connection.id !== connectionId) { setRemoteFolder(''); setHostKey(null); }
    setConnectionId(connection.id);
    setPendingConnection(connection);
    setErrors(x => ({ ...x, path: undefined, form: undefined }));
  };
  const chooseConnection = (connection: SshConnection) => {
    setPickedRepo(null);
    pickPlace('remote');
    selectConnection(connection);
  };
  const addSource = async () => {
    if (place === 'remote') {
      if (!connections.length) { setAddingConnection(true); return; }
      const chosen = selected ?? connections[0];
      if (chosen.id !== connectionId) selectConnection(chosen);
      setBrowsing(true);
      return;
    }
    await choose();
  };
  useEffect(() => {
    if (liveConnections) return;
    let live = true;
    const load = api().listSshConnections;
    if (!load) return;
    load().then(list => { if (live) setFetchedConnections(list); }, () => { if (live) setFetchedConnections([]); });
    return () => { live = false; };
  }, [liveConnections]);
  useEffect(() => {
    let live = true;
    const load = api().listGithubRepos;
    if (!load) { setGithubStatus('unavailable'); return; }
    load().then(result => { if (!live) return; setGithubRepos(result.repos); setGithubStatus(result.status); }, () => { if (live) setGithubStatus('unavailable'); });
    return () => { live = false; };
  }, []);
  const trust = () => {
    setSaving(true);
    api().trustRepository(form.path).then(create, e => { setSaving(false); setErrors({ path: cleanError(e) }); });
  };
  const suggestion = errors.path?.match(/Did you mean (.+)\?$/)?.[1];
  const nameProblem = (name: string) => name.includes('@') ? 'Project names can’t contain @.' : '';
  const create = async () => {
    setTrustable(false);
    const name = form.name.trim() ? nameProblem(form.name) || undefined : 'Enter a name.';
    let folder = form.path;
    if (source === 'ssh') {
      const local = { name, path: !/^(\/|~\/|~$)/.test(remoteFolder.trim()) ? 'Enter a remote folder, such as ~/projects/app or /srv/app.' : undefined,
        form: !remoteServer ? 'Choose an SSH connection.' : undefined };
      if (local.name || local.path || local.form) { setErrors(local); return; }
      setSaving(true); setHostKey(null);
      try {
        const check = await api().checkSshProject(remoteServer!, remoteFolder);
        if ('hostKey' in check) { setHostKey(check.hostKey); setSaving(false); return; }
        const project = await api().createSshProject({ ...form, path: check.path, name: form.name.trim() }, remoteServer!);
        // The check just connected, so mark the connection verified instead of leaving it untested.
        if (project.location) void api().testMcpConnection(project.location.connectionId).catch(() => {});
        onCreated(project.id);
      } catch (e) {
        setSaving(false);
        const message = cleanError(e);
        setErrors(/^The folder /.test(message) ? { path: message } : { form: message });
      }
      return;
    } else if (source === 'clone') {
      const local = { repo: repo.trim() ? undefined : 'Enter a repository.', path: parent ? undefined : 'Choose where to put it.', name };
      if (local.repo || local.path || local.name) { setErrors(local); return; }
      setSaving(true); setCloning(true);
      try {
        folder = await api().cloneRepository(repo, parent);
        // The clone is done; from here on it's an ordinary local folder.
        setSource('folder'); set({ path: folder });
      } catch (e) {
        setSaving(false); setCloning(false);
        setErrors({ repo: cleanError(e) });
        return;
      }
      setCloning(false);
    } else {
      const local = { path: form.path ? undefined : 'Add a folder.', name };
      if (local.path || local.name) { setErrors(local); return; }
      setSaving(true);
    }
    api().createProject({ ...form, path: folder, name: form.name.trim() }).then(p => onCreated(p.id), e => {
      setSaving(false);
      const message = cleanError(e);
      setTrustable(/doesn’t trust this repository/.test(message));
      const field = errorField(message);
      if (field === 'instructions') setShowInstructions(true);
      setErrors({ [field]: /ENOENT|no such file/i.test(message) ? 'This folder doesn’t exist.' : message });
    });
  };

  const pickedPath = place === 'remote' ? remoteFolder : source === 'folder' ? form.path : '';
  const rememberConnection = (saved: SshConnection) => {
    setPendingConnection(saved);
    setConnectionId(saved.id);
    setFetchedConnections(list => list.some(c => c.id === saved.id) ? list.map(c => c.id === saved.id ? saved : c) : [...list, saved]);
    setRemoteFolder('');
    setHostKey(null);
    setPickedRepo(null);
    setPlace('remote');
    setSource('ssh');
  };
  const placeLabel = pickedRepo?.label ?? (place === 'remote' && selected ? selected.displayName : 'this computer');
  const chosen = (on: boolean) => on ? <Icon name="check" size={16} /> : undefined;
  const githubQuery = repoQuery.trim().toLowerCase();
  const visibleGithub = githubRepos.filter(item => !githubQuery || item.label.toLowerCase().includes(githubQuery));
  const githubItems: MenuItem[] = githubStatus === 'loading'
    ? [{ label: 'Loading repositories…', disabled: true }]
    : githubStatus === 'unavailable'
      ? [{ label: 'Sign in with the GitHub CLI to see repositories', disabled: true }]
      : githubRepos.length === 0
        ? [{ label: 'No GitHub repositories', disabled: true }]
        : [
            { search: true, value: repoQuery, placeholder: 'Search repositories', onChange: setRepoQuery },
            ...(visibleGithub.length ? visibleGithub.map((item): MenuItem => ({
              icon: 'git-branch',
              label: item.label,
              trailing: chosen(pickedRepo?.url === item.url),
              onSelect: () => pickConnectedRepo(item),
            })) : [{ label: 'No matching repositories', disabled: true }]),
          ];
  const placeItems: MenuItem[] = [
    { icon: 'laptop', label: 'This computer', trailing: chosen(place === 'local' && !pickedRepo), onSelect: chooseLocal },
    { heading: 'Remote devices' },
    ...connections.map((connection): MenuItem => ({
      icon: 'laptop',
      label: connection.displayName,
      trailing: chosen(place === 'remote' && selected?.id === connection.id),
      onSelect: () => chooseConnection(connection),
    })),
    { icon: 'plus', label: 'Add remote', onSelect: () => setAddingConnection(true) },
    { heading: 'GitHub' },
    ...githubItems,
  ];

  return (
    <Modal className="confirm-dialog project-dialog project-create" onClose={onClose} ariaLabel="Create project">
      <div className="project-create__head">
        <h2 className="confirm-dialog__title">Create project</h2>
        <button type="button" className="icon-button icon-button--ghost project-create__close" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button>
      </div>

      <div className={'project-name' + (errors.name ? ' is-invalid' : '')}>
        <button type="button" className="project-name__icon" style={{ color: inkColor(form.color) }} disabled={saving}
          aria-label="Choose icon and color" aria-haspopup="dialog" aria-expanded={!!styling} title="Choose icon and color"
          onClick={e => setStyling(styling ? null : e.currentTarget)}>
          <Icon name={projectIcon(form.icon)} size={20} strokeWidth={1.75} />
          <Icon name="chevron-down" size={12} />
        </button>
        <input id="project-name" className="project-name__input" value={form.name} maxLength={40} autoFocus disabled={saving} aria-label="Project name" aria-invalid={!!errors.name} aria-describedby={errors.name ? 'project-name-error' : undefined} placeholder="Project name" spellCheck={false}
          onChange={e => { set({ name: e.target.value }); setNameEdited(true); setErrors(x => ({ ...x, name: nameProblem(e.target.value) || undefined })); }}
          onKeyDown={e => { if (e.key === 'Enter' && !saving) void create(); }} />
      </div>
      {errors.name && <span id="project-name-error" className="project-field__error" role="alert">{errors.name}</span>}

      <section className="project-create__source" aria-labelledby="project-source-label">
        <h3 id="project-source-label" className="project-create__label">Source folders</h3>
        <div className={'source-folders' + (dragging && place === 'local' ? ' is-over' : '')}
          onDragEnter={e => { if (!saving && place === 'local' && isFileDrag(e)) { e.preventDefault(); setDragging(true); } }}
          onDragOver={e => { if (!saving && place === 'local' && isFileDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
          onDrop={drop}>
          <div className="source-folders__prompt">
            <span>Add a folder on</span>
            <button type="button" className="source-folders__place" aria-label="Folder location" aria-haspopup="menu" aria-expanded={!!placeMenu} disabled={saving}
              onClick={e => setPlaceMenu(placeMenu ? null : e.currentTarget.parentElement)}>
              <span className="source-folders__place-label">{placeLabel}</span>
              <Icon name="chevron-down" size={12} />
            </button>
          </div>
          {source === 'clone' ? <>
            {errors.repo && <span className="project-field__error" role="alert">{errors.repo}</span>}
            <label className="role-field">Destination
              <span className="remote-folder">
                <input className={'field' + (errors.path ? ' is-invalid' : '')} aria-label="Clone destination" aria-invalid={!!errors.path} readOnly value={parent} placeholder="Choose a folder" title={parent} />
                <button type="button" className="text-button" disabled={saving} onClick={chooseParent}>Browse</button>
              </span>
            </label>
            {target && !errors.path && <span className="text-tertiary project-field__hint" title={target}>Creates {target}</span>}
          </> : <>
            {pickedPath && (
              <div className="source-folders__picked">
                <Icon name="folder" size={16} />
                <span className="source-folders__picked-text">
                  <span>{place === 'remote' && selected ? selected.displayName : (folderName(pickedPath) || pickedPath)}</span>
                  <span className="source-folders__path" title={pickedPath}>{pickedPath}</span>
                </span>
                <button type="button" className="icon-button icon-button--ghost icon-button--small" aria-label="Remove folder" disabled={saving}
                  onClick={() => { if (place === 'remote') setRemoteFolder(''); else set({ path: '' }); setErrors(x => ({ ...x, path: undefined })); }}>
                  <Icon name="close" size={14} />
                </button>
              </div>
            )}
            {hostKey && <Callout tone="warn" title="Confirm this server"><HostKeyConfirm scan={hostKey} busy={saving} onTrust={fp => void trustServer(fp)} /></Callout>}
            <button type="button" className="pill-button pill-button--small source-folders__add" disabled={saving} onClick={() => void addSource()}>
              <Icon name="folder-plus" size={14} />
              {pickedPath ? 'Change' : 'Add'}
            </button>
          </>}
        </div>
      {errors.path && <span className="project-field__error" role="alert">{errors.path}</span>}
      {source === 'ssh' && suggestion && (
        <span className="project-field__row">
          <button type="button" className="pill-button pill-button--small" disabled={saving} onClick={() => { setRemoteFolder(suggestion); setErrors(x => ({ ...x, path: undefined })); }}>Use {suggestion}</button>
        </span>
      )}
      {trustable && (
        <span className="project-field__row">
          <span className="text-tertiary">Trusting it adds the folder to Git’s safe.directory list for your account.</span>
          <button type="button" className="pill-button pill-button--small" disabled={saving} onClick={trust}>Trust folder</button>
        </span>
      )}
      </section>

      <button type="button" className="text-button project-create__disclosure" disabled={saving} aria-expanded={showInstructions} aria-controls="project-instructions-fields" onClick={() => setShowInstructions(v => !v)}>
        <Icon name={showInstructions ? 'chevron-down' : 'chevron-right'} size={12} />Instructions
      </button>
      {showInstructions && (
        <div id="project-instructions-fields" className="project-create__instructions">
          <textarea aria-label="Instructions" id="project-instructions" className={'field field--area' + (errors.instructions ? ' is-invalid' : '')} value={form.instructions} maxLength={8000} rows={3}
            autoFocus={!form.instructions} placeholder="What agents should know when working in this folder" onChange={e => set({ instructions: e.target.value })} />
          {errors.instructions && <span className="project-field__error" role="alert">{errors.instructions}</span>}
        </div>
      )}

      {errors.form && <p className="confirm-dialog__error" role="alert">{errors.form}</p>}
      <div className="confirm-dialog__actions">
        <button type="button" className="pill-button" disabled={saving} onClick={onClose}>Cancel</button>
        <button className="pill-button pill-button--primary" disabled={saving} onClick={() => { void create(); }}>
          {cloning ? 'Cloning…' : saving && source === 'ssh' ? 'Checking…' : source === 'clone' ? 'Clone and create' : 'Create project'}
        </button>
      </div>

      {browsing && remoteServer && <RemoteFolderBrowser server={remoteServer} start={remoteFolder} onClose={() => setBrowsing(false)} onPick={folder => {
        setRemoteFolder(folder); setErrors(x => ({ ...x, path: undefined }));
        if (!nameEdited && folder !== '~' && folder !== '/') set({ name: folderName(folder).slice(0, 40) });
      }} />}
      {addingConnection && <SshConnectionDialog onClose={() => setAddingConnection(false)} onSaved={saved => { rememberConnection(saved); setAddingConnection(false); setBrowsing(true); }} />}
      {placeMenu && <Menu className="source-place-menu" anchor={placeMenu} placement="below-center" onClose={() => { const opener = placeMenu.querySelector<HTMLButtonElement>('[aria-label="Folder location"]'); setRepoQuery(''); setPlaceMenu(null); opener?.focus(); }} items={placeItems} />}
      {styling && <IconPopover anchor={styling} icon={form.icon} color={form.color} onChange={set} onClose={() => setStyling(null)} />}
    </Modal>
  );
}

interface PageProps {
  state: AppState;
  project: Project;
  folderMissing: boolean;
  onOpenTask(task: ProjectTask): void;
  onOpenAgent(botId: string): void;
}

export function ProjectPage({ state, project, folderMissing, onOpenTask, onOpenAgent }: PageProps) {
  const tasks = projectTasks(state, project.id);
  const activity = projectActivity(state, project);
  const [error, setError] = useState('');
  const [picking, setPicking] = useState<HTMLElement | null>(null);
  const [removing, setRemoving] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<ProjectSettingsFocus | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [discardOpen, setDiscardOpen] = useState(false);
  const remote = project.location?.type === 'ssh';
  const connection = remote ? state.mcpConnections.find(c => c.id === project.location!.connectionId) : undefined;
  const modules = projectModules(project);
  const hasRepository = modules.some(m => m.kind === 'repository');
  const git = useProjectGit(project.id, folderMissing || !hasRepository);
  const [busy, setBusy] = useState(false);
  const trust = useProjectFolderTrust(project, folderMissing);
  const needsAttention = !remote && (folderMissing || trust.checked === false);
  const perform = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); } catch (e) { setError(cleanError(e)); } finally { setBusy(false); } };
  const sshTarget = connection?.ssh ? `${connection.ssh.username ? connection.ssh.username + '@' : ''}${connection.ssh.host}` : 'Remote server';
  const queue = useRef(createProjectSaveQueue()).current;
  const dirtyRef = useRef(false);
  if (!settingsFocus) dirtyRef.current = false;
  const gearRef = useRef<HTMLButtonElement>(null);
  const focusRequest = useRef<ProjectSettingsFocus | 'gear' | null>(null);
  const discardResolve = useRef<((ok: boolean) => void) | null>(null);
  const commit = (patch: ProjectPatch) => queue(() => api().updateProject(project.id, patch));
  useEffect(() => { setError(''); }, [project.id]);
  // The header badge should show a real result, so an untested connection is checked once when its page opens.
  useEffect(() => { if (connection?.status === 'untested' && connection.enabled) void api().testMcpConnection(connection.id).catch(() => {}); }, [connection?.id]);

  const askDiscard = () => {
    if (!dirtyRef.current) return Promise.resolve(true);
    if (discardResolve.current) {
      return new Promise<boolean>(resolve => {
        const previous = discardResolve.current!;
        discardResolve.current = ok => { previous(ok); resolve(ok); };
      });
    }
    return new Promise<boolean>(resolve => { discardResolve.current = resolve; setDiscardOpen(true); });
  };
  const answerDiscard = (ok: boolean) => {
    setDiscardOpen(false);
    const resolve = discardResolve.current;
    discardResolve.current = null;
    resolve?.(ok);
  };
  const openSettings = (focus: ProjectSettingsFocus = 'project-settings-title') => {
    focusRequest.current = focus;
    setSettingsFocus(focus);
    setFocusTick(n => n + 1);
  };
  const closeSettings = async () => {
    if (!(await askDiscard())) return;
    focusRequest.current = 'gear';
    setSettingsFocus(null);
    setFocusTick(n => n + 1);
  };
  useLayoutEffect(() => {
    const target = focusRequest.current;
    if (!target) return;
    focusRequest.current = null;
    if (target === 'gear') { gearRef.current?.focus(); return; }
    const el = document.getElementById(target);
    el?.scrollIntoView({ block: 'nearest' });
    if (el instanceof HTMLElement) el.focus();
  }, [focusTick]);
  useEffect(() => {
    setProjectLeaveGuard(() => askDiscard());
    return () => setProjectLeaveGuard(null);
  });
  useEffect(() => {
    if (!settingsFocus) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('.menu, .scrim')) return;
      event.preventDefault();
      void closeSettings();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const update = (patch: ProjectPatch) => commit(patch).then(() => { setError(''); return true; }, e => { setError(cleanError(e)); return false; });
  const setModules = (next: ProjectModule[]) => { void update({ modules: next }); };
  const locate = async () => { const folder = await api().chooseDirectory(); if (folder) await update({ path: folder }); };
  const settingsLabel = needsAttention ? 'Project settings, needs attention' : 'Project settings';
  const openGeneral = <button type="button" className="text-button" onClick={() => openSettings('project-settings-general')}>Settings</button>;

  return (
    <section className="project-page" aria-label={`${project.name} project`}>
      <div className="project-page__content">
        <header className="project-page__header">
          <ProjectTile project={project} dot={activity.dot} size={52} onClick={e => setPicking(picking ? null : e.currentTarget)} label="Change icon and color" expanded={!!picking} />
          <div className="project-page__title">
            <h1 className="project-page__name">{project.name}</h1>
            <span className={'project-page__path' + (folderMissing ? ' is-error' : '')}>
              {remote && <span className="project-page__host" aria-label={`Remote server ${sshTarget}`}
                title={`${sshTarget}\nAgents you allow in Project settings can run commands in this folder over SSH. Each command asks for approval.`}><Icon name="server" size={14} /></span>}
              <span className="project-page__path-text" title={project.path}>{folderMissing ? `Folder not found: ${project.path}` : project.path}</span>
            </span>
          </div>
          <div className="project-page__actions">
            {remote ? (
              connection && <ConnectionBadge connection={connection} />
            ) : folderMissing ? (
              <>
                <button type="button" className="pill-button pill-button--small" onClick={() => void locate()}>Locate folder…</button>
                <button type="button" className="pill-button pill-button--small" onClick={() => setRemoving(true)}>Remove</button>
              </>
            ) : (
              <button type="button" className="pill-button pill-button--small" onClick={() => api().openProjectFolder(project.id).catch(e => setError(cleanError(e)))}>
                <Icon name="folder-open" size={14} />Open folder
              </button>
            )}
            <button type="button" ref={gearRef} className="icon-button icon-button--small project-page__settings" aria-label={settingsLabel} aria-pressed={settingsFocus !== null} title="Project settings"
              onClick={() => { if (settingsFocus) void closeSettings(); else openSettings(); }}>
              <Icon name="settings-gear" size={16} />
              {needsAttention && <span className="project-page__attention" aria-hidden="true" />}
            </button>
          </div>
        </header>
        {error && <Callout tone="danger" title="Something went wrong"><p>{error}</p></Callout>}
        {settingsFocus ? (
          <ProjectSettings state={state} project={project} folderMissing={folderMissing} connection={connection} busy={busy} perform={perform} enqueue={queue} dirtyRef={dirtyRef}
            tile={<ProjectTile project={project} size={28} />} onChangeIcon={setPicking} onBack={() => void closeSettings()} onRemove={() => setRemoving(true)} />
        ) : (
          <>
            {needsAttention && <Callout tone="warn" title={folderMissing ? 'Folder not found' : project.folderTrust ? 'Confirm this folder again' : "This folder isn't trusted"}>
              <p>{folderMissing ? 'Locate the folder to keep using this project.' : project.folderTrust ? 'Trust no longer matches this folder.' : 'Trust it before agents work here without asking.'}</p>
              <div className="project-page__callout-actions">
                {folderMissing
                  ? <button type="button" className="pill-button pill-button--small" onClick={() => void locate()}>Locate folder…</button>
                  : <button type="button" className="pill-button pill-button--small" disabled={trust.busy || trust.checked === null} aria-label={`Trust folder for ${project.name}`} onClick={() => void trust.trust()}>Trust folder…</button>}
                <button type="button" className="pill-button pill-button--small" onClick={() => openSettings(folderMissing ? 'project-settings-general' : 'project-settings-folder')}>Settings</button>
              </div>
            </Callout>}
            {remote && (connection ? <ConnectionProblem connection={connection} action={openGeneral} /> : <Callout tone="danger" title="Connection unavailable"><p>The SSH connection for this project is missing.</p>{openGeneral}</Callout>)}
            {modules.map((module, i) => {
              const menu = <ModuleMenu project={project} modules={modules} index={i} onChange={setModules} />;
              const configure = () => openSettings('project-settings-links');
              switch (module.kind) {
                case 'repository': return folderMissing
                  ? <ProjectGitSection key={'git-' + project.id} menu={menu} project={project} git={{ repo: false, uncommitted: 0, branches: [], branchCount: 0, recent: [] }} loading={false} onRefresh={() => {}} unavailable="Locate the project folder to read Git history." />
                  : <ProjectGitSection key="repository" menu={menu} project={project} git={git.git} loading={git.loading} onRefresh={git.load} />;
                case 'deployments': return <ProjectDeployments key={'deployments-' + project.id} menu={menu} project={project} repository={hasRepository ? resolveRepository(project, git.git?.remote?.url) : undefined} onConfigure={configure} />;
                case 'tickets': return <ProjectTickets key="tickets" menu={menu} state={state} project={project} onOpenAgent={onOpenAgent} />;
                case 'docs': return <ProjectDocs key={'docs-' + project.id} menu={menu} project={project} folderMissing={folderMissing} />;
                default: {
                  const unexpected: never = module;
                  return unexpected;
                }
              }
            })}
            <AddModule modules={modules} onAdd={kind => setModules([...modules, { kind } as ProjectModule])} />
            <div className="settings-section">
              <ProjectSectionHeader title="Agent sessions" meta={<span className="text-tertiary project-todos__count">{tasks.length}</span>} />
              <div className="settings-card">
                {!tasks.length && <div className="settings-row text-tertiary">No agent sessions for this project yet.</div>}
                {tasks.map(task => (
                  <button key={task.session.id} className="settings-row project-page__task" onClick={() => onOpenTask(task)}>
                    <BotAvatar bot={task.bot} messages={state.messages[task.bot.id]} size={24} />
                    <span className="settings-row__stack project-page__task-text">
                      <span className="project-task__title">{task.session.title}</span>
                      <span className="text-secondary">{task.bot.name} · {task.status ? STATUS_TEXT[task.status] : 'Finished'}{(() => { const claim = Object.values(state.projectLeases ?? {}).find(l => l.sessionId === task.session.id); return claim ? ` · Writing in ${claim.areas?.join(', ') || 'the whole project'}` : ''; })()}</span>
                    </span>
                    {task.status && <span className={'status-dot is-' + task.status} />}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
      {picking && <ProjectIconPopover project={project} anchor={picking} onClose={() => setPicking(null)} save={patch => commit(patch)} />}
      {removing && <RemoveProjectDialog project={project} onClose={() => setRemoving(false)} />}
      {discardOpen && <Modal className="confirm-dialog" ariaLabel="Discard changes?" onClose={() => answerDiscard(false)}>
        <h2 className="confirm-dialog__title">Discard changes?</h2>
        <p className="confirm-dialog__text">Project settings has unsaved changes.</p>
        <div className="confirm-dialog__actions">
          <button type="button" className="pill-button" autoFocus onClick={() => answerDiscard(false)}>Keep editing</button>
          <button type="button" className="pill-button pill-button--danger" onClick={() => answerDiscard(true)}>Discard</button>
        </div>
      </Modal>}
    </section>
  );
}
