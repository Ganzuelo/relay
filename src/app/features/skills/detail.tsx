// One skill's page, laid out like a plugin's: header with the main action, the skill's instructions, which
// agents use it, its files and where it came from. An installed skill is routed by its id
// ({ id: 'skill', sub: skillId }); a catalog skill not yet installed by its catalog key ({ id: 'catalog', sub: key }).
import { useEffect, useState, type ReactNode } from 'react';
import { Blocks, FileCode2 } from 'lucide-react';
import type { CatalogEntry, CatalogSkillDetail, SkillDetail, SkillInfo } from '../../../shared/types';
import { MAX_AGENT_SKILLS } from '../../../shared/types';
import { relay } from '../../bridge';
import { Card, Switch } from '../../components/controls';
import { Modal } from '../../components/Modal';
import { Page } from '../../components/Page';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '../../components/ui/breadcrumb';
import { Button } from '../../components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleToggle } from '../../components/ui/collapsible';
import { parseFrontmatterBody } from '../../lib/skillText';
import { useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';
import { Markdown } from '../conversation/Markdown';
import { originLabel, useAction } from './library';

const SCRIPT_FILE = /\.(sh|bash|ps1|py|js|mjs|cjs|ts|rb|pl|bat|cmd)$/i;

export function SkillsBreadcrumb({ current }: { current?: string }) {
  return <Breadcrumb className="no-drag min-w-0">
    <BreadcrumbList>
      {current && <>
        <BreadcrumbItem className="shrink-0">
          <BreadcrumbLink asChild><Button variant="ghost" className="h-auto p-0 text-[15px] font-normal leading-tight text-muted-foreground hover:bg-transparent" onClick={() => navigate({ feature: 'skills' })}>Skills</Button></BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator />
      </>}
      <BreadcrumbItem><h1 className="truncate text-[15px] font-semibold leading-tight"><BreadcrumbPage>{current ?? 'Skills'}</BreadcrumbPage></h1></BreadcrumbItem>
    </BreadcrumbList>
  </Breadcrumb>;
}

export function SkillMark({ size = 36 }: { size?: number }) {
  return <span aria-hidden className="grid shrink-0 place-items-center rounded-md bg-muted" style={{ width: size, height: size }}><Blocks className={size > 40 ? 'size-5' : 'size-4'} /></span>;
}

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Page title={title} breadcrumb={<SkillsBreadcrumb current={title} />}>
      <div className="mx-auto flex w-full max-w-180 flex-col gap-6">{children}</div>
    </Page>
  );
}

function Header({ name, description, badge, actions }: { name: string; description: string; badge?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <SkillMark size={48} />
        <h2 className="flex min-w-40 flex-1 items-center gap-2 text-[15px] font-semibold leading-tight">{name}{badge && <span className="rounded-full border px-2 py-0.5 text-[11px] font-medium">{badge}</span>}</h2>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      <p aria-label="Skill summary" className="text-sm leading-relaxed text-muted-foreground">{description}</p>
    </div>
  );
}

/** A page section whose heading folds it away. Sections start open. */
function CollapsibleSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Collapsible defaultOpen asChild>
      <section aria-label={title} className="flex flex-col gap-2.5">
        <h3 className="text-sm font-semibold"><CollapsibleToggle>{title}</CollapsibleToggle></h3>
        <CollapsibleContent>{children}</CollapsibleContent>
      </section>
    </Collapsible>
  );
}

function Instructions({ content, failed }: { content?: string; failed?: string }) {
  return (
    <CollapsibleSection title="Instructions">
      <Card className="p-5 text-[13px] leading-relaxed">
        {content !== undefined ? <Markdown text={parseFrontmatterBody(content)} /> : <span className={failed ? 'text-danger' : 'text-muted-foreground'}>{failed || 'Loading…'}</span>}
      </Card>
    </CollapsibleSection>
  );
}

