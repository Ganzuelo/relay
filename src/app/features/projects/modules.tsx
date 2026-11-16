// Project modules: the sections a project page shows (Repository, Docs, Tickets, Deployments), which the
// user adds, orders and removes. Removing a module only hides it; its data stays saved. Behaviour follows
// the old renderer's ProjectModules/ProjectPanels; the Repository module is the existing GitActivity card.
import { useCallback, useEffect, useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, Ellipsis, FileText, FolderOpen, GitBranch, Lock, Rocket, Ticket as TicketIcon, Users } from 'lucide-react';
import type { Project, ProjectDoc, ProjectModule, ProjectModuleKind } from '../../../shared/types';
import { PROJECT_MODULE_KINDS, projectModules } from '../../../shared/projectModules';
import { relay } from '../../bridge';
import { Card, ghostButton, solidButton } from '../../components/controls';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import { ago } from '../../lib/time';
import { errorText } from '../conversation/errors';

export const MODULE_INFO: Record<ProjectModuleKind, { label: string; description: string; kept: string }> = {
  repository: { label: 'Repository', description: 'Branches, recent commits and uncommitted changes.', kept: 'The repository link stays saved.' },
  docs: { label: 'Docs', description: 'Markdown from the docs folders you choose.', kept: 'Your files and the folders you chose stay as they are.' },
  tickets: { label: 'Tickets', description: 'A board of stories, bugs and tasks, shared with agents or private.', kept: 'Its tickets stay saved and agents can still use them; make the board private to keep agents out. A new ticket in this project adds the module back.' },
  deployments: { label: 'Deployments', description: 'Site links and recent Vercel or GitHub Pages activity.', kept: 'Site links and status connections stay saved.' },
};

const MODULE_ICON = { repository: GitBranch, docs: BookOpen, tickets: TicketIcon, deployments: Rocket } as const;

export async function saveModules(project: Project, modules: ProjectModule[]) {
  await relay().updateProject(project.id, { modules });
}

