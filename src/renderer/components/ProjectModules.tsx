// Project modules: the sections a project page shows, which the user adds, orders, configures and removes.
// Removing a module only hides it; its links, connections and tickets stay saved for when it's added back.
import { useEffect, useState } from 'react';
import type { Project, ProjectModule, ProjectModuleKind } from '../../shared/types';
import { PROJECT_MODULE_KINDS } from '../../shared/projectModules';
import { api, Icon, type IconName } from '../lib/ui';
import { Menu, type MenuItem } from './Menu';
import { Modal } from './Modal';
import '../styles/project-modules.css';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export const MODULE_INFO: Record<ProjectModuleKind, { label: string; icon: IconName; description: string; kept: string }> = {
  repository: { label: 'Repository', icon: 'git-branch', description: 'Branches, recent commits and uncommitted changes.', kept: 'The repository link stays saved.' },
  docs: { label: 'Docs', icon: 'book-open', description: 'Markdown from the docs folders you choose.', kept: 'Your files and the folders you chose stay as they are.' },
  tickets: { label: 'Tickets', icon: 'board', description: 'A board of stories, bugs and tasks, shared with agents or private.', kept: 'Its tickets stay saved and agents can still use them; make the board private to keep agents out. A new ticket in this project adds the module back.' },
  deployments: { label: 'Deployments', icon: 'rocket', description: 'Site links and recent Vercel or GitHub Pages activity.', kept: 'Site links and status connections stay saved.' },
};

/** Add module: a menu of the modules the project doesn't have yet, or a row of choices on a project with none. */
export function AddModule({ modules, onAdd }: { modules: ProjectModule[]; onAdd(kind: ProjectModuleKind): void }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const missing = PROJECT_MODULE_KINDS.filter(kind => !modules.some(m => m.kind === kind));
  // With every module added the button stays, disabled, so it's clear where adding happens.
  if (!missing.length) return (
    <div className="project-modules__add">
      <button type="button" className="pill-button pill-button--small" disabled title="This project has every module. Remove one from its ⋯ menu to add it again later."><Icon name="plus" size={14} />All modules added</button>
    </div>
  );
  if (!modules.length) return (
    <section className="settings-section project-modules__empty" aria-label="Add modules">
      <p className="text-secondary">Add what this project needs. You can rearrange or remove modules later.</p>
      <div className="project-modules__choices">
        {missing.map(kind => (
          <button key={kind} type="button" className="project-modules__choice" onClick={() => onAdd(kind)}>
            <Icon name={MODULE_INFO[kind].icon} size={18} />
            <span className="project-modules__choice-text"><strong>{MODULE_INFO[kind].label}</strong><span className="text-secondary">{MODULE_INFO[kind].description}</span></span>
            <Icon name="plus" size={14} />
          </button>
        ))}
      </div>
    </section>
  );
  return (
    <div className="project-modules__add">
      <button type="button" className="pill-button pill-button--small" aria-haspopup="menu" aria-expanded={!!menu} onClick={e => setMenu(e.currentTarget)}><Icon name="plus" size={14} />Add module</button>
      {menu && <Menu anchor={menu} placement="below-start" className="context-menu" width={300} onClose={() => { setMenu(null); menu.focus(); }}
        items={missing.map(kind => ({ icon: MODULE_INFO[kind].icon, label: MODULE_INFO[kind].label, sub: MODULE_INFO[kind].description, onSelect: () => onAdd(kind) }))} />}
    </div>
  );
}

