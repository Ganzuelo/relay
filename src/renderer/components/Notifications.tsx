import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { AppState, Bot, RelayNotification } from '../../shared/types';
import { api, Avatar } from '../lib/ui';
import { Icon } from '../lib/icons';
import { createPortal } from 'react-dom';
import { approvalStatusLabel, approvalSummary, RequestPanel } from './RequestPanel';

export function NotificationBell({ state, onOpenBot }: { state: AppState; onOpenBot(id: string): void }) {
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const bell = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [position, setPosition] = useState({ left: 8, top: 52, maxHeight: 480 });
  const notifications = state.notifications ?? [];
  // Answered or expired approvals never list, even from history saved before they cleared themselves.
  const visible = notifications.filter(n => !n.dismissedAt && (n.kind !== 'approval' || n.approval?.status === 'pending')).sort((a, b) =>
    Number(b.approval?.status === 'pending') - Number(a.approval?.status === 'pending') || b.createdAt - a.createdAt);
  const unread = visible.filter(n => !n.readAt).length;
  const selected = notifications.find(n => n.id === selectedId);
  const bot = selected && state.bots.find(b => b.id === selected.botId);
  const answered = selected?.kind === 'approval' && selected.approval?.status !== 'pending';
  useEffect(() => { if (answered) setSelectedId(null); }, [answered]);
  const select = (id: string) => {
    setSelectedId(id); setOpen(true); setError('');
    void api().markNotificationRead(id).catch(err => setError(String(err)));
  };
  // A pending approval opens in the approval modal instead.
  const pendingIds = useRef(new Set<string>());
  pendingIds.current = new Set(notifications.filter(isPendingApproval).map(n => n.id));
  useEffect(() => api().onEvent(e => { if (e.type === 'open-notification' && !pendingIds.current.has(e.notificationId)) select(e.notificationId); }), []);
  useLayoutEffect(() => {
    if (!open) return;
    const positionPanel = () => {
      const anchor = bell.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(380, window.innerWidth - 16);
      const top = anchor.bottom + 8;
      setPosition({ left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)), top,
        maxHeight: Math.max(80, Math.min(480, window.innerHeight - top - 8)) });
    };
    positionPanel();
    window.addEventListener('resize', positionPanel);
    return () => window.removeEventListener('resize', positionPanel);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (target: EventTarget | null) => target instanceof Node && !panel.current?.contains(target) && !bell.current?.contains(target);
    const down = (e: PointerEvent) => { if (outside(e.target)) setOpen(false); };
    const focus = (e: FocusEvent) => { if (outside(e.target)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); bell.current?.focus(); }
    };
    document.addEventListener('pointerdown', down);
    document.addEventListener('focusin', focus);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('focusin', focus); document.removeEventListener('keydown', key); };
  }, [open]);
  useEffect(() => { if (open) panel.current?.focus(); }, [selectedId, open]);
  const close = () => { setOpen(false); setSelectedId(null); setError(''); bell.current?.focus(); };
  const dismiss = async (id: string) => {
    try { await api().dismissNotification(id); if (selectedId === id) setSelectedId(null); }
    catch (err) { setError(String(err)); }
  };
  const openChat = async (n: RelayNotification) => {
    try { await openNotificationChat(state, n, onOpenBot); close(); }
    catch (err) { setError((err as Error).message); }
  };
  const botFor = (n: RelayNotification) => state.bots.find(b => b.id === n.botId);
  return <>
    <button ref={bell} className="icon-button icon-button--ghost notification-bell" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
      title="Notifications" data-tooltip aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => { setOpen(value => !value); setSelectedId(null); setError(''); }}>
      <Icon name="bell" size={18} />
      {unread > 0 && <span className="notification-badge" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
    </button>
    {open && createPortal(
      <div ref={panel} id={panelId} role="dialog" aria-label={selected ? 'Review notification' : 'Notifications'} tabIndex={-1}
        className="notifications-dropdown" style={position}>
        <header className="notifications-header">
          {selected
            ? <button className="icon-button icon-button--ghost notifications-header__icon" aria-label="Back" title="Back" onClick={() => { setSelectedId(null); setError(''); }}><Icon name="chevron-left" size={18} /></button>
            : <h2>Notifications</h2>}
          {selected && <h2>{selected.approval ? 'Approval request' : 'Notification'}</h2>}
          <span className="notifications-header__spacer" />
          {!selected && unread > 0 && <button className="text-button notifications-mark-read" onClick={() => { void api().markNotificationRead().catch(err => setError(String(err))); }}>
            <Icon name="check" size={14} />Mark all read</button>}
          <button className="icon-button icon-button--ghost notifications-header__icon" aria-label="Close" title="Close" onClick={close}><Icon name="close" size={16} /></button>
        </header>
        <div className="notifications-body">
          {error && <p role="alert" className="notification-error">{error}</p>}
          {selected ? <NotificationRequest key={selected.id} n={selected} bot={bot} onOpenChat={() => void openChat(selected)} onDismiss={() => void dismiss(selected.id)} />
          : !visible.length ? <div className="notifications-empty">
            <span className="notifications-empty__icon"><Icon name="bell" size={20} /></span>
            <p className="notifications-empty__title">You're all caught up</p>
            <p className="notifications-empty__text">Approval requests and messages from your agents appear here.</p>
          </div> : <ul className="notification-list">{visible.map(n => {
            const status = n.approval?.status;
            return <li key={n.id} className={'notification-row' + (!n.readAt ? ' is-unread' : '') + (status === 'pending' ? ' is-pending' : '')}>
              <button className="notification-item" onClick={() => select(n.id)}>
                <AgentMark bot={botFor(n)} name={n.agentName} size={20} />
                <span className="notification-item__body">
                  <span className="notification-item__line">
                    <span className="notification-item__title"><strong>{n.agentName}</strong> {summary(n)}</span>
                    <time className="notification-item__time" dateTime={new Date(n.createdAt).toISOString()} title={new Date(n.createdAt).toLocaleString()}>{timeAgo(n.createdAt)}</time>
                  </span>
                  {status && <span className={`notification-status notification-status--${status}`}>
                    {(status === 'approved' || status === 'denied') && <Icon name={status === 'approved' ? 'check' : 'close'} size={12} />}
                    {approvalStatusLabel(n.approval!)}
                  </span>}
                </span>
                {!n.readAt && <span className="notification-unread-dot" aria-label="Unread" />}
              </button>
              {status !== 'pending' && <button className="icon-button icon-button--ghost notification-dismiss" aria-label={`Dismiss notification from ${n.agentName}`} title="Dismiss" onClick={() => void dismiss(n.id)}>
                <Icon name="close" size={14} /></button>}
            </li>;
          })}</ul>}
        </div>
      </div>
    , document.body)}
  </>;
}

