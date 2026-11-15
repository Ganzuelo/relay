import { Button } from '../../components/ui/button';
// Form fields shared by New agent and agent Details. Shadcn radio groups make the whole
// choice a click target and support arrow-key navigation.
import { useEffect, useState, type ReactNode } from 'react';
import { Plus, RotateCcw } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { textField } from '../../components/controls';
import { AVATAR_COLORS, isHexColor, normalizeHex, PERMISSION_OPTIONS, RUNTIME_INFO, type ModelListResult, type PermissionMode, type RuntimeKind } from '../../../shared/types';
import { relay } from '../../bridge';
import { ghostButton } from '../../components/controls';
import { agentColor } from '../../components/identity';
import { SelectField } from '../../components/ui/select';
import { RadioChoice, RadioGroup } from '../../components/ui/radio-group';
import { Badge as BadgeControl } from '../../components/ui/badge';
import { cn } from '../../lib/cn';
import { errorText } from '../conversation/errors';
import { RUNTIMES, runtimeReady, type Connections } from './runtime';

/** A selectable row: the look NewTask uses for its agent list. */
export const choiceRow = 'flex cursor-pointer items-start gap-3 rounded-sm border px-3 py-2.5 data-[state=checked]:border-ring data-[state=checked]:bg-accent disabled:cursor-default';
export const legend = 'mb-1.5 text-[13px] font-medium';
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

export function FieldError({ id, children }: { id: string; children?: string }) {
  return children ? <p id={id} role="alert" className="text-[13px] text-danger">{children}</p> : null;
}

/** A bordered pill beside a choice's title. */
export function Badge({ children }: { children: ReactNode }) {
  return <BadgeControl className="font-normal text-muted-foreground">{children}</BadgeControl>;
}

export function RuntimeField({ id, connections, value, disabled, describedBy, onChange }: {
  id: string; connections: Connections; value?: RuntimeKind; disabled?: boolean; describedBy?: string; onChange(runtime: RuntimeKind): void;
}) {
  const anyReady = RUNTIMES.some(k => runtimeReady(connections, k).ok);
  return (
    <fieldset className="flex flex-col" aria-describedby={describedBy}>
      <legend className={legend}>What runs it</legend>
      {!anyReady && <p className="mb-2 text-[13px] text-muted-foreground">Nothing that runs agents is set up yet. Sign in or install a runtime in the current app, then come back.</p>}
      <RadioGroup aria-label="What runs it" value={value ?? ''} disabled={disabled} onValueChange={next => onChange(next as RuntimeKind)} className="flex flex-col gap-1">
        {RUNTIMES.map(k => {
          const info = RUNTIME_INFO[k];
          const ready = runtimeReady(connections, k);
          return (
            <RadioChoice key={k} value={k} disabled={disabled || !ready.ok} className={cn(choiceRow, (!ready.ok || disabled) && 'opacity-60')}>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-[13px] font-medium">{info.title}<Badge>{info.kind === 'agent' ? 'Local agent' : 'Chat'}</Badge></span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{info.description}</span>
                <span className={cn('mt-1 block text-xs', ready.ok ? 'text-muted-foreground' : 'text-foreground')}>{ready.ok ? 'Ready' : `Not available: ${ready.detail}`}</span>
              </span>
            </RadioChoice>
          );
        })}
      </RadioGroup>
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
      <SelectField id={`${id}-model`} value={value ?? ''} disabled={disabled || !result} aria-describedby={`${id}-model-hint`}
        onValueChange={next => onChange(next || undefined)} options={[{ value: '', label: defaultLabel }, ...options]} />
      <div id={`${id}-model-hint`} role="status" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {!result ? 'Loading models…'
          : failed ? <><span className="min-w-0 flex-1">{result.detail || 'No models available.'}</span>
            <Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7.5')} onClick={() => setAttempt(n => n + 1)}><RotateCcw aria-hidden className="size-3.5" />Retry</Button></>
          : chosen?.description ?? (value ? '' : defaultHint)}
      </div>
    </div>
  );
}

