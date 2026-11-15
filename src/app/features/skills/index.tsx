// Skills on the rail, laid out like Plugins: the catalog grouped by source, skills installed from elsewhere,
// and catalog sources at the bottom. The route's `id` is the filter ('installed' or 'drafts'; absent means
// all), or 'skill' / 'catalog' with the skill's id or catalog key in `sub` for one skill's page.
// `sub: 'add-source'` on a list route opens the Add source dialog over it. Agent details keeps its own
// per-agent library (SkillsLibrary with a bot).
import { useEffect, useMemo, useState } from 'react';
import { Blocks, Download, FolderGit2, FolderOpen, Loader2, MoreVertical, Plus, RefreshCw, Search, Trash2, View } from 'lucide-react';
import type { CatalogEntry, SkillInfo } from '../../../shared/types';
import { parseSkillSource } from '../../../shared/skillSource';
import { relay } from '../../bridge';
import { Modal } from '../../components/Modal';
import { Page } from '../../components/Page';
import { FilterRow } from '../../components/PanelRow';
import { Button } from '../../components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../../components/ui/dropdown-menu';
import { Input } from '../../components/ui/input';
import { createStore, useApp } from '../../state/store';
import { navigate, setQuery, useQuery, useRawQuery, useRoute, type Route } from '../../state/ui';
import { errorText } from '../conversation/errors';
import type { Feature } from '../types';
import { CatalogSkill, ConfirmUninstall, InstalledSkill, SkillMark, SkillsBreadcrumb } from './detail';
import { originLabel, useAction } from './library';

type Entry = CatalogEntry & { installedId?: string };

// The catalog is fetched once per session and shared by the panel counts and the pages.
const catalogStore = createStore<{ entries: CatalogEntry[] | null; loading: boolean; error: string }>({ entries: null, loading: false, error: '' });
async function loadCatalog(refresh = false) {
  if (catalogStore.get().loading) return;
  catalogStore.set(s => ({ ...s, loading: true, error: '' }));
  try { const entries = await relay().getSkillCatalog(refresh); catalogStore.set({ entries, loading: false, error: '' }); }
  catch (e) { catalogStore.set(s => ({ ...s, loading: false, error: errorText(e) })); }
}

/** Catalog entries, with "installed" re-derived from the live library so items update as the user installs. */
function useCatalog() {
  const raw = catalogStore.use(s => s.entries);
  const skills = useApp(s => s.skills);
  const sources = useApp(s => s.skillSources);
  useEffect(() => { if (!catalogStore.get().entries) void loadCatalog(); }, []);
  return useMemo<Entry[] | null>(() => raw && raw.map(c => {
    const src = sources.find(x => x.id === c.sourceId);
    const folder = c.key.slice(c.key.indexOf('/') + 1);
    // The fetched catalog's installedId goes stale after an uninstall, so it only counts while that skill exists.
    const known = c.installedId && skills.some(s => s.id === c.installedId) ? c.installedId : undefined;
    return { ...c, installedId: known ?? (src && skills.find(s => s.source?.repo === src.repo && s.source?.path === `${src.path}/${folder}`)?.id) };
  }), [raw, skills, sources]);
}

const openSkill = (id: string) => navigate({ feature: 'skills', id: 'skill', sub: id });
const openCatalog = (key: string) => navigate({ feature: 'skills', id: 'catalog', sub: key });

function SkillsPanel() {
  const filter = useRoute().id;
  const skills = useApp(s => s.skills);
  const entries = useCatalog();
  const drafts = skills.filter(s => s.status === 'draft').length;
  const listed = new Set(entries?.map(e => e.installedId).filter(Boolean));
  const total = (entries?.length ?? 0) + skills.filter(s => !listed.has(s.id)).length;
  return (
    <>
      <FilterRow label="All skills" count={total} active={filter !== 'installed' && filter !== 'drafts'} onClick={() => navigate({ feature: 'skills' })} />
      <FilterRow label="Installed" count={skills.length - drafts} active={filter === 'installed'} onClick={() => navigate({ feature: 'skills', id: 'installed' })} />
      {drafts > 0 && <FilterRow label="Drafts" count={drafts} active={filter === 'drafts'} onClick={() => navigate({ feature: 'skills', id: 'drafts' })} />}
    </>
  );
}

