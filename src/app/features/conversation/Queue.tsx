import { Textarea } from '../../components/ui/textarea';
import { Button } from '../../components/ui/button';
// Messages sent while the agent is busy wait here, above the composer. Behaviour from the old MessageQueue: steer
// (stop the turn and send now), delete, reorder, send to this task after a task switch, edit, and resume a paused queue.
// Editing holds the item in the main process with a token, so it cannot be delivered half-edited.
import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CornerDownRight, ListEnd, Pencil, Trash2 } from 'lucide-react';
import { mentionedAgents } from '../../../shared/mentions';
import type { Bot, QueueCommand, QueuedMessage } from '../../../shared/types';
import { relay } from '../../bridge';
import { ghostButton } from '../../components/controls';
import { cn } from '../../lib/cn';
import { errorText } from './errors';

const iconButton = cn(ghostButton, 'size-7 min-w-7 border-0 bg-transparent px-1.5 text-muted-foreground hover:text-foreground');

export function Queue({ agent, agents }: { agent: Bot; agents: Bot[] }) {
  const [editor, setEditor] = useState<{ item: QueuedMessage; token: string; text: string } | null>(null);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const hold = useRef<{ id: string; token: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Leaving mid-edit releases the item so the queue can deliver it.
      const h = hold.current;
      if (h) void relay().queueCommand(agent.id, { action: 'cancel', ...h }).catch(() => {});
    };
  }, [agent.id]);

  const command = async (value: QueueCommand) => {
    try { await relay().queueCommand(agent.id, value); setError(''); return true; }
    catch (e) { if (alive.current) setError(errorText(e)); return false; }
  };
  const edit = async (item: QueuedMessage) => {
    if (pending.current || editor) return;
    pending.current = true;
    const h = { id: item.id, token: crypto.randomUUID() };
    const ok = await command({ action: 'hold', ...h });
    pending.current = false;
    if (!ok) return;
    if (!alive.current) { void relay().queueCommand(agent.id, { action: 'cancel', ...h }).catch(() => {}); return; }
    hold.current = h;
    setEditor({ item, token: h.token, text: item.text });
  };
  const finish = async (save: boolean) => {
    if (!editor || pending.current) return;
    pending.current = true;
    const ok = await command(save
      ? { action: 'edit', id: editor.item.id, token: editor.token, text: editor.text, mentions: mentionedAgents(editor.text, [...editor.item.mentions, ...agents]).map(a => a.id) }
      : { action: 'cancel', id: editor.item.id, token: editor.token });
    pending.current = false;
    if (ok) { hold.current = null; setEditor(null); }
  };

  const queue = agent.queue ?? [];
  if (!queue.length && !error) return null;
  // An idle submission is persisted before dispatch prepares the turn. That one
  // runnable item is starting, rather than waiting behind another message.
  // Keep paused, edited, failed and stale items visible so they can be recovered.
  const starting = queue.length === 1 && agent.status !== 'working' && agent.status !== 'waiting'
    && !agent.queuePaused && !agent.queueEditing && !editor && !error
    && !queue[0].error && queue[0].sessionId === agent.activeSessionId;
  if (starting) return null;
  const held = agent.queuePaused ? `Queue paused: ${agent.queuePaused.reason}` : agent.queueEditing && !editor ? 'Queue held for editing' : '';
  const busy = !!editor || !!agent.queueEditing;
  return (
    <section aria-label="Queued messages" className="@container/queue relative mx-3 -mb-3 flex min-w-0 flex-col gap-1 rounded-t-xl border border-b-0 border-input bg-muted px-1.5 pb-3.5 pt-1 shadow-[0_-2px_8px_rgb(0_0_0/0.06)] dark:shadow-[0_-2px_10px_rgb(0_0_0/0.18)]">
      {held && (
        <div className="flex items-center justify-between gap-2 px-1.5 text-xs text-muted-foreground">
          <span role="status" aria-live="polite">{held}</span>
          {agent.queuePaused && <Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7 bg-transparent')} disabled={!!editor} onClick={() => void command({ action: 'resume' })}>Resume</Button>}
        </div>
      )}
      {error && <p role="alert" className="px-1.5 text-xs text-danger">{error}</p>}
      <ol className="flex flex-col gap-1">
        {queue.map((item, index) => {
          const n = index + 1;
          if (item.supervision) {
            return (
              <li key={item.id} className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-[13px]">
                <ListEnd aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">Task follow-up queued</span>
                <Button variant="ghost" size="icon" type="button" aria-label="Remove task follow-up" className={iconButton} onClick={() => void command({ action: 'delete', id: item.id })}><Trash2 aria-hidden className="size-3.5" /></Button>
              </li>
            );
          }
          const draft = editor?.item.id === item.id ? editor : null;
          const drifted = !!(item.error || item.sessionId !== agent.activeSessionId);
          if (draft) {
            return (
              <li key={item.id} className="flex min-w-0 flex-col gap-2 p-2">
                <label className="sr-only" htmlFor={`queue-edit-${item.id}`}>Edit queued message {n}</label>
                <Textarea id={`queue-edit-${item.id}`} autoFocus rows={2} maxLength={16000} value={draft.text} onChange={e => setEditor({ ...draft, text: e.target.value })}
                  className="w-full resize-none rounded-sm border border-input bg-transparent px-2 py-1.5 text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7 bg-transparent')} onClick={() => void finish(false)}>Cancel</Button>
                  <Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7 bg-transparent')} onClick={() => void finish(true)}>Save</Button>
                </div>
              </li>
            );
          }
          return (
            <li key={item.id} className="flex min-w-0 flex-wrap items-center justify-end gap-1 py-0.5 pl-1.5 pr-0.5 text-[13px]">
              <ListEnd aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="ml-1 min-w-0 flex-1 @max-[28rem]/queue:basis-[calc(100%-2rem)]">
                <span className="block truncate" title={item.text}>{item.text || `${item.attachments?.length ?? 0} attachments`}</span>
                {drifted && <span className="block truncate text-xs text-muted-foreground">{item.error || 'The task changed'}. Queued in {agent.sessions?.find(s => s.id === item.sessionId)?.title ?? 'an earlier task'}</span>}
              </span>
              <Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7 gap-1 bg-transparent px-2 text-xs')} disabled={busy} title="Stop the current turn and send this message now"
                onClick={() => void command({ action: 'send-now', id: item.id })}><CornerDownRight aria-hidden className="size-3.5" />Steer</Button>
              {drifted && <Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7 bg-transparent px-2 text-xs')} disabled={busy} onClick={() => void command({ action: 'rebind', id: item.id })}>Send to this task</Button>}
              <Button variant="ghost" size="icon" type="button" aria-label={`Edit queued message ${n}`} className={iconButton} disabled={busy} onClick={() => void edit(item)}><Pencil aria-hidden className="size-3.5" /></Button>
              <Button variant="ghost" size="icon" type="button" aria-label={`Move queued message ${n} up`} className={iconButton} disabled={busy || index === 0}
                onClick={() => void command({ action: 'move', id: item.id, index: index - 1 })}><ArrowUp aria-hidden className="size-3.5" /></Button>
              <Button variant="ghost" size="icon" type="button" aria-label={`Move queued message ${n} down`} className={iconButton} disabled={busy || index === queue.length - 1}
                onClick={() => void command({ action: 'move', id: item.id, index: index + 1 })}><ArrowDown aria-hidden className="size-3.5" /></Button>
              <Button variant="ghost" size="icon" type="button" aria-label={`Delete queued message ${n}`} className={iconButton} disabled={busy}
                onClick={() => void command({ action: 'delete', id: item.id })}><Trash2 aria-hidden className="size-3.5" /></Button>
            </li>
          );
        })}
      </ol>
      {queue.length > 1 && (
        <Button variant="ghost" size="default" type="button" disabled={busy} className="self-end px-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          onClick={() => { if (queue.length < 3 || window.confirm(`Delete all ${queue.length} queued messages?`)) void command({ action: 'clear' }); }}>Clear all</Button>
      )}
    </section>
  );
}
