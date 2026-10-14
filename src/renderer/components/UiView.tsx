import { useEffect, useRef, useState } from 'react';
import type { Bot, Message } from '../../shared/types';
import { api, Icon } from '../lib/ui';

const MIN_H = 60, MAX_H = 1600;
const PROMPT_GAP_MS = 1500, MAX_PROMPTS = 20;

/**
 * An agent's interactive view (Intelligent UI). The iframe is sandboxed without same-origin access and loads
 * relay-ui://widget/<message id>; the main process serves it with a no-network CSP. Every bridge message is
 * checked here: it must come from this iframe, and prompts/links need the user to be interacting with it.
 */
export function UiViewCard({ message, bot }: { message: Message; bot: Bot }) {
  const ui = message.ui!;
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(Math.min(MAX_H, Math.max(MIN_H, ui.height ?? 320)));
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const sent = useRef({ last: 0, count: 0 });
  const busy = bot.status === 'working' || bot.status === 'waiting';
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    const send = (text: string) => {
      if (busyRef.current) { setNote(`${bot.name} is still working. Try again when it finishes.`); return; }
      setNote('');
      api().sendPrompt(bot.id, text);
    };
    const onMessage = (e: MessageEvent) => {
      const f = frame.current;
      if (!f || e.source !== f.contentWindow) return;
      const d = e.data as { relayUi?: number; kind?: string; height?: unknown; message?: unknown; url?: unknown; text?: unknown };
      if (!d || d.relayUi !== 1) return;
      // The user is interacting with this view when focus has moved into its frame.
      const engaged = document.activeElement === f;
      switch (d.kind) {
        case 'resize':
          if (typeof d.height === 'number' && Number.isFinite(d.height)) setHeight(Math.min(MAX_H, Math.max(MIN_H, Math.ceil(d.height))));
          break;
        case 'error':
          if (typeof d.message === 'string') setError(d.message.slice(0, 300));
          break;
        case 'link':
          if (engaged && typeof d.url === 'string') {
            try { const u = new URL(d.url); if (u.protocol === 'https:') window.open(u.href, '_blank'); } catch { /* ignore malformed */ }
          }
          break;
        case 'prompt': {
          const text = typeof d.text === 'string' ? d.text.trim().slice(0, 2000) : '';
          const now = Date.now();
          if (!text || !engaged || now - sent.current.last < PROMPT_GAP_MS || sent.current.count >= MAX_PROMPTS) return;
          sent.current = { last: now, count: sent.current.count + 1 };
          send(text);
          break;
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [bot.id, bot.name]);

  return (
    <div className="msg msg--bot msg--wide">
      <div className="ui-view">
        <div className="ui-view__head">
          <Icon name="cube" size={12} />
          <span className="ui-view__title">{ui.title}</span>
        </div>
        <iframe
          ref={frame}
          className="ui-view__frame"
          title={ui.title}
          src={`relay-ui://widget/${message.id}`}
          sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer"
          style={{ height }}
        />
        {error && (
          <div className="ui-view__error">
            <span>This view hit an error: {error}</span>
            <button type="button" className="pill-button pill-button--small" disabled={busy}
              onClick={() => api().sendPrompt(bot.id, `The interactive view "${ui.title}" showed this error: ${error}\nPlease fix it.`)}><Icon name="sparkles" size={14} /> Ask to fix</button>
          </div>
        )}
        {note && <div className="ui-view__note">{note}</div>}
      </div>
    </div>
  );
}
