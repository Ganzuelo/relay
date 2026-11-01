// Generated images in chat (role 'image'): one card per generation, shown from Relay's local copy.
// Remote links never reach this view; every ready image has a Download button for Relay's saved file.
import { useState } from 'react';
import type { Bot, Message } from '../../shared/types';
import { formatImageSize, type GeneratedImage, type ImageCard } from '../../shared/image';
import { api, Icon } from '../lib/ui';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function statusLine(card: ImageCard) {
  const n = card.images.length, ready = card.images.filter(t => t.status === 'ready').length;
  const images = `${n} image${n === 1 ? '' : 's'}`;
  switch (card.status) {
    case 'generating': return ready ? `${ready} of ${images} ready` : card.images.every(t => t.status === 'saving') ? `Saving ${images}…` : `Generating ${images}…`;
    case 'completed': return images;
    case 'partial': return `${ready} of ${images} ready`;
    case 'failed': return n === 1 ? 'Generation failed' : 'No images could be shown';
  }
}

export function ImageCardView({ message, bot }: { message: Message; bot: Bot }) {
  const card = message.image!;
  const many = card.images.length > 1;
  return (
    <div className="msg msg--bot msg--wide">
      <section className={`data-card image-card is-${card.status}`} aria-label={`${card.title} from ${card.source}`}>
        <div className="ui-view__head">
          <Icon name="image" size={12} />
          <span className="ui-view__title">{card.title}</span>
          <span className="image-card__source">· {card.service ?? card.source}</span>
          {card.model && <span className="image-card__source">· {card.model}</span>}
          {card.chatModel && <span className="image-card__source">· chat: {card.chatModel}</span>}
          <span className="image-card__status" role="status">{statusLine(card)}</span>
        </div>
        {card.prompt && <p className="image-card__prompt" title={card.prompt}>“{card.prompt}”</p>}
        <div className="image-card__grid">
          {card.images.map((t, i) => <ImageFigure key={t.id} image={t} label={many ? `Image ${i + 1}` : 'Image'} botId={bot.id} messageId={message.id} prompt={card.prompt} />)}
        </div>
        {card.status === 'generating' && card.images.some(t => t.status === 'pending') && (
          <div className="data-card__foot"><span>Waiting for {card.source}. When {bot.name} checks the status, this card updates.</span></div>
        )}
        {(card.status === 'failed' || card.status === 'partial') && (
          <div className="data-card__foot"><span>Retry downloads an image again. For a fresh link, ask {bot.name} to check the generation status; that doesn't start a new paid generation.</span></div>
        )}
      </section>
    </div>
  );
}

function ImageFigure({ image: t, label, botId, messageId, prompt }: { image: GeneratedImage; label: string; botId: string; messageId: string; prompt?: string }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [failedToLoad, setFailedToLoad] = useState(false);
  const meta = [t.width && t.height ? `${t.width} × ${t.height}` : '', formatImageSize(t.size), t.model ?? ''].filter(Boolean).join(' · ');
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(cleanError(e)); } finally { setBusy(false); }
  };
  if (t.status !== 'ready' || !t.fileId) {
    return (
      <figure className={`image-figure is-${t.status}`}>
        <div className="image-figure__state">
          {t.status === 'failed' ? <Icon name="circle-alert" size={14} /> : <span className="spinner" aria-hidden="true" />}
          <span className="image-figure__label">{label}</span>
          <span className="image-figure__detail">{t.status === 'pending' ? 'Generating…' : t.status === 'saving' ? 'Saving to Relay…' : t.error || 'This image failed.'}</span>
          {t.status === 'failed' && (
            <button type="button" className="text-button" disabled={busy} onClick={() => run(() => api().retryImage(botId, messageId, t.id))} aria-label={`Retry download of ${label}`}>
              <Icon name="refresh-cw" size={12} /> Retry
            </button>
          )}
        </div>
        {error && <span className="text-danger image-figure__error" role="alert">{error}</span>}
      </figure>
    );
  }
  return (
    <figure className="image-figure is-ready">
      {failedToLoad
        ? <div className="image-figure__state"><Icon name="circle-alert" size={14} /><span className="image-figure__label">{label}</span><span className="image-figure__detail">Relay couldn't show its saved copy of this image.</span></div>
        : <img className="image-figure__img" src={`relay-image://file/${t.fileId}`} alt={t.alt || prompt || label} onError={() => setFailedToLoad(true)} />}
      <figcaption className="image-figure__foot">
        <span className="image-figure__meta">{meta || label}</span>
        <button type="button" className="text-button" disabled={busy} onClick={() => run(() => api().downloadImage(botId, messageId, t.id))} aria-label={`Download ${label}`}>
          <Icon name="download" size={12} /> Download
        </button>
      </figcaption>
      {error && <span className="text-danger image-figure__error" role="alert">{error}</span>}
    </figure>
  );
}