/** "code-quality" → "Code quality". */
const categoryLabel =(folder: string) => { const words = folder.replace(/[-_]+/g, ' ').trim(); return words.charAt(0).toUpperCase() + words.slice(1); };

const GRID ='grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-x-8 gap-y-5';

/** One skill in the grid: opens its page; installs with the plus, or offers actions once installed. */
function SkillItem({ name, description, draft, installedId, onOpen, onInstall, installing }: {
  name: string; description: string; draft?: boolean; installedId?: string; onOpen(): void; onInstall?(): void; installing?: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5 rounded-sm p-3 transition-colors hover:bg-accent focus-within:bg-accent">
      <Button variant="ghost" className="h-auto min-w-0 flex-1 justify-start gap-2.5 whitespace-normal p-0 text-left hover:bg-transparent" aria-label={`Open ${name}`} onClick={onOpen}>
        <SkillMark />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2"><span className="truncate text-sm font-semibold">{name}</span>{draft && <span className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium">Draft</span>}</span>
          <span className="block truncate text-xs font-normal text-muted-foreground">{description}</span>
        </span>
      </Button>
      {installedId ? <SkillActions skillId={installedId} name={name} /> : onInstall && (
        <Button variant="ghost" size="icon" className="size-8 shrink-0 rounded-full" aria-label={`Install ${name}`} title={`Install ${name}`} disabled={installing} onClick={onInstall}>
          {installing ? <Loader2 aria-hidden className="size-4 motion-safe:animate-spin" /> : <Plus aria-hidden className="size-4" />}
        </Button>
      )}
    </div>
  );
}

function SkillActions({ skillId, name }: { skillId: string; name: string }) {
  const [confirming, setConfirming] = useState(false);
  return <div className="shrink-0">
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label={`Actions for ${name}`}><MoreVertical aria-hidden className="size-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => openSkill(skillId)}><View aria-hidden />View</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setConfirming(true)}><Trash2 aria-hidden />Uninstall</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {confirming && <ConfirmUninstall skillId={skillId} name={name} onClose={() => setConfirming(false)} />}
  </div>;
}

function SkillSearch() {
  const query = useRawQuery();
  return <div className="relative mb-6 max-w-96">
    <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
    <Input type="search" aria-label="Search skills" placeholder="Search skills…" value={query} onChange={event => setQuery(event.target.value)} className="pl-9" />
  </div>;
}

function SkillsPage({ route }: { route: Route }) {
  const skills = useApp(s => s.skills);
  const entries = useCatalog();
  const loading = catalogStore.use(s => s.loading);

  if (route.id === 'skill' || route.id === 'catalog') {
    const entry = route.id === 'catalog' ? entries?.find(c => c.key === route.sub) : undefined;
    // A catalog skill shows its installed page once it's installed.
    const skill = skills.find(s => s.id === (route.id === 'skill' ? route.sub : entry?.installedId));
    if (skill) return <InstalledSkill key={skill.id} skill={skill} catalogKey={entries?.find(c => c.installedId === skill.id)?.key} />;
    if (entry) return <CatalogSkill key={entry.key} entry={entry} />;
    return (
      <Page title="Skills" breadcrumb={<SkillsBreadcrumb />}>
        <p className="text-[13px] text-muted-foreground">{route.id === 'catalog' && !entries && loading ? 'Loading…' : "This skill isn't in Relay any more."}</p>
      </Page>
    );
  }
  return <SkillsList route={route} entries={entries} />;
}

