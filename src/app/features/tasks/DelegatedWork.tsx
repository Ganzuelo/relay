import { useState } from 'react';
import type { AppState, Bot, TaskSession, WorkState } from '../../../shared/types';
import { workClosed, workStatus } from '../../../shared/workLifecycle';
import { relay } from '../../bridge';
import { Page } from '../../components/Page';
import { Button } from '../../components/ui/button';
import { Badge } from '../../components/ui/badge';
import { Textarea } from '../../components/ui/textarea';
import { Switch } from '../../components/ui/switch';
import { Collapsible, CollapsibleContent, CollapsibleToggle } from '../../components/ui/collapsible';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { useApp } from '../../state/store';
import { navigate, useQuery } from '../../state/ui';

const order: Record<WorkState, number> = { review: 0, blocked: 1, error: 1, waiting: 2, 'idle-unfinished': 3, running: 4, queued: 5, complete: 6, superseded: 6, canceled: 6 };
const rank = (s: TaskSession) => s.contract!.progress!.escalated && !workClosed(s.contract!.progress!.state) ? -1 : order[s.contract!.progress!.state];

export function DelegatedWork() {
  const bots = useApp(s => s.bots);
  const tickets = useApp(s => s.tickets);
  const state = { bots, tickets };
  const query = useQuery();
  const [showClosed, setShowClosed] = useState(false);
  const rows = state.bots.flatMap(owner => (owner.sessions ?? []).filter(s => s.contract?.progress).map(session => ({ owner, session })));
  const visible = rows.filter(({ owner, session }) => {
    const ticket = state.tickets.find(t => t.id === session.contract!.ticketId);
    return (showClosed || !workClosed(session.contract!.progress!.state)) && (!query || `${owner.name} ${session.contract!.deliverable} ${ticket?.key ?? ''}`.toLowerCase().includes(query));
  }).sort((a, b) => rank(a.session) - rank(b.session) || b.session.contract!.progress!.updatedAt - a.session.contract!.progress!.updatedAt);
  return <Page title="Delegated work" subtitle="Review results and manage assignments." actions={<label className="flex items-center gap-2 text-xs"><Switch checked={showClosed} onCheckedChange={setShowClosed} aria-label="Show closed" />Show closed</label>}>
    {!visible.length ? <p className="text-sm text-muted-foreground">{query ? 'No assignments match your search.' : rows.length ? 'No unfinished assignments.' : 'No delegated work yet. Assignments appear here when an agent hands off work or receives a ticket.'}</p> :
      <div className="divide-y rounded-md border">{visible.map(({ owner, session }) => <Assignment key={`${owner.id}:${session.id}:${session.contract!.progress!.revision}`} owner={owner} session={session} state={state} />)}</div>}
  </Page>;
}

function Assignment({ owner, session, state }: { owner: Bot; session: TaskSession; state: Pick<AppState, 'bots' | 'tickets'> }) {
  const contract = session.contract!, progress = contract.progress!;
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [replacement, setReplacement] = useState('cancel');
  const closed = workClosed(progress.state);
  const supervisor = contract.coordinatorId === 'user' ? 'you' : state.bots.find(b => b.id === contract.coordinatorId)?.name ?? 'No coordinator';
  const ticket = state.tickets.find(t => t.id === contract.ticketId);
  const others = state.bots.flatMap(b => (b.sessions ?? []).filter(s => !(b.id === owner.id && s.id === session.id)
    && s.contract?.progress && !['superseded', 'canceled'].includes(s.contract.progress.state)
    && (!ticket || !s.contract.ticketId || s.contract.ticketId === ticket.id)).map(s => ({ owner: b, session: s, key: JSON.stringify([b.id, s.id]) })));
  const action = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await fn(); setClosing(false); setReason(''); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const close = () => action(async () => {
    const other = others.find(o => o.key === replacement);
    if (replacement !== 'cancel' && !other) throw new Error('The replacement is no longer available. Choose another assignment.');
    await relay().resolveWork(owner.id, session.id, other ? { resolution: 'superseded', reason, replacement: { ownerId: other.owner.id, sessionId: other.session.id } } : { resolution: 'canceled', reason });
  });
  const facts = [
    ['Scope', contract.scope], ['Done when', contract.acceptance], ['Status note', progress.reason],
    ['Result', progress.result], ['Verification', progress.evidence], ['Remaining gaps', progress.gaps],
    ['Waiting for your review', progress.reviewWait?.reason],
    ['Closed by', progress.closure ? progress.closure.by === 'user' ? 'You' : state.bots.find(b => b.id === progress.closure!.by)?.name ?? 'An agent' : undefined],
    ['Reason for closing', progress.closure?.reason],
  ];
  return <Collapsible className="p-4" defaultOpen={progress.state === 'review'}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <CollapsibleToggle className="min-w-0 flex-1 text-left text-sm font-medium"><span className="break-words [overflow-wrap:anywhere]">{contract.deliverable}</span></CollapsibleToggle>
      <Badge>{workStatus(progress).label}</Badge>
    </div>
    <p className="mt-1 text-xs text-muted-foreground">{owner.name} · Overseen by {supervisor}{ticket ? ` · ${ticket.key}` : ''}</p>
    <CollapsibleContent className="space-y-4 pt-4">
      {progress.escalated && !closed && <p role="status" className="text-sm">Needs your attention. Automatic follow-up has stopped.</p>}
      <dl className="space-y-3 text-sm">{facts.filter(([, value]) => value?.trim()).map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{value}</dd></div>)}</dl>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => navigate({ feature: 'agents', id: owner.id })}>{owner.status === 'waiting' ? 'Review approval in chat' : `Open ${owner.name}`}</Button>
        {!closed && !closing && <Button variant="outline" size="sm" disabled={busy} onClick={() => { setClosing(true); setReplacement('cancel'); setReason(''); setError(''); }}>Close without accepting</Button>}
      </div>
      {closing && !closed ? <div className="space-y-3">
        <p className="text-sm text-muted-foreground">Closes this assignment without accepting its result. Its result and verification are kept.{ticket && replacement !== 'cancel' ? ` ${ticket.key} will follow the replacement assignment.` : ''}</p>
        {others.length > 0 && <Select value={replacement} onValueChange={setReplacement} disabled={busy}><SelectTrigger aria-label="Replaced by"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="cancel">Cancel it (nothing replaces it)</SelectItem>{others.map(o => <SelectItem key={o.key} value={o.key}>Replaced by {o.owner.name}: {o.session.contract!.deliverable}</SelectItem>)}</SelectContent></Select>}
        <Textarea aria-label="Reason for closing" placeholder="Why is this being closed?" value={reason} maxLength={4000} disabled={busy} onChange={e => setReason(e.target.value)} />
        <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={busy} onClick={() => setClosing(false)}>Keep open</Button><Button size="sm" disabled={busy || !reason.trim()} onClick={() => void close()}>{busy ? 'Closing…' : replacement === 'cancel' ? 'Close as canceled' : 'Close as superseded'}</Button></div>
      </div> : progress.state === 'review' && <div className="space-y-3">
        <Textarea aria-label="Changes required" placeholder="What needs to change?" value={reason} maxLength={4000} disabled={busy} onChange={e => setReason(e.target.value)} />
        <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={busy || !reason.trim()} onClick={() => void action(() => relay().reviewWork(owner.id, session.id, false, reason))}>Request changes</Button><Button size="sm" disabled={busy} onClick={() => void action(() => relay().reviewWork(owner.id, session.id, true, reason))}>{busy ? 'Saving…' : 'Accept as complete'}</Button></div>
      </div>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </CollapsibleContent>
  </Collapsible>;
}
