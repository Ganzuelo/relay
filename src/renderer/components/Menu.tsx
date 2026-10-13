import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, type IconName } from '../lib/ui';

export type MenuItem =
  | { separator: true }
  | { icon?: IconName; label: string; trailing?: string; chevron?: boolean; disabled?: boolean; hint?: string; onSelect?: () => void };

interface Props {
  anchor: HTMLElement;
  items: MenuItem[];
  placement: 'above-start' | 'below-start' | 'below-end' | 'panel-center';
  width?: number;
  className?: string;
  onClose(): void;
}

export function Menu({ anchor, items, placement, width, className, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const panel = placement === 'panel-center' ? anchor.closest('aside') : null;
    const position = () => {
      const a = anchor.getBoundingClientRect();
      const menu = ref.current!;
      const w = menu.offsetWidth, h = menu.offsetHeight;
      const p = panel?.getBoundingClientRect();
      const left = p ? p.left + (p.width - w) / 2 : placement === 'below-end' ? a.right - w : a.left;
      const top = p ? p.top + (p.height - h) / 2 : placement === 'above-start' ? a.top - h - 6 : a.bottom + 6;
      setPos({ left: Math.max(8, Math.min(left, innerWidth - w - 8)), top: Math.max(8, Math.min(top, innerHeight - h - 8)) });
    };
    position();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [anchor, placement, width, items.length]);

  useEffect(() => { if (className === 'role-menu') ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, [anchor, className]);

  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [anchor, onClose]);

  return (
    <div ref={ref} className={['menu', className].filter(Boolean).join(' ')} role="menu" onKeyDown={e => {
      if (className !== 'role-menu') return;
      const buttons = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        buttons[(index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
      if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); buttons[e.key === 'Home' ? 0 : buttons.length - 1]?.focus(); }
      if (e.key === 'Tab') onClose();
    }} style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width }}>
      {items.map((item, i) =>
        'separator' in item ? <div key={i} className="menu__separator" /> : (
          <button type="button" key={i} role="menuitem" className="menu__item" disabled={item.disabled} title={item.hint}
            onClick={() => { item.onSelect?.(); onClose(); }}>
            {item.icon && <Icon name={item.icon} size={14} className="menu__icon" />}
            <span className="menu__label">{item.label}</span>
            {item.trailing && <span className="menu__trailing">{item.trailing}</span>}
            {item.chevron && <Icon name="chevron-right" size={12} className="menu__chevron" />}
          </button>
        ))}
    </div>
  );
}
