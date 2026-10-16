import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Bot, Message } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { Modal } from './Modal';

const MIN_H = 60, MAX_H = 1600;
const PROMPT_GAP_MS = 1500, MAX_PROMPTS = 20;

/**
 * An agent's interactive view (Intelligent UI). The iframe is sandboxed without same-origin access and loads
 * relay-ui://widget/<message id>; the main process serves it with a no-network CSP. Every bridge message is
 * checked here: it must come from this iframe, and prompts/links need the user to be interacting with it.
 *
 * While the agent is still writing the view (message.streaming), a draft frame (relay-ui://draft/<agent id>)
 * shows the partial html; it can only report its height. When the view is finished, the real frame loads
 * underneath and replaces the draft once it has loaded.
 *
 * A finished view can open in a larger dialog (a second frame with the same bridge rules), and the user can ask the
 * agent to change or regenerate it. A view the agent replaced (ui.replacedBy) collapses to a link to the new one.
 */
export function UiViewCard({ message, bot }: { message: Message; bot: Bot }) {
  const ui = message.ui!;
  const streaming = !!message.streaming;
  const frame = useRef<HTMLIFrameElement>(null);
  const draftFrame = useRef<HTMLIFrameElement>(null);
  const bigFrame = useRef<HTMLIFrameElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [showOld, setShowOld] = useState(false);
  const startedAsDraft = useRef(streaming).current;
  const [draftReady, setDraftReady] = useState(false);
  const [finalReady, setFinalReady] = useState(!startedAsDraft);
  const finalReadyRef = useRef(finalReady);
  finalReadyRef.current = finalReady;
  const [height, setHeight] = useState(Math.min(MAX_H, Math.max(MIN_H, ui.height ?? 320)));
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const sent = useRef({ last: 0, count: 0 });
  const busy = bot.status === 'working' || bot.status === 'waiting';
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const showDraft = startedAsDraft && !finalReady;

  useEffect(() => {
    const send = (text: string) => {
      if (busyRef.current) { setNote(`${bot.name} is still working. Try again when it finishes.`); return; }
      setNote('');
      api().sendPrompt(bot.id, text);
    };
    const resize = (h: unknown) => {
      if (typeof h === 'number' && Number.isFinite(h)) setHeight(Math.min(MAX_H, Math.max(MIN_H, Math.ceil(h))));
    };
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { relayUi?: number; kind?: string; height?: unknown; message?: unknown; url?: unknown; text?: unknown };
      if (!d || d.relayUi !== 1) return;
      // A draft frame shows unfinished author markup, so it may only size itself and say it's ready.
      const draft = draftFrame.current;
      if (draft && e.source === draft.contentWindow) {
        if (d.kind === 'draft-ready') setDraftReady(true);
        if (d.kind === 'resize' && !finalReadyRef.current) resize(d.height);
        return;
      }
      const f = [frame.current, bigFrame.current].find(x => x && e.source === x.contentWindow);
      if (!f) return;
      // The user is interacting with this view when focus has moved into its frame.
      const engaged = document.activeElement === f;
      switch (d.kind) {
        case 'resize':
          if (f === frame.current) resize(d.height); // the dialog's frame fills the dialog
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

  // Feed the draft what has been written so far. Main already stripped scripts and inline handlers.
  useEffect(() => {
    if (!showDraft || !draftReady) return;
    draftFrame.current?.contentWindow?.postMessage({ relayUiDraft: 1, html: ui.html, css: ui.css ?? '' }, '*');
  }, [showDraft, draftReady, ui.html, ui.css]);

  if (ui.replacedBy && !showOld) {
    return (
      <div className="msg msg--bot msg--wide" id={`ui-view-${message.id}`}>
        <div className="ui-view ui-view--replaced">
          <div className="ui-view__head">
            <Icon name="cube" size={12} />
            <span className="ui-view__title">{ui.title}</span>
            <span className="ui-view__status">Earlier version</span>
            <button type="button" className="text-button" onClick={() => setShowOld(true)}>Show</button>
            <button type="button" className="text-button" onClick={() => document.getElementById(`ui-view-${ui.replacedBy}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Go to latest</button>
          </div>
        </div>
      </div>
    );
  }

  const compose = (text: string) => window.dispatchEvent(new CustomEvent('relay-compose', { detail: { botId: bot.id, text } }));
  return (
    <div className="msg msg--bot msg--wide" id={`ui-view-${message.id}`}>
      <div className={'ui-view' + (streaming ? ' is-building' : '')}>
        <div className="ui-view__head">
          <Icon name="cube" size={12} />
          <span className="ui-view__title">{ui.title}</span>
          {streaming && <span className="ui-view__status">Building {ui.title !== 'Interactive view' ? `"${ui.title}"` : 'view'}…</span>}
          {ui.replacedBy && <button type="button" className="text-button ui-view__push" onClick={() => setShowOld(false)}>Hide earlier version</button>}
          {!streaming && !ui.replacedBy && (
            <span className="ui-view__actions">
              <button type="button" className="icon-button icon-button--ghost" title="Ask for changes" aria-label="Ask for changes to this view"
                onClick={() => compose(`Change the "${ui.title}" view: `)}><Icon name="pencil" size={13} /></button>
              <button type="button" className="icon-button icon-button--ghost" disabled={busy} title={busy ? `${bot.name} is still working.` : 'Regenerate'} aria-label="Regenerate this view"
                onClick={() => api().sendPrompt(bot.id, `Regenerate the "${ui.title}" view.`)}><Icon name="rotate-ccw" size={13} /></button>
              <button type="button" className="icon-button icon-button--ghost" title="Open larger" aria-label="Open this view in a larger window"
                onClick={() => setExpanded(true)}><Icon name="maximize" size={13} /></button>
            </span>
          )}
        </div>
        <div className="ui-view__body">
          {showDraft && (
            <iframe
              ref={draftFrame}
              className="ui-view__frame"
              title={`${ui.title} (building)`}
              src={`relay-ui://draft/${bot.id}`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              tabIndex={-1}
              style={{ height }}
            />
          )}
          {showDraft && !ui.html && <div className="ui-view__placeholder" aria-hidden="true" />}
          {!streaming && (
            <iframe
              ref={frame}
              className={`ui-view__frame${finalReady ? '' : ' ui-view__frame--pending'}`}
              title={ui.title}
              src={`relay-ui://widget/${message.id}${startedAsDraft ? '?settled' : ''}`}
              sandbox="allow-scripts allow-forms"
              referrerPolicy="no-referrer"
              onLoad={() => setFinalReady(true)}
              style={{ height }}
            />
          )}
        </div>
        {error && (
          <div className="ui-view__error">
            <span>This view hit an error: {error}</span>
            <button type="button" className="pill-button pill-button--small" disabled={busy}
              onClick={() => api().sendPrompt(bot.id, `The interactive view "${ui.title}" showed this error: ${error}\nPlease fix it.`)}><Icon name="sparkles" size={14} /> Ask to fix</button>
          </div>
        )}
        {note && <div className="ui-view__note">{note}</div>}
      </div>
      {/* Portaled: chat messages animate with transforms, which would trap a fixed dialog inside the message. */}
      {expanded && createPortal(
        <Modal className="ui-expanded" ariaLabel={ui.title} onClose={() => setExpanded(false)}>
          <div className="ui-view__head">
            <Icon name="cube" size={12} />
            <span className="ui-view__title">{ui.title}</span>
            <button type="button" className="icon-button icon-button--ghost ui-view__push" aria-label="Close" onClick={() => setExpanded(false)}><Icon name="close" size={14} /></button>
          </div>
          <iframe ref={bigFrame} className="ui-expanded__frame" title={ui.title} src={`relay-ui://widget/${message.id}?settled`}
            sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" />
        </Modal>,
        document.body,
      )}
    </div>
  );
}
