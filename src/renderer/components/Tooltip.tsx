import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** Wait before the first tooltip opens; once one has been open, moving to a neighbor opens it at once (shadcn/Radix "skip delay"). */
const OPEN_DELAY_MS = 450;
const SKIP_DELAY_MS = 300;
const GAP = 6;
const EDGE = 8;

type Side = 'top' | 'bottom';
interface Tip { el: HTMLElement; text: string }

/**
 * Tooltips styled after shadcn's, for elements that opt in with `data-tooltip` (sidebar tools and the like); every
 * other `title` keeps the native tooltip. The text is the element's `title`: on mouse hover it moves aside (so the
 * native tooltip stays hidden) and comes back on leave, so markup and tests keep using plain `title`. Keyboard focus
 * shows the same bubble without touching the title, which keeps the accessible description intact for screen readers.
 * `data-tooltip="bottom"` prefers below the trigger.
 */
export function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const tipRef = useRef<Tip | null>(null);
  tipRef.current = tip;

  useEffect(() => {
    let timer = 0;
    let closedAt = 0;
    let hovered: HTMLElement | null = null;
    let watcher: MutationObserver | null = null;

    // Hands the stashed title back to the element; React and tests see `title` again.
    const release = () => {
      watcher?.disconnect(); watcher = null;
      if (hovered?.dataset.tooltipTitle !== undefined) {
        if (!hovered.hasAttribute('title')) hovered.setAttribute('title', hovered.dataset.tooltipTitle);
        delete hovered.dataset.tooltipTitle;
      }
      hovered = null;
    };
    const close = () => {
      window.clearTimeout(timer);
      if (tipRef.current) closedAt = performance.now();
      setTip(null);
    };
    const open = (el: HTMLElement, text: string) => {
      window.clearTimeout(timer);
      if (!text.trim()) return close();
      const now = tipRef.current || performance.now() - closedAt < SKIP_DELAY_MS;
      if (now) setTip({ el, text });
      else timer = window.setTimeout(() => el.isConnected && setTip({ el, text }), OPEN_DELAY_MS);
    };

    const over = (e: MouseEvent) => {
      const el = (e.target as Element).closest?.<HTMLElement>('[data-tooltip]');
      if (!el || el === hovered) return;
      release();
      if (!el.title && el.dataset.tooltipTitle === undefined) return close();
      hovered = el;
      el.dataset.tooltipTitle = el.title;
      el.removeAttribute('title');
      // A re-render can set a new title while the pointer rests here: stash it again and follow the new text.
      watcher = new MutationObserver(() => {
        if (!el.hasAttribute('title')) return;
        el.dataset.tooltipTitle = el.title;
        el.removeAttribute('title');
        if (tipRef.current?.el === el) setTip({ el, text: el.dataset.tooltipTitle });
      });
      watcher.observe(el, { attributes: true, attributeFilter: ['title'] });
      open(el, el.dataset.tooltipTitle);
    };
    const out = (e: MouseEvent) => {
      if (!hovered || (e.relatedTarget instanceof Node && hovered.contains(e.relatedTarget))) return;
      release();
      close();
    };
    const focus = (e: FocusEvent) => {
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (!el?.title || !el.matches('[data-tooltip]:focus-visible')) return;
      open(el, el.title);
    };
    const blur = () => { if (!hovered) close(); };
    const dismiss = () => close();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };

    document.addEventListener('mouseover', over);
    document.addEventListener('mouseout', out);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', blur);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('wheel', dismiss, { capture: true, passive: true });
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', dismiss);
    return () => {
      window.clearTimeout(timer);
      release();
      document.removeEventListener('mouseover', over);
      document.removeEventListener('mouseout', out);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', blur);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('wheel', dismiss, { capture: true });
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', dismiss);
    };
  }, []);

  return tip ? createPortal(<TooltipBubble tip={tip} onGone={() => setTip(null)} />, document.body) : null;
}

function TooltipBubble({ tip, onGone }: { tip: Tip; onGone(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; arrow: number; side: Side } | null>(null);
  const gone = useRef(onGone);
  gone.current = onGone;

  useLayoutEffect(() => {
    let frame = 0;
    let last = '';
    // Follows the trigger every frame while open, so layout shifts and scrolling never strand the bubble.
    const place = () => {
      if (!tip.el.isConnected) return gone.current();
      const a = tip.el.getBoundingClientRect();
      const bubble = ref.current!;
      const w = bubble.offsetWidth, h = bubble.offsetHeight;
      const key = `${a.left},${a.top},${a.width},${a.height},${w},${h}`;
      if (key !== last) {
        last = key;
        const prefer: Side = tip.el.dataset.tooltip === 'bottom' ? 'bottom' : 'top';
        const fitsTop = a.top - h - GAP >= EDGE, fitsBottom = a.bottom + h + GAP <= innerHeight - EDGE;
        const side: Side = prefer === 'top' ? (fitsTop || !fitsBottom ? 'top' : 'bottom') : (fitsBottom || !fitsTop ? 'bottom' : 'top');
        const center = a.left + a.width / 2;
        const left = Math.max(EDGE, Math.min(center - w / 2, innerWidth - w - EDGE));
        setPos({ left, top: side === 'top' ? a.top - h - GAP : a.bottom + GAP, arrow: Math.max(10, Math.min(center - left, w - 10)), side });
      }
      frame = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(frame);
  }, [tip]);

  return (
    <div ref={ref} className="tooltip" role="tooltip" data-side={pos?.side ?? 'top'}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? undefined : 'hidden' }}>
      {tip.text}
      <span className="tooltip__arrow" style={{ left: pos?.arrow }} aria-hidden />
    </div>
  );
}
