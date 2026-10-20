import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AppState, Bot, RelayNotification } from '../../shared/types';
import { api, Avatar } from '../lib/ui';
import { Icon } from '../lib/icons';
import { createPortal } from 'react-dom';

export function NotificationBell({ state, onOpenBot }: { state: AppState; onOpenBot(id: string): void }) {
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const bell = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [position, setPosition] = useState({ left: 8, top: 52, maxHeight: 480 });
  const notifications = state.notifications ?? [];
  const visible = notifications.filter(n => !n.dismissedAt && (!n.approval || n.approval.status === 'pending')).sort((a, b) =>
    Number(b.approval?.status === 'pending') - Number(a.approval?.status === 'pending') || b.createdAt - a.createdAt);
  const unread = visible.filter(n => !n.readAt).length;
  const selected = visible.find(n => n.id === selectedId);
  const bot = selected && state.bots.find(b => b.id === selected.botId);
  const select = (id: string) => {
    setSelectedId(id); setOpen(true); setError('');
    void api().markNotificationRead(id).catch(err => setError(String(err)));
  };
  useEffect(() => api().onEvent(e => { if (e.type === 'open-notification') select(e.notificationId); }), []);
  useLayoutEffect(() => {
    if (!open || selected) return;
    const positionPanel = () => {
      const anchor = bell.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = panel.current?.offsetWidth ?? Math.min(380, window.innerWidth - 16);
      const top = anchor.bottom + 8;
      setPosition({ left: Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8)), top,
        maxHeight: Math.max(0, Math.min(400, window.innerHeight - top - 8)) });
    };
    positionPanel();
    window.addEventListener('resize', positionPanel);
    return () => window.removeEventListener('resize', positionPanel);
  }, [open, selected?.id]);
  useEffect(() => {
    if (!open) return;
    const outside = (target: EventTarget | null) => target instanceof Node && !panel.current?.contains(target) && !bell.current?.contains(target);
    const down = (e: PointerEvent) => { if (outside(e.target)) setOpen(false); };
    const focus = (e: FocusEvent) => { if (outside(e.target)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); bell.current?.focus(); }
      if (e.key === 'Tab' && selected) {
        const buttons = panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        const first = buttons?.[0], last = buttons?.[buttons.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
          e.preventDefault(); last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('pointerdown', down);
    document.addEventListener('focusin', focus);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('focusin', focus); document.removeEventListener('keydown', key); };
  }, [open, selected?.id]);
  useEffect(() => { if (open) panel.current?.focus(); }, [selected?.id, open]);
  const close = () => { setOpen(false); setSelectedId(null); setError(''); bell.current?.focus(); };
  const dismiss = async (id: string) => {
    try { await api().dismissNotification(id); if (selectedId === id) setSelectedId(null); }
    catch (err) { setError(String(err)); }
  };
  const openChat = async (n: RelayNotification) => {
    try {
      const agent = state.bots.find(b => b.id === n.botId);
      if (!agent) throw new Error('This agent is no longer on your team.');
      if (n.sessionId && agent.activeSessionId !== n.sessionId) {
        if (agent.status === 'working' || agent.status === 'waiting') throw new Error('Stop this agent before opening a different task.');
        await api().switchTask(agent.id, n.sessionId);
      }
      onOpenBot(n.botId); close();
    } catch (err) { setError((err as Error).message); }
  };
  const botFor = (n: RelayNotification) => state.bots.find(b => b.id === n.botId);
  return <>
    <button ref={bell} className="icon-button icon-button--ghost notification-bell" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
      title="Notifications" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => { setOpen(value => !value); setSelectedId(null); setError(''); }}>
      <Icon name="bell" size={18} />
      {unread > 0 && <span className="notification-badge" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
    </button>
    {open && createPortal(<>
      {selected && <div className="notifications-scrim" aria-hidden="true" />}
      <div ref={panel} id={panelId} role="dialog" aria-modal={selected ? true : undefined} aria-label={selected ? 'Review notification' : 'Notifications'} tabIndex={-1}
        className={'notifications-dropdown' + (selected ? ' notifications-modal' : '')} style={selected ? undefined : position}>
        <header className="notifications-header">
          <h2>{selected ? selected.approval ? 'Approval request' : 'Notification' : 'Notifications'}</h2>
          <span className="notifications-header__spacer" />
          {!selected && unread > 0 && <button className="text-button notifications-mark-read" onClick={() => { void api().markNotificationRead().catch(err => setError(String(err))); }}>
            <Icon name="check" size={14} />Mark all read</button>}
          <button className="icon-button icon-button--ghost notifications-header__icon" aria-label="Close" title="Close" onClick={close}><Icon name="close" size={16} /></button>
        </header>
        <div className="notifications-body">
          {error && <p role="alert" className="notification-error">{error}</p>}
          {selected ? <div className="notification-review">
            <div className="notification-review__from">
              <AgentMark bot={bot} name={selected.agentName} size={20} />
              <div className="notification-review__who">
                <span className="notification-review__name"><strong>{selected.agentName}</strong></span>
                <time className="notification-review__time" dateTime={new Date(selected.createdAt).toISOString()} title={new Date(selected.createdAt).toLocaleString()}>{timeAgo(selected.createdAt)}</time>
              </div>
            </div>
            <p className="notification-review__title">{selected.title}</p>
            {selected.approval && <pre className="notification-review__detail">{selected.approval.detail}</pre>}
            {!bot && <p className="notification-review__note">This agent is no longer on your team.</p>}
            <div className="notification-review__footer">
              {bot && <button className="icon-button icon-button--ghost" aria-label={`Open chat with ${selected.agentName}`} title="Open chat" onClick={() => void openChat(selected)}><Icon name="message-square" size={16} /></button>}
              <span className="notifications-header__spacer" />
              {selected.approval ? <NotificationApprovalActions key={selected.id} notification={selected} onError={setError} detailed />
                : <button className="pill-button" onClick={() => void dismiss(selected.id)}>Dismiss</button>}
            </div>
          </div> : !visible.length ? <div className="notifications-empty">
            <span className="notifications-empty__icon"><Icon name="bell" size={20} /></span>
            <p className="notifications-empty__title">You're all caught up</p>
            <p className="notifications-empty__text">Approval requests and messages from your agents appear here.</p>
          </div> : <ul className="notification-list">{visible.map(n => {
            const status = n.approval?.status;
            return <li key={n.id} className={'notification-row' + (!n.readAt ? ' is-unread' : '') + (status === 'pending' ? ' is-pending' : '')}>
              <button className="notification-item" title={`${n.agentName} ${summary(n)}`} onClick={() => select(n.id)}>
                <AgentMark bot={botFor(n)} name={n.agentName} size={20} />
                <span className="notification-item__title"><strong>{n.agentName}</strong> {summary(n)}</span>
                {!n.readAt && <span className="notification-unread-dot" aria-label="Unread" />}
              </button>
              {status === 'pending' ? <NotificationApprovalActions notification={n} onError={setError} /> : <div className="notification-row__actions">
                <button className="icon-button icon-button--ghost" aria-label={`Open chat with ${n.agentName}`} title="Open chat" onClick={() => void openChat(n)}><Icon name="message-square" size={16} /></button>
                <button className="icon-button icon-button--ghost notification-dismiss" aria-label={`Dismiss notification from ${n.agentName}`} title="Dismiss" onClick={() => void dismiss(n.id)}>
                  <Icon name="close" size={14} /></button>
              </div>}
            </li>;
          })}</ul>}
        </div>
      </div></>
    , document.body)}
  </>;
}

