// Project page sections: the project's task list (kept by the primary agent, editable by the user),
// a read-only Git overview (where you left off, branches and recent commits) and the project's docs.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AppState, Bot, GitChange, GitCommit, Project, ProjectDoc, ProjectGit, ProjectTodo, TodoStatus } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { BotAvatar } from './BotAvatar';
import { Select, type SelectOption } from './controls';
import { Modal } from './Modal';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24); if (d < 30) return `${d}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d > 330 ? 'numeric' : undefined });
}

export const TODO_STATUS_TEXT: Record<TodoStatus, string> = { todo: 'To do', doing: 'In progress', blocked: 'Blocked', done: 'Done' };
const STATUS_OPTIONS = (['todo', 'doing', 'blocked', 'done'] as TodoStatus[]).map(value => ({ value, label: TODO_STATUS_TEXT[value] }));
/** Display order: what's moving, then what's stuck, then what's next. Done is folded away. */
const GROUPS: TodoStatus[] = ['doing', 'blocked', 'todo'];
const UNASSIGNED = '';

function who(state: AppState, id: string): string {
  return id === 'user' ? (state.settings.userName || 'You') : state.bots.find(b => b.id === id)?.name ?? 'a removed agent';
}

export function ProjectTodos({ state, project, onOpenAgent }: { state: AppState; project: Project; onOpenAgent(botId: string): void }) {
  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState(UNASSIGNED);
  const [error, setError] = useState('');
  const [showDone, setShowDone] = useState(false);
  const primary = state.bots.find(b => b.id === state.settings.primaryAgentId);
  const agentOptions: SelectOption[] = [
    { value: UNASSIGNED, label: 'Unassigned', leading: <span className="todo-row__nobody" aria-hidden><Icon name="person-add" size={12} /></span> },
    ...state.bots.map(b => ({ value: b.id, label: b.name, sub: b.label || undefined, leading: <BotAvatar bot={b} messages={state.messages[b.id]} size={20} /> })),
  ];
  const todos = project.todos ?? [];
  const done = todos.filter(t => t.status === 'done').sort((a, b) => b.updatedAt - a.updatedAt);
  useEffect(() => { setError(''); setTitle(''); }, [project.id]);

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    api().addTodo(project.id, { title, assigneeId: assignee || null }).then(() => { setTitle(''); setError(''); }, err => setError(cleanError(err)));
  };
  const row = (t: ProjectTodo) => <TodoRow key={t.id} state={state} project={project} todo={t} agentOptions={agentOptions} onError={setError} onOpenAgent={onOpenAgent} />;

  return (
    <div className="settings-section">
      <div className="project-page__section-head">
        <h2 className="settings-section__title">Tasks</h2>
        <span className="text-tertiary project-todos__count">{todos.length - done.length} open</span>
      </div>
      <p className="settings-section__note">
        {primary ? `${primary.name} keeps this list as your primary agent. Assigning a task sends it to that agent, who keeps it updated as they work.` : 'Assigning a task sends it to that agent, who keeps it updated as they work. Choose a primary agent to have one agent manage the list.'}
      </p>
      <div className="settings-card project-todos">
        <form className="settings-row todo-add" onSubmit={add}>
          <span className="todo-status is-todo" aria-hidden />
          <input className="field todo-add__title" value={title} maxLength={200} placeholder="Add a task…" aria-label="New task title" onChange={e => { setTitle(e.target.value); setError(''); }} />
          <Select ariaLabel="Assign new task to" value={assignee} options={agentOptions} onChange={setAssignee} menuClassName="assignee-menu" />
          <button className="pill-button pill-button--small" type="submit" disabled={!title.trim()}><Icon name="plus" size={14} />Add</button>
        </form>
        {error && <div className="settings-row"><span className="confirm-dialog__error" role="alert">{error}</span></div>}
        {GROUPS.map(status => {
          const items = todos.filter(t => t.status === status).sort((a, b) => b.updatedAt - a.updatedAt);
          return items.length ? (
            <div key={status} className="todo-group" role="group" aria-label={TODO_STATUS_TEXT[status]}>
              <div className="todo-group__head">{TODO_STATUS_TEXT[status]} <span className="text-tertiary">{items.length}</span></div>
              {items.map(row)}
            </div>
          ) : null;
        })}
        {todos.length === 0 && <div className="settings-row text-tertiary">No tasks yet. Add one above, or ask {primary?.name ?? 'an agent'} to plan the work.</div>}
        {done.length > 0 && (
          <div className="todo-group" role="group" aria-label="Done">
            <button className="todo-group__head todo-group__toggle" aria-expanded={showDone} onClick={() => setShowDone(v => !v)}>
              <Icon name={showDone ? 'chevron-down' : 'chevron-right'} size={12} />Done <span className="text-tertiary">{done.length}</span>
            </button>
            {showDone && done.map(row)}
          </div>
        )}
      </div>
    </div>
  );
}

/** What the assignee is doing about this task right now, if anything. */
export function todoLive(bot: Bot | undefined, todo: ProjectTodo): { kind: 'queued' | 'paused' | 'working' | 'waiting'; text: string } | null {
  if (!bot || todo.status === 'done') return null;
  if (bot.queue?.some(q => q.todo?.todoId === todo.id))
    return bot.queuePaused ? { kind: 'paused', text: `Queued for ${bot.name}, paused` } : { kind: 'queued', text: bot.status === 'idle' ? `Sending to ${bot.name}…` : `Queued for ${bot.name}` };
  if (todo.status !== 'doing') return null;
  if (bot.status === 'working') return { kind: 'working', text: `${bot.name} is working` };
  if (bot.status === 'waiting') return { kind: 'waiting', text: `${bot.name} needs you` };
  return null;
}

function TodoRow({ state, project, todo, agentOptions, onError, onOpenAgent }: { state: AppState; project: Project; todo: ProjectTodo; agentOptions: SelectOption[]; onError(m: string): void; onOpenAgent(botId: string): void }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(todo.title);
  const [notes, setNotes] = useState(todo.notes);
  const bot: Bot | undefined = todo.assigneeId ? state.bots.find(b => b.id === todo.assigneeId) : undefined;
  const update = (input: Parameters<ReturnType<typeof api>['updateTodo']>[2]) =>
    api().updateTodo(project.id, todo.id, input).then(() => { onError(''); return true; }, e => { onError(cleanError(e)); return false; });
  const startEdit = () => { setTitle(todo.title); setNotes(todo.notes); setEditing(true); };
  const toggleDone = () => update({ status: todo.status === 'done' ? 'todo' : 'done' });
  const live = todoLive(bot, todo);
  const canSend = !!bot && todo.status !== 'done' && !live;
  const send = () => api().sendTodo(project.id, todo.id).then(() => onError(''), e => onError(cleanError(e)));
  const meta = `${todo.createdBy === todo.updatedBy && todo.createdAt === todo.updatedAt ? 'Added' : 'Updated'} ${ago(todo.updatedAt)} by ${who(state, todo.updatedBy)}`;

  if (editing) return (
    <form className="settings-row todo-row is-editing" onSubmit={e => { e.preventDefault(); update({ title, notes }).then(ok => ok && setEditing(false)); }}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setEditing(false); } }}>
      <span className={'todo-status is-' + todo.status} aria-hidden />
      <span className="todo-row__edit">
        <input className="field" autoFocus value={title} maxLength={200} aria-label="Task title" onChange={e => setTitle(e.target.value)} />
        <textarea className="field field--area" value={notes} maxLength={4000} rows={3} placeholder="Notes: where things stand, blockers, links" aria-label="Task notes" onChange={e => setNotes(e.target.value)} />
        <span className="todo-row__edit-actions">
          <button type="button" className="pill-button pill-button--small pill-button--danger" onClick={() => api().removeTodo(project.id, todo.id).catch(e => onError(cleanError(e)))}>Delete</button>
          <span className="todo-row__spacer" />
          <button type="button" className="pill-button pill-button--small" onClick={() => setEditing(false)}>Cancel</button>
          <button type="submit" className="pill-button pill-button--small pill-button--primary" disabled={!title.trim()}>Save</button>
        </span>
      </span>
    </form>
  );

  return (
    <div className={'settings-row todo-row is-' + todo.status}>
      <button className={'todo-status is-' + todo.status} onClick={toggleDone} aria-label={todo.status === 'done' ? `Reopen ${todo.title}` : `Mark ${todo.title} done`} title={todo.status === 'done' ? 'Reopen' : 'Mark done'}>
        {todo.status === 'done' && <Icon name="check" size={11} strokeWidth={2.5} />}
      </button>
      <button className="todo-row__text" onClick={startEdit} aria-label={`Edit ${todo.title}`}>
        <span className="todo-row__title">{todo.title}</span>
        {todo.notes && <span className="todo-row__notes">{todo.notes}</span>}
        <span className="todo-row__meta">{meta}</span>
      </button>
      {live && bot && <button className={'todo-live is-' + live.kind} onClick={() => onOpenAgent(bot.id)} title={`Open ${bot.name}'s chat`}>
        <span className="todo-live__dot" aria-hidden />{live.text}
      </button>}
      {canSend && <button className="icon-button icon-button--ghost icon-button--small todo-row__send" onClick={send}
        aria-label={`Send ${todo.title} to ${bot!.name}`} title={todo.status === 'todo' ? `Send to ${bot!.name}` : `Send to ${bot!.name} again`}>
        <Icon name="play" size={13} />
      </button>}
      <span className="todo-row__assignee">
        {bot ? <button className="todo-row__avatar" onClick={() => onOpenAgent(bot.id)} aria-label={`Open ${bot.name}'s chat`} title={`Open ${bot.name}'s chat`}><BotAvatar bot={bot} messages={state.messages[bot.id]} size={20} /></button> : <span className="todo-row__nobody" aria-hidden><Icon name="person-add" size={12} /></span>}
        <Select ariaLabel={`Assignee for ${todo.title}`} value={todo.assigneeId ?? UNASSIGNED} options={agentOptions} menuClassName="assignee-menu"
          onChange={id => { update({ assigneeId: id || null }); }} />
      </span>
      <Select ariaLabel={`Status of ${todo.title}`} value={todo.status} options={STATUS_OPTIONS} onChange={status => { update({ status }); }} />
    </div>
  );
}