function SkillsList({ route, entries }: { route: Route; entries: Entry[] | null }) {
  const skills = useApp(s => s.skills);
  const sources = useApp(s => s.skillSources);
  const { loading, error: catalogError } = catalogStore.use(s => s);
  const query = useQuery();
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  const filter = route.id === 'installed' || route.id === 'drafts' ? route.id : undefined;
  const match = (...texts: string[]) => !query || texts.join(' ').toLowerCase().includes(query);

  const item = (s: SkillInfo) => <SkillItem key={s.id} name={s.name} description={s.description} draft={s.status === 'draft'} installedId={s.id} onOpen={() => openSkill(s.id)} />;
  const listed = new Set(entries?.map(e => e.installedId).filter(Boolean));
  const own = skills.filter(s => !listed.has(s.id) && match(s.name, s.description, originLabel(s)));
  const filtered = filter && skills.filter(s => (filter === 'drafts' ? s.status === 'draft' : s.status === 'active') && match(s.name, s.description, originLabel(s)));

  const actions = <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="outline" disabled={busy === 'import' || busy === 'folder'}><Download aria-hidden className="size-4" />Import</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void run('import', async () => { const n = (await relay().importLocalSkills()).length; setNote(n ? `Imported ${n} skill${n === 1 ? '' : 's'}.` : 'Nothing new to import.'); })}><Download aria-hidden />Import Claude Code and Codex skills</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run('folder', () => relay().installSkillFromFolder())}><FolderOpen aria-hidden />Install a skill folder…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <Button variant="outline" onClick={() => navigate({ ...route, sub: 'add-source' })}><Plus aria-hidden className="size-4" />Add source</Button>
  </>;

  return (
    <Page title="Skills" breadcrumb={<SkillsBreadcrumb current={filter === 'installed' ? 'Installed' : filter === 'drafts' ? 'Drafts' : undefined} />} actions={actions}>
      <div className="mx-auto w-full max-w-5xl">
        <SkillSearch />
        {(error || note) && <p role={error ? 'alert' : 'status'} className={error ? 'mb-4 text-[13px] text-danger' : 'mb-4 text-[13px] text-muted-foreground'}>{error || note}</p>}

        {filtered ? (
          filtered.length === 0
            ? <p className="text-[13px] text-muted-foreground">{query ? 'No skill matches.' : filter === 'drafts' ? 'No drafts to review.' : 'No skills installed yet. Install some from All skills.'}</p>
            : <div className={GRID}>{filtered.map(item)}</div>
        ) : (
          <div className="flex flex-col gap-6">
            {!entries && <p role="status" className="text-[13px] text-muted-foreground">{loading ? 'Fetching skill catalogs…' : catalogError || 'Couldn’t load the catalog.'}</p>}
            {entries && sources.map(src => {
              const items = entries.filter(c => c.sourceId === src.id && match(c.name, c.description, c.category ?? ''));
              if (!items.length) return null;
              // Sources laid out in category folders list each category under its own heading.
              const groups = [...new Set(items.map(c => c.category ?? ''))].map(category => ({ category, items: items.filter(c => (c.category ?? '') === category) }));
              const grid = (list: Entry[]) => (
                <div className={GRID}>
                  {list.map(c => {
                    const installed = c.installedId ? skills.find(s => s.id === c.installedId) : undefined;
                    return <SkillItem key={c.key} name={c.name} description={c.description} draft={installed?.status === 'draft'} installedId={c.installedId}
                      onOpen={() => (c.installedId ? openSkill(c.installedId) : openCatalog(c.key))} onInstall={() => void run(c.key, () => relay().installSkill(c.key))} installing={busy === c.key} />;
                  })}
                </div>
              );
              return (
                <section key={src.id} className="flex flex-col gap-3" aria-label={src.label}>
                  <h2 className="text-sm font-semibold">{src.label}</h2>
                  {groups.length === 1 && !groups[0].category ? grid(items) : groups.map(g => (
                    <div key={g.category} className="flex flex-col gap-2">
                      {g.category && <h3 className="text-xs font-medium text-muted-foreground">{categoryLabel(g.category)}</h3>}
                      {grid(g.items)}
                    </div>
                  ))}
                </section>
              );
            })}
            {own.length > 0 && (
              <section className="flex flex-col gap-3" aria-label="Your skills">
                <h2 className="text-sm font-semibold">Your skills</h2>
                <div className={GRID}>{own.map(item)}</div>
              </section>
            )}
            {entries && query && !own.length && !entries.some(c => match(c.name, c.description)) && <p role="status" className="text-[13px] text-muted-foreground">No skill matches.</p>}
          </div>
        )}

        <SkillSources />
      </div>
      {route.sub === 'add-source' && <AddSourceModal onClose={() => navigate({ feature: 'skills', id: route.id })} />}
    </Page>
  );
}

