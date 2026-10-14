import { useEffect, useState } from 'react';
import type { AppState, Bot, Routine, RoutineInput, RoutineTrigger } from '../../shared/types';
import { triggerLabel } from '../../shared/routines';
import { api, Icon } from '../lib/ui';
import { Markdown } from '../lib/markdown';
import { Modal } from './Modal';

function seed(botId: string, text: string) { window.dispatchEvent(new CustomEvent('relay-compose', { detail: { botId, text } })); }

export function RoutinesTab({ state, bot }: { state: AppState; bot: Bot }) {
  const routines = state.routines.filter(r => r.botId === bot.id);
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditor] = useState<Routine | 'new' | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [credentials, setCredentials] = useState<{ url: string; key: string } | null>(null);
  const routine = routines.find(r => r.id === selected);
  useEffect(() => { setSelected(null); setEditor(null); setCredentials(null); setError(''); }, [bot.id]);
  useEffect(() => { setCredentials(null); setConfirm(false); setError(''); }, [selected]);
  const action = async (fn: () => Promise<unknown>) => {
    setPending(true); setError('');
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setPending(false); }
  };
  const busy = bot.status === 'working' || bot.status === 'waiting';
  return <div className="routines-tab">
    {error && <p role="alert" className="skills-tab__error">{error}</p>}
    {routine ? <>
      <button className="routine-back" onClick={() => setSelected(null)}><Icon name="chevron-left" /> Routines</button>
      <h3 className="routine-title">{routine.name}</h3>
      <span className="chip">{routine.enabled ? 'Active' : 'Paused'}</span>
      {routine.pauseReason && <p className="text-tertiary">{routine.pauseReason}</p>}
      <section className="routine-section"><h4>Instructions</h4><Markdown text={routine.prompt} /></section>
      <section className="routine-section"><h4>Triggers</h4><p>{triggerLabel(routine.trigger)}</p>
        {routine.nextRunAt && <p className="text-tertiary">Next run: {new Date(routine.nextRunAt).toLocaleString()}</p>}
        <p className="text-tertiary">Runs on this computer while Relay is open.</p>
      </section>
      {routine.trigger.type === 'webhook' && <section className="routine-section"><h4>Webhook</h4>
        <p className="text-tertiary">Local POST endpoint. The address changes when Relay restarts. An outside service needs a tunnel to reach this computer.</p>
        {credentials ? <>
          <label className="routine-field">URL<input readOnly value={credentials.url} onFocus={e => e.target.select()} /></label>
          <label className="routine-field">Authorization header<input readOnly value={`Bearer ${credentials.key}`} onFocus={e => e.target.select()} /></label>
        </> : <button className="pill-button pill-button--small" disabled={pending} onClick={() => action(async () => setCredentials(await api().getRoutineWebhook(routine.id)))}><Icon name="webhook" size={14} /> Show webhook credentials</button>}
      </section>}
      <section className="routine-section"><h4>Runs</h4>
        {!routine.runs.length && <p className="text-tertiary">No runs yet.</p>}
        {routine.runs.map(run => <div className="routine-run" key={run.id}>
          <span className={'routine-run__status is-' + run.status}>{run.status === 'done' ? 'Completed' : run.status[0].toUpperCase() + run.status.slice(1)}</span>
          <span className="text-tertiary">{new Date(run.startedAt).toLocaleString()} · {run.source === 'test' ? 'Test run' : run.source}</span>
          {run.detail && <span>{run.detail}</span>}
          {run.sessionId && <button className="routine-back" onClick={() => action(async () => { if (!busy && bot.activeSessionId !== run.sessionId) await api().switchTask(bot.id, run.sessionId!); })} disabled={busy}>View in chat</button>}
        </div>)}
      </section>
      <div className="routine-actions">
        <button className="icon-button" aria-label={routine.enabled ? 'Pause routine' : 'Resume routine'} title={routine.enabled ? 'Pause' : 'Resume'} disabled={pending} onClick={() => action(() => api().setRoutineEnabled(routine.id, !routine.enabled))}><Icon name={routine.enabled ? 'pause' : 'play'} /></button>
        <button className="icon-button" aria-label="Test run" title={routine.runs[0]?.status === 'running' ? 'Running…' : 'Test run'} disabled={pending || busy} onClick={() => action(() => api().runRoutine(routine.id))}>{routine.runs[0]?.status === 'running' ? <span className="spinner" /> : <Icon name="flask-conical" />}</button>
        <button className="icon-button" aria-label="Edit in chat" title="Edit in chat" disabled={pending} onClick={() => seed(bot.id, `Edit your routine: ${routine.name} (id: ${routine.id})`)}><Icon name="message-square" /></button>
        <button className="icon-button" aria-label="Edit routine" title="Edit" disabled={pending || routine.runs.some(r => r.status === 'running')} onClick={() => setEditor(routine)}><Icon name="pencil" /></button>
        <button className="icon-button" aria-label="Delete routine" title="Delete" disabled={pending} onClick={() => setConfirm(true)}><Icon name="trash" /></button>
      </div>
    </> : <>
      <div className="routine-list-heading"><h3 className="settings-section__title">Routines</h3><button className="icon-button" aria-label="New routine" title="New routine" onClick={() => setEditor('new')}><Icon name="plus" /></button></div>
      {!routines.length && <div className="routine-empty"><p>Routines are recurring tasks this agent runs on a schedule. Ask it in chat to set one up.</p><button className="pill-button pill-button--small" onClick={() => seed(bot.id, 'Set up a routine to ')}><Icon name="message-square" size={14} /> Ask in chat to set a routine</button></div>}
      {routines.map(r => <button key={r.id} className="routine-row" onClick={() => setSelected(r.id)}>
        <span><strong>{r.name}</strong><small>{triggerLabel(r.trigger)}</small><small>{r.runs[0]?.status === 'running' ? 'Running…' : r.enabled ? 'Active' : 'Paused'}</small></span><Icon name="chevron-right" />
      </button>)}
      {routines.length > 0 && <button className="routine-back" onClick={() => seed(bot.id, 'Set up a routine to ')}>Ask in chat to set a routine</button>}
      <p className="routine-local text-tertiary">Scheduled routines run while Relay is open.</p>
    </>}
    {editor && <RoutineEditor initial={editor === 'new' ? undefined : editor} botId={bot.id} onClose={() => setEditor(null)} onSaved={r => { setSelected(r.id); setEditor(null); }} />}
    {confirm && routine && <Modal ariaLabel="Delete routine" className="confirm-dialog" onClose={() => setConfirm(false)}>
      <h2 className="confirm-dialog__title">Delete {routine.name}?</h2><p className="confirm-dialog__text">This deletes the routine and stops its future runs. A run already in progress continues until you stop the agent.</p>
      <div className="routine-actions"><button className="pill-button" onClick={() => setConfirm(false)}>Cancel</button><button className="pill-button" disabled={pending} onClick={() => action(async () => { await api().deleteRoutine(routine.id); setConfirm(false); setSelected(null); })}>Delete routine</button></div>
    </Modal>}
  </div>;
}

