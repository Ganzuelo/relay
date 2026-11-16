// The Skills library in the new renderer: catalog (grouped by source), installed skills, and catalog
// sources, with previews and a skill viewer. Behaviour follows the old renderer's SkillBrowser/SkillViewer/
// Sources; agent assignment (installButton with a bot) is the old browser's bot mode.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Blocks, Download, FolderOpen, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import type { CatalogEntry, CatalogSkillDetail, Message, SkillDetail, SkillInfo } from '../../../shared/types';
import { MAX_AGENT_SKILLS } from '../../../shared/types';
import { relay } from '../../bridge';
import { Modal } from '../../components/Modal';
import { Switch, ghostButton, solidButton, textField } from '../../components/controls';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Collapsible, CollapsibleContent, CollapsibleToggle } from '../../components/ui/collapsible';
import { cn } from '../../lib/cn';
import { parseFrontmatterBody } from '../../lib/skillText';
import { useApp } from '../../state/store';
import { errorText } from '../conversation/errors';
import { Markdown } from '../conversation/Markdown';

export const originLabel = (s: SkillInfo) =>
  s.origin === 'agent' ? `by ${s.author ?? 'agent'}` : s.source?.label ?? (s.origin === 'folder' ? 'Local folder' : s.origin);

/** Runs an async action, keeping a busy key and the last error message. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); setError('');
    try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(null); }
  };
  return { busy, error, run };
}

const SCRIPT_FILE = /\.(sh|bash|ps1|py|js|mjs|cjs|ts|rb|pl|bat|cmd)$/i;

/** A skill's full SKILL.md, with draft review and uninstall actions; `botId` adds Add/Remove for that agent. */
export function SkillViewer({ skillId, botId, onClose }: { skillId: string; botId?: string; onClose(): void }) {
  const skills = useApp(s => s.skills);
  const bots = useApp(s => s.bots);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const { busy, error, run } = useAction();
  const info = skills.find(s => s.id === skillId);
  const bot = botId ? bots.find(b => b.id === botId) : undefined;

  useEffect(() => { let live = true; relay().readSkill(skillId).then(d => { if (live) setDetail(d); }, () => { if (live) setDetail(null); }); return () => { live = false; }; }, [skillId, info?.version]);
  if (!info) return null;
  const body = detail ? parseFrontmatterBody(detail.content) : '';
  const enabledHere = !!bot?.skills?.includes(info.id);
  const target = info.updatesSkillId ? skills.find(s => s.id === info.updatesSkillId) : undefined;

  return (
    <Modal title={info.name} subtitle={[originLabel(info), info.source?.repo && `${info.source.repo}${info.source.commit ? ` @ ${info.source.commit.slice(0, 7)}` : ''}`, info.license, info.version > 1 && `v${info.version}`].filter(Boolean).join(' · ')} onClose={onClose}
      footer={info.status === 'draft' ? (
        <>
          <Button type="button" className={ghostButton} disabled={!!busy} onClick={() => void run('discard', async () => { await relay().discardSkillDraft(info.id); onClose(); })}>Discard</Button>
          <span className="flex-1" />
          <Button type="button" className={solidButton} disabled={!!busy} onClick={() => void run('approve', async () => { await relay().approveSkillDraft(info.id); onClose(); })}>Approve</Button>
        </>
      ) : confirmUninstall ? (
        <>
          <span className="min-w-0 flex-1 text-[13px] text-muted-foreground">Remove {info.name} from Relay and every agent?</span>
          <Button type="button" className={ghostButton} onClick={() => setConfirmUninstall(false)}>Cancel</Button>
          <Button type="button" className={solidButton} disabled={!!busy} onClick={() => void run('uninstall', async () => { await relay().uninstallSkill(info.id); onClose(); })}>Uninstall</Button>
        </>
      ) : (
        <>
          <Button type="button" variant="ghost" className="text-danger hover:text-danger" onClick={() => setConfirmUninstall(true)}>Uninstall</Button>
          <span className="flex-1" />
          {bot && <Button type="button" className={enabledHere ? ghostButton : solidButton} disabled={!!busy} onClick={() => void run('toggle', () => relay().setAgentSkill(bot.id, info.id, !enabledHere))}>{enabledHere ? `Remove from ${bot.name}` : `Add to ${bot.name}`}</Button>}
        </>
      )}>
      <div className="flex flex-col gap-3">
        {info.status === 'draft' && <span className="w-fit rounded-full border px-2 py-0.5 text-[11px] font-medium">{info.updatesSkillId ? 'Proposed update' : 'Draft'}</span>}
        <p className="text-[13px]">{info.description}</p>
        {target && <p className="text-xs text-muted-foreground">Proposed by {info.author} as an update to “{target.name}”. Approving replaces that skill's instructions.</p>}
        {info.hasScripts && <p className="rounded-sm border px-3 py-2 text-[13px]">This skill includes scripts. Agents run them only through their normal sandbox and approval prompts.</p>}
        <div className="rounded-md border p-4 text-[13px] leading-normal">{detail ? <Markdown text={body} /> : <span className="text-muted-foreground">Loading…</span>}</div>
        {detail && detail.files.length > 1 && (
          <Collapsible>
            <CollapsibleToggle className="text-[13px]">{detail.files.length} files</CollapsibleToggle>
            <CollapsibleContent><ul className="mt-1.5 flex flex-col gap-0.5 text-xs text-muted-foreground">{detail.files.map(f => <li key={f}>{f}</li>)}</ul></CollapsibleContent>
          </Collapsible>
        )}
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

/**
 * In-chat card for an agent's skill proposal (role 'skill'): Review opens the draft, Approve/Discard resolve
 * it. The main process flips the card's status once resolved, so a resolved card shows its outcome here.
 */
export function SkillProposalCard({ message }: { message: Message }) {
  const p = message.skill!;
  const skills = useApp(s => s.skills);
  const bots = useApp(s => s.bots);
  const [viewing, setViewing] = useState(false);
  const [error, setError] = useState('');
  const bot = bots.find(b => b.id === message.botId);
  const exists = skills.some(s => s.id === p.skillId);
  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    try { await fn(); } catch (e) { setError(errorText(e)); }
  };
  return (
    <div className="rounded-lg border px-4 py-3">
      <p className="text-sm font-medium">{p.kind === 'new' ? `${bot?.name ?? 'Agent'} wants to save a new skill: ${p.name}` : `${bot?.name ?? 'Agent'} proposes an update to ${p.name}`}</p>
      {message.text && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{message.text}</p>}
      {p.status === 'pending' && exists ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <Button type="button" className={ghostButton} onClick={() => setViewing(true)}>Review</Button>
          <Button type="button" className={ghostButton} onClick={() => void run(() => relay().discardSkillDraft(p.skillId))}>Discard</Button>
          <Button type="button" className={solidButton} onClick={() => void run(() => relay().approveSkillDraft(p.skillId))}>Approve</Button>
        </div>
      ) : (
        <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium">
          {p.status === 'approved' ? 'Approved' : p.status === 'discarded' ? 'Discarded' : p.status === 'pending' ? 'No longer available' : p.status}
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-[13px] text-danger">{error}</p>}
      {viewing && <SkillViewer skillId={p.skillId} botId={message.botId} onClose={() => setViewing(false)} />}
    </div>
  );
}

type Tab = 'catalog' | 'installed' | 'sources';

export function SkillsLibrary({ botId }: { botId?: string }) {
  const skills = useApp(s => s.skills);
  const sources = useApp(s => s.skillSources);
  const bots = useApp(s => s.bots);
  const [tab, setTab] = useState<Tab>('catalog');
  const [catalog, setCatalog] = useState<CatalogEntry[] | null>(null);
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const bot = botId ? bots.find(b => b.id === botId) : undefined;
  const enabled = new Set(bot?.skills ?? []);

  const load = (refresh: boolean) => run('catalog', async () => setCatalog(await relay().getSkillCatalog(refresh)));
  useEffect(() => { void load(false); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // "Installed" is re-derived from the live library so buttons update as the user installs.
  const entries = useMemo(() => (catalog ?? []).map(c => {
    const src = sources.find(x => x.id === c.sourceId);
    const folder = c.key.slice(c.key.indexOf('/') + 1);
    const installed = c.installedId ?? (src && skills.find(s => s.source?.repo === src.repo && s.source?.path === `${src.path}/${folder}`)?.id);
    return { ...c, installedId: installed };
  }), [catalog, skills, sources]);
  const q = query.trim().toLowerCase();
  const match = (t: string) => !q || t.toLowerCase().includes(q);

  const installButton = (c: CatalogEntry & { installedId?: string }) => {
    const installed = c.installedId;
    if (bot && installed && enabled.has(installed)) return <span className="text-[13px] font-medium">Added</span>;
    if (bot) return <Button type="button" className={solidButton} disabled={busy === c.key} onClick={() => void run(c.key, () => installed ? relay().setAgentSkill(bot.id, installed, true) : relay().installSkill(c.key, bot.id))}>{busy === c.key ? '…' : 'Add'}</Button>;
    if (installed) return <span className="text-[13px] font-medium">Installed</span>;
    return <Button type="button" className={solidButton} disabled={busy === c.key} onClick={() => void run(c.key, () => relay().installSkill(c.key))}>{busy === c.key ? '…' : 'Install'}</Button>;
  };

  return (
    <div className="flex flex-col gap-4">
      {bot && <p className="text-[13px] text-muted-foreground">{skills.filter(s => s.status === 'active').length} installed · {enabled.size} of {MAX_AGENT_SKILLS} on {bot.name}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-sm border px-2.5 py-2">
          <Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="sr-only">Search skills</span>
          <Input className="h-auto min-w-0 flex-1 border-transparent bg-transparent px-0 py-0 focus-visible:outline-none" placeholder="Search skills" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <div className="flex gap-1" role="tablist" aria-label="Skills library">
          {(['catalog', 'installed', 'sources'] as Tab[]).map(t => (
            <Button key={t} type="button" role="tab" aria-selected={tab === t} variant={tab === t ? 'default' : 'outline'} className={tab === t ? solidButton : ghostButton} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</Button>
          ))}
        </div>
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}

      {tab === 'catalog' && (
        !catalog ? <p className="text-[13px] text-muted-foreground">{busy === 'catalog' ? 'Fetching skill catalogs…' : 'Couldn’t load the catalog.'}</p> : (
          <div className="flex flex-col gap-5">
            {sources.map(src => {
              const items = entries.filter(c => c.sourceId === src.id && (match(c.name) || match(c.description)));
              if (!items.length) return null;
              return (
                <section key={src.id} className="flex flex-col gap-3">
                  <h3 className="text-sm font-semibold">{src.label} <span className="text-xs font-normal text-muted-foreground">{src.repo}{src.commit && ` @ ${src.commit.slice(0, 7)}`}{src.trusted ? ' · trusted' : ''}</span></h3>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
                    {items.map(c => (
                      <div key={c.key} className="flex items-center gap-2.5 rounded-md border bg-card p-3.5">
                        <Button type="button" variant="ghost" className="flex h-auto min-w-0 flex-1 items-center justify-start gap-2.5 whitespace-normal rounded-sm px-0 py-0 text-left hover:bg-transparent" aria-label={`Preview ${c.name}`} onClick={() => (c.installedId ? setViewing(c.installedId) : setPreview(c.key))}>
                          <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-md bg-muted"><Blocks className="size-4" /></span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium">{c.name}</span>
                            <span className="block truncate text-xs text-muted-foreground">{c.description}</span>
                          </span>
                        </Button>
                        {installButton(c)}
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
            <div>
              <Button type="button" variant="ghost" className="text-[13px]" disabled={busy === 'catalog'} onClick={() => void load(true)}><RefreshCw aria-hidden className="size-3.5" /> {busy === 'catalog' ? 'Refreshing…' : 'Check sources for updates'}</Button>
            </div>
          </div>
        )
      )}

      {tab === 'installed' && (
        <section className="flex flex-col gap-3">
          {skills.filter(s => match(s.name) || match(s.description)).length === 0 && <p className="text-[13px] text-muted-foreground">No skills installed yet. Install some from the catalog.</p>}
          <div className="divide-y rounded-md border">
            {skills.filter(s => match(s.name) || match(s.description)).map(s => (
              <div key={s.id} className="flex items-center gap-3 px-4 py-3">
                <Button type="button" variant="ghost" className="h-auto min-w-0 flex-1 justify-start whitespace-normal rounded-sm px-0 py-0 text-left hover:bg-transparent" onClick={() => setViewing(s.id)}>
                  <span className="flex items-center gap-2 text-[13px] font-medium">{s.name}{s.status === 'draft' && <span className="rounded-full border px-2 py-0.5 text-[11px]">Draft</span>}</span>
                  <span className="block truncate text-xs text-muted-foreground">{s.description}</span>
                  <span className="block text-xs text-muted-foreground">{originLabel(s)} · used by {bots.filter(b => b.skills?.includes(s.id)).length} agent(s)</span>
                </Button>
                {bot && s.status === 'active' && <Switch on={enabled.has(s.id)} label={`${s.name} on ${bot.name}`} disabled={busy === s.id} onChange={v => void run(s.id, () => relay().setAgentSkill(bot.id, s.id, v))} />}
              </div>
            ))}
          </div>
        </section>
      )}

      {tab === 'sources' && <Sources botId={botId} />}

      {preview && (() => {
        const entry = entries.find(c => c.key === preview);
        return entry && <CatalogPreview entry={entry} action={installButton(entry)} onClose={() => setPreview(null)} />;
      })()}
      {viewing && <SkillViewer skillId={viewing} botId={botId} onClose={() => setViewing(null)} />}
    </div>
  );
}

/** Read-only look at a catalog skill before installing it; the action mirrors the card's Install/Add button. */
export function CatalogPreview({ entry, action, onClose }: { entry: CatalogEntry & { installedId?: string }; action: ReactNode; onClose(): void }) {
  const [detail, setDetail] = useState<CatalogSkillDetail | null>(null);
  const [failed, setFailed] = useState('');
  useEffect(() => { let live = true; relay().readCatalogSkill(entry.key).then(d => { if (live) setDetail(d); }, e => { if (live) setFailed(errorText(e)); }); return () => { live = false; }; }, [entry.key]);
  const hasScripts = detail?.files.some(f => SCRIPT_FILE.test(f));
  return (
    <Modal title={entry.name} subtitle={[entry.sourceLabel, entry.trusted && 'trusted', entry.license].filter(Boolean).join(' · ')} onClose={onClose}
      footer={<><span className="flex-1" />{action}</>}>
      <div className="flex flex-col gap-3">
        <span className="w-fit rounded-full border px-2 py-0.5 text-[11px] font-medium">Preview</span>
        <p className="text-[13px]">{entry.description}</p>
        {hasScripts && <p className="rounded-sm border px-3 py-2 text-[13px]">This skill includes scripts. Agents run them only through their normal sandbox and approval prompts.</p>}
        <div className="rounded-md border p-4 text-[13px] leading-normal">
          {detail ? <Markdown text={parseFrontmatterBody(detail.content)} /> : <span className={failed ? 'text-danger' : 'text-muted-foreground'}>{failed || 'Loading…'}</span>}
        </div>
        {detail && detail.files.length > 1 && (
          <Collapsible>
            <CollapsibleToggle className="text-[13px]">{detail.files.length} files</CollapsibleToggle>
            <CollapsibleContent><ul className="mt-1.5 flex flex-col gap-0.5 text-xs text-muted-foreground">{detail.files.map(f => <li key={f}>{f}</li>)}</ul></CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </Modal>
  );
}

function Sources({ botId }: { botId?: string }) {
  const sources = useApp(s => s.skillSources);
  const [repo, setRepo] = useState('');
  const [sub, setSub] = useState('skills');
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">Catalog sources</h3>
        <div className="divide-y rounded-md border">
          {sources.map(s => (
            <div key={s.id} className="flex items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-[13px] font-medium">{s.label}{s.trusted && <span className="rounded-full border px-2 py-0.5 text-[11px]">Trusted</span>}</span>
                <span className="block truncate text-xs text-muted-foreground">{s.repo}/{s.path}{s.commit ? ` @ ${s.commit.slice(0, 7)}` : ''}{s.error ? ` · ${s.error}` : ''}</span>
              </span>
              {!s.builtIn && (
                <Button type="button" variant="ghost" className="h-8 min-w-8 px-0 text-muted-foreground hover:text-danger" aria-label={`Remove ${s.label}`} title="Remove source" disabled={busy === s.id} onClick={() => void run(s.id, () => relay().removeSkillSource(s.id))}>
                  <Trash2 aria-hidden className="size-4" />
                </Button>
              )}
            </div>
          ))}
          <form className="flex flex-wrap items-center gap-2 px-4 py-3" onSubmit={e => { e.preventDefault(); if (repo.trim()) void run('add', async () => { await relay().addSkillSource(repo.trim(), sub.trim() || 'skills'); setRepo(''); }); }}>
            <Input aria-label="GitHub owner/repo or Git URL" className={cn(textField, 'min-w-40 flex-1')} placeholder="GitHub owner/repo or Git URL" value={repo} onChange={e => setRepo(e.target.value)} />
            <Input aria-label="Folder with skills" className={cn(textField, 'w-28')} placeholder="skills" value={sub} onChange={e => setSub(e.target.value)} />
            <Button type="submit" className={solidButton} disabled={!repo.trim() || busy === 'add'}><Plus aria-hidden className="size-3.5" /> {busy === 'add' ? 'Adding…' : 'Add source'}</Button>
          </form>
        </div>
        <p className="text-xs text-muted-foreground">Added sources are not trusted: agents can suggest their skills, but they're never added automatically.</p>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">Install from this computer</h3>
        <div className="divide-y rounded-md border">
          <div className="flex items-center gap-3 px-4 py-3">
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium">Import your Claude Code and Codex skills</span>
              <span className="block text-xs text-muted-foreground">Copies skills from ~/.claude/skills, ~/.codex/skills and ~/.agents/skills into Relay. The originals aren't changed.</span>
            </span>
            <Button type="button" className={ghostButton} disabled={busy === 'import'} onClick={() => void run('import', async () => { const n = (await relay().importLocalSkills()).length; setNote(n ? `Imported ${n} skill${n === 1 ? '' : 's'}.` : 'Nothing new to import.'); })}><Download aria-hidden className="size-3.5" /> Import</Button>
          </div>
          <div className="flex items-center gap-3 px-4 py-3">
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium">Install a skill folder</span>
              <span className="block text-xs text-muted-foreground">Any folder containing a SKILL.md.</span>
            </span>
            <Button type="button" className={ghostButton} disabled={busy === 'folder'} onClick={() => void run('folder', () => relay().installSkillFromFolder(botId))}><FolderOpen aria-hidden className="size-3.5" /> Choose folder…</Button>
          </div>
        </div>
        {(note || error) && <p role={error ? 'alert' : undefined} className={error ? 'text-[13px] text-danger' : 'text-[13px] text-muted-foreground'}>{error || note}</p>}
      </section>
    </div>
  );
}
