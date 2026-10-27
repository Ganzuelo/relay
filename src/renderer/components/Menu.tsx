import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from '../lib/ui';

export type MenuItem =
  | { separator: true }
  | { heading: string }
  | { search: true; value: string; placeholder: string; onChange(value: string): void }
  | { icon?: IconName; leading?: ReactNode; label: string; sub?: string; trailing?: ReactNode; chevron?: boolean; disabled?: boolean; hint?: string; danger?: boolean; onSelect?: () => void };

/** Menus that take keyboard focus and arrow keys (pickers and right-click menus). */
const KEYBOARD_MENUS = new Set(['role-menu', 'model-menu', 'context-menu', 'assignee-menu', 'branch-menu']);

interface Props {
  anchor: HTMLElement;
  items: MenuItem[];
  placement: 'above-start' | 'below-start' | 'below-center' | 'below-end' | 'panel-center';
  /** Right-click menus open at the pointer (viewport coordinates) instead of beside the anchor. */
  point?: { x: number; y: number };
  width?: number;
  className?: string;
  onClose(): void;
}

export function Menu({ anchor, items, placement, point, width, className, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const panel = placement === 'panel-center' ? anchor.closest('aside') : null;
    const position = () => {
      const a = anchor.getBoundingClientRect();
      const menu = ref.current!;
      const w = menu.offsetWidth, h = menu.offsetHeight;
      const p = panel?.getBoundingClientRect();
      const left = point ? (point.x + w > innerWidth - 8 ? point.x - w : point.x)
        : p ? p.left + (p.width - w) / 2 : placement === 'below-end' ? a.right - w : placement === 'below-center' ? a.left + (a.width - w) / 2 : a.left;
      const top = point ? (point.y + h > innerHeight - 8 ? point.y - h : point.y)
        : p ? p.top + (p.height - h) / 2 : placement === 'above-start' ? a.top - h - 6 : a.bottom + 6;
      setPos({ left: Math.max(8, Math.min(left, innerWidth - w - 8)), top: Math.max(8, Math.min(top, innerHeight - h - 8)) });
    };
    position();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [anchor, placement, point?.x, point?.y, width, items.length]);

  useEffect(() => { if (className && KEYBOARD_MENUS.has(className)) ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, [anchor, className]);

  useEffect(() => {
    // A right-click menu closes on any outside press, including on its own anchor (a new right-click reopens it).
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && (point || !anchor.contains(e.target as Node))) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [anchor, point, onClose]);

  return (
    <div ref={ref} className={['menu', className].filter(Boolean).join(' ')} role="menu" onKeyDown={e => {
      if (!className || !KEYBOARD_MENUS.has(className)) return;
      const buttons = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        buttons[(index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
      if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); buttons[e.key === 'Home' ? 0 : buttons.length - 1]?.focus(); }
      if (e.key === 'Tab') onClose();
    }} onContextMenu={e => e.preventDefault()} style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width }}>
      {items.map((item, i) => {
        if ('separator' in item) return <div key={i} className="menu__separator" />;
        if ('heading' in item) return <div key={i} className="menu__heading">{item.heading}</div>;
        if ('search' in item) return (
          <label key={i} className="menu__search">
            <input value={item.value} placeholder={item.placeholder} aria-label={item.placeholder} spellCheck={false}
              onChange={e => item.onChange(e.target.value)} onKeyDown={e => e.stopPropagation()} />
          </label>
        );
        return (
          <button type="button" key={i} role="menuitem" className={'menu__item' + (item.danger ? ' is-danger' : '')} aria-label={item.label} disabled={item.disabled} title={item.hint}
            onClick={() => { item.onSelect?.(); onClose(); }}>
            {item.icon && <Icon name={item.icon} size={14} className="menu__icon" />}
            {item.leading}
            <span className="menu__label">{item.label}{item.sub && <span className="menu__sub">{item.sub}</span>}</span>
            {item.trailing && <span className="menu__trailing">{item.trailing}</span>}
            {item.chevron && <Icon name="chevron-right" size={12} className="menu__chevron" />}
          </button>
        );
      })}
    </div>
  );
}
