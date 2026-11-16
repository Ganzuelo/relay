// Routines: recurring tasks agents run on a schedule, as a sidebar section. The panel (and the page's list)
// show each routine's name and a summary of its instructions, with its frequency on the right; from there a
// routine can be paused/resumed, edited, test-run and deleted. Behaviour follows the old renderer's
// RoutinesTab; routines are per-agent (Routine.botId), so every editor/detail names its agent.
import { useMemo, useState } from 'react';
import { AlarmClock, ArrowLeft, FlaskConical, Trash2 } from 'lucide-react';
import type { Routine } from '../../../shared/types';
import { triggerLabel } from '../../../shared/routines';
import { relay } from '../../bridge';
import { Switch } from '../../components/controls';
import { Modal } from '../../components/Modal';
import { Page } from '../../components/Page';
import { PanelEmpty, PanelRow } from '../../components/PanelRow';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { navigate, useQuery, useRoute, type Route } from '../../state/ui';
import type { Feature } from '../types';
import { errorText } from '../conversation/errors';
import { Markdown } from '../conversation/Markdown';
import { RoutineEditor } from './editor';

/** One-line summary of a routine's instructions: its first non-empty line. */
export const summaryOf = (r: Routine) => r.prompt.split('\n').map(l => l.trim()).find(Boolean) ?? '';

const byRecent = (routines: Routine[]) => [...routines].sort((a, b) => b.updatedAt - a.updatedAt);

function useRoutines(): Routine[] {
  const routines = useApp(s => s.routines);
  return useMemo(() => byRecent(routines), [routines]);
}

function RoutinesPanel() {
  const routines = useRoutines();
  const agents = useApp(s => s.bots);
  const route = useRoute();
  const query = useQuery();
  const agentName = (botId: string) => agents.find(b => b.id === botId)?.name ?? 'Agent';
  if (!routines.length) return <PanelEmpty>No routines yet. Routines are recurring tasks an agent runs on a schedule.</PanelEmpty>;
  const shown = routines.filter(r => !query || `${r.name} ${summaryOf(r)} ${agentName(r.botId)}`.toLowerCase().includes(query));
  if (!shown.length) return <PanelEmpty>No routine matches that search.</PanelEmpty>;
  return <>{shown.map(r => (
    <PanelRow key={r.id} active={route.id === r.id} onClick={() => navigate({ feature: 'routines', id: r.id })} aria-label={`Open ${r.name}`}>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{r.name}</span>
        <span className="block truncate text-[11px] font-normal text-muted-foreground">{summaryOf(r)}</span>
      </span>
      <span className={cn('shrink-0 text-right text-[11px] font-normal', r.enabled ? 'text-muted-foreground' : 'text-muted-foreground/70')}>
        {triggerLabel(r.trigger)}
        <span className="block">{r.enabled ? 'Active' : 'Paused'}</span>
      </span>
    </PanelRow>
  ))}</>;
}

