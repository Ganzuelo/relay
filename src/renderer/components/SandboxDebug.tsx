// Dev-only view of the agent sandbox backend (Settings › Computer, `npm run dev` only). A stand-in for the setup
// wizard (SandboxSetup.tsx in the wizard spec), which is built separately.
import { useEffect, useState } from 'react';
import type { SandboxActionId, SandboxChecklist, SandboxCommandPreview, SandboxInstallEvent, SandboxSetupSaved, SandboxStepStatus, SandboxTestResult } from '../../shared/sandbox';
import { api, Icon } from '../lib/ui';
import { Select } from './controls';

const STATUS_CLASS: Record<SandboxStepStatus, string> = {
  ok: 'text-success', missing: 'text-danger', outdated: 'text-danger', unsupported: 'text-tertiary', error: 'text-danger', 'not-checked': 'text-tertiary', 'not-applicable': 'text-tertiary',
};

function logLine(e: SandboxInstallEvent): string {
  switch (e.kind) {
    case 'start': return `▶ ${e.title}${e.dryRun ? ' (dry run)' : ''}${e.elevation ? `, elevation: ${e.elevation}` : ''}`;
    case 'log': return e.stream === 'stderr' ? `! ${e.line}` : e.line;
    case 'progress': return `[${Math.round(e.fraction * 100)}%] ${e.label}`;
    case 'done': return `✓ Done${e.restart !== 'none' ? ` (needs a ${e.restart === 'reboot' ? 'restart' : 'new sign-in'})` : ''}`;
    case 'error': return `✗ ${e.code}: ${e.message}`;
    default: { const never: never = e; return String(never); }
  }
}

const message = (e: unknown) => e instanceof Error ? e.message : String(e);

