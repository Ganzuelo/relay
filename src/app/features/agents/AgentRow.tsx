import { useState } from 'react';
import { MessageSquare, Pencil, Pin, PinOff, Plus, Square, Star } from 'lucide-react';
import type { Bot } from '../../../shared/types';
import { relay } from '../../bridge';
import { LiveAgentAvatar } from '../../components/LiveAgentAvatar';
import { PanelRow } from '../../components/PanelRow';
import { Badge } from '../../components/ui/badge';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '../../components/ui/context-menu';
import { taskTitle } from '../../state/tasks';
import { useApp } from '../../state/store';
import { markAgentUnread, navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';

export function AgentRow({ agent, active, pinned, onMenuOpenChange }: { agent: Bot; active: boolean; pinned: boolean; onMenuOpenChange(open: boolean): void }) {
  const primaryId = useApp(s => s.settings.primaryAgentId);
  const isPrimary = agent.id === primaryId;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const task = agent.sessions?.find(s => s.id === agent.activeSessionId);
  const title = agent.label.trim() || agent.role?.title.trim();
  const busy = agent.status === 'working' || agent.status === 'waiting';
  const open = () => navigate({ feature: 'agents', id: agent.id });
  const run = async (action: () => Promise<unknown>) => {
    if (pending) return;
    setPending(true); setError('');
    try { await action(); }
    catch (e) { setError(`${agent.name}: ${errorText(e)}`); }
    finally { setPending(false); }
  };
  return <>
    <ContextMenu onOpenChange={onMenuOpenChange}>
      <ContextMenuTrigger asChild>
        <PanelRow active={active} onClick={open} onContextMenu={event => event.currentTarget.focus()} className="min-h-14 gap-3">
          <LiveAgentAvatar agent={agent} size={40} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 truncate font-medium" title={agent.name}>{agent.name}</span>
              {isPrimary && <><Star aria-hidden className="size-3 shrink-0 text-muted-foreground" /><span className="sr-only">Primary agent</span></>}
              {title && <Badge title={title} className="min-w-0 max-w-[60%] font-normal text-muted-foreground"><span className="truncate">{title}</span></Badge>}
            </span>
            <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">{task ? taskTitle(task) : 'No task yet'}</span>
          </span>
          {agent.unread && <><span aria-hidden className="size-2 shrink-0 rounded-full bg-primary" /><span className="sr-only">Unread</span></>}
          {pinned && <><Pin aria-hidden className="size-3 shrink-0 text-muted-foreground" /><span className="sr-only">Pinned</span></>}
        </PanelRow>
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={`Actions for ${agent.name}`}>
        <ContextMenuItem onSelect={open}><MessageSquare aria-hidden />Open chat</ContextMenuItem>
        <ContextMenuItem disabled={pending} onSelect={() => void run(() => relay().updateBot(agent.id, { pinned: !pinned }))}>
          {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}{pinned ? 'Unpin' : 'Pin'}
        </ContextMenuItem>
        {!isPrimary && <ContextMenuItem disabled={pending} onSelect={() => void run(() => relay().setPrimaryAgent(agent.id))}><Star aria-hidden />Make primary agent</ContextMenuItem>}
        <ContextMenuItem disabled={pending} onSelect={() => void run(() => agent.unread ? relay().markRead(agent.id) : markAgentUnread(agent.id))}>
          {agent.unread ? 'Mark as read' : 'Mark as unread'}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => navigate({ feature: 'agents', id: agent.id, sub: 'settings' })}><Pencil aria-hidden />Edit agent</ContextMenuItem>
        <ContextMenuItem disabled={busy || pending} onSelect={() => void run(async () => { await relay().startTask(agent.id, false); open(); })}><Plus aria-hidden />New task</ContextMenuItem>
        {busy && <ContextMenuItem disabled={pending} onSelect={() => void run(() => relay().interrupt(agent.id))}><Square aria-hidden />Stop agent</ContextMenuItem>}
      </ContextMenuContent>
    </ContextMenu>
    {error && <p role="alert" className="px-2.5 py-1 text-xs text-danger">{error}</p>}
  </>;
}
