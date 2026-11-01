// Minimal markdown → React renderer for message bubbles. Produces elements only (no innerHTML).
// Markdown images and bare image URLs render inline (with a Download button), not as links: when an
// agent answers with a generated image link, the user sees the image. Downloads go through the main
// process, which validates the link and the bytes before saving (see main/image.ts).
// Fenced blocks wrap inside the bubble (CSS only, so copied text gets no extra line breaks) and have
// their own Copy button, which copies the block's source text exactly.
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { isImageUrl } from '../../shared/image';
import { clipboardWriter, createCopyController, type CopyState } from './copyFeedback';
import { api, Icon } from './ui';

const COPY_TEXT: Record<CopyState, string> = { idle: 'Copy', copied: 'Copied', failed: 'Couldn\'t copy' };
const COPY_ICON = { idle: 'copy', copied: 'check', failed: 'circle-alert' } as const;

export function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [state, setState] = useState<CopyState>('idle');
  const [controller] = useState(() => createCopyController({ write: clipboardWriter(), onChange: setState }));
  useEffect(() => () => controller.dispose(), [controller]);
  const what = lang ? `${lang} block` : 'block';
  return (
    <div className="md-code">
      <div className="md-code__bar">
        <span className="md-code__lang">{lang}</span>
        <button type="button" className={'text-button md-code__copy' + (state === 'failed' ? ' text-button--danger' : '')} aria-label={state === 'idle' ? `Copy ${what}` : COPY_TEXT[state]} onClick={() => void controller.copy(code)}>
          <Icon name={COPY_ICON[state]} size={12} /> {COPY_TEXT[state]}
        </button>
      </div>
      <pre><code>{code}</code></pre>
      <span className="md-code__status" role="status">{state === 'copied' ? 'Copied to clipboard' : state === 'failed' ? 'Couldn\'t copy to the clipboard. Select the text and copy it instead.' : ''}</span>
    </div>
  );
}

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function MarkdownImage({ src, alt }: { src: string; alt: string }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const download = async () => {
    setBusy(true); setError('');
    try { await api().downloadImageUrl(src); } catch (e) { setError(cleanError(e)); } finally { setBusy(false); }
  };
  if (failed) return (
    <span className="md-image md-image--failed">
      <span className="md-image__state"><Icon name="circle-alert" size={14} /><span>{alt ? `“${alt}” couldn't be loaded.` : 'This image couldn\'t be loaded.'}</span><a href={src} target="_blank" rel="noreferrer">Open link</a></span>
      <span className="md-image__bar">
        <button type="button" className="text-button md-image__download" disabled={busy} onClick={download} aria-label={`Download ${alt || 'image'}`}>
          <Icon name="download" size={12} /> Download
        </button>
      </span>
      {error && <span className="text-danger md-image__error" role="alert">{error}</span>}
    </span>
  );
  return (
    <span className="md-image">
      <img className="md-image__img" src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} />
      <span className="md-image__bar">
        {alt && <span className="md-image__alt">{alt}</span>}
        <button type="button" className="text-button md-image__download" disabled={busy} onClick={download} aria-label={`Download ${alt || 'image'}`}>
          <Icon name="download" size={12} /> Download
        </button>
      </span>
      {error && <span className="text-danger md-image__error" role="alert">{error}</span>}
    </span>
  );
}

/** A web link: a globe, then the label in heavier link ink. Used in agent replies and user bubbles. */
export function WebLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="md-link" href={href} target="_blank" rel="noreferrer"><Icon name="globe" size={12} className="md-link__icon" />{children}</a>;
}

/** Bare http(s) URLs in plain text, turned into links (same trailing-punctuation rule as `inline`). */
export function linkify(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /https?:\/\/[^\s<]+[^\s<.,;:!?)\]]/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(<WebLink key={`${key}-u${i++}`} href={m[0]}>{m[0]}</WebLink>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function inline(text: string, key = 0): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\))|(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]])/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${i++}`;
    if (m[1]) out.push(<MarkdownImage key={k} src={m[3]} alt={m[2]} />);
    else if (m[4]) out.push(<code key={k}>{m[4].slice(1, -1)}</code>);
    else if (m[5]) out.push(<strong key={k}>{inline(m[5].slice(2, -2), i)}</strong>);
    else if (m[6]) out.push(<em key={k}>{inline(m[6].slice(1, -1), i)}</em>);
    else if (m[7]) out.push(isImageUrl(m[8]) ? <MarkdownImage key={k} src={m[8]} alt={m[7].slice(1, m[7].indexOf(']'))} /> : <WebLink key={k} href={m[8]}>{m[7].slice(1, m[7].indexOf(']'))}</WebLink>);
    else if (m[9]) out.push(isImageUrl(m[9]) ? <MarkdownImage key={k} src={m[9]} alt="" /> : <WebLink key={k} href={m[9]}>{m[9]}</WebLink>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0, key = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim().split(/\s+/)[0];
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i++;
      blocks.push(<CodeBlock key={key++} code={body.join('\n')} lang={lang} />);
    } else if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, ''));
      const List = ordered ? 'ol' : 'ul';
      blocks.push(<List key={key++}>{items.map((t, j) => <li key={j}>{inline(t, j)}</li>)}</List>);
    } else if (/^#{1,6}\s/.test(line)) {
      blocks.push(<p key={key++} className="md-heading">{inline(line.replace(/^#+\s/, ''))}</p>);
      i++;
    } else if (!line.trim()) {
      i++;
    } else {
      const para: string[] = [];
      while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*([-*•]|\d+[.)])\s+)/.test(lines[i])) para.push(lines[i++]);
      blocks.push(<p key={key++}>{para.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l, j)}</Fragment>)}</p>);
    }
  }
  return <>{blocks}</>;
}
