// Project page sections: a read-only Git overview (where you left off, branches and recent commits) and the
// project's docs. The Tickets section is in Tickets.tsx.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { GitChange, GitCommit, Project, ProjectDoc, ProjectGit } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { Select, type SelectOption } from './controls';
import { Modal } from './Modal';
import { resolveRepository } from '../../shared/repository';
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

const BRANCHES_SHOWN = 5;

/** The project's repository in one section: a link to the remote, the current branch with its uncommitted
 *  changes and last commit, then branches (most recent first) that expand to their commits. */
export function ProjectGitSection({ project, git, loading, onRefresh, unavailable }: { project: Project; git: ProjectGit | null; loading: boolean; onRefresh(): void; unavailable?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const [commits, setCommits] = useState<Record<string, GitCommit[] | string>>({});
  const [allBranches, setAllBranches] = useState(false);
  const [viewing, setViewing] = useState(false);
  // Branch tips move on refresh, so commit lists are fetched again.
  useEffect(() => { setCommits({}); setOpen(null); }, [git]);

  const toggle = (name: string) => {
    if (open === name) { setOpen(null); return; }
    setOpen(name);
    if (!commits[name]) api().branchCommits(project.id, name).then(list => setCommits(c => ({ ...c, [name]: list })), e => setCommits(c => ({ ...c, [name]: cleanError(e) })));
  };

  const remote = resolveRepository(project, git?.remote?.url);
  const head = <>
    <ProjectSectionHeader title="Repository" actions={git?.repo && <button className="icon-button icon-button--ghost icon-button--small" aria-label="Refresh Git" title="Refresh" disabled={loading} onClick={onRefresh}><Icon name="refresh-cw" size={14} /></button>} />
    {remote && <div className="project-repository-link"><a className="git-section__repo" href={remote.url} target="_blank" rel="noreferrer" title={`Open ${remote.provider === 'other' ? new URL(remote.url).hostname : PROVIDER_NAMES[remote.provider]} repository ${remote.label}`} aria-label={`Open ${remote.provider === 'other' ? new URL(remote.url).hostname : PROVIDER_NAMES[remote.provider]} repository ${remote.label}`}><ProjectProviderIcon provider={remote.provider} />{remote.label}<Icon name="external-link" size={13} /></a></div>}
  </>;
  if (!git) return <div className="settings-section">{head}<div className="settings-card"><div className="settings-row text-tertiary">Reading Git…</div></div></div>;
  if (!git.repo) return <div className="settings-section">{head}<div className="settings-card"><div className="settings-row text-tertiary">{unavailable ?? (project.location ? 'This server folder isn’t a Git repository.' : 'This folder isn’t a Git repository.')}{!remote && ' Add a repository link in Edit project.'}</div></div></div>;
  if (git.error) return <div className="settings-section">{head}<div className="settings-card"><div className="settings-row"><span className="confirm-dialog__error">{git.error}</span></div></div></div>;

  const last = git.recent[0];
  // The current branch is the summary row, so the list holds the others.
  const others = git.branches.filter(b => !b.current);
  const branches = allBranches ? others : others.slice(0, BRANCHES_SHOWN);
  const hidden = others.length - branches.length;
  return (
    <div className="settings-section">
      {head}
      <div className="settings-card">
        <div className="settings-row git-summary">
          <Icon name="git-branch" size={16} />
          <span className="settings-row__stack">
            <span><strong className="git-branch-name">{git.current ?? 'no branch'}</strong>
              {git.current && <span className="git-pill is-current">Current</span>}
              {git.current && git.current === git.base && <span className="git-pill">Base</span>}
              {git.uncommitted > 0
                ? <button className="git-pill is-warn is-button" title="See uncommitted changes" onClick={() => setViewing(true)}>{git.uncommitted} uncommitted {git.uncommitted === 1 ? 'change' : 'changes'}</button>
                : <span className="git-pill">Clean</span>}</span>
            <span className="text-secondary git-branch__last">{last ? `Last commit ${ago(last.at)}: ${last.subject} (${last.author})` : 'No commits yet.'}</span>
          </span>
        </div>
        {branches.map(b => {
          const expanded = open === b.name, list = commits[b.name];
          return (
            <div key={b.name} className="git-branch">
              <button className="settings-row git-branch__row" aria-expanded={expanded} onClick={() => toggle(b.name)}>
                <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} />
                <span className="settings-row__stack git-branch__text">
                  <span className="git-branch__name">
                    <span className="git-branch-name">{b.name}</span>
                        {b.name === git.base && <span className="git-pill">Base</span>}
                    {b.relayTask && <span className="git-pill">Agent task</span>}
                  </span>
                  <span className="text-secondary git-branch__last">{b.last.subject} · {b.last.author} · {ago(b.last.at)}</span>
                </span>
                {b.ahead !== undefined && (
                  <span className="git-branch__counts" title={`${b.ahead} ahead of ${git.base}, ${b.behind} behind`} aria-label={`${b.ahead} ahead, ${b.behind} behind`}>
                    <span className={b.ahead ? '' : 'text-tertiary'}>↑{b.ahead}</span><span className={b.behind ? '' : 'text-tertiary'}>↓{b.behind}</span>
                  </span>
                )}
              </button>
              {expanded && (
                <div className="git-commits">
                  {!list ? <div className="text-tertiary">Loading…</div>
                    : typeof list === 'string' ? <div className="confirm-dialog__error">{list}</div>
                    : list.length === 0 ? <div className="text-tertiary">No commits beyond {git.base}.</div>
                    : <CommitList commits={list} note={b.name !== git.base ? `Not on ${git.base} yet` : 'Latest commits'} />}
                </div>
              )}
            </div>
          );
        })}
        {others.length > BRANCHES_SHOWN && (
          <button className="settings-row project-doc__more text-secondary" onClick={() => setAllBranches(a => !a)}>
            {allBranches ? 'Show fewer branches' : `Show ${hidden} more ${hidden === 1 ? 'branch' : 'branches'}`}
          </button>
        )}
        {allBranches && git.branchCount > git.branches.length && <div className="settings-row text-tertiary">{git.branchCount - git.branches.length} older branches not shown.</div>}
      </div>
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

/** Markdown in the project root and docs-like folders, most recently changed first; each opens in the default app. */
export function ProjectDocs({ project, folderMissing }: { project: Project; folderMissing: boolean }) {
  const [docs, setDocs] = useState<ProjectDoc[] | string | null>(null);
  const [all, setAll] = useState(false);
  const load = useCallback(() => {
    if (!folderMissing && !project.location) api().projectDocs(project.id).then(setDocs, e => setDocs(cleanError(e)));
  }, [project.id, folderMissing, project.location]);
  useEffect(() => { setDocs(null); setAll(false); load(); }, [load]);
  useEffect(() => { window.addEventListener('focus', load); return () => window.removeEventListener('focus', load); }, [load]);

  const open = (doc: ProjectDoc) => api().openProjectDoc(project.id, doc.path).catch(e => setDocs(cleanError(e)));
  const shown = Array.isArray(docs) ? (all ? docs : docs.slice(0, DOCS_SHOWN)) : [];
  return (
    <div className="settings-section">
      <ProjectSectionHeader title="Docs" meta={Array.isArray(docs) && <span className="text-tertiary project-todos__count">{docs.length}</span>} />
      <div className="settings-card">
        {project.location ? <div className="settings-row text-tertiary">Remote project docs aren’t available here yet.</div> : folderMissing ? <div className="settings-row text-tertiary">Locate the project folder to read docs.</div> : docs === null && <div className="settings-row text-tertiary">Looking for docs…</div>}
        {typeof docs === 'string' && <div className="settings-row"><span className="confirm-dialog__error">{docs}</span></div>}
        {Array.isArray(docs) && docs.length === 0 && <div className="settings-row text-tertiary">No Markdown files in the project root or a docs folder.</div>}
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