function RoutineEditor({ initial, botId, onClose, onSaved }: { initial?: Routine; botId: string; onClose(): void; onSaved(r: Routine): void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [prompt, setPrompt] = useState(initial?.prompt ?? '');
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [type, setType] = useState<RoutineTrigger['type']>(initial?.trigger.type ?? 'cron');
  const [expression, setExpression] = useState(initial?.trigger.type === 'cron' ? initial.trigger.expression : '0 9 * * *');
  const [timezone, setTimezone] = useState(initial?.trigger.type === 'cron' ? initial.trigger.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [minutes, setMinutes] = useState(initial?.trigger.type === 'interval' ? initial.trigger.minutes : 60);
  const localDate = (at: number) => new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const [at, setAt] = useState(localDate(initial?.trigger.type === 'once' ? initial.trigger.at : Date.now() + 3600000));
  const [error, setError] = useState(''), [saving, setSaving] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true); setError('');
    const trigger: RoutineTrigger = type === 'cron' ? { type, expression, timezone } : type === 'interval' ? { type, minutes } : type === 'once' ? { type, at: new Date(at).getTime() } : { type };
    const input: RoutineInput = { name, prompt, enabled, trigger };
    try { onSaved(await api().saveRoutine(botId, input, initial?.id)); } catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  };
  return <Modal ariaLabel={initial ? 'Edit routine' : 'New routine'} className="routine-editor" onClose={() => !saving && onClose()}><form onSubmit={submit}>
    <div className="routine-list-heading"><h2>{initial ? 'Edit routine' : 'New routine'}</h2><button type="button" className="icon-button" aria-label="Close routine editor" disabled={saving} onClick={onClose}><Icon name="close" /></button></div>
    <label className="routine-field">Name<input aria-label="Routine name" required maxLength={100} value={name} onChange={e => setName(e.target.value)} autoFocus /></label>
    <label className="routine-field">Instructions<textarea aria-label="Routine instructions" required maxLength={14000} rows={5} value={prompt} onChange={e => setPrompt(e.target.value)} /></label>
    <label className="routine-field">Trigger<select aria-label="Routine trigger" value={type} onChange={e => setType(e.target.value as RoutineTrigger['type'])}><option value="cron">On a schedule</option><option value="interval">Every few minutes</option><option value="once">Once</option><option value="webhook">Webhook</option></select></label>
    {type === 'cron' && <>
      <div className="routine-presets">{[['Daily at 9 AM','0 9 * * *'],['Weekdays at 9 AM','0 9 * * 1-5'],['Monday at 9 AM','0 9 * * 1']].map(([label, value]) => <button type="button" key={value} className="pill-button pill-button--small" onClick={() => setExpression(value)}>{label}</button>)}</div>
      <label className="routine-field">Custom schedule<input aria-label="Routine schedule" required value={expression} onChange={e => setExpression(e.target.value)} placeholder="minute hour day month weekday" /></label>
      <label className="routine-field">Time zone<input aria-label="Routine time zone" required value={timezone} onChange={e => setTimezone(e.target.value)} placeholder="America/New_York" /></label>
      <p className="text-tertiary">Five cron fields: minute, hour, day, month, weekday. For example, 0 9 * * * runs every day at 9 AM.</p>
    </>}
    {type === 'interval' && <label className="routine-field">Minutes<input type="number" min={1} max={525600} required value={minutes} onChange={e => setMinutes(Number(e.target.value))} /></label>}
    {type === 'once' && <label className="routine-field">Date and time (this computer's time zone)<input type="datetime-local" required value={at} onChange={e => setAt(e.target.value)} /></label>}
    {type === 'webhook' && <p className="text-tertiary">A local POST endpoint with a secret Authorization header. Save to see its credentials.</p>}
    <label className="routine-enabled"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /> Enabled</label>
    <p className="text-tertiary">Runs with this agent's tools and permissions. Keep Relay open for scheduled runs.</p>
    {error && <p className="skills-tab__error" role="alert">{error}</p>}
    <div className="routine-actions"><button type="button" className="pill-button" disabled={saving} onClick={onClose}>Cancel</button><button className="pill-button" disabled={saving}>{saving ? 'Saving…' : 'Save routine'}</button></div>
  </form></Modal>;
}