/** Most cards drawn behind the front request; more waiting requests still count in the header. */
const STACK_DEPTH = 2;

/**
 * Pending approvals open in a centered modal, oldest first. Several waiting requests show as a stack behind the front card.
 * Closing sets the waiting requests aside for this window; they stay in the inbox, and new requests still open the modal.
 */
export function ApprovalModal({ state, onOpenBot }: { state: AppState; onOpenBot(id: string): void }) {
  const [later, setLater] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState('');
  const scrim = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const queue = (state.notifications ?? []).filter(n => isPendingApproval(n) && !later.has(n.id)).sort((a, b) => a.createdAt - b.createdAt);
  const front = queue[0];
  const bot = front && state.bots.find(b => b.id === front.botId);
  const deferAll = () => { setLater(set => new Set([...set, ...queue.map(n => n.id)])); setError(''); };
  // Clicking a desktop alert brings that request back to the front.
  useEffect(() => api().onEvent(e => {
    if (e.type === 'open-notification') setLater(set => { const next = new Set(set); next.delete(e.notificationId); return next; });
  }), []);
  useEffect(() => { setError(''); card.current?.focus(); }, [front?.id]);
  useEffect(() => {
    if (!front) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.menu')) return;
      const all = document.querySelectorAll('.scrim');
      if (all[all.length - 1] === scrim.current) { e.preventDefault(); deferAll(); }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  });
  if (!front) return null;
  const openChat = async () => {
    try { await openNotificationChat(state, front, onOpenBot); deferAll(); }
    catch (err) { setError((err as Error).message); }
  };
  const depth = Math.min(queue.length - 1, STACK_DEPTH);
  return createPortal(
    <div ref={scrim} className="scrim approval-scrim">
      <div className="approval-stack" style={{ '--stack-depth': depth } as CSSProperties}>
        {Array.from({ length: depth }, (_, i) => <div key={i} className="approval-stack__ghost" style={{ '--depth': i + 1 } as CSSProperties} aria-hidden="true" />)}
        <div ref={card} key={front.id} className="modal approval-modal" role="alertdialog" aria-modal="true" tabIndex={-1}
          aria-label={`${front.agentName} ${summary(front)}`}>
          <NotificationRequest n={front} bot={bot} error={error} count={queue.length > 1 ? `1 of ${queue.length}` : undefined} onOpenChat={() => void openChat()}
            close={<button className="icon-button icon-button--ghost request-panel__close" aria-label={queue.length > 1 ? 'Close, decide these later' : 'Close, decide later'}
              title="Decide later" onClick={deferAll}><Icon name="close" size={16} /></button>} />
        </div>
      </div>
    </div>
  , document.body);
}

