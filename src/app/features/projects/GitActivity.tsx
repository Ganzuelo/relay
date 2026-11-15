import { Button } from '../../components/ui/button';
// The project's Git state as the main process reports it (projectGit): the checked-out branch, how far it is from the
// base branch, uncommitted files, the origin remote and the latest commits. Read-only, as in the old Repository section.
import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, GitBranch, RefreshCw } from 'lucide-react';
import type { Project, ProjectGit } from '../../../shared/types';
import { relay } from '../../bridge';
import { Card, ghostButton } from '../../components/controls';
import { cn } from '../../lib/cn';
import { ago } from '../../lib/time';
import { errorText } from '../conversation/errors';

const SHOWN = 5;
type GitResult = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; git: ProjectGit };

/** Reads the project's Git state, again on refresh and whenever the window regains focus (work may have happened elsewhere). */
function useProjectGit(projectId: string) {
  const [result, setResult] = useState<GitResult>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback((live: () => boolean = () => true) => {
    setRefreshing(true);
    relay().projectGit(projectId)
      .then(git => { if (live()) setResult(git.error ? { kind: 'error', message: git.error } : { kind: 'ready', git }); },
        e => { if (live()) setResult({ kind: 'error', message: errorText(e) }); })
      .finally(() => { if (live()) setRefreshing(false); });
  }, [projectId]);
  useEffect(() => {
    let alive = true;
    const live = () => alive;
    setResult({ kind: 'loading' });
    load(live);
    const onFocus = () => load(live);
    window.addEventListener('focus', onFocus);
    return () => { alive = false; window.removeEventListener('focus', onFocus); };
  }, [load]);
  return { result, refreshing, refresh: () => load() };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function GitActivity({ project }: { project: Project }) {
  const { result, refreshing, refresh } = useProjectGit(project.id);
  const [all, setAll] = useState(false);
  useEffect(() => { setAll(false); }, [project.id]);
  const remote = !!project.location;

  const action = (
    <Button variant="outline" size="default" type="button" aria-label="Refresh Git activity" className={cn(ghostButton, 'h-7.5 min-w-7.5 px-0')} disabled={refreshing} onClick={refresh}>
      <RefreshCw aria-hidden className={cn('size-3.5', refreshing && 'motion-safe:animate-spin')} />
    </Button>
  );

  let body;
  if (result.kind === 'loading') {
    body = (
      <div role="status" aria-label="Reading Git" className="flex flex-col gap-3 p-4">
        {[70, 55, 62].map(w => <span key={w} aria-hidden className="h-3.5 rounded-sm bg-muted motion-safe:animate-pulse" style={{ width: `${w}%` }} />)}
      </div>
    );
  } else if (result.kind === 'error') {
    body = <p role="alert" className="p-4 text-[13px] text-danger">{remote ? `Couldn’t read Git on the server: ${result.message}` : result.message}</p>;
  } else if (!result.git.repo) {
    body = <p className="p-4 text-[13px] text-muted-foreground">{remote ? 'This server folder isn’t a Git repository.' : 'This folder isn’t a Git repository.'}</p>;
  } else {
    const { git } = result;
    const branch = git.branches.find(b => b.current);
    const counts = branch?.ahead !== undefined ? branch : undefined;
    const commits = all ? git.recent : git.recent.slice(0, SHOWN);
    body = (
      <>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-4 py-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground"><GitBranch aria-hidden className="size-3.25" />{git.current ?? 'Detached HEAD'}</span>
          {counts && git.base && <span>{counts.ahead} ahead, {counts.behind} behind {git.base}</span>}
          <span>{git.uncommitted ? `${plural(git.uncommitted, 'uncommitted change')}` : 'No uncommitted changes'}</span>
          {git.remote && (
            <a href={git.remote.url} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 rounded-sm hover:text-foreground">
              {git.remote.label}<ExternalLink aria-hidden className="size-3" /><span className="sr-only">(opens in your browser)</span>
            </a>
          )}
        </div>
        {!git.recent.length ? <p className="p-4 text-[13px] text-muted-foreground">No commits yet.</p> : (
          <ol aria-label={`Latest commits on ${git.current ?? 'HEAD'}`} className="px-4 pb-3 pt-2">
            {commits.map((c, i) => (
              <li key={c.hash} className="flex gap-3 py-2.5">
                <div aria-hidden className="flex flex-col items-center pt-0.75">
                  <span className="size-2.5 rounded-full border-2 border-foreground bg-background" />
                  {i < commits.length - 1 && <span className="-mb-5.5 mt-1 w-px flex-1 bg-border" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium" title={c.subject}>{c.subject}</div>
                  <div className="mt-0.75 flex flex-wrap gap-2 text-xs text-muted-foreground">
                    <code className="font-mono">{c.hash.slice(0, 7)}</code><span>{c.author}</span><time dateTime={new Date(c.at).toISOString()}>{ago(c.at)}</time>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
        {git.recent.length > SHOWN && (
          <div className="border-t px-4 py-2">
            <Button variant="ghost" size="default" type="button" className="rounded-sm text-xs text-muted-foreground hover:text-foreground" onClick={() => setAll(v => !v)}>
              {all ? 'Show fewer' : `Show ${git.recent.length - SHOWN} more`}
            </Button>
          </div>
        )}
      </>
    );
  }

  return <Card title="Recent Git activity" action={action}>{body}</Card>;
}