/** Card frame for a module, with its options: module-specific actions, move up/down, and remove (with confirmation). */
export function ModuleShell({ project, modules, index, children, extra }: {
  project: Project; modules: ProjectModule[]; index: number; children: React.ReactNode; extra?: React.ReactNode;
}) {
  const module = modules[index];
  const info = MODULE_INFO[module.kind];
  const Icon = MODULE_ICON[module.kind];
  const [menuOpen, setMenuOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const change = async (next: ProjectModule[]) => {
    setSaving(true); setError('');
    try { await saveModules(project, next); setMenuOpen(false); }
    catch (e) { setError(errorText(e)); }
    finally { setSaving(false); }
  };
  const move = (to: number) => {
    const next = [...modules];
    next.splice(index, 1); next.splice(to, 0, module);
    void change(next);
  };
  const replace = (next: ProjectModule) => void change(modules.map((m, i) => (i === index ? next : m)));
  return (
    <div className="relative">
      <Card title={info.label} action={(
        <div className="relative flex items-center gap-1">
          {extra}
          <Button type="button" variant="ghost" className="h-7.5 min-w-7.5 px-0" aria-label={`${info.label} module options`} title="Module options" aria-haspopup="menu" aria-expanded={menuOpen} disabled={saving} onClick={() => setMenuOpen(o => !o)}>
            <Ellipsis aria-hidden className="size-4" />
          </Button>
          {menuOpen && (
            <div role="menu" className="absolute right-0 top-full z-20 mt-1 w-60 rounded-md border bg-background p-1 shadow-md">
              {module.kind === 'docs' && <DocsMenuItem project={project} module={module} onSave={folders => replace(folders ? { kind: 'docs', folders } : { kind: 'docs' })} close={() => setMenuOpen(false)} />}
              {module.kind === 'tickets' && (
                <Button type="button" variant="ghost" role="menuitem" className="flex h-auto w-full items-center justify-start gap-2 whitespace-normal rounded-sm px-2 py-2 text-left text-[13px]" onClick={() => replace(module.private ? { kind: 'tickets' } : { kind: 'tickets', private: true })}>
                  {module.private ? <Users aria-hidden className="size-4 shrink-0" /> : <Lock aria-hidden className="size-4 shrink-0" />}
                  <span>{module.private ? 'Share with agents' : 'Make private'}<span className="block text-xs text-muted-foreground">{module.private ? 'Agents can list, update and be assigned tickets' : 'Only you see this board; agents can\u2019t list or change it'}</span></span>
                </Button>
              )}
              <Button type="button" variant="ghost" role="menuitem" className="flex h-auto w-full items-center justify-start gap-2 whitespace-normal rounded-sm px-2 py-2 text-left text-[13px]" disabled={index === 0} onClick={() => move(index - 1)}>
                <ChevronUp aria-hidden className="size-4 shrink-0" /> Move up
              </Button>
              <Button type="button" variant="ghost" role="menuitem" className="flex h-auto w-full items-center justify-start gap-2 whitespace-normal rounded-sm px-2 py-2 text-left text-[13px]" disabled={index === modules.length - 1} onClick={() => move(index + 1)}>
                <ChevronDown aria-hidden className="size-4 shrink-0" /> Move down
              </Button>
              <Button type="button" variant="ghost" role="menuitem" className="flex h-auto w-full items-center justify-start gap-2 whitespace-normal rounded-sm px-2 py-2 text-left text-[13px] text-danger" onClick={() => { setMenuOpen(false); setRemoving(true); }}>
                <FileText aria-hidden className="size-4 shrink-0" /> Remove {info.label}
              </Button>
            </div>
          )}
        </div>
      )}>
        {children}
        {error && <p role="alert" className="px-4 pb-3 text-[13px] text-danger">{error}</p>}
      </Card>
      {removing && (
        <Modal title={`Remove ${info.label}?`} onClose={() => setRemoving(false)}
          footer={<>
            <span className="flex-1" />
            <Button type="button" className={ghostButton} autoFocus disabled={saving} onClick={() => setRemoving(false)}>Cancel</Button>
            <Button type="button" className={solidButton} disabled={saving} onClick={() => void change(modules.filter((_, i) => i !== index)).then(() => setRemoving(false))}>Remove</Button>
          </>}>
          <p className="text-[13px] leading-normal">{info.kept}{module.kind === 'tickets' ? '' : ' Add the module again to bring it back.'}</p>
        </Modal>
      )}
    </div>
  );
}

function DocsMenuItem({ project, module, onSave, close }: { project: Project; module: Extract<ProjectModule, { kind: 'docs' }>; onSave(folders: string[] | undefined): void; close(): void }) {
  const [choosing, setChoosing] = useState(false);
  return (
    <>
      <Button type="button" variant="ghost" role="menuitem" className="flex h-auto w-full items-center justify-start gap-2 whitespace-normal rounded-sm px-2 py-2 text-left text-[13px]" onClick={() => setChoosing(true)}>
        <FolderOpen aria-hidden className="size-4 shrink-0" />
        <span>Choose folders…<span className="block text-xs text-muted-foreground">{module.folders ? module.folders.join(', ') : 'Usual docs folders'}</span></span>
      </Button>
      {choosing && <DocsFoldersDialog project={project} folders={module.folders} onClose={() => { setChoosing(false); close(); }} onSave={folders => { setChoosing(false); close(); onSave(folders); }} />}
    </>
  );
}

/** Picks the folders the Docs module lists, from the project's folders that hold Markdown. */
export function DocsFoldersDialog({ project, folders, onClose, onSave }: { project: Project; folders?: string[]; onClose(): void; onSave(folders: string[] | undefined): void }) {
  const [found, setFound] = useState<{ path: string; count: number }[] | string | null>(null);
  const [usual, setUsual] = useState(!folders);
  const [chosen, setChosen] = useState<Set<string>>(new Set(folders ?? []));
  useEffect(() => { let live = true; relay().projectDocFolders(project.id).then(r => { if (live) setFound(r); }, e => { if (live) setFound(errorText(e)); }); return () => { live = false; }; }, [project.id]);
  const rows = Array.isArray(found) ? [...found, ...[...chosen].filter(c => !found.some(f => f.path === c)).map(path => ({ path, count: 0 }))] : [];
  const toggle = (path: string) => setChosen(c => { const next = new Set(c); if (next.has(path)) next.delete(path); else next.add(path); return next; });
  return (
    <Modal title="Docs folders" subtitle={`Choose where ${project.name} keeps its docs. Each folder is searched three levels deep.`} onClose={onClose}
      footer={<>
        <span className="flex-1" />
        <Button type="button" className={ghostButton} onClick={onClose}>Cancel</Button>
        <Button type="button" className={solidButton} disabled={!usual && !chosen.size} onClick={() => onSave(usual ? undefined : [...chosen])}>Save</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <label className="flex cursor-pointer items-start gap-3 text-[13px]">
          <Checkbox className="mt-0.5" checked={usual} onCheckedChange={v => setUsual(v)} />
          <span><span className="block font-medium">Use the usual folders</span><span className="block text-xs text-muted-foreground">The project root, docs, doc, documentation, research, notes, design and .github</span></span>
        </label>
        {!usual && (
          <div className="flex flex-col divide-y rounded-md border" role="group" aria-label="Folders with Markdown">
            {found === null && <p className="px-3 py-2.5 text-[13px] text-muted-foreground">Looking for Markdown…</p>}
            {typeof found === 'string' && <p role="alert" className="px-3 py-2.5 text-[13px] text-danger">{found}</p>}
            {Array.isArray(found) && !rows.length && <p className="px-3 py-2.5 text-[13px] text-muted-foreground">No folders in this project hold Markdown files.</p>}
            {rows.map(row => (
              <label key={row.path} className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-[13px]">
                <Checkbox checked={chosen.has(row.path)} onCheckedChange={() => toggle(row.path)} />
                <span className="min-w-0 flex-1 truncate">{row.path === '.' ? 'Project root' : row.path}</span>
                <span className="text-xs text-muted-foreground">{row.count ? `${row.count} ${row.count === 1 ? 'file' : 'files'}` : 'No Markdown now'}</span>
              </label>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

const DOCS_SHOWN = 8;

/** Markdown in the project root and docs-like folders, most recently changed first; each opens in the default app. */
export function DocsModule({ project }: { project: Project }) {
  const modules = projectModules(project);
  const index = modules.findIndex(m => m.kind === 'docs');
  const foldersKey = (modules[index] as Extract<ProjectModule, { kind: 'docs' }>)?.folders?.join('\n');
  const [docs, setDocs] = useState<ProjectDoc[] | string | null>(null);
  const [all, setAll] = useState(false);
  const load = useCallback(() => {
    relay().projectDocs(project.id).then(setDocs, e => setDocs(errorText(e)));
  }, [project.id, foldersKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setDocs(null); setAll(false); load(); }, [load]);
  useEffect(() => { window.addEventListener('focus', load); return () => window.removeEventListener('focus', load); }, [load]);
  const open = (doc: ProjectDoc) => relay().openProjectDoc(project.id, doc.path).catch(e => setDocs(errorText(e)));
  const shown = Array.isArray(docs) ? (all ? docs : docs.slice(0, DOCS_SHOWN)) : [];
  return (
    <ModuleShell project={project} modules={modules} index={index}>
      {docs === null && <p className="p-4 text-[13px] text-muted-foreground">Looking for docs…</p>}
      {typeof docs === 'string' && <p role="alert" className="p-4 text-[13px] text-danger">{docs}</p>}
      {Array.isArray(docs) && docs.length === 0 && <p className="p-4 text-[13px] text-muted-foreground">{foldersKey ? 'No Markdown files in the chosen folders.' : 'No Markdown files in the project root or a docs folder.'} Choose docs folders from the module menu.</p>}
      {shown.length > 0 && (
        <ul className="divide-y">
          {shown.map(doc => (
            <li key={doc.path}>
              <Button type="button" variant="ghost" className="flex h-auto w-full items-center justify-start gap-3 whitespace-normal px-4 py-2.5 text-left hover:bg-muted" title={`Open ${doc.path}`} onClick={() => void open(doc)}>
                <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{doc.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{doc.path}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{ago(doc.modifiedAt)}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {Array.isArray(docs) && docs.length > DOCS_SHOWN && (
        <div className="border-t px-4 py-2">
          <Button type="button" variant="ghost" className="rounded-sm text-xs text-muted-foreground hover:text-foreground" onClick={() => setAll(a => !a)}>{all ? 'Show fewer' : `Show all ${docs.length}`}</Button>
        </div>
      )}
    </ModuleShell>
  );
}

/** Add module: choices for the modules the project doesn't have yet. */
export function AddModule({ project }: { project: Project }) {
  const modules = projectModules(project);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const missing = PROJECT_MODULE_KINDS.filter(kind => !modules.some(m => m.kind === kind));
  const add = async (kind: ProjectModuleKind) => {
    setAdding(true); setError('');
    try { await saveModules(project, [...modules, { kind } as ProjectModule]); }
    catch (e) { setError(errorText(e)); }
    finally { setAdding(false); }
  };
  if (!missing.length) {
    return <p className="text-xs text-muted-foreground">All modules added. Remove one from its ⋯ menu to add it again later.</p>;
  }
  return (
    <section className="flex flex-col gap-3" aria-label="Add modules">
      <h3 className="text-sm font-semibold">Add a module</h3>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
        {missing.map(kind => {
          const info = MODULE_INFO[kind];
          const Icon = MODULE_ICON[kind];
          return (
            <Button key={kind} type="button" variant="outline" disabled={adding} onClick={() => void add(kind)}
              className="flex h-auto items-center justify-start gap-3 whitespace-normal rounded-md border bg-card p-3.5 text-left hover:bg-muted">
              <Icon aria-hidden className="size-4.5 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium">{info.label}</span>
                <span className="block text-xs text-muted-foreground">{info.description}</span>
              </span>
            </Button>
          );
        })}
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </section>
  );
}
