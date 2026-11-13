// Form fields shared by New agent and agent Details. Choices are real radio inputs inside their labels, so the whole
// row is the click target and the keyboard moves through a group with the arrow keys.
import { useEffect, useState, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { AVATAR_COLORS, PERMISSION_OPTIONS, RUNTIME_INFO, type ModelListResult, type PermissionMode, type RuntimeKind } from '../../../shared/types';
import { relay } from '../../bridge';
import { ghostButton, textField } from '../../components/controls';
import { agentColor } from '../../components/identity';
import { cn } from '../../lib/cn';
import { errorText } from '../conversation/errors';
import { RUNTIMES, runtimeReady, type Connections } from './runtime';

/** A selectable row: the look NewTask uses for its agent list. */
export const choiceRow = 'flex cursor-pointer items-start gap-3 rounded-sm border px-3 py-2.5 has-checked:border-ring has-checked:bg-accent has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring has-disabled:cursor-default';
export const legend = 'mb-1.5 text-[13px] font-medium';
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

export function FieldError({ id, children }: { id: string; children?: string }) {
  return children ? <p id={id} role="alert" className="text-[13px] text-danger">{children}</p> : null;
}

/** A bordered pill beside a choice's title. */
export function Badge({ children }: { children: ReactNode }) {
  return <span className="shrink-0 rounded-full border px-2 py-px text-[11px] font-normal text-muted-foreground">{children}</span>;
}

export function RuntimeField({ id, connections, value, disabled, describedBy, onChange }: {
  id: string; connections: Connections; value?: RuntimeKind; disabled?: boolean; describedBy?: string; onChange(runtime: RuntimeKind): void;
}) {
  const anyReady = RUNTIMES.some(k => runtimeReady(connections, k).ok);
  return (
    <fieldset className="flex flex-col" aria-describedby={describedBy}>
      <legend className={legend}>What runs it</legend>
      {!anyReady && <p className="mb-2 text-[13px] text-muted-foreground">Nothing that runs agents is set up yet. Sign in or install a runtime in the current app, then come back.</p>}
      <div className="flex flex-col gap-1">
        {RUNTIMES.map(k => {
          const info = RUNTIME_INFO[k];
          const ready = runtimeReady(connections, k);
          return (
            <label key={k} className={cn(choiceRow, (!ready.ok || disabled) && 'opacity-60')}>
              <input type="radio" name={`${id}-runtime`} value={k} checked={value === k} disabled={disabled || !ready.ok} className="sr-only" onChange={() => onChange(k)} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-[13px] font-medium">{info.title}<Badge>{info.kind === 'agent' ? 'Local agent' : 'Chat'}</Badge></span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{info.description}</span>
                <span className={cn('mt-1 block text-xs', ready.ok ? 'text-muted-foreground' : 'text-foreground')}>{ready.ok ? 'Ready' : `Not available: ${ready.detail}`}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** The models a runtime offers, from the main process. Key it by connectionKey so a slow list can't land on another runtime. */
export function ModelField({ id, runtime, value, disabled, defaultLabel = 'Default', defaultHint = 'Uses the runtime’s own default.', onChange }: {
  id: string; runtime: RuntimeKind; value?: string; disabled?: boolean; defaultLabel?: string; defaultHint?: string; onChange(model: string | undefined): void;
}) {
  const [result, setResult] = useState<ModelListResult>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setResult(undefined);
    relay().listModels(runtime).then(r => { if (live) setResult(r); }, e => { if (live) setResult({ ok: false, models: [], detail: errorText(e) || 'Couldn’t load models.' }); });
    return () => { live = false; };
  }, [runtime, attempt]);

  // A saved alias (for example "opus") shows as the model it names. A saved model the list no longer has stays choosable.
  const options = (result?.models ?? []).map(m => ({ value: value && m.aliases?.includes(value) ? value : m.value, label: m.label, description: m.description }));
  if (value && !options.some(o => o.value === value)) options.push({ value, label: `${value} (saved)`, description: 'Your saved model. It isn’t in the current list.' });
  const chosen = options.find(o => o.value === value);
  const failed = result && (!result.ok || !result.models.length);

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`${id}-model`} className="text-[13px] font-medium">Model</label>
      <select id={`${id}-model`} className={textField} value={value ?? ''} disabled={disabled || !result} aria-describedby={`${id}-model-hint`}
        onChange={e => onChange(e.target.value || undefined)}>
        <option value="">{defaultLabel}</option>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <div id={`${id}-model-hint`} role="status" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {!result ? 'Loading models…'
          : failed ? <><span className="min-w-0 flex-1">{result.detail || 'No models available.'}</span>
            <button type="button" className={cn(ghostButton, 'h-7.5')} onClick={() => setAttempt(n => n + 1)}><RotateCcw aria-hidden className="size-3.5" />Retry</button></>
          : chosen?.description ?? (value ? '' : defaultHint)}
      </div>
    </div>
  );
}

export function PermissionField({ id, value, disabled, describedBy, onChange }: {
  id: string; value: PermissionMode; disabled?: boolean; describedBy?: string; onChange(mode: PermissionMode): void;
}) {
  return (
    <fieldset className="flex flex-col" aria-describedby={describedBy}>
      <legend className={legend}>Permission mode</legend>
      <div className="flex flex-col gap-1">
        {PERMISSION_OPTIONS.map(o => (
          <label key={o.value} className={cn(choiceRow, 'items-center', disabled && 'opacity-60')}>
            <input type="radio" name={`${id}-permissions`} value={o.value} checked={value === o.value} disabled={disabled} className="sr-only" onChange={() => onChange(o.value)} />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium">{o.label}</span>
              <span className="block text-xs text-muted-foreground">{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The named avatar colors. An agent saved with a custom `#rrggbb` keeps it as an extra choice. */
export function ColorField({ id, value, disabled, describedBy, onChange }: {
  id: string; value: string; disabled?: boolean; describedBy?: string; onChange(color: string): void;
}) {
  const colors: string[] = [...AVATAR_COLORS];
  if (!colors.includes(value)) colors.push(value);
  return (
    <fieldset className="flex flex-col" aria-describedby={describedBy}>
      <legend className={legend}>Color</legend>
      <div className="flex flex-wrap gap-1.5">
        {colors.map(color => (
          <label key={color} className={cn('inline-flex cursor-pointer items-center gap-2 rounded-full border py-1 pl-1.5 pr-3 text-[13px] has-checked:border-ring has-checked:bg-accent has-checked:font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring', disabled && 'cursor-default opacity-60')}>
            <input type="radio" name={`${id}-color`} value={color} checked={value === color} disabled={disabled} className="sr-only" onChange={() => onChange(color)} />
            <span aria-hidden className="size-4 rounded-full" style={{ background: agentColor(color) }} />
            {color.startsWith('#') ? `Custom (${color})` : capital(color)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
