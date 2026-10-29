// Generated audio in chat (role 'audio'): one card per generation, its takes played from Relay's local copy.
// Click to play; starting one take pauses any other on the page. Remote links never reach this view.
import { useEffect, useRef, useState } from 'react';
import type { Bot, Message } from '../../shared/types';
import { formatDuration, type AudioCard, type AudioTake } from '../../shared/audio';
import { api, Icon } from '../lib/ui';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** The one take playing in the window: starting another pauses it. */
let playing: HTMLAudioElement | null = null;

function statusLine(card: AudioCard) {
  const n = card.takes.length, ready = card.takes.filter(t => t.status === 'ready').length;
  const takes = `${n} take${n === 1 ? '' : 's'}`;
  switch (card.status) {
    case 'generating': return ready ? `${ready} of ${takes} ready` : card.takes.every(t => t.status === 'saving') ? `Saving ${takes}…` : `Generating ${takes}…`;
    case 'completed': return takes;
    case 'partial': return `${ready} of ${takes} ready`;
    case 'failed': return n === 1 ? 'Generation failed' : 'No takes could be played';
  }
}

export function AudioCardView({ message, bot }: { message: Message; bot: Bot }) {
  const card = message.audio!;
  const many = card.takes.length > 1;
  return (
    <div className="msg msg--bot msg--wide">
      <section className={`data-card audio-card is-${card.status}`} aria-label={`${card.title} from ${card.source}`}>
        <div className="ui-view__head">
          <Icon name="music" size={12} />
          <span className="ui-view__title">{card.title}</span>
          <span className="audio-card__source">· {card.source}</span>
          <span className="audio-card__status" role="status">{statusLine(card)}</span>
        </div>
        {card.text && <p className="audio-card__text" title={card.text}>“{card.text}”</p>}
        <ul className="audio-card__takes">
          {card.takes.map((t, i) => <TakeRow key={t.id} take={t} label={many ? `Take ${i + 1}` : 'Audio'} botId={bot.id} messageId={message.id} />)}
        </ul>
        {card.status === 'generating' && card.takes.some(t => t.status === 'pending') && (
          <div className="data-card__foot"><span>Waiting for {card.source}. When {bot.name} checks the status, this card updates.</span></div>
        )}
        {(card.status === 'failed' || card.status === 'partial') && (
          <div className="data-card__foot"><span>Retry downloads a take again. For a fresh link, ask {bot.name} to check the generation status; that doesn't start a new paid generation.</span></div>
        )}
      </section>
    </div>
  );
}

function TakeRow({ take: t, label, botId, messageId }: { take: AudioTake; label: string; botId: string; messageId: string }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const meta = [t.voice, t.model].filter(Boolean).join(' · ');
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(cleanError(e)); } finally { setBusy(false); }
  };
  return (
    <li className={`audio-take is-${t.status}`}>
      {t.status === 'ready' && t.fileId
        ? <Player fileId={t.fileId} label={label} duration={t.durationSecs} />
        : (
          <div className="audio-take__state">
            {t.status === 'failed' ? <Icon name="circle-alert" size={14} /> : <span className="spinner" aria-hidden="true" />}
            <span className="audio-take__label">{label}</span>
            <span className="audio-take__detail">{t.status === 'pending' ? 'Generating…' : t.status === 'saving' ? 'Saving to Relay…' : t.error || 'This take failed.'}</span>
            {t.status === 'failed' && (
              <button type="button" className="text-button" disabled={busy} onClick={() => run(() => api().retryAudioTake(botId, messageId, t.id))} aria-label={`Retry download of ${label}`}>
                <Icon name="refresh-cw" size={12} /> Retry
              </button>
            )}
          </div>
        )}
      <div className="audio-take__foot">
        {meta && <span className="audio-take__meta">{meta}</span>}
        {t.status === 'ready' && (
          <button type="button" className="text-button" disabled={busy} onClick={() => run(() => api().downloadAudioTake(botId, messageId, t.id))} aria-label={`Download ${label}`}>
            <Icon name="download" size={12} /> Download
          </button>
        )}
      </div>
      {error && <span className="text-danger audio-take__error" role="alert">{error}</span>}
    </li>
  );
}

function Player({ fileId, label, duration: hint }: { fileId: string; label: string; duration?: number }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [isPlaying, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(hint ?? 0);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => { if (playing === audio.current) playing = null; }, []);
  const toggle = () => {
    const el = audio.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => setFailed(true)); else el.pause();
  };
  const onPlay = () => {
    if (playing && playing !== audio.current) playing.pause();
    playing = audio.current; setPlaying(true);
  };
  const of = `${formatDuration(time)} of ${formatDuration(duration)}`;
  if (failed) return <div className="audio-take__state"><Icon name="circle-alert" size={14} /><span className="audio-take__label">{label}</span><span className="audio-take__detail">Relay couldn't play its saved copy of this take.</span></div>;
  return (
    <div className="audio-player">
      <audio ref={audio} src={`relay-audio://file/${fileId}`} preload="metadata"
        onPlay={onPlay} onPause={() => setPlaying(false)} onEnded={() => { setPlaying(false); setTime(0); }}
        onTimeUpdate={e => setTime(e.currentTarget.currentTime)} onError={() => setFailed(true)}
        onLoadedMetadata={e => { if (Number.isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration); }} />
      <button type="button" className="audio-player__toggle" onClick={toggle} aria-label={`${isPlaying ? 'Pause' : 'Play'} ${label}`} title={isPlaying ? 'Pause' : 'Play'}>
        <Icon name={isPlaying ? 'pause' : 'play'} size={14} />
      </button>
      <span className="audio-take__label">{label}</span>
      <input type="range" className="audio-player__seek" min={0} max={duration || 0} step={1} value={Math.min(time, duration || 0)} disabled={!duration}
        aria-label={`Seek ${label}`} aria-valuetext={of}
        onChange={e => { const el = audio.current; const v = Number(e.target.value); if (el) el.currentTime = v; setTime(v); }} />
      <span className="audio-player__time" aria-hidden="true">{formatDuration(time)} / {formatDuration(duration)}</span>
    </div>
  );
}
