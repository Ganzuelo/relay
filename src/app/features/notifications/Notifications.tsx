import { useEffect, useRef, useState } from 'react';
import { Bell, X } from 'lucide-react';
import type { RelayNotification } from '../../../shared/types';
import { relay } from '../../bridge';
import { Modal } from '../../components/Modal';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '../../components/ui/sheet';
import { Hint } from '../../components/ui/tooltip';
import { playChime } from '../../lib/sound';
import { onSignal, useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { ApprovalRequest } from '../conversation/Approval';
import { errorText } from '../conversation/errors';

/** Notification read state is independent of the originating chat's unread state. */
export function Notifications() {
  const notifications = useApp(s => s.notifications);
  const agents = useApp(s => s.bots);
  const sound = useApp(s => s.settings.notificationSound);
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const bell = useRef<HTMLButtonElement>(null);
  const visible = notifications.filter(n => !n.dismissedAt).sort((a, b) => b.createdAt - a.createdAt);
  const unread = visible.filter(n => !n.readAt).length;
  const selected = notifications.find(n => n.id === selectedId);
  const approvalOpen = !!selected?.approval;
  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try { await action(); }
    catch (e) { setError(errorText(e)); }
  };
  const select = (n: RelayNotification) => {
    setSelectedId(n.id);
    setOpen(!n.approval);
    void run(() => relay().markNotificationRead(n.id));
  };
  useEffect(() => onSignal(event => {
    if (event.type === 'notification-alert' && sound !== false) playChime();
    if (event.type === 'open-notification') {
      const notification = notifications.find(n => n.id === event.notificationId);
      if (notification) select(notification);
    }
  }), [notifications, sound]);
  const returnFocus = (event: Event) => { event.preventDefault(); bell.current?.focus(); };
  const openChat = (n: RelayNotification) => run(async () => {
    const agent = agents.find(a => a.id === n.botId);
    if (!agent) throw new Error('This agent is no longer on your team.');
    await relay().markNotificationRead(n.id);
    if (n.sessionId && n.sessionId !== agent.activeSessionId) {
      if (agent.status === 'working' || agent.status === 'waiting') throw new Error('Stop this agent before opening a different task.');
      await relay().switchTask(agent.id, n.sessionId);
    }
    navigate({ feature: 'agents', id: agent.id });
    setOpen(false); setSelectedId(null);
  });
  return <>
    <Sheet open={open} onOpenChange={value => { setOpen(value); if (value) { setSelectedId(null); setError(''); } }}>
      <Hint label="Notifications">
        <SheetTrigger asChild>
          <Button ref={bell} variant="ghost" size="icon" aria-label={`Notifications, ${unread} unread`}
            className="relative grid size-9 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
            <Bell aria-hidden className="size-4.5" />
            {unread > 0 && <Badge aria-hidden className="absolute -right-1 -top-1 h-4 min-w-4 justify-center bg-primary px-1 text-[10px] text-primary-foreground">{unread > 99 ? '99+' : unread}</Badge>}
          </Button>
        </SheetTrigger>
      </Hint>
      <SheetContent onCloseAutoFocus={event => { if (!approvalOpen) returnFocus(event); else event.preventDefault(); }}>
        <header className="border-b px-6 py-4 pr-14">
          <SheetTitle className="text-base font-semibold">Notifications</SheetTitle>
          <SheetDescription className="sr-only">Messages and approval requests from your agents.</SheetDescription>
          {unread > 0 && <Button variant="ghost" size="sm" onClick={() => void run(() => relay().markNotificationRead())}>Mark all as read</Button>}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
          {!visible.length ? <p className="text-sm text-muted-foreground">No notifications.</p> : <ul className="space-y-2">
            {visible.map(n => <li key={n.id} className="rounded-md border p-3">
              <Button variant="ghost" className="h-auto w-full justify-start whitespace-normal p-2 text-left" onClick={() => select(n)}>
                <span className="min-w-0 flex-1 space-y-1 break-words">
                  <span className="flex items-center gap-2 font-semibold">{n.agentName}{!n.readAt && <><span aria-hidden className="size-2 shrink-0 rounded-full bg-primary" /><span className="sr-only">, Unread</span></>}</span>
                  <span className="block">{n.title}</span>
                  <span className="block text-xs font-normal text-muted-foreground">{n.body}</span>
                  <time className="block text-xs font-normal text-muted-foreground" dateTime={new Date(n.createdAt).toISOString()}>{new Date(n.createdAt).toLocaleString()}</time>
                </span>
              </Button>
              <div className="mt-2 flex items-center justify-between gap-2">
                <Button variant="outline" size="sm" onClick={() => void openChat(n)}>Open chat with {n.agentName}</Button>
                <Button variant="ghost" size="icon" disabled={n.approval?.status === 'pending'} aria-label={`Dismiss notification from ${n.agentName}`} onClick={() => void run(() => relay().dismissNotification(n.id))}><X aria-hidden className="size-4" /></Button>
              </div>
            </li>)}
          </ul>}
        </div>
      </SheetContent>
    </Sheet>
    {selected?.approval && <Modal title="Approval request" subtitle={selected.agentName} onClose={() => setSelectedId(null)} onCloseAutoFocus={returnFocus}
      footer={<Button variant="outline" onClick={() => void openChat(selected)}>Open chat with {selected.agentName}</Button>}>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <ApprovalRequest key={selected.id} approval={selected.approval} agent={{ id: selected.botId, name: selected.agentName }} />
    </Modal>}
  </>;
}