function Files({ files }: { files: string[] }) {
  if (files.length < 2) return null;
  return (
    <CollapsibleSection title={`Files (${files.length})`}>
      <Card>
        <ul className="divide-y">
          {files.map(f => <li key={f} className="flex items-center gap-2.5 px-4 py-2.5 text-[13px]"><FileCode2 aria-hidden className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 truncate font-mono text-xs">{f}</span></li>)}
        </ul>
      </Card>
    </CollapsibleSection>
  );
}

function ScriptsNote() {
  return <p className="rounded-md border px-3 py-2.5 text-[13px] text-muted-foreground">This skill includes scripts. Agents run them only through their normal sandbox and approval prompts.</p>;
}

function SourceInformation({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <CollapsibleSection title="Source">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 text-[13px]">
        {rows.map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words">{value}</dd></div>)}
      </dl>
    </CollapsibleSection>
  );
}

/** Which agents use this skill. */
function AgentAccess({ skill }: { skill: SkillInfo }) {
  const bots = useApp(s => s.bots);
  const { busy, error, run } = useAction();
  return (
    <section aria-label="Agent access" className="flex flex-col gap-2.5">
      <h3 className="text-sm font-semibold">Agent access</h3>
      <p className="text-[13px] text-muted-foreground">Choose which agents use this skill. Each agent can have up to {MAX_AGENT_SKILLS} skills.</p>
      <Card>
        <ul className="divide-y">
          {bots.map(bot => {
            const on = !!bot.skills?.includes(skill.id);
            const full = !on && (bot.skills?.length ?? 0) >= MAX_AGENT_SKILLS;
            return (
              <li key={bot.id} className="flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{bot.name}</span>
                  {full && <span className="block text-xs text-muted-foreground">Already has {MAX_AGENT_SKILLS} skills</span>}
                </span>
                <Switch on={on} label={`Use ${skill.name} with ${bot.name}`} disabled={!!busy || full} onChange={next => void run(bot.id, () => relay().setAgentSkill(bot.id, skill.id, next))} />
              </li>
            );
          })}
          {!bots.length && <li className="px-4 py-3 text-[13px] text-muted-foreground">Create an agent to give it this skill.</li>}
        </ul>
      </Card>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </section>
  );
}

/** `catalogKey` is set when the skill came from a catalog: uninstalling then stays here, on its catalog page. */
export function InstalledSkill({ skill, catalogKey }: { skill: SkillInfo; catalogKey?: string }) {
  const skills = useApp(s => s.skills);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [failed, setFailed] = useState('');
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    let live = true;
    relay().readSkill(skill.id).then(d => { if (live) setDetail(d); }, e => { if (live) setFailed(errorText(e)); });
    return () => { live = false; };
  }, [skill.id, skill.version]);
  const draft = skill.status === 'draft';
  const target = skill.updatesSkillId ? skills.find(s => s.id === skill.updatesSkillId) : undefined;

  return (
    <Shell title={skill.name}>
      <Header name={skill.name} description={skill.description} badge={draft ? (skill.updatesSkillId ? 'Proposed update' : 'Draft') : undefined}
        actions={draft ? <>
          <Button type="button" variant="outline" disabled={!!busy} onClick={() => void run('discard', async () => { await relay().discardSkillDraft(skill.id); navigate({ feature: 'skills' }); })}>Discard</Button>
          <Button type="button" disabled={!!busy} onClick={() => void run('approve', () => relay().approveSkillDraft(skill.id))}>{busy === 'approve' ? 'Approving…' : 'Approve'}</Button>
        </> : (
          <Button type="button" variant="outline" className="text-danger hover:text-danger" onClick={() => setConfirming(true)}>Uninstall</Button>
        )} />
      {target && <p className="text-[13px] text-muted-foreground">Proposed by {skill.author} as an update to “{target.name}”. Approving replaces that skill's instructions.</p>}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {skill.hasScripts && <ScriptsNote />}
      <Instructions content={detail?.content} failed={failed} />
      {!draft && <AgentAccess skill={skill} />}
      {detail && <Files files={detail.files} />}
      <SourceInformation rows={[
        ['Source', originLabel(skill)],
        ...(skill.source?.repo ? [['Repository', `${skill.source.repo}${skill.source.commit ? ` @ ${skill.source.commit.slice(0, 7)}` : ''}`] as [string, ReactNode]] : []),
        ...(skill.license ? [['License', skill.license] as [string, ReactNode]] : []),
        ...(skill.version > 1 ? [['Version', `v${skill.version}`] as [string, ReactNode]] : []),
      ]} />
      {confirming && <ConfirmUninstall skillId={skill.id} name={skill.name} onClose={() => setConfirming(false)} onDone={() => navigate(catalogKey ? { feature: 'skills', id: 'catalog', sub: catalogKey } : { feature: 'skills' })} />}
    </Shell>
  );
}

export function CatalogSkill({ entry }: { entry: CatalogEntry }) {
  const [detail, setDetail] = useState<CatalogSkillDetail | null>(null);
  const [failed, setFailed] = useState('');
  const { busy, error, run } = useAction();
  useEffect(() => {
    let live = true;
    relay().readCatalogSkill(entry.key).then(d => { if (live) setDetail(d); }, e => { if (live) setFailed(errorText(e)); });
    return () => { live = false; };
  }, [entry.key]);
  return (
    <Shell title={entry.name}>
      <Header name={entry.name} description={entry.description}
        actions={<Button type="button" disabled={!!busy} onClick={() => void run('install', () => relay().installSkill(entry.key))}>{busy ? 'Installing…' : 'Install'}</Button>} />
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {detail?.files.some(f => SCRIPT_FILE.test(f)) && <ScriptsNote />}
      <Instructions content={detail?.content} failed={failed} />
      {detail && <Files files={detail.files} />}
      <SourceInformation rows={[
        ['Source', `${entry.sourceLabel}${entry.trusted ? ' · Trusted' : ''}`],
        ...(entry.category ? [['Category', entry.category.replace(/[-_]+/g, ' ').replace(/^./, ch => ch.toUpperCase())] as [string, ReactNode]] : []),
        ...(entry.license ? [['License', entry.license] as [string, ReactNode]] : []),
      ]} />
    </Shell>
  );
}

export function ConfirmUninstall({ skillId, name, onClose, onDone }: { skillId: string; name: string; onClose(): void; onDone?(): void }) {
  const { busy, error, run } = useAction();
  return (
    <Modal title="Uninstall skill?" onClose={() => { if (!busy) onClose(); }}
      footer={<>
        <span className="flex-1" />
        <Button type="button" variant="outline" disabled={!!busy} onClick={onClose}>Cancel</Button>
        <Button type="button" variant="destructive" disabled={!!busy} onClick={() => void run('uninstall', async () => { await relay().uninstallSkill(skillId); onClose(); onDone?.(); })}>{busy ? 'Uninstalling…' : 'Uninstall'}</Button>
      </>}>
      <div className="flex flex-col gap-2">
        <p className="text-[13px] leading-normal">This removes {name} from Relay and from every agent that uses it.</p>
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      </div>
    </Modal>
  );
}
