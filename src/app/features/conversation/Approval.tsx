import { Button } from '../../components/ui/button';
// An agent asking before it acts. Not in the mock: drawn in its language (a bordered card in the log, the request
// in mono, the decision as one filled button and outline ones). Behaviour from the old RequestPanel.
import { useId, useRef, useState } from 'react';
import { Check, ShieldQuestion, X } from 'lucide-react';
import type { ApprovalInfo, Bot, Message } from '../../../shared/types';
import { relay } from '../../bridge';
import { ghostButton, solidButton } from '../../components/controls';
import { Dot } from '../../components/identity';
import { cn } from '../../lib/cn';
import { errorText } from './errors';

/** "Luna wants to run a command" stays as it is; a bare title gets the agent's name in front. */
function summary(agentName: string, title: string) {
  if (title.startsWith(agentName + ' ')) return title.slice(agentName.length + 1);
  return /^wants to /i.test(title) ? title : `needs your approval: ${title}`;
}

function resolvedLabel(a: ApprovalInfo) {
  if (a.status === 'approved') return a.remembered ? (a.rememberLabel ? 'Allowed for this task' : 'Always allowed') : 'Approved';
  return a.status === 'denied' ? 'Denied' : 'Expired';
}

export function ApprovalCard({ message, agent }: { message: Message; agent: Pick<Bot, 'id' | 'name'> }) {
  return <ApprovalRequest approval={message.approval!} agent={agent} />;
}

/** Shared request and response controls for chat and notification review. */
export function ApprovalRequest({ approval: a, agent }: { approval: ApprovalInfo; agent: Pick<Bot, 'id' | 'name'> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A double click must not answer twice.
  const responding = useRef(false);
  const respond = async (approve: boolean, remember = false) => {
    if (responding.current) return;
    responding.current = true; setBusy(true); setError('');
    try { await relay().respondApproval(agent.id, a.requestId, approve, remember); }
    catch (e) { setError(errorText(e)); }
    finally { responding.current = false; setBusy(false); }
  };
  const pending = a.status === 'pending';
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={cn('rounded-lg border bg-card', pending && 'border-warn/60')}>
      <div className="flex items-start gap-3 px-4 pt-3.5">
        <ShieldQuestion aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <h3 id={titleId} className="min-w-0 flex-1 text-sm leading-snug"><span className="font-semibold">{agent.name}</span> {summary(agent.name, a.title)}</h3>
        {pending && <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium"><Dot state="waiting" />Needs you</span>}
      </div>
      {a.detail && (
        <pre tabIndex={0} aria-label="Request details"
          className="mx-4 mt-3 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted px-3 py-2.5 font-mono text-[12px] leading-relaxed">{a.detail}</pre>
      )}
      {error && <p role="alert" className="mx-4 mt-3 text-[13px] text-danger">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2 px-4 pb-3.5 pt-3">
        {pending ? <>
          <Button variant="outline" size="default" type="button" className={ghostButton} disabled={busy} onClick={() => void respond(false)}>Deny</Button>
          {a.canRemember && (
            <Button variant="outline" size="default" type="button" className={ghostButton} disabled={busy} title={a.rememberHint ?? `Don’t ask again when ${agent.name} uses this read-only tool`}
              onClick={() => void respond(true, true)}>{a.rememberLabel ?? 'Always allow'}</Button>
          )}
          <Button variant="default" size="default" type="button" className={solidButton} disabled={busy} onClick={() => void respond(true)}>Approve</Button>
        </> : (
          <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
            {a.status === 'approved' ? <Check aria-hidden className="size-3.5" /> : a.status === 'denied' ? <X aria-hidden className="size-3.5" /> : null}
            {resolvedLabel(a)}
          </span>
        )}
      </div>
    </section>
  );
}