/** What the agent is asking, without repeating its name: "wants to run a command" reads as "needs to run a command". */
function summary(n: RelayNotification) {
  const text = n.title.startsWith(n.agentName + ' ') ? n.title.slice(n.agentName.length + 1) : n.title;
  if (n.kind !== 'approval') return text;
  if (/^wants to /i.test(text)) return text.replace(/^wants to /i, 'needs to ');
  return text === n.title ? `needs approval: ${text}` : text;
}

function NotificationApprovalActions({ notification: n, onError, detailed = false }: { notification: RelayNotification; onError(error: string): void; detailed?: boolean }) {
  const [busy, setBusy] = useState(false);
  const responding = useRef(false);
  const respond = async (approve: boolean, remember = false) => {
    if (responding.current) return;
    responding.current = true;
    setBusy(true); onError('');
    try { await api().respondApproval(n.botId, n.approval!.requestId, approve, remember); }
    catch (err) { onError((err as Error).message); }
    finally { responding.current = false; setBusy(false); }
  };
  return <div className={detailed ? 'notification-review__actions' : 'notification-row__actions'} aria-label={`Actions for ${n.agentName}`} aria-busy={busy}>
    {detailed && <button className="pill-button" disabled={busy} onClick={() => void respond(false)}>Reject</button>}
    {detailed && n.approval?.canRemember && <button className="pill-button" title={n.approval.rememberHint} disabled={busy} onClick={() => void respond(true, true)}>{n.approval.rememberLabel ?? 'Always allow'}</button>}
    <button className={detailed ? 'pill-button pill-button--primary' : 'text-button'} disabled={busy} onClick={() => void respond(true)}>Approve</button>
    {!detailed && <button className="text-button" disabled={busy} onClick={() => void respond(false)}>Reject</button>}
  </div>;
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
