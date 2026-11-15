import { Textarea } from '../../components/ui/textarea';
import { Button } from '../../components/ui/button';
// The message box under the log. Behaviour from the old composer: Enter sends and Shift+Enter breaks the line;
// a message sent while the agent is busy joins its queue; the draft and its files survive leaving the task and a
// failed send; files come from the attach button, paste or drop. Not ported yet: the @mention and /command
// pickers (typed @Name mentions still reach the agent), @project binding, voice, and the task-project chip.
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ArrowUp, FileText, Paperclip, Square, X } from 'lucide-react';
import { ATTACHMENT_ACCEPT, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_TOTAL } from '../../../shared/attachments';
import { mentionedAgents } from '../../../shared/mentions';
import type { Attachment, Bot } from '../../../shared/types';
import { relay } from '../../bridge';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { errorText } from './errors';
import { Queue } from './Queue';

// Same keys as the old renderer, so a draft started there is still here.
const draftKey = (agent: Bot) => `relay-draft:${agent.id}:${agent.activeSessionId ?? ''}`;
const read = (key: string) => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } };
const write = (key: string, value: string) => { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* The draft only lives in memory. */ } };
function readFiles(key: string): Attachment[] {
  try { const value = JSON.parse(read(key) || '[]'); return Array.isArray(value) ? value : []; } catch { return []; }
}

const kb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// The composer uses a square send button, a bare paperclip, and a round stop button.
const iconButton = 'grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50';
const roundButton = 'grid size-8 shrink-0 place-items-center rounded-full disabled:pointer-events-none disabled:opacity-50';

