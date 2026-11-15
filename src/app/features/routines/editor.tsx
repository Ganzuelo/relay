// Create or edit a routine: name, instructions, agent, trigger (cron with presets, interval, once, or
// webhook) and whether it's enabled. Validation is the main process's (validateRoutine), shown here as-is.
import { useState } from 'react';
import type { Routine, RoutineInput, RoutineTrigger } from '../../../shared/types';
import { relay } from '../../bridge';
import { Card, Switch, textField } from '../../components/controls';
import { Page } from '../../components/Page';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { SelectField } from '../../components/ui/select';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';

const PRESETS: [string, string][] = [['Daily at 9 AM', '0 9 * * *'], ['Weekdays at 9 AM', '0 9 * * 1-5'], ['Monday at 9 AM', '0 9 * * 1']];

export function RoutineEditor({ routine }: { routine?: Routine }) {
  const agents = useApp(s => s.bots);
  const [botId, setBotId] = useState(routine?.botId ?? agents[0]?.id ?? '');
  const [name, setName] = useState(routine?.name ?? '');
  const [prompt, setPrompt] = useState(routine?.prompt ?? '');
  const [enabled, setEnabled] = useState(routine?.enabled ?? true);
  const [type, setType] = useState<RoutineTrigger['type']>(routine?.trigger.type ?? 'cron');
  const [expression, setExpression] = useState(routine?.trigger.type === 'cron' ? routine.trigger.expression : '0 9 * * *');
  const [timezone, setTimezone] = useState(routine?.trigger.type === 'cron' ? routine.trigger.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [minutes, setMinutes] = useState(routine?.trigger.type === 'interval' ? routine.trigger.minutes : 60);
  const localDate = (at: number) => new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const [at, setAt] = useState(localDate(routine?.trigger.type === 'once' ? routine.trigger.at : Date.now() + 3600000));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!botId) { setError('Choose an agent first.'); return; }
    const trigger: RoutineTrigger = type === 'cron' ? { type, expression, timezone } : type === 'interval' ? { type, minutes } : type === 'once' ? { type, at: new Date(at).getTime() } : { type };
    const input: RoutineInput = { name, prompt, enabled, trigger };
    setSaving(true); setError('');
    try {
      const saved = await relay().saveRoutine(botId, input, routine?.id);
      navigate({ feature: 'routines', id: saved.id });
    } catch (e) { setError(errorText(e)); setSaving(false); }
  };

  return (
    <Page title={routine ? 'Edit routine' : 'New routine'} subtitle={routine ? routine.name : 'A recurring task for an agent'}>
      <form noValidate className="flex max-w-160 flex-col gap-5" onSubmit={e => { e.preventDefault(); if (!saving) void submit(); }}>
        <Card>
          <div className="flex flex-col gap-4 p-5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="rt-name" className="text-[13px] font-medium">Name</label>
              <Input id="rt-name" className={textField} required maxLength={100} value={name} disabled={saving} autoFocus={!routine} onChange={e => setName(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="rt-prompt" className="text-[13px] font-medium">Instructions</label>
              <Textarea id="rt-prompt" className={cn(textField, 'min-h-24 resize-y leading-normal')} required maxLength={14000} rows={5} value={prompt} disabled={saving} onChange={e => setPrompt(e.target.value)} />
            </div>
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium">Agent</span>
                <span className="block text-xs text-muted-foreground">Runs with this agent's tools and permissions.</span>
              </span>
              {routine
                ? <span className="text-[13px]">{agents.find(b => b.id === routine.botId)?.name ?? 'Agent'}</span>
                : <SelectField aria-label="Routine agent" className="w-48" value={botId} disabled={saving} placeholder="Choose an agent"
                    options={agents.map(b => ({ value: b.id, label: b.name }))} onValueChange={setBotId} />}
            </div>
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 text-[13px] font-medium">Trigger</span>
              <SelectField aria-label="Routine trigger" className="w-48" value={type} disabled={saving}
                options={[{ value: 'cron', label: 'On a schedule' }, { value: 'interval', label: 'Every few minutes' }, { value: 'once', label: 'Once' }, { value: 'webhook', label: 'Webhook' }]}
                onValueChange={v => setType(v as RoutineTrigger['type'])} />
            </div>
            {type === 'cron' && (
              <>
                <div className="flex flex-wrap gap-2">
                  {PRESETS.map(([label, value]) => (
                    <Button key={value} type="button" variant="outline" disabled={saving} onClick={() => setExpression(value)}>{label}</Button>
                  ))}
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="rt-expression" className="text-[13px] font-medium">Custom schedule</label>
                  <Input id="rt-expression" className={cn(textField, 'font-mono')} required value={expression} disabled={saving} onChange={e => setExpression(e.target.value)} placeholder="minute hour day month weekday" />
                  <p className="text-xs text-muted-foreground">Five cron fields: minute, hour, day, month, weekday. For example, 0 9 * * * runs every day at 9 AM.</p>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="rt-timezone" className="text-[13px] font-medium">Time zone</label>
                  <Input id="rt-timezone" className={textField} required value={timezone} disabled={saving} onChange={e => setTimezone(e.target.value)} placeholder="America/New_York" />
                </div>
              </>
            )}
            {type === 'interval' && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="rt-minutes" className="text-[13px] font-medium">Minutes</label>
                <Input id="rt-minutes" className={textField} type="number" min={1} max={525600} required value={minutes} disabled={saving} onChange={e => setMinutes(Number(e.target.value))} />
              </div>
            )}
            {type === 'once' && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="rt-at" className="text-[13px] font-medium">Date and time (this computer's time zone)</label>
                <Input id="rt-at" className={textField} type="datetime-local" required value={at} disabled={saving} onChange={e => setAt(e.target.value)} />
              </div>
            )}
            {type === 'webhook' && <p className="text-xs text-muted-foreground">A local POST endpoint with a secret Authorization header. Save to see its credentials.</p>}
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 text-[13px] font-medium">Enabled</span>
              <Switch on={enabled} label="Enabled" disabled={saving} onChange={setEnabled} />
            </div>
          </div>
        </Card>
        <p className="text-[13px] text-muted-foreground">Runs with this agent's tools and permissions. Keep Relay open for scheduled runs.</p>
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
        <div className="flex items-center gap-2">
          <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save routine'}</Button>
          <Button type="button" variant="outline" disabled={saving} onClick={() => navigate(routine ? { feature: 'routines', id: routine.id } : { feature: 'routines' })}>Cancel</Button>
        </div>
      </form>
    </Page>
  );
}
