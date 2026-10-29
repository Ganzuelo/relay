import { useRef, useState, type ReactNode } from 'react';
import type { ApprovalInfo } from '../../shared/types';
import { api } from '../lib/ui';
import { Icon } from '../lib/icons';

const STATUS_LABEL = { pending: 'Needs your approval', approved: 'Approved', denied: 'Rejected', expired: 'Expired' } as const;

/** "Viewer wants to run a command" reads as "needs to run a command"; the agent's name is shown separately. */
export function approvalSummary(agentName: string, title: string) {
  const text = title.startsWith(agentName + ' ') ? title.slice(agentName.length + 1) : title;
  if (/^wants to /i.test(text)) return text.replace(/^wants to /i, 'needs to ');
  return text === title ? `needs approval: ${text}` : text;
}

export function approvalStatusLabel(a: ApprovalInfo) {
  return a.status === 'approved' && a.remembered ? (a.rememberLabel ? 'Allowed for this task' : 'Always allowed') : STATUS_LABEL[a.status];
}

/**
 * One flat layout for every approval request (chat, inbox and the approval modal) and for inbox pings:
 * "[Agent] needs to …" (a close button may sit at the top right), the request in a scrolling box, then the footer:
 * secondary actions such as Open chat on the left, the decision on the right.
 */
export function RequestPanel({ agentId, agentName, summary, approval: a, body, mark, meta, actions, footerStart, error: outerError, onDismiss, className }: {
  agentId: string; agentName: string; summary: string; approval?: ApprovalInfo; body?: string;
  mark?: ReactNode; meta?: ReactNode; actions?: ReactNode; footerStart?: ReactNode; error?: string; onDismiss?(): void; className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const responding = useRef(false);
  const respond = async (approve: boolean, remember = false) => {
    if (!a || responding.current) return;
    responding.current = true; setBusy(true); setError('');
    try { await api().respondApproval(agentId, a.requestId, approve, remember); }
    catch (err) { setError((err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
    finally { responding.current = false; setBusy(false); }
  };
  const shown = outerError || error;
  const resolved = a && a.status !== 'pending';
  return <div className={'request-panel' + (className ? ' ' + className : '')}>
    <header className="request-panel__head">
      {mark}
      <div className="request-panel__heading">
        <h2 className="request-panel__title"><strong>{agentName}</strong> {summary}</h2>
        {meta && <span className="request-panel__meta">{meta}</span>}
      </div>
      {actions}
    </header>
    {shown && <p role="alert" className="notification-error request-panel__error">{shown}</p>}
    {a ? <pre className="request-panel__detail" tabIndex={0}>{a.detail}</pre> : body && <p className="request-panel__text">{body}</p>}
    {(a || onDismiss || footerStart) && <footer className="request-panel__footer">
      {footerStart && <div className="request-panel__footer-start">{footerStart}</div>}
      {a?.status === 'pending' ? <>
        <button className="pill-button" disabled={busy} onClick={() => void respond(false)}>Reject</button>
        {a.canRemember && <button className="pill-button" title={a.rememberHint ?? `Don't ask again when ${agentName} uses this read-only tool`} disabled={busy}
          onClick={() => void respond(true, true)}>{a.rememberLabel ?? 'Always allow'}</button>}
        <button className="pill-button pill-button--primary" disabled={busy} onClick={() => void respond(true)}>Approve</button>
      </> : <>
        {resolved && <span className={`notification-status notification-status--${a.status}`}>
          {(a.status === 'approved' || a.status === 'denied') && <Icon name={a.status === 'approved' ? 'check' : 'close'} size={12} />}
          {approvalStatusLabel(a)}
        </span>}
        {onDismiss && <button className="pill-button" onClick={onDismiss}>Dismiss</button>}
      </>}
    </footer>}
  </div>;
}