export function Composer({ agent, agents }: { agent: Bot; agents: Bot[] }) {
  const key = draftKey(agent);
  const filesKey = key + ':attachments';
  const [text, setDraft] = useState(() => read(key));
  const [files, setFilesState] = useState<Attachment[]>(() => readFiles(filesKey));
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const sending = useRef(false);
  const importBusy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const apiKeyBilling = useApp(s => agent.runtime === 'openai' && s.providers?.openai?.authMode === 'apiKey');

  const setText = (value: string) => { write(key, value); setDraft(value); };
  const setFiles = (value: Attachment[]) => { write(filesKey, value.length ? JSON.stringify(value) : ''); setFilesState(value); };

  const busy = agent.status === 'working' || agent.status === 'waiting';
  const queues = busy || !!agent.queue?.length || !!agent.queuePaused;
  // The scripted first chat waits on a pick from its choice card; typing can't answer it.
  const locked = !!agent.onboarding;

  useEffect(() => { field.current?.focus(); }, [key]);
  // A view's "Ask for changes" prefills this composer (dispatched by AgentUi cards for this agent).
  useEffect(() => {
    const onCompose = (e: Event) => {
      const d = (e as CustomEvent<{ botId?: string; text?: string }>).detail;
      if (!d || d.botId !== agent.id || typeof d.text !== 'string') return;
      setText(d.text);
      requestAnimationFrame(() => field.current?.focus());
    };
    window.addEventListener('relay-compose', onCompose);
    return () => window.removeEventListener('relay-compose', onCompose);
  }, [agent.id, key]);
  // Grows with the text up to 200px, then scrolls.
  useLayoutEffect(() => {
    const el = field.current; if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const addFiles = async (incoming: File[]) => {
    if (!incoming.length || importBusy.current) return;
    importBusy.current = true; setImporting(true); setError('');
    try {
      const existing = readFiles(filesKey);
      if (incoming.length + existing.length > MAX_ATTACHMENTS) throw new Error(`Attach up to ${MAX_ATTACHMENTS} files per message.`);
      if (incoming.some(f => !f.size || f.size > MAX_ATTACHMENT_BYTES)) throw new Error('Files must be between 1 byte and 20 MB. Folders are not supported.');
      if ([...incoming, ...existing].reduce((n, f) => n + f.size, 0) > MAX_ATTACHMENT_TOTAL) throw new Error('Attach at most 50 MB per message.');
      const uploads = await Promise.all(incoming.map(async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
      const added = await relay().importAttachments(uploads);
      setFiles([...readFiles(filesKey), ...added]);
      if (mounted.current) field.current?.focus();
    } catch (e) { if (mounted.current) setError(errorText(e)); }
    finally { importBusy.current = false; if (mounted.current) setImporting(false); }
  };

  const send = () => {
    const t = text.trim();
    if ((!t && !files.length) || sending.current || importBusy.current || locked) return;
    sending.current = true;
    const submitted = text, submittedFiles = files;
    setText(''); setFiles([]); setError('');
    relay().submitPrompt(agent.id, t, mentionedAgents(t, agents).map(a => a.id), submittedFiles.map(f => f.id)).catch(e => {
      // Put the message back, ahead of anything typed since, even if the user has moved to another task.
      const later = read(key);
      const restored = submitted + (later ? '\n' + later : '');
      write(key, restored);
      const laterFiles = readFiles(filesKey);
      write(filesKey, JSON.stringify([...submittedFiles, ...laterFiles.filter(a => !submittedFiles.some(f => f.id === a.id))]));
      if (mounted.current) { setError(errorText(e)); setDraft(restored); setFilesState(readFiles(filesKey)); }
    }).finally(() => { sending.current = false; });
  };
  const stop = () => { setError(''); relay().interrupt(agent.id).catch(e => setError(errorText(e))); };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
  };
  const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const canSend = (!!text.trim() || !!files.length) && !importing && !locked;

  return (
    <div className="shrink-0 px-6 pb-5 pt-3">
      <div className="mx-auto max-w-190">
        {error && <p role="alert" className="mb-2 text-[13px] text-danger">{error}</p>}
        <Queue agent={agent} agents={agents} />
        <div
          onDragOver={e => { if (isFileDrag(e)) { e.preventDefault(); setDragging(true); } }}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
          onDrop={e => { if (!isFileDrag(e)) return; e.preventDefault(); setDragging(false); void addFiles(Array.from(e.dataTransfer.files)); }}
          className={cn('relative z-10 flex flex-col gap-2 rounded-xl border border-input bg-card px-3 py-2.5',
            !!agent.queue?.length && 'shadow-[0_-2px_6px_rgb(0_0_0/0.05)] dark:shadow-[0_-2px_8px_rgb(0_0_0/0.16)]',
            dragging && 'border-dashed border-ring bg-accent')}>
          {!!files.length && (
            <ul aria-label="Attached files" className="flex flex-wrap gap-1.5">
              {files.map(f => (
                <li key={f.id} className="inline-flex h-7 max-w-60 items-center gap-1.5 rounded-sm border bg-background pl-2 text-xs">
                  <FileText aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{f.name}</span>
                  <span className="shrink-0 text-muted-foreground">{kb(f.size)}</span>
                  <Button variant="ghost" size="icon" type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(readFiles(filesKey).filter(x => x.id !== f.id))}
                    className="grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"><X aria-hidden className="size-3.5" /></Button>
                </li>
              ))}
            </ul>
          )}
          <label htmlFor={`composer-${agent.id}`} className="sr-only">Message {agent.name}</label>
          <Textarea id={`composer-${agent.id}`} ref={field} rows={2} value={text} disabled={locked}
            placeholder={locked ? 'Pick an option above to continue' : `Message ${agent.name}…`}
            onChange={e => setText(e.target.value)} onKeyDown={onKey}
            onPaste={e => { const pasted = Array.from(e.clipboardData.files); if (pasted.length) { e.preventDefault(); void addFiles(pasted); } }}
            className="min-h-10 resize-none border-0 bg-transparent p-0 text-sm leading-normal outline-none placeholder:text-muted-foreground focus-visible:outline-none" />
          <div className="flex items-center gap-2">
            <input ref={picker} type="file" multiple hidden accept={ATTACHMENT_ACCEPT} aria-hidden tabIndex={-1}
              onChange={e => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
            <Button variant="ghost" size="icon" type="button" aria-label="Attach files" title="Attach files" className={iconButton} disabled={importing || locked} onClick={() => picker.current?.click()}><Paperclip aria-hidden className="size-4" /></Button>
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              {importing ? <span role="status">Adding files…</span> : apiKeyBilling && 'API key, billed separately'}
            </span>
            <div className="flex-1" />
            {busy && <Button variant="ghost" size="icon" type="button" aria-label="Stop" title="Stop" className={cn(roundButton, 'border bg-background hover:bg-accent')} onClick={stop}><Square aria-hidden className="size-3 fill-current" /></Button>}
            {(canSend || !busy) && (
              <Button variant="default" size="icon" type="button" aria-label={queues ? 'Queue message' : 'Send message'} title={queues ? 'Queue message' : 'Send'} disabled={!canSend} onClick={send}
                className="size-8">
                <ArrowUp aria-hidden className="size-4" />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