/** The project's Git state, read when the page opens, when the window regains focus and on demand. */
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
export function ProjectGitSection({ project, git, loading, onRefresh }: { project: Project; git: ProjectGit | null; loading: boolean; onRefresh(): void }) {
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

  const remote = git?.remote;
  const head = (
    <div className="project-page__section-head">
      <span className="git-section__title">
        <h2 className="settings-section__title">{remote?.github ? 'GitHub' : 'Git'}</h2>
        {remote && (
          <a className="git-section__repo" href={remote.url} target="_blank" rel="noreferrer" title={`Open ${remote.url}`}>
            {remote.label}<Icon name="external-link" size={13} />
          </a>
        )}
      </span>
      {git?.repo && (
        <button className="icon-button icon-button--ghost icon-button--small" aria-label="Refresh Git" title="Refresh" disabled={loading} onClick={onRefresh}>
          <Icon name="refresh-cw" size={14} />
        </button>
      )}
    </div>
  );
  if (!git) return <div className="settings-section">{head}<div className="settings-card"><div className="settings-row text-tertiary">Reading Git…</div></div></div>;
  if (!git.repo) return <div className="settings-section">{head}<div className="settings-card"><div className="settings-row text-tertiary">This folder isn’t a Git repository.</div></div></div>;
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
    if (!folderMissing) api().projectDocs(project.id).then(setDocs, e => setDocs(cleanError(e)));
  }, [project.id, folderMissing]);
  useEffect(() => { setDocs(null); setAll(false); load(); }, [load]);
  useEffect(() => { window.addEventListener('focus', load); return () => window.removeEventListener('focus', load); }, [load]);
  if (folderMissing) return null;
  const open = (doc: ProjectDoc) => api().openProjectDoc(project.id, doc.path).catch(e => setDocs(cleanError(e)));
  const shown = Array.isArray(docs) ? (all ? docs : docs.slice(0, DOCS_SHOWN)) : [];
  return (
    <div className="settings-section">
      <div className="project-page__section-head">
        <h2 className="settings-section__title">Docs</h2>
        {Array.isArray(docs) && docs.length > 0 && <span className="text-tertiary project-todos__count">{docs.length}</span>}
      </div>
      <div className="settings-card">
        {docs === null && <div className="settings-row text-tertiary">Looking for docs…</div>}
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
