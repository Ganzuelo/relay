import { Button } from '../../components/ui/button';
// A small markdown renderer for agent replies. Elements only, never innerHTML. The parsing follows the old
// renderer's (src/renderer/lib/markdown.tsx), which could not be reused: it brings the old icons, api() and CSS.
// Not supported yet: inline images (shown as links) and tables.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    navigator.clipboard.writeText(code).then(() => setCopied('copied'), () => setCopied('failed'));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied('idle'), 2000);
  };
  return (
    <div className="my-3 overflow-hidden rounded-md border bg-muted first:mt-0 last:mb-0">
      <div className="flex h-8 items-center justify-between border-b pl-3 pr-1 text-xs text-muted-foreground">
        <span className="font-mono">{lang}</span>
        <Button variant="ghost" size="default" type="button" onClick={copy} aria-label={copied === 'idle' ? `Copy ${lang ? `${lang} ` : ''}code` : undefined}
          className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 hover:bg-accent hover:text-foreground">
          {copied === 'copied' ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
          {copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Couldn’t copy' : 'Copy'}
        </Button>
      </div>
      {/* Wraps by CSS only, so copied text gets no extra line breaks. */}
      <pre className="overflow-x-auto whitespace-pre-wrap break-words p-3 font-mono text-[12px] leading-relaxed"><code>{code}</code></pre>
      <span role="status" className="sr-only">{copied === 'copied' ? 'Copied to clipboard' : copied === 'failed' ? 'Couldn’t copy. Select the text and copy it instead.' : ''}</span>
    </div>
  );
}

function Link({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer" className="font-medium underline decoration-muted-foreground underline-offset-2 hover:decoration-foreground">{children}</a>;
}

/** Bare http(s) URLs in plain text as links. Trailing punctuation stays outside the link. */
export function linkify(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /https?:\/\/[^\s<]+[^\s<.,;:!?)\]]/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(<Link key={`${key}-u${i++}`} href={m[0]}>{m[0]}</Link>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const inlineCode = 'rounded-sm bg-muted px-1 py-px font-mono text-[0.9em]';

function inline(text: string, key = 0): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\))|(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]])/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${i++}`;
    if (m[1]) out.push(<Link key={k} href={m[3]}>{m[2] || m[3]}</Link>);
    else if (m[4]) out.push(<code key={k} className={inlineCode}>{m[4].slice(1, -1)}</code>);
    else if (m[5]) out.push(<strong key={k} className="font-semibold">{inline(m[5].slice(2, -2), i)}</strong>);
    else if (m[6]) out.push(<em key={k}>{inline(m[6].slice(1, -1), i)}</em>);
    else if (m[7]) out.push(<Link key={k} href={m[8]}>{m[7].slice(1, m[7].indexOf(']'))}</Link>);
    else if (m[9]) out.push(<Link key={k} href={m[9]}>{m[9]}</Link>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const LIST_ITEM = /^\s*([-*•]|\d+[.)])\s+/;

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
    } else if (LIST_ITEM.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (i < lines.length && LIST_ITEM.test(lines[i])) items.push(lines[i++].replace(LIST_ITEM, ''));
      const List = ordered ? 'ol' : 'ul';
      blocks.push(<List key={key++} className={ordered ? 'my-2 list-decimal pl-6 first:mt-0 last:mb-0' : 'my-2 list-disc pl-5 first:mt-0 last:mb-0'}>
        {items.map((t, j) => <li key={j} className="my-0.5 pl-0.5">{inline(t, j)}</li>)}
      </List>);
    } else if (/^#{1,6}\s/.test(line)) {
      blocks.push(<p key={key++} className="mb-1 mt-4 font-semibold first:mt-0">{inline(line.replace(/^#+\s/, ''))}</p>);
      i++;
    } else if (!line.trim()) {
      i++;
    } else {
      const para: string[] = [];
      while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*([-*•]|\d+[.)])\s+)/.test(lines[i])) para.push(lines[i++]);
      blocks.push(<p key={key++} className="my-2 first:mt-0 last:mb-0">{para.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l, j)}</Fragment>)}</p>);
    }
  }
  return <>{blocks}</>;
}