/** Catalog sources, listed like the Plugins page's marketplaces. */
function SkillSources() {
  const sources = useApp(s => s.skillSources);
  const loading = catalogStore.use(s => s.loading);
  const { busy, error, run } = useAction();
  return <section className="mt-8 flex flex-col gap-3" aria-label="Skill sources">
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-sm font-semibold">Sources</h2>
      <Button variant="ghost" className="text-[13px]" disabled={loading} onClick={() => void loadCatalog(true)}><RefreshCw aria-hidden className={loading ? 'size-3.5 motion-safe:animate-spin' : 'size-3.5'} />{loading ? 'Checking…' : 'Check for updates'}</Button>
    </div>
    <div className="flex flex-col gap-1">
      {sources.map(s => <div key={s.id} className="flex items-center gap-3 rounded-sm p-3 transition-colors hover:bg-accent focus-within:bg-accent">
        <FolderGit2 aria-hidden className="size-5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-medium">{s.label}{s.trusted && <span className="rounded-full border px-2 py-0.5 text-[11px] font-medium">Trusted</span>}</span>
          <span className="block truncate text-xs text-muted-foreground">{s.repo}/{s.path}{s.commit ? ` @ ${s.commit.slice(0, 7)}` : ''}{s.error ? ` · ${s.error}` : ''}</span>
        </span>
        {!s.builtIn && <Button variant="ghost" size="icon" className="hover:text-danger" aria-label={`Remove source ${s.label}`} title="Remove source" disabled={busy === s.id} onClick={() => void run(s.id, () => relay().removeSkillSource(s.id))}><Trash2 aria-hidden className="size-4 text-muted-foreground" /></Button>}
      </div>)}
    </div>
    <p className="max-w-prose text-xs text-muted-foreground">Added sources aren't trusted: agents can suggest their skills, but never add them on their own.</p>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
  </section>;
}

function AddSourceModal({ onClose }: { onClose(): void }) {
  const [repo, setRepo] = useState('');
  const [folder, setFolder] = useState('skills');
  const { busy, error, run } = useAction();
  const save = () => {
    if (!repo.trim() || busy) return;
    void run('add', async () => { await relay().addSkillSource(repo.trim(), folder.trim() || 'skills'); onClose(); void loadCatalog(true); });
  };
  return <Modal title="Add skill source" subtitle="Connect a Git repository with a folder of skills." className="max-w-lg" onClose={() => { if (!busy) onClose(); }}
    footer={<>
      <Button variant="ghost" className="ml-auto" disabled={!!busy} onClick={onClose}>Cancel</Button>
      <Button type="submit" form="add-skill-source" disabled={!repo.trim() || !!busy}>{busy ? 'Adding…' : 'Add source'}</Button>
    </>}>
    <form id="add-skill-source" className="flex flex-col gap-4" onSubmit={e => { e.preventDefault(); save(); }}>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="skill-source-repo" className="text-sm font-medium">Repository</label>
        <Input id="skill-source-repo" autoFocus value={repo} disabled={!!busy} placeholder="owner/repository, GitHub folder link or Git URL" required autoCapitalize="none" spellCheck={false}
          onChange={e => {
            // A pasted GitHub folder link splits into the repository and its folder.
            const parsed = parseSkillSource(e.target.value);
            if (parsed.path) { setRepo(parsed.repo); setFolder(parsed.path); } else setRepo(e.target.value);
          }} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="skill-source-folder" className="text-sm font-medium">Folder</label>
        <Input id="skill-source-folder" value={folder} disabled={!!busy} onChange={e => setFolder(e.target.value)} placeholder="skills" aria-describedby="skill-source-folder-help" spellCheck={false} />
        <p id="skill-source-folder-help" className="text-xs text-muted-foreground">The folder in the repository that holds the skills, like pstack/skills. Pasting a GitHub folder link fills this in.</p>
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </form>
  </Modal>;
}

export const skills: Feature = { id: 'skills', title: 'Skills', icon: Blocks, Panel: SkillsPanel, Page: SkillsPage,
  create: { label: 'Add skill source', route: { feature: 'skills', sub: 'add-source' } } };
