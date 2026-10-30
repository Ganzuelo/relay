import { useEffect, useRef, useState } from 'react';
import type { Bot, QueueCommand, QueuedMessage } from '../../shared/types';
import { mentionedAgents, mentionSegments } from '../../shared/mentions';
import { api, Icon } from '../lib/ui';
import { Attachments } from './Attachments';
import { Menu, type MenuItem } from './Menu';

/** Separate inline editor: the composer draft is never borrowed to edit a queued item. */
export function MessageQueue({ bot, agents }: { bot: Bot; agents: Bot[] }) {
  const [editor, setEditor] = useState<{ item: QueuedMessage; token: string; text: string } | null>(null);
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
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
    if (item.supervision) return;
    if (pending.current || editor) return;
    setMenu(null);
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
  const held = bot.queuePaused ? `Queue paused: ${bot.queuePaused.reason}` : bot.queueEditing && !editor ? 'Queue held for editing' : '';
  return <section className="message-queue" aria-label="Queued messages">
    {held && <div className="message-queue__status"><span role="status" aria-live="polite">{held}</span>
      {bot.queuePaused && <button className="text-button" disabled={!!editor} onClick={() => void command({ action: 'resume' })}>Resume</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
    <ol className="message-queue__list">
      {queue.map((item, index) => {
        if (item.supervision) {
          const owner = agents.find(a => a.id === item.supervision!.ownerId);
          const assignment = owner?.sessions?.find(s => s.id === item.supervision!.ownerSessionId)?.contract;
          return <li key={item.id} className="message-queue__row" aria-label="Internal task follow-up queued" data-assignment-id={item.supervision.assignmentId}>
            <span className="message-queue__mark"><Icon name="list" size={15} /></span>
            <span className="message-queue__body"><span className="message-queue__text">Task follow-up queued{owner ? ` · ${owner.name}` : ''}</span><small>{assignment?.deliverable ?? 'Waiting in this task’s queue'}</small></span>
            <button className="message-queue__icon" aria-label="Remove internal task follow-up" title="Remove" onClick={() => void command({ action: 'delete', id: item.id })}><Icon name="trash" size={15} /></button>
          </li>;
        }
        const draft = editor?.item.id === item.id ? editor : null;
        const drifted = !!(item.error || item.sessionId !== bot.activeSessionId);
        const busy = !!editor || !!bot.queueEditing;
        const items: MenuItem[] = [
          { icon: 'pencil', label: 'Edit', onSelect: () => void edit(item) },
          { icon: 'arrow-up', label: 'Move up', disabled: index === 0, onSelect: () => void command({ action: 'move', id: item.id, index: index - 1 }) },
          { icon: 'arrow-down', label: 'Move down', disabled: index === queue.length - 1, onSelect: () => void command({ action: 'move', id: item.id, index: index + 1 }) },
          { icon: 'arrow-up', label: 'Run next', disabled: index === 0, onSelect: () => void command({ action: 'move', id: item.id, index: 0 }) },
          ...(drifted ? [{ icon: 'arrow-right' as const, label: 'Send to this task', onSelect: () => void command({ action: 'rebind', id: item.id }) }] : []),
          ...(queue.length > 1 ? [{ separator: true as const }, { icon: 'trash' as const, label: 'Clear all', danger: true, onSelect: () => {
            if (queue.length < 3 || window.confirm(`Delete all ${queue.length} queued messages?`)) void command({ action: 'clear' });
          } }] : []),
        ];
        return <li key={item.id} className={'message-queue__row' + (draft ? ' is-editing' : '')} tabIndex={0} aria-label={`Queued message ${index + 1}: ${item.text.slice(0, 120)}`} onKeyDown={e => {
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
          {draft ? <div className="message-queue__editor">
            <textarea autoFocus aria-label="Edit queued message" maxLength={16000} value={draft.text} onChange={e => {
              const text = e.target.value; localStorage.setItem(`relay-queue-edit:${item.id}`, text); setEditor({ ...draft, text });
            }} />
            <div className="message-queue__editor-actions">
              <button className="text-button" onClick={() => void finish(false)}>Cancel</button>
              <button className="text-button" onClick={() => void finish(true)}>Save</button>
            </div>
          </div> : <>
            <span className="message-queue__mark"><Icon name="list" size={15} /></span>
            <span className="message-queue__body">
              <span className="message-queue__text" title={item.text}>{mentionSegments(item.text, item.mentions).map((segment, i) => segment.agent ? <span key={i} className="composer__mention">{segment.text}</span> : segment.text)}</span>
              {drifted && <small>{item.error || 'The task changed'}. Queued in {bot.sessions?.find(s => s.id === item.sessionId)?.title ?? 'an earlier task'}</small>}
            </span>
            <div className="message-queue__actions">
              <button className="message-queue__steer" disabled={busy} title="Stop the current turn and send this message now" onClick={() => void command({ action: 'send-now', id: item.id })}><Icon name="arrow-right" size={14} /><span>Steer</span></button>
              <button className="message-queue__icon" aria-label={`Delete queued message ${index + 1}`} title="Delete" disabled={busy} onClick={() => void command({ action: 'delete', id: item.id })}><Icon name="trash" size={15} /></button>
              <button className="message-queue__icon" aria-label={`More actions for queued message ${index + 1}`} title="More" disabled={busy} onClick={e => {
                const anchor = e.currentTarget;
                setMenu(current => current?.id === item.id ? null : { id: item.id, anchor });
              }}><Icon name="ellipsis" size={15} /></button>
            </div>
            {menu?.id === item.id && <Menu anchor={menu.anchor} placement="above-start" className="context-menu" width={200} items={items} onClose={() => setMenu(null)} />}
          </>}
        </li>;
      })}
    </ol>
  </section>;
}