function RoutinesPage({ route }: { route: Route }) {
  const routines = useRoutines();
  const query = useQuery();
  if (route.id === 'new') return <RoutineEditor />;
  const routine = route.id ? routines.find(r => r.id === route.id) : undefined;
  if (route.id && route.sub === 'edit' && routine) return <RoutineEditor key={routine.id} routine={routine} />;
  if (routine) return <RoutineDetail key={routine.id} routine={routine} />;
  if (route.id) return <Page title="Routines"><p className="text-muted-foreground">This routine isn't in Relay any more.</p></Page>;
  const shown = routines.filter(r => !query || `${r.name} ${summaryOf(r)}`.toLowerCase().includes(query));
  return (
    <Page title="Routines">
      {shown.length === 0 ? <p className="text-muted-foreground">{routines.length ? 'No routine matches.' : 'No routines yet. Ask an agent in chat to set one up, or add one here.'}</p> : (
        <div className="flex max-w-200 flex-col divide-y rounded-md border">
          {shown.map(r => <RoutineRow key={r.id} routine={r} />)}
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">Scheduled routines run on this computer while Relay is open.</p>
    </Page>
  );
}

function RoutineRow({ routine: r }: { routine: Routine }) {
  const agents = useApp(s => s.bots);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const agent = agents.find(b => b.id === r.botId);
  const setEnabled = async (enabled: boolean) => {
    setPending(true); setError('');
    try { await relay().setRoutineEnabled(r.id, enabled); }
    catch (e) { setError(errorText(e)); }
    finally { setPending(false); }
  };
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <Button type="button" variant="ghost" className="h-auto min-w-0 flex-1 justify-start whitespace-normal rounded-sm px-0 py-0 text-left hover:bg-transparent" aria-label={`Open ${r.name}`} onClick={() => navigate({ feature: 'routines', id: r.id })}>
        <span className="block truncate text-[13px] font-medium">{r.name}</span>
        <span className="block truncate text-xs text-muted-foreground">{summaryOf(r)}</span>
        <span className="block text-xs text-muted-foreground">{agent?.name ?? 'Agent'}{r.runs[0]?.status === 'running' ? ' · Running…' : ''}</span>
      </Button>
      <span className="shrink-0 text-right text-xs text-muted-foreground">{triggerLabel(r.trigger)}</span>
      <Switch on={r.enabled} label={`Enable ${r.name}`} disabled={pending} onChange={next => void setEnabled(next)} />
      <Button type="button" variant="outline" onClick={() => navigate({ feature: 'routines', id: r.id, sub: 'edit' })}>Edit</Button>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}

function RoutineDetail({ routine: r }: { routine: Routine }) {
  const agents = useApp(s => s.bots);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [credentials, setCredentials] = useState<{ url: string; key: string } | null>(null);
  const agent = agents.find(b => b.id === r.botId);
  const busy = agent?.status === 'working' || agent?.status === 'waiting';
  const action = async (fn: () => Promise<unknown>) => {
    setPending(true); setError('');
    try { await fn(); } catch (e) { setError(errorText(e)); } finally { setPending(false); }
  };
  const remove = async () => {
    await action(async () => { await relay().deleteRoutine(r.id); navigate({ feature: 'routines' }); });
  };
  return (
    <Page title={r.name} subtitle={agent ? `Routine for ${agent.name}` : undefined}
      actions={<>
        <Button type="button" variant="outline" onClick={() => navigate({ feature: 'routines' })}><ArrowLeft aria-hidden className="size-3.5" /> All routines</Button>
        <Button type="button" variant="outline" disabled={pending || busy || r.runs[0]?.status === 'running'} onClick={() => void action(() => relay().runRoutine(r.id))}>
          <FlaskConical aria-hidden className="size-3.5" /> {r.runs[0]?.status === 'running' ? 'Running…' : 'Test run'}
        </Button>
        <Button type="button" disabled={pending || r.runs.some(run => run.status === 'running')} onClick={() => navigate({ feature: 'routines', id: r.id, sub: 'edit' })}>Edit routine</Button>
      </>}>
      <div className="flex max-w-160 flex-col gap-5">
        <div className="flex items-center gap-3">
          <span className={cn('rounded-full border px-2 py-0.5 text-[11px] font-medium', r.enabled && 'border-ring')}>{r.enabled ? 'Active' : 'Paused'}</span>
          {r.pauseReason && <p className="text-[13px] text-muted-foreground">{r.pauseReason}</p>}
          <span className="flex-1" />
          <Switch on={r.enabled} label={`Enable ${r.name}`} disabled={pending} onChange={next => void action(() => relay().setRoutineEnabled(r.id, next))} />
        </div>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Instructions</h3>
          <div className="rounded-md border p-4 text-[13px] leading-normal"><Markdown text={r.prompt} /></div>
        </section>

        <section className="flex flex-col gap-1.5">
          <h3 className="text-sm font-semibold">Trigger</h3>
          <p className="text-[13px]">{triggerLabel(r.trigger)}</p>
          {r.nextRunAt && <p className="text-xs text-muted-foreground">Next run: {new Date(r.nextRunAt).toLocaleString()}</p>}
          <p className="text-xs text-muted-foreground">Runs on this computer while Relay is open, with {agent?.name ?? 'its agent'}'s tools and permissions.</p>
        </section>

        {r.trigger.type === 'webhook' && (
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">Webhook</h3>
            <p className="text-xs text-muted-foreground">Local POST endpoint. The address changes when Relay restarts. An outside service needs a tunnel to reach this computer.</p>
            {credentials ? (
              <div className="flex flex-col gap-2 text-[13px]">
                <p>URL: <code className="font-mono text-xs">{credentials.url}</code></p>
                <p>Authorization header: <code className="font-mono text-xs">Bearer {credentials.key}</code></p>
              </div>
            ) : <div><Button type="button" variant="outline" disabled={pending} onClick={() => void action(async () => setCredentials(await relay().getRoutineWebhook(r.id)))}>Show webhook credentials</Button></div>}
          </section>
        )}

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Runs</h3>
          {!r.runs.length && <p className="text-[13px] text-muted-foreground">No runs yet.</p>}
          <ul className="flex flex-col divide-y rounded-md border">
            {r.runs.map(run => (
              <li key={run.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-[13px]">
                <span className="font-medium">{run.status === 'done' ? 'Completed' : run.status[0].toUpperCase() + run.status.slice(1)}</span>
                <span className="text-muted-foreground">{new Date(run.startedAt).toLocaleString()} · {run.source === 'test' ? 'Test run' : run.source}</span>
                {run.detail && <span className="min-w-0 flex-1">{run.detail}</span>}
              </li>
            ))}
          </ul>
        </section>

        {error && !confirmOpen && <p role="alert" className="text-[13px] text-danger">{error}</p>}

        <section className="flex flex-col gap-2 border-t pt-5">
          <h3 className="text-sm font-semibold">Delete routine</h3>
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">This deletes the routine and stops its future runs. A run already in progress continues until you stop the agent.</p>
            <Button type="button" variant="destructive" disabled={pending} onClick={() => setConfirmOpen(true)}>
              <Trash2 aria-hidden className="size-3.5" /> Delete routine
            </Button>
          </div>
        </section>
      </div>
      {confirmOpen && (
        <Modal title="Delete routine?" onClose={() => { if (!pending) setConfirmOpen(false); }}
          footer={<>
            <span className="flex-1" />
            <Button type="button" variant="outline" disabled={pending} onClick={() => setConfirmOpen(false)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={pending} onClick={() => void remove()}>{pending ? 'Deleting…' : 'Delete routine'}</Button>
          </>}>
          <p className="text-[13px] leading-normal">This deletes the routine and stops its future runs. A run already in progress continues until you stop the agent.</p>
          {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
        </Modal>
      )}
    </Page>
  );
}

export const routines: Feature = { id: 'routines', title: 'Routines', icon: AlarmClock, Panel: RoutinesPanel, Page: RoutinesPage,
  create: { label: 'New routine', route: { feature: 'routines', id: 'new' } } };
