import { useState, type ReactNode } from 'react';
import { Icon } from '../lib/ui';
import { Menu } from './Menu';

/** Grok Bot's settings combobox: a compact button that opens a menu of options. */
/** `leading` (e.g. an avatar) and `sub` (a muted second label) show in the menu only. */
export type SelectOption<T extends string = string> = { value: T; label: string; disabled?: boolean; hint?: string; leading?: ReactNode; sub?: string };

export function Select<T extends string>({ value, options, onChange, disabled, ariaLabel, menuClassName }: {
  value: T; options: SelectOption<T>[]; onChange(v: T): void; disabled?: boolean; ariaLabel: string; menuClassName?: string;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const current = options.find(o => o.value === value);
  return (
    <>
      <button type="button" className="combo" role="combobox" aria-label={ariaLabel} aria-expanded={!!anchor} disabled={disabled} onClick={e => setAnchor(e.currentTarget)}>
        <span className="combo__value">{current?.label ?? value}</span>
        <Icon name="chevron-down" size={12} />
      </button>
      {anchor && !disabled && (
        <Menu anchor={anchor} placement="below-end" className={menuClassName} onClose={() => { setAnchor(null); anchor.focus(); }}
          items={options.map(o => ({ label: o.label, leading: o.leading, sub: o.sub, disabled: o.disabled, hint: o.hint, trailing: o.value === value ? '✓' : menuClassName ? undefined : o.hint, onSelect: () => onChange(o.value) }))} />
      )}
    </>
  );
}

export function Toggle({ checked, onChange, ariaLabel }: { checked: boolean; onChange(v: boolean): void; ariaLabel: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={ariaLabel} className={'switch' + (checked ? ' is-on' : '')} onClick={() => onChange(!checked)}>
      <span className="switch__thumb" />
    </button>
  );
}