/**
 * One flat layout wherever a notification is reviewed: who wants what with Open chat beside it,
 * the request itself in a scrolling box, then the decision in the footer.
 */
function NotificationRequest({ n, bot, error, count, close, onOpenChat, onDismiss }: {
  n: RelayNotification; bot?: Bot; error?: string; count?: string; close?: ReactNode; onOpenChat(): void; onDismiss?(): void;
}) {
  return <RequestPanel agentId={n.botId} agentName={n.agentName} summary={summary(n)} approval={n.approval}
    body={n.body !== n.title ? n.body : undefined} error={error}
    mark={<AgentMark bot={bot} name={n.agentName} size={24} />}
    meta={<><time dateTime={new Date(n.createdAt).toISOString()} title={new Date(n.createdAt).toLocaleString()}>{timeAgo(n.createdAt)}</time>{count && <> · {count}</>}{!bot && <> · No longer on your team</>}</>}
    actions={close}
    footerStart={bot && <button className="text-button request-panel__open" onClick={onOpenChat}><Icon name="message-square" size={14} />Open chat</button>}
    onDismiss={onDismiss} />;
}

function isPendingApproval(n: RelayNotification) {
  return n.kind === 'approval' && n.approval?.status === 'pending' && !n.dismissedAt;
}

/** Opens the agent's chat at the notification's task; switching tasks only happens while the agent is idle. */
async function openNotificationChat(state: AppState, n: RelayNotification, onOpenBot: (id: string) => void) {
  const agent = state.bots.find(b => b.id === n.botId);
  if (!agent) throw new Error('This agent is no longer on your team.');
  if (n.sessionId && agent.activeSessionId !== n.sessionId) {
    if (agent.status === 'working' || agent.status === 'waiting') throw new Error('Stop this agent before opening a different task.');
    await api().switchTask(agent.id, n.sessionId);
  }
  onOpenBot(n.botId);
}

/** What the agent is asking, without repeating its name: "wants to run a command" reads as "needs to run a command". */
function summary(n: RelayNotification) {
  if (n.kind === 'approval') return approvalSummary(n.agentName, n.title);
  return n.title.startsWith(n.agentName + ' ') ? n.title.slice(n.agentName.length + 1) : n.title;
}

/** The agent's own avatar, or its initial if the agent has left the team. */
function AgentMark({ bot, name, size }: { bot?: Bot; name: string; size: number }) {
  return bot ? <Avatar avatar={bot.avatar} size={size} seed={bot.id} />
    : <span className="notification-avatar-fallback" style={{ width: size, height: size }} aria-hidden="true">{name.trim().charAt(0).toUpperCase() || '?'}</span>;
}

function timeAgo(at: number) {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