export function PermissionField({ id, value, disabled, describedBy, compact, onChange }: {
  id: string; value: PermissionMode; disabled?: boolean; describedBy?: string; compact?: boolean; onChange(mode: PermissionMode): void;
}) {
  if (compact) return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`${id}-permissions`} className="text-[13px] font-medium">Permission mode</label>
      <SelectField id={`${id}-permissions`} value={value} disabled={disabled}
        aria-describedby={[describedBy, `${id}-permissions-hint`].filter(Boolean).join(' ')}
        onValueChange={next => onChange(next as PermissionMode)} options={PERMISSION_OPTIONS} />
      <p id={`${id}-permissions-hint`} className="text-xs text-muted-foreground">{PERMISSION_OPTIONS.find(o => o.value === value)?.hint}</p>
    </div>
  );
  return (
    <fieldset className="flex flex-col" aria-describedby={describedBy}>
      <legend className={legend}>Permission mode</legend>
      <RadioGroup aria-label="Permission mode" value={value} disabled={disabled} onValueChange={next => onChange(next as PermissionMode)} className="flex flex-col gap-1">
        {PERMISSION_OPTIONS.map(o => (
          <RadioChoice key={o.value} value={o.value} className={cn(choiceRow, 'items-center', disabled && 'opacity-60')}>
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium">{o.label}</span>
              <span className="block text-xs text-muted-foreground">{o.hint}</span>
            </span>
          </RadioChoice>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

const CUSTOM = 'custom';
const swatch = 'inline-flex cursor-pointer items-center justify-center rounded-full border data-[state=checked]:border-ring data-[state=checked]:bg-accent';
const compactSwatch = 'size-8 data-[state=checked]:ring-2 data-[state=checked]:ring-ring data-[state=checked]:ring-offset-2 data-[state=checked]:ring-offset-background';

/** The named avatar colors. Compact: swatches only, the last one a custom `#rrggbb` typed in below the row.
 *  Otherwise labeled, and an agent saved with a custom color keeps it as an extra choice. */
export function ColorField({ id, value, disabled, describedBy, compact, palette = AVATAR_COLORS, className, onChange }: {
  id: string; value: string; disabled?: boolean; describedBy?: string; compact?: boolean; palette?: readonly string[]; className?: string; onChange(color: string): void;
}) {
  const [custom, setCustom] = useState(() => isHexColor(value));
  const [hex, setHex] = useState(() => (isHexColor(value) ? value : ''));
  const colors: string[] = [...palette];
  if (!compact && !colors.includes(value)) colors.push(value);
  if (compact) {
    const typed = normalizeHex(hex);
    return (
      <fieldset className="flex flex-col gap-2" aria-describedby={describedBy}>
        <legend className={legend}>Color</legend>
        <RadioGroup aria-label="Color" value={custom ? CUSTOM : value} disabled={disabled} className={cn('flex flex-wrap gap-1.5', className)}
          onValueChange={next => {
            if (next !== CUSTOM) { setCustom(false); onChange(next); return; }
            setCustom(true);
            if (typed) onChange(typed);
            requestAnimationFrame(() => document.getElementById(`${id}-hex`)?.focus());
          }}>
          {colors.map(color => (
            <RadioChoice key={color} value={color} className={cn(swatch, compactSwatch, disabled && 'cursor-default opacity-60')}>
              <span aria-hidden className="size-6 rounded-full" style={{ background: agentColor(color) }} />
              <span className="sr-only">{capital(color)}</span>
            </RadioChoice>
          ))}
          <RadioChoice value={CUSTOM} className={cn(swatch, compactSwatch, disabled && 'cursor-default opacity-60')}>
            <span aria-hidden className="flex size-6 items-center justify-center rounded-full"
              style={{ background: typed ?? 'conic-gradient(from 90deg, #e5484d, #f5a524, #f5d90a, #46a758, #12a594, #3e63dd, #8e4ec6, #d6409f, #e5484d)' }}>
              {!typed && <Plus className="size-3.5 text-white drop-shadow" strokeWidth={3} />}
            </span>
            <span className="sr-only">Custom color</span>
          </RadioChoice>
        </RadioGroup>
        {custom && (
          <div className="flex items-center gap-2">
            <label htmlFor={`${id}-hex`} className="sr-only">Hex color</label>
            <Input id={`${id}-hex`} className={cn(textField, 'w-32 font-mono')} value={hex} maxLength={7} spellCheck={false} autoComplete="off"
              placeholder="#3fae6a" disabled={disabled} aria-invalid={!!hex.trim() && !typed}
              onChange={e => { setHex(e.target.value); const next = normalizeHex(e.target.value); if (next) onChange(next); }} />
          </div>
        )}
      </fieldset>
    );
  }
  return (
    <fieldset className="flex flex-col" aria-describedby={describedBy}>
      <legend className={legend}>Color</legend>
      <RadioGroup aria-label="Color" value={value} disabled={disabled} onValueChange={onChange} className={cn('flex flex-wrap gap-1.5', className)}>
        {colors.map(color => (
          <RadioChoice key={color} value={color} className={cn(swatch, 'gap-2 py-1 pl-1.5 pr-3 text-[13px] data-[state=checked]:font-medium', disabled && 'cursor-default opacity-60')}>
            <span aria-hidden className="size-4 rounded-full" style={{ background: agentColor(color) }} />
            <span>{color.startsWith('#') ? `Custom (${color})` : capital(color)}</span>
          </RadioChoice>
        ))}
      </RadioGroup>
    </fieldset>
  );
}
