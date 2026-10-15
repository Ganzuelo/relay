import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

const DURATION_MS = 260;
const EASING = 'cubic-bezier(0.2, 0, 0, 1)';

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Slides the container's `[data-reorder-key]` children from where they were to where they are now
 * whenever a render moves them (FLIP). A row caught mid-slide continues from where it appears on screen.
 */
export function useReorderAnimation(container: RefObject<HTMLElement | null>) {
  const tops = useRef(new Map<string, number>());
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const cancel = () => { for (const el of container.current?.querySelectorAll('[data-reorder-key]') ?? []) el.getAnimations().forEach(a => a.cancel()); };
    const changed = () => { if (media.matches) cancel(); };
    media.addEventListener('change', changed);
    return () => { media.removeEventListener('change', changed); cancel(); };
  }, [container]);

  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const prev = tops.current;
    const next = new Map<string, number>();
    const animate = prev.size > 0 && !reducedMotion();
    for (const el of root.querySelectorAll<HTMLElement>(':scope > [data-reorder-key]')) {
      const key = el.dataset.reorderKey!;
      const top = el.offsetTop; // Layout position; unaffected by a running slide's transform.
      next.set(key, top);
      const was = prev.get(key);
      if (!animate || was === undefined || was === top) continue;
      // Where the row is drawn right now, relative to its old layout spot, if a previous slide is still running.
      const running = el.getAnimations();
      const drawnShift = running.length ? el.getBoundingClientRect().top : 0;
      running.forEach(a => a.cancel());
      const shift = running.length ? drawnShift - el.getBoundingClientRect().top : 0;
      const dy = running.length ? shift : was - top;
      el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: DURATION_MS, easing: EASING });
    }
    tops.current = next;
  });
}
