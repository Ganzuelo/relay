import { useState, type ReactNode } from 'react';
import { Icon } from '../lib/ui';
import { Menu } from './Menu';

/** Grok Bot's settings combobox: a compact button that opens a menu of options. */
/** `leading` (e.g. an avatar) and `sub` (a muted second label) show in the menu. `showLeading` also puts the icon on the closed button. */
export type SelectOption<T extends string = string> = { value: T; label: string; disabled?: boolean; hint?: string; leading?: ReactNode; sub?: string };

export function Select<T extends string>({ value, options, onChange, disabled, ariaLabel, menuClassName, placeholder, showLeading }: {
  value: T; options: SelectOption<T>[]; onChange(v: T): void; disabled?: boolean; ariaLabel: string; menuClassName?: string;
  /** Shown, with no icon, when `value` is not one of the options. */
  placeholder?: string;
  showLeading?: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const current = options.find(o => o.value === value);
  return (
    <>
      <button type="button" className="combo" role="combobox" aria-label={ariaLabel} aria-expanded={!!anchor} disabled={disabled} onClick={e => setAnchor(e.currentTarget)}>
        <span className={'combo__value' + (current ? '' : ' is-placeholder')}>
          {showLeading && current?.leading && <span className="combo__leading">{current.leading}</span>}
          {current?.label ?? placeholder ?? value}
        </span>
        <Icon name="chevron-down" size={12} />
      </button>
      {anchor && !disabled && (
        <Menu anchor={anchor} placement="below-end" className={menuClassName} onClose={() => { setAnchor(null); anchor.focus(); }}
          items={options.map(o => ({ label: o.label, leading: o.leading, sub: o.sub, disabled: o.disabled, hint: o.hint, trailing: o.value === value ? '✓' : menuClassName ? undefined : o.hint, onSelect: () => onChange(o.value) }))} />
      )}
    </>
  );
}

export function Toggle({ checked, onChange, ariaLabel, disabled }: { checked: boolean; onChange(v: boolean): void; ariaLabel: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={ariaLabel} disabled={disabled} className={'switch' + (checked ? ' is-on' : '')} onClick={() => onChange(!checked)}>
      <span className="switch__thumb" />
    </button>
  );
}

/** A tinted status banner: an icon, a short title, and optional detail underneath. */
export type CalloutTone = 'neutral' | 'success' | 'warn' | 'danger';
const CALLOUT_ICONS = { neutral: 'info', success: 'circle-check', warn: 'circle-alert', danger: 'circle-alert' } as const;

export function Callout({ tone, title, children }: { tone: CalloutTone; title: ReactNode; children?: ReactNode }) {
  return (
    <div className={'callout is-' + tone} role={tone === 'danger' || tone === 'warn' ? 'alert' : 'status'}>
      <Icon name={CALLOUT_ICONS[tone]} size={16} className="callout__icon" />
      <div className="callout__body">
        <div className="callout__title">{title}</div>
        {children && <div className="callout__detail">{children}</div>}
      </div>
    </div>
  );
}