/** The ⋯ button in a module's header: its settings, then moving and removing it. */
export function ModuleMenu({ project, modules, index, onChange }: { project: Project; modules: ProjectModule[]; index: number; onChange(next: ProjectModule[]): void }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [removing, setRemoving] = useState(false);
  const [choosingFolders, setChoosingFolders] = useState(false);
  const module = modules[index];
  const info = MODULE_INFO[module.kind];
  const replace = (next: ProjectModule) => onChange(modules.map((m, i) => i === index ? next : m));
  const move = (to: number) => { const next = [...modules]; next.splice(index, 1); next.splice(to, 0, module); onChange(next); };
  const settings: MenuItem[] = module.kind === 'docs' ? [{ icon: 'folder-open', label: 'Choose folders…', sub: module.folders ? module.folders.join(', ') : 'Usual docs folders', disabled: !!project.location, hint: project.location ? 'Remote project docs aren’t available yet' : undefined, onSelect: () => setChoosingFolders(true) }]
    : module.kind === 'tickets' ? [module.private
      ? { icon: 'users', label: 'Share with agents', sub: 'Agents can list, update and be assigned tickets', onSelect: () => replace({ kind: 'tickets' }) }
      : { icon: 'lock', label: 'Make private', sub: 'Only you see this board; agents can’t list or change it', onSelect: () => replace({ kind: 'tickets', private: true }) }]
    : [];
  const items: MenuItem[] = [
    ...settings, ...(settings.length ? [{ separator: true } as const] : []),
    { icon: 'arrow-up', label: 'Move up', disabled: index === 0, onSelect: () => move(index - 1) },
    { icon: 'chevron-down', label: 'Move down', disabled: index === modules.length - 1, onSelect: () => move(index + 1) },
    { separator: true },
    { icon: 'trash', label: `Remove ${info.label}`, danger: true, onSelect: () => setRemoving(true) },
  ];
  return (
    <>
      <button type="button" className="icon-button icon-button--ghost icon-button--small" aria-label={`${info.label} module options`} title="Module options" aria-haspopup="menu" aria-expanded={!!menu} onClick={e => setMenu(e.currentTarget)}>
        <Icon name="ellipsis" size={14} />
      </button>
      {menu && <Menu anchor={menu} placement="below-end" className="context-menu" width={260} items={items} onClose={() => { setMenu(null); menu.focus(); }} />}
      {removing && (
        <Modal className="confirm-dialog" onClose={() => setRemoving(false)} ariaLabel={`Remove ${info.label} module`}>
          <h2 className="confirm-dialog__title">Remove {info.label} from {project.name}?</h2>
          <p className="confirm-dialog__text">{info.kept}{module.kind === 'tickets' ? '' : ' Add the module again to bring it back.'}</p>
          <div className="confirm-dialog__actions">
            <button className="pill-button" autoFocus onClick={() => setRemoving(false)}>Cancel</button>
            <button className="pill-button pill-button--danger" onClick={() => { setRemoving(false); onChange(modules.filter((_, i) => i !== index)); }}>Remove</button>
          </div>
        </Modal>
      )}
      {choosingFolders && module.kind === 'docs' && <DocsFoldersDialog project={project} folders={module.folders} onClose={() => setChoosingFolders(false)}
        onSave={folders => { setChoosingFolders(false); replace(folders ? { kind: 'docs', folders } : { kind: 'docs' }); }} />}
    </>
  );
}

/** Picks the folders the Docs module lists, from the project's folders that hold Markdown. */
function DocsFoldersDialog({ project, folders, onClose, onSave }: { project: Project; folders?: string[]; onClose(): void; onSave(folders: string[] | undefined): void }) {
  const [found, setFound] = useState<{ path: string; count: number }[] | string | null>(null);
  const [usual, setUsual] = useState(!folders);
  const [chosen, setChosen] = useState<Set<string>>(new Set(folders ?? []));
  useEffect(() => { api().projectDocFolders(project.id).then(setFound, e => setFound(cleanError(e))); }, [project.id]);
  // A chosen folder that no longer holds Markdown still shows, so it can be unticked.
  const rows = Array.isArray(found) ? [...found, ...[...chosen].filter(c => !found.some(f => f.path === c)).map(path => ({ path, count: 0 }))] : [];
  const toggle = (path: string) => setChosen(c => { const next = new Set(c); if (next.has(path)) next.delete(path); else next.add(path); return next; });
  return (
    <Modal className="confirm-dialog project-dialog docs-folders" onClose={onClose} ariaLabel="Choose docs folders">
      <h2 className="confirm-dialog__title">Docs folders</h2>
      <p className="confirm-dialog__text">Choose where {project.name} keeps its docs. Each folder is searched three levels deep.</p>
      <label className="docs-folders__usual">
        <input type="checkbox" checked={usual} onChange={e => setUsual(e.target.checked)} />
        <span className="settings-row__stack"><span>Use the usual folders</span><span className="text-secondary">The project root, docs, doc, documentation, research, notes, design and .github</span></span>
      </label>
      {!usual && (
        <div className="docs-folders__list" role="group" aria-label="Folders with Markdown">
          {found === null && <p className="text-tertiary">Looking for Markdown…</p>}
          {typeof found === 'string' && <p className="confirm-dialog__error" role="alert">{found}</p>}
          {Array.isArray(found) && !rows.length && <p className="text-tertiary">No folders in this project hold Markdown files.</p>}
          {rows.map(row => (
            <label key={row.path} className="docs-folders__row">
              <input type="checkbox" checked={chosen.has(row.path)} onChange={() => toggle(row.path)} />
              <span className="docs-folders__path">{row.path === '.' ? 'Project root' : row.path}</span>
              <span className="text-tertiary">{row.count ? `${row.count} ${row.count === 1 ? 'file' : 'files'}` : 'No Markdown now'}</span>
            </label>
          ))}
        </div>
      )}
      <div className="confirm-dialog__actions">
        <button className="pill-button" onClick={onClose}>Cancel</button>
        <button className="pill-button pill-button--primary" disabled={!usual && !chosen.size} onClick={() => onSave(usual ? undefined : [...chosen])}>Save</button>
      </div>
    </Modal>
  );
}
