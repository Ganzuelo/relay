import { useEffect, useRef, useState } from 'react';
import type { Bot, QueueCommand, QueuedMessage } from '../../shared/types';
import { mentionedAgents, mentionSegments } from '../../shared/mentions';
import { api, Icon } from '../lib/ui';
import { Attachments } from './Attachments';

/** Separate inline editor: the composer draft is never borrowed to edit a queued item. */
export function MessageQueue({ bot, agents }: { bot: Bot; agents: Bot[] }) {
  const [editor, setEditor] = useState<{ item: QueuedMessage; token: string; text: string } | null>(null);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const hold = useRef<{ id: string; token: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const h = hold.current;
      if (h) void api().queueCommand(bot.id, { action: 'cancel', ...h }).catch(() => {});
    };
  }, [bot.id]);
  const command = async (value: QueueCommand) => {
    try { await api().queueCommand(bot.id, value); setError(''); return true; }
    catch (e) { if (alive.current) setError((e as Error).message); return false; }
  };
  const edit = async (item: QueuedMessage) => {
    if (pending.current || editor) return;
    pending.current = true;
    const h = { id: item.id, token: crypto.randomUUID() };
    const ok = await command({ action: 'hold', ...h });
    pending.current = false;
    if (!ok) return;
    if (!alive.current) { void api().queueCommand(bot.id, { action: 'cancel', ...h }).catch(() => {}); return; }
    hold.current = h;
    setEditor({ item, token: h.token, text: localStorage.getItem(`relay-queue-edit:${item.id}`) ?? item.text });
  };
  const finish = async (save: boolean) => {
    if (!editor || pending.current) return;
    pending.current = true;
    const ok = await command(save ? { action: 'edit', id: editor.item.id, token: editor.token, text: editor.text,
      mentions: mentionedAgents(editor.text, [...editor.item.mentions, ...agents]).map(a => a.id) } : { action: 'cancel', id: editor.item.id, token: editor.token });
    pending.current = false;
    if (ok) { localStorage.removeItem(`relay-queue-edit:${editor.item.id}`); hold.current = null; setEditor(null); }
  };
  const queue = bot.queue ?? [];
  if (!queue.length && !error) return null;
  return <section className="message-queue" aria-label="Queued messages">
    <div className="message-queue__header">
      <span role="status" aria-live="polite">{bot.queuePaused ? `Queue paused: ${bot.queuePaused.reason}` : bot.queueEditing ? 'Queue held for editing' : `${queue.length} queued`}</span>
      {bot.queuePaused && <button className="text-button" disabled={!!editor} onClick={() => void command({ action: 'resume' })}>Resume</button>}
      <button className="text-button" disabled={!!editor} onClick={() => {
        if (queue.length < 3 || window.confirm(`Delete all ${queue.length} queued messages?`)) void command({ action: 'clear' });
      }}>Clear all</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <ol className="message-queue__list">
      {queue.map((item, index) => <li key={item.id} tabIndex={0} aria-label={`Queued message ${index + 1}: ${item.text.slice(0, 120)}`} onKeyDown={e => {
        if (e.target !== e.currentTarget || editor || e.nativeEvent.isComposing) return;
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault(); const to = index + (e.key === 'ArrowUp' ? -1 : 1);
          if (to >= 0 && to < queue.length) void command({ action: 'move', id: item.id, index: to });
        } else if (e.key === 'Enter') { e.preventDefault(); void edit(item); }
        else if (e.key === 'Delete') { e.preventDefault(); void command({ action: 'delete', id: item.id }); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault(); const sibling = e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
          (sibling as HTMLElement | null)?.focus();
        }
      }}>
        {!!item.attachments?.length && <Attachments files={item.attachments} />}
        {editor?.item.id === item.id ? <div className="message-queue__editor">
          <textarea autoFocus aria-label="Edit queued message" maxLength={16000} value={editor.text} onChange={e => {
            const text = e.target.value; localStorage.setItem(`relay-queue-edit:${item.id}`, text); setEditor({ ...editor, text });
          }} />
          <button className="pill-button" onClick={() => void finish(true)}>Save</button>
          <button className="pill-button" onClick={() => void finish(false)}>Cancel</button>
        </div> : <>
          <span className="message-queue__text" title={item.text}>{mentionSegments(item.text, item.mentions).map((segment, i) => segment.agent ? <span key={i} className="composer__mention">{segment.text}</span> : segment.text)}</span>
          {item.mentions.length > 0 && <small>{item.mentions.map(m => '@' + (agents.find(a => a.id === m.id)?.name ?? m.name)).join(', ')}</small>}
          {(item.error || item.sessionId !== bot.activeSessionId) && <small>{item.error || 'The task changed'}. Queued in {bot.sessions?.find(s => s.id === item.sessionId)?.title ?? 'an earlier task'}
            <button className="text-button" disabled={!!editor} onClick={() => void command({ action: 'rebind', id: item.id })}>Send to this task</button>
          </small>}
          <div className="message-queue__actions">
            <button disabled={!!editor} onClick={() => void edit(item)}>Edit</button>
            <button disabled={!!editor} onClick={() => void command({ action: 'delete', id: item.id })}>Delete</button>
            <button aria-label={`Move queued message ${index + 1} up`} disabled={!!editor || index === 0} onClick={() => void command({ action: 'move', id: item.id, index: index - 1 })}><Icon name="arrow-up" size={12} /></button>
            <button aria-label={`Move queued message ${index + 1} down`} disabled={!!editor || index === queue.length - 1} onClick={() => void command({ action: 'move', id: item.id, index: index + 1 })}><span style={{ display: 'inline-flex', transform: 'rotate(180deg)' }}><Icon name="arrow-up" size={12} /></span></button>
            <button disabled={!!editor || index === 0} onClick={() => void command({ action: 'move', id: item.id, index: 0 })}>Run next</button>
            <button disabled={!!editor || !!bot.queueEditing} title="Stop the current turn and send this message in the same task" onClick={() => void command({ action: 'send-now', id: item.id })}>Send now</button>
          </div>
        </>}
      </li>)}
    </ol>
  </section>;
}
