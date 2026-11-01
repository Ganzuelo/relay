// Project page sections: a read-only Git overview (where you left off, one branch at a time and its commits) and the
// project's docs. The Tickets section is in Tickets.tsx.
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { GitBranch, GitChange, GitCommit, Project, ProjectDoc, ProjectGit } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { Select, type SelectOption } from './controls';
import { Menu, type MenuItem } from './Menu';
import { Modal } from './Modal';
import { resolveRepository } from '../../shared/repository';
import { projectModule } from '../../shared/projectModules';
import { ProjectSectionHeader } from './ProjectSectionHeader';
import { PROVIDER_NAMES, ProjectProviderIcon } from './ProjectProviders';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24); if (d < 30) return `${d}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d > 330 ? 'numeric' : undefined });
}

/** Placeholder rows shaped like the settings rows they stand in for, so the page keeps its layout while loading. */
export function SkeletonRows({ label, count = 1, widths = ['42%', '68%'], heads = [18, 16], icon = true }: { label: string; count?: number; widths?: string[]; heads?: number[]; icon?: boolean }) {
  return <div className="skeleton-rows" role="status" aria-busy="true" aria-label={label}>
    {Array.from({ length: count }, (_, i) => (
      <div key={i} className="settings-row skeleton-row" aria-hidden="true">
        {icon && <span className="skeleton skeleton--icon" />}
        <span className="settings-row__stack skeleton-row__lines">
          {widths.map((width, j) => <span key={j} className="skeleton-row__line" style={{ height: heads[j] ?? 16 }}><span className="skeleton" style={{ width: j ? `calc(${width} - ${i * 9}%)` : width }} /></span>)}
        </span>
      </div>
    ))}
  </div>;
}

export function useProjectGit(projectId: string, folderMissing: boolean) {
  const [git, setGit] = useState<ProjectGit | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(() => {
    if (folderMissing) return;
    setLoading(true);
    api().projectGit(projectId).then(setGit, e => setGit({ repo: true, error: cleanError(e), uncommitted: 0, branches: [], branchCount: 0, recent: [] }))
      .finally(() => setLoading(false));
  }, [projectId, folderMissing]);
  useEffect(() => { setGit(null); load(); }, [load]);
  useEffect(() => { window.addEventListener('focus', load); return () => window.removeEventListener('focus', load); }, [load]);
  return { git, loading, load };
}

/** The project's repository in one section: a link to the remote, then one branch at a time — the checked-out
 *  branch by default, with its uncommitted changes and recent commits. The picker views another branch's
 *  commits; it never checks anything out. */
export function ProjectGitSection({ project, git, loading, onRefresh, unavailable, menu }: { project: Project; git: ProjectGit | null; loading: boolean; onRefresh(): void; unavailable?: string; menu?: ReactNode }) {
  // null views the checked-out branch.
  const [selected, setSelected] = useState<string | null>(null);
  const [commits, setCommits] = useState<Record<string, GitCommit[] | string>>({});
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const [viewing, setViewing] = useState(false);
  // The commit list starts collapsed; the summary row already shows the last commit.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setExpanded(false); }, [project.id]);
  // Branch tips move on refresh, so commit lists are fetched again.
  useEffect(() => { setCommits({}); }, [git]);

  const branch = selected ? git?.branches.find(b => b.name === selected) : undefined;
  // A viewed branch that was deleted or checked out falls back to the current one.
  const other = branch && !branch.current ? branch : undefined;
  useEffect(() => {
    if (other && !commits[other.name]) api().branchCommits(project.id, other.name).then(list => setCommits(c => ({ ...c, [other.name]: list })), e => setCommits(c => ({ ...c, [other.name]: cleanError(e) })));
  }, [other, commits, project.id]);

  const remote = resolveRepository(project, git?.remote?.url);
  const head = <>
    <ProjectSectionHeader title="Repository" menu={menu} actions={git?.repo && <button className="icon-button icon-button--ghost icon-button--small" aria-label="Refresh Git" title="Refresh" disabled={loading} onClick={onRefresh}><Icon name="refresh-cw" size={14} /></button>} />
    {remote && <div className="project-repository-link"><a className="git-section__repo" href={remote.url} target="_blank" rel="noreferrer" title={`Open ${remote.provider === 'other' ? new URL(remote.url).hostname : PROVIDER_NAMES[remote.provider]} repository ${remote.label}`} aria-label={`Open ${remote.provider === 'other' ? new URL(remote.url).hostname : PROVIDER_NAMES[remote.provider]} repository ${remote.label}`}><ProjectProviderIcon provider={remote.provider} />{remote.label}<Icon name="external-link" size={13} /></a></div>}
  </>;
  if (!git) return <div className="settings-section">{head}<div className="settings-card"><SkeletonRows label="Reading Git" widths={['38%', '64%']} heads={[20, 16]} /></div></div>;
  if (!git.repo) return <div className="settings-section">{head}<div className="settings-card"><div className="settings-row text-tertiary">{unavailable ?? (project.location ? 'This server folder isn’t a Git repository.' : 'This folder isn’t a Git repository.')}</div></div></div>;
  if (git.error) return <div className="settings-section">{head}<div className="settings-card"><div className="settings-row"><span className="confirm-dialog__error">{git.error}</span></div></div></div>;

  const current = git.branches.find(b => b.current);
  const shown = other ?? current;
  const name = other ? other.name : git.current;
  const last = other ? other.last : git.recent[0];
  const list = other ? commits[other.name] : git.recent;
  const counts = shown?.ahead !== undefined ? shown : undefined;
  // The picker lists the checked-out branch, then other branches, then agent task branches, each most recent first.
  const rest = git.branches.filter(b => !b.current);
  const groups = [rest.filter(b => !b.relayTask), rest.filter(b => b.relayTask)].filter(g => g.length);
  const older = git.branchCount - git.branches.length;
  const item = (b: GitBranch): MenuItem => ({
    label: b.name, sub: `${b.current ? 'Checked out · ' : ''}${ago(b.last.at)}`,
    trailing: b.name === (name ?? '') ? '✓' : b.relayTask ? 'Agent task' : b.name === git.base ? 'Base' : undefined,
    // Picking another branch is a request to see its commits.
    onSelect: () => { setSelected(b.current ? null : b.name); if (!b.current) setExpanded(true); },
  });
  const items: MenuItem[] = [
    ...(current ? [item(current)] : [{ label: 'Detached HEAD', sub: 'Checked out', trailing: other ? undefined : '✓', onSelect: () => setSelected(null) }]),
    ...groups.flatMap(g => [{ separator: true } as const, ...g.map(item)]),
    ...(older > 0 ? [{ separator: true } as const, { label: `${older} older ${older === 1 ? 'branch' : 'branches'} not listed`, disabled: true }] : []),
  ];
  return (
    <div className="settings-section">
      {head}
      <div className="settings-card">
        <div className="settings-row git-summary">
          <Icon name="git-branch" size={16} />
          <span className="settings-row__stack">
            <span className="git-summary__head">
              {rest.length
                ? <button type="button" className="git-branch-picker" aria-haspopup="menu" aria-expanded={!!picker} aria-label={`Branch ${name ?? 'detached HEAD'}. Choose a branch to view`} title="View another branch" onClick={e => setPicker(e.currentTarget)}>
                    <span className="git-branch-name">{name ?? 'no branch'}</span><Icon name="chevron-down" size={12} />
                  </button>
                : <strong className="git-branch-name">{name ?? 'no branch'}</strong>}
              {!other && git.current && <span className="git-pill is-current">Current</span>}
              {other?.relayTask && <span className="git-pill">Agent task</span>}
              {name && name === git.base && <span className="git-pill">Base</span>}
              {!other && (git.uncommitted > 0
                ? <button className="git-pill is-warn is-button" title="See uncommitted changes" onClick={() => setViewing(true)}>{git.uncommitted} uncommitted {git.uncommitted === 1 ? 'change' : 'changes'}</button>
                : <span className="git-pill">Clean</span>)}
              {counts && (
                <span className="git-branch__counts" title={`${counts.ahead} ahead of ${git.base}, ${counts.behind} behind`} aria-label={`${counts.ahead} ahead, ${counts.behind} behind`}>
                  <span className={counts.ahead ? '' : 'text-tertiary'}>↑{counts.ahead}</span><span className={counts.behind ? '' : 'text-tertiary'}>↓{counts.behind}</span>
                </span>
              )}
            </span>
            <span className="text-secondary git-branch__last">{last ? `Last commit ${ago(last.at)}: ${last.subject} (${last.author})` : 'No commits yet.'}</span>
          </span>
          {other && <button type="button" className="git-summary__back text-secondary" onClick={() => setSelected(null)}>Back to {git.current ?? 'HEAD'}</button>}
          {(other || git.recent.length > 0) && <button type="button" className="icon-button icon-button--ghost icon-button--small git-summary__toggle" aria-expanded={expanded} aria-controls={`git-commits-${project.id}`}
            aria-label={expanded ? 'Hide commits' : 'Show commits'} title={expanded ? 'Hide commits' : 'Show commits'} onClick={() => setExpanded(v => !v)}>
            <Icon name="chevron-down" size={14} />
          </button>}
        </div>
        {expanded && (other || git.recent.length > 0) && <div className="git-commits" id={`git-commits-${project.id}`}>
          {!list ? <SkeletonRows label="Loading commits" icon={false} count={3} widths={['70%']} heads={[18]} />
            : typeof list === 'string' ? <div className="confirm-dialog__error">{list}</div>
            : list.length === 0 ? <div className="text-tertiary">{other ? `No commits beyond ${git.base}.` : 'No commits yet.'}</div>
            : <CommitList commits={list} note={other && other.name !== git.base ? `Not on ${git.base} yet` : 'Latest commits'} />}
        </div>}
      </div>
      {picker && <Menu anchor={picker} placement="below-start" className="branch-menu" items={items} onClose={() => { setPicker(null); picker.focus(); }} />}
      {viewing && <ChangesDialog project={project} onClose={() => setViewing(false)} />}
    </div>
  );
}

const CHANGE_TEXT: Record<GitChange['kind'], string> = { modified: 'Modified', added: 'Added', deleted: 'Deleted', renamed: 'Renamed', untracked: 'New', conflict: 'Conflict' };
const CHANGE_ORDER: GitChange['kind'][] = ['conflict', 'modified', 'added', 'renamed', 'deleted', 'untracked'];

/** The uncommitted files behind the badge, grouped by kind. Read-only. */
function ChangesDialog({ project, onClose }: { project: Project; onClose(): void }) {
  const [result, setResult] = useState<{ changes: GitChange[]; total: number } | string | null>(null);
  useEffect(() => { api().uncommittedChanges(project.id).then(setResult, e => setResult(cleanError(e))); }, [project.id]);
  const groups = typeof result === 'object' && result
    ? CHANGE_ORDER.map(kind => ({ kind, items: result.changes.filter(c => c.kind === kind) })).filter(g => g.items.length) : [];
  return (
    <Modal className="confirm-dialog changes-dialog" onClose={onClose} ariaLabel="Uncommitted changes">
      <h2 className="confirm-dialog__title">Uncommitted changes</h2>
      {result === null && <p className="text-tertiary">Reading changes…</p>}
      {typeof result === 'string' && <p className="confirm-dialog__error" role="alert">{result}</p>}
      {typeof result === 'object' && result && (
        <>
          <p className="text-secondary changes-dialog__lede">
            {result.total === 0 ? 'Nothing uncommitted any more.' : `${result.total} ${result.total === 1 ? 'file' : 'files'} in ${project.name} differ from the last commit. Paths are from the repository root.`}
          </p>
          <div className="changes-dialog__list">
            {groups.map(g => (
              <div key={g.kind} className="changes-group">
                <div className="changes-group__head">{CHANGE_TEXT[g.kind]} <span className="text-tertiary">{g.items.length}</span></div>
                {g.items.map(c => (
                  <div key={c.path} className="changes-row" title={c.from ? `${c.from} → ${c.path}` : c.path}>
                    <span className={'changes-row__mark is-' + c.kind}>{c.kind === 'untracked' ? 'N' : CHANGE_TEXT[c.kind][0]}</span>
                    <span className="changes-row__path">{c.from ? `${c.from} → ${c.path}` : c.path}</span>
                    {c.staged && <span className="git-pill">Staged</span>}
                  </div>
                ))}
              </div>
            ))}
            {result.total > result.changes.length && <p className="text-tertiary">{result.total - result.changes.length} more not shown.</p>}
          </div>
        </>
      )}
      <div className="confirm-dialog__actions">
        <button className="pill-button" onClick={() => api().openProjectFolder(project.id).catch(() => {})}><Icon name="folder-open" size={14} />Open folder</button>
        <button className="pill-button pill-button--primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}

function CommitList({ commits, note }: { commits: GitCommit[]; note?: string }) {
  return (
    <>
      {note && <div className="git-commits__note text-tertiary">{note}</div>}
      <ol className="git-commit-list">
        {commits.map(c => (
          <li key={c.hash} className="git-commit">
            <code className="git-commit__hash">{c.hash}</code>
            <span className="git-commit__subject" title={c.subject}>{c.subject}</span>
            <span className="git-commit__meta text-tertiary">{c.author} · {ago(c.at)}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

const DOCS_SHOWN = 8;
/** Rows each project's docs list showed last time, so its skeleton reserves the same space on the next visit. */
const docRows = new Map<string, number>();

/** Markdown in the project root and docs-like folders, most recently changed first; each opens in the default app. */
export function ProjectDocs({ project, folderMissing, menu }: { project: Project; folderMissing: boolean; menu?: ReactNode }) {
  const [docs, setDocs] = useState<ProjectDoc[] | string | null>(null);
  const [all, setAll] = useState(false);
  // Reload when the chosen folders change.
  const folders = projectModule(project, 'docs')?.folders?.join('\n');
  const load = useCallback(() => {
    if (!folderMissing) api().projectDocs(project.id).then(setDocs, e => setDocs(cleanError(e)));
  }, [project.id, folderMissing, folders]);
  useEffect(() => { setDocs(null); setAll(false); load(); }, [load]);
  useEffect(() => { window.addEventListener('focus', load); return () => window.removeEventListener('focus', load); }, [load]);

  const open = (doc: ProjectDoc) => api().openProjectDoc(project.id, doc.path).catch(e => setDocs(cleanError(e)));
  const shown = Array.isArray(docs) ? (all ? docs : docs.slice(0, DOCS_SHOWN)) : [];
  // Shown rows plus the "Show all" row; 0 means the one-line empty message.
  if (Array.isArray(docs)) docRows.set(project.id, Math.min(docs.length, DOCS_SHOWN) + (docs.length > DOCS_SHOWN ? 1 : 0));
  return (
    <div className="settings-section">
      <ProjectSectionHeader title="Docs" menu={menu} meta={Array.isArray(docs) && <span className="text-tertiary project-todos__count">{docs.length}</span>} />
      <div className="settings-card">
        {folderMissing ? <div className="settings-row text-tertiary">Locate the project folder to read docs.</div> : docs === null && (docRows.get(project.id) === 0 ? <SkeletonRows label="Looking for docs" icon={false} widths={['58%']} heads={[18]} /> : <SkeletonRows label="Looking for docs" count={docRows.get(project.id) ?? 3} widths={['34%', '52%']} />)}
        {typeof docs === 'string' && <div className="settings-row"><span className="confirm-dialog__error">{docs}</span></div>}
        {Array.isArray(docs) && docs.length === 0 && <div className="settings-row text-tertiary">{folders ? 'No Markdown files in the chosen folders.' : 'No Markdown files in the project root or a docs folder.'} Choose docs folders from the module menu.</div>}
        {shown.map(doc => (
          <button key={doc.path} className="settings-row project-doc" title={`Open ${doc.path}`} onClick={() => open(doc)}>
            <Icon name="file-text" size={16} />
            <span className="settings-row__stack project-doc__text">
              <span className="project-doc__title">{doc.title}</span>
              <span className="text-secondary project-doc__path">{doc.path}</span>
            </span>
            <span className="text-tertiary project-doc__when">{ago(doc.modifiedAt)}</span>
          </button>
        ))}
        {Array.isArray(docs) && docs.length > DOCS_SHOWN && (
          <button className="settings-row project-doc__more text-secondary" onClick={() => setAll(a => !a)}>
            {all ? 'Show fewer' : `Show all ${docs.length}`}
          </button>
        )}
      </div>
    </div>
  );
}
