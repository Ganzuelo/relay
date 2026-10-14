import { useEffect, useState } from 'react';
import type { ModelListResult, RuntimeKind } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { Select } from './controls';

/** The parent keys this by agent and connection, so old requests cannot populate a new runtime. */
export function ModelSelect({ runtime, model, disabled, onChange }: {
  runtime: RuntimeKind; model?: string; disabled: boolean; onChange(model: string | undefined): void;
}) {
  const [result, setResult] = useState<ModelListResult>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    api().listModels(runtime).then(value => { if (active) setResult(value); }, error => {
      if (active) setResult({ ok: false, models: [], detail: error.message || 'Could not load models.' });
    });
    return () => { active = false; };
  }, [runtime, attempt]);

  const options = [{ value: '', label: 'Default', hint: 'Use the runtime or provider default' },
    ...(result?.models ?? []).map(m => ({
      value: model && m.aliases?.includes(model) ? model : m.value,
      label: m.label, hint: m.description,
    }))];
  if (model && !options.some(o => o.value === model)) options.push({ value: model, label: `${model} (saved)`, hint: 'Your saved model; not in the current model list' });

  return <>
    <div className="settings-row">
      <span>Model</span>
      <Select ariaLabel="Model" value={model ?? ''} disabled={disabled || !result} options={options}
        menuClassName="model-menu" onChange={value => onChange(value || undefined)} />
    </div>
    {!result && <div className="settings-row settings-row--note" role="status"><span className="text-tertiary">Loading models…</span></div>}
    {result && (!result.ok || !result.models.length) && <div className="settings-row settings-row--note" role="status">
      <span className="text-tertiary">{result.detail || 'No models available.'}</span>
      <button className="pill-button pill-button--small" onClick={() => setAttempt(v => v + 1)}><Icon name="rotate-ccw" size={14} /> Retry</button>
    </div>}
  </>;
}