export function SandboxDebug() {
  const [checklist, setChecklist] = useState<SandboxChecklist | null>(null);
  const [saved, setSaved] = useState<SandboxSetupSaved | null>(null);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [preview, setPreview] = useState<SandboxCommandPreview | null>(null);
  const [consented, setConsented] = useState(false);
  const [test, setTest] = useState<SandboxTestResult | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState('');

  const guard = async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };
  const check = () => guard(async () => { setChecklist(await api().getSandboxChecklist()); setSaved(await api().sandboxGetState()); });
  useEffect(() => api().onEvent(event => {
    if (event.type !== 'sandbox-install') return;
    const e = event.event;
    setLog(l => [...l.slice(-300), logLine(e)]);
    if (e.kind === 'done' || e.kind === 'error') { setRunning(null); void check(); }
  }), []);

  const review = (id: SandboxActionId) => guard(async () => { setConsented(false); setPreview(await api().sandboxGetCommands(id)); });
  const install = () => guard(async () => {
    if (!preview) return;
    setLog([]);
    const started = await api().runSandboxInstall(preview.actionId, { consent: consented && preview.consent ? [preview.consent] : [] });
    setRunning(started.runId); setPreview(null);
  });
  const startVm = () => guard(async () => {
    const r = await api().sandboxStartVm();
    if (r.ok) setChecklist(r.checklist); else setError(`${r.code}: ${r.message}`);
  });
  const prefs = checklist?.preferences;

  return (
    <section className="settings-section">
      <h3 className="settings-section__title">Agent sandbox runtime (dev preview)</h3>
      {checklist && prefs && (
        <div className="settings-card">
          {checklist.platform === 'linux' && (
            <div className="settings-row"><span>Linux mode (Q4, undecided)</span>
              <Select ariaLabel="Linux mode" value={prefs.linuxMode} options={[{ value: 'rootless', label: 'Rootless Docker' }, { value: 'rootful-sysbox', label: 'Rootful + Sysbox' }]}
                onChange={linuxMode => guard(async () => { await api().sandboxSetPreferences({ linuxMode }); setChecklist(await api().getSandboxChecklist()); })} />
            </div>
          )}
          {checklist.platform === 'darwin' && (
            <div className="settings-row"><span>macOS engine (Q5, undecided)</span>
              <Select ariaLabel="macOS engine" value={prefs.macEngine} options={[{ value: 'lima', label: 'Lima' }, { value: 'microsandbox', label: 'microsandbox' }]}
                onChange={macEngine => guard(async () => { await api().sandboxSetPreferences({ macEngine }); setChecklist(await api().getSandboxChecklist()); })} />
            </div>
          )}
          <div className="settings-row"><span>Engine</span>
            <Select ariaLabel="Engine" value={prefs.engine} options={[{ value: 'relay', label: 'Relay sandbox' }, ...(checklist.dockerDesktop.installed ? [{ value: 'docker-desktop' as const, label: 'Docker Desktop' }] : [])]}
              onChange={engine => guard(async () => setChecklist(await api().sandboxChooseEngine(engine)))} />
          </div>
        </div>
      )}
      <div className="settings-card">
        {!checklist && <div className="settings-row"><span className="text-secondary">Not checked yet.</span></div>}
        {checklist?.steps.filter(s => s.status !== 'not-applicable').map(s => (
          <div key={s.id} className="settings-row">
            <span className="settings-row__stack">
              <span>{s.label}{s.version ? ` ${s.version}` : ''}{s.required ? '' : ' (optional)'}</span>
              <span className="text-secondary">{s.details}</span>
              <span className="text-tertiary">
                {[s.dependsOn.length ? `after ${s.dependsOn.join(', ')}` : '', s.needsElevation ? 'admin prompt' : '', s.restart !== 'none' ? `then ${s.restart}` : '', s.consent ? `consent: ${s.consent}` : ''].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="settings-row__controls">
              <span className={STATUS_CLASS[s.status]}>{s.status}</span>
              {(s.status === 'missing' || s.status === 'outdated' || s.status === 'error') && (
                <button className="pill-button pill-button--small" disabled={!!running || busy} onClick={() => review(s.installActionId)}>Install</button>
              )}
            </span>
          </div>
        ))}
      </div>
      {checklist && <p className="settings-section__note">{checklist.platform} / {checklist.arch}: {checklist.ready ? 'ready' : 'not ready'}. Order: {checklist.installOrder.join(' → ')}. Engine exclusive to Relay: {String(checklist.engineExclusive)}. Free: {checklist.system.freeGb ?? '?'} GB (needs {checklist.system.minFreeGb}).</p>}
      {saved && <p className="settings-section__note">Saved run: {saved.phase}; queue {saved.queue.join(', ') || 'empty'}. <button className="text-button" onClick={() => guard(async () => { const r = await api().sandboxResume(); setSaved(r.state); setChecklist(r.checklist); })}>Resume</button> <button className="text-button" onClick={() => guard(async () => { await api().sandboxDiscardRun(); setSaved(null); })}>Start over</button></p>}
      {preview && (
        <div className="settings-card">
          <div className="settings-row"><span className="settings-row__stack">
            <span>{preview.title}{preview.elevation ? ` (asks via ${preview.elevation})` : ''}</span>
            <pre className="sandbox-log">{[...preview.manual.map(l => `# ${l}`), ...preview.lines.map(l => `${l.elevated ? '# elevated\n' : ''}${l.command}`)].join('\n')}</pre>
            {preview.consent === 'docker-group' && (
              <label><input type="checkbox" checked={consented} onChange={e => setConsented(e.target.checked)} /> I understand this gives Docker admin-level access on this computer</label>
            )}
          </span></div>
          <div className="settings-row"><span />
            <span className="settings-row__controls">
              <button className="text-button" onClick={() => setPreview(null)}>Back</button>
              <button className="pill-button pill-button--small" disabled={busy || (!!preview.consent && !consented)} onClick={install}>Continue</button>
            </span>
          </div>
        </div>
      )}
      {error && <p className="settings-section__note text-danger">{error}</p>}
      {log.length > 0 && <pre className="sandbox-log">{log.join('\n')}</pre>}
      {test && <pre className="sandbox-log">{[`Test (${test.engine})${test.dryRun ? ', dry run' : ''}: ${test.passed ? 'passed' : 'not passed'}`, ...test.checks.map(c => `${c.status} ${c.title}: ${c.detail}`)].join('\n')}</pre>}
      <div className="settings-row__controls">
        <button className="pill-button" disabled={busy} onClick={check}><Icon name="refresh-cw" size={14} /> {busy ? 'Working…' : 'Check sandbox runtime'}</button>
        {checklist?.platform === 'win32' && <button className="pill-button" disabled={busy} onClick={startVm}>Start Linux and check</button>}
        <button className="pill-button" disabled={busy || !checklist} onClick={() => guard(async () => setTest(await api().sandboxRunTest()))}>Run test</button>
        {running && <button className="text-button" onClick={() => api().cancelSandboxInstall(running)}>Cancel install</button>}
      </div>
    </section>
  );
}
