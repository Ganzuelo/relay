import { useEffect, useRef, type ReactNode } from 'react';

export function Modal({ children, onClose, className, ariaLabel }: { children: ReactNode; onClose(): void; className?: string; ariaLabel: string }) {
  const scrim = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.menu')) return;
      // Only the topmost dialog closes when several are stacked (e.g. a skill opened from the browser).
      const all = document.querySelectorAll('.scrim');
      if (all[all.length - 1] === scrim.current) onClose();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div ref={scrim} className="scrim" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={'modal ' + (className ?? '')} role="dialog" aria-label={ariaLabel}>{children}</div>
    </div>
  );
}
