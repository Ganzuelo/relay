import { Input } from '../../components/ui/input';
// The building blocks of every settings section. Each control shows the stored value (read with useApp by the
// caller), so a change made elsewhere shows up; while a save is in flight it shows the value being saved, and a
// failed save drops back to the stored value with the reason underneath.
import { useId, useRef, useState, type ReactNode } from 'react';
import type { Settings } from '../../../shared/types';
import { relay } from '../../bridge';
import { Switch, textField } from '../../components/controls';
import { cn } from '../../lib/cn';
import { errorText } from '../conversation/errors';
import { choiceRow, legend } from '../agents/fields';
import { RadioChoice, RadioGroup } from '../../components/ui/radio-group';

export const saveSettings = (patch: Partial<Settings>) => relay().updateSettings(patch);

/**
 * Runs a save, remembering the value being saved (so the control moves at once) and why it failed. Controls stay
 * enabled while saving, since disabling one drops keyboard focus (arrowing through radios would lose its place);
 * the latest choice wins instead.
 */
export function useSaver<T>(save: (value: T) => Promise<unknown>) {
  const [pending, setPending] = useState<{ value: T }>();
  const [error, setError] = useState('');
  const latest = useRef(0);
  const run = async (value: T) => {
    const turn = ++latest.current;
    setPending({ value }); setError('');
    try { await save(value); return true; }
    catch (e) { if (turn === latest.current) setError(errorText(e)); return false; }
    finally { if (turn === latest.current) setPending(undefined); }
  };
  return { pending, error, run };
}

export function Alert({ id, children, className }: { id?: string; children?: string; className?: string }) {
  return children ? <p id={id} role="alert" className={cn('text-[13px] text-danger', className)}>{children}</p> : null;
}

/** A section's page heading with an action on its right, for sections that set `ownHeading`. */
export function SectionHeading({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-4">
      <h2 className="text-lg font-semibold">{title}</h2>
      {action}
    </div>
  );
}

/** Rows inside a Card, divided by rules. */
export function Rows({ children }: { children: ReactNode }) {
  return <div className="divide-y">{children}</div>;
}

/** A labelled row: title and hint on the left, the control on the right, anything wider underneath. */
export function Row({ title, hint, hintId, control, error, errorId, children }: {
  title: ReactNode; hint?: ReactNode; hintId?: string; control?: ReactNode; error?: string; errorId?: string; children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2.5 px-4 py-3.5">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium">{title}</div>
          {hint && <p id={hintId} className="mt-0.5 max-w-prose text-xs leading-normal text-muted-foreground">{hint}</p>}
        </div>
        {control && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{control}</div>}
      </div>
      {children}
      <Alert id={errorId}>{error}</Alert>
    </div>
  );
}

/** A switch that saves on change. `extra` sits before the switch (a Preview button, say). */
export function SwitchRow({ title, hint, on, extra, onSave }: { title: string; hint?: ReactNode; on: boolean; extra?: ReactNode; onSave(next: boolean): Promise<unknown> }) {
  const id = useId();
  const { pending, error, run } = useSaver(onSave);
  const described = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <Row title={title} hint={hint} hintId={`${id}-hint`} error={error} errorId={`${id}-error`}
      control={<>{extra}<Switch on={pending ? pending.value : on} label={title} describedBy={described} onChange={next => void run(next)} /></>} />
  );
}

export interface Choice<T extends string> { value: T; label: string; hint?: string; leading?: ReactNode }

/** Shadcn radio choices that save on change. `columns` lays short choices side by side. */
export function ChoiceRow<T extends string>({ title, hint, value, choices, columns, onSave }: {
  title: string; hint?: ReactNode; value: T | undefined; choices: Choice<T>[]; columns?: boolean; onSave(next: T): Promise<unknown>;
}) {
  const id = useId();
  const { pending, error, run } = useSaver(onSave);
  const shown = pending ? pending.value : value;
  return (
    <div className="px-4 py-3.5">
      <fieldset aria-describedby={[hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined}>
        <legend className={cn(legend, 'mb-0')}>{title}</legend>
        {hint && <p id={`${id}-hint`} className="mt-0.5 max-w-prose text-xs leading-normal text-muted-foreground">{hint}</p>}
        <RadioGroup aria-label={title} value={shown ?? ''} onValueChange={next => void run(next as T)} className={cn('mt-2.5 gap-1.5', columns ? 'grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))]' : 'flex flex-col')}>
          {choices.map(c => (
            <RadioChoice key={c.value} value={c.value} className={cn(choiceRow, 'items-center')}>
              {c.leading}
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium">{c.label}</span>
                {c.hint && <span className="block text-xs text-muted-foreground">{c.hint}</span>}
              </span>
            </RadioChoice>
          ))}
        </RadioGroup>
      </fieldset>
      <Alert id={`${id}-error`} className="mt-2">{error}</Alert>
    </div>
  );
}

/**
 * A text field that saves on blur or Enter, as the old Settings did; Escape puts the stored value back.
 * `validate` returns a message for a value that shouldn't be sent.
 */
export function TextRow({ title, hint, value, placeholder, maxLength, validate, onSave }: {
  title: string; hint?: ReactNode; value: string; placeholder?: string; maxLength?: number; validate?(next: string): string | undefined; onSave(next: string): Promise<unknown>;
}) {
  const id = useId();
  // null shows the stored value; a string is what the user is typing or what is being saved.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const cancelled = useRef(false);

  const commit = async () => {
    if (cancelled.current || draft === null) { cancelled.current = false; setDraft(null); return; }
    const next = draft.trim();
    if (next === value) { setDraft(null); return; }
    const problem = validate?.(next);
    if (problem) { setError(problem); setDraft(null); return; }
    setSaving(true); setError('');
    try { await onSave(next); }
    catch (e) { setError(errorText(e)); }
    finally { setDraft(null); setSaving(false); }
  };

  const described = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3.5">
      <label htmlFor={`${id}-input`} className="text-[13px] font-medium">{title}</label>
      <Input id={`${id}-input`} className={textField} value={draft ?? value} placeholder={placeholder} maxLength={maxLength} readOnly={saving}
        autoComplete="off" spellCheck={false} aria-invalid={!!error} aria-describedby={described}
        onChange={e => { setDraft(e.target.value); setError(''); }}
        onBlur={() => void commit()}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') { cancelled.current = true; e.currentTarget.blur(); }
        }} />
      {hint && <p id={`${id}-hint`} className="max-w-prose text-xs leading-normal text-muted-foreground">{hint}</p>}
      <Alert id={`${id}-error`}>{error}</Alert>
    </div>
  );
}
