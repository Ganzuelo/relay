// Dev-only view of the agent sandbox checklist and install actions (Settings › Computer, `npm run dev` only).
// A stand-in for the setup wizard screens, which are designed separately.
import { useEffect, useState } from 'react';
import type { SandboxChecklist, SandboxInstallEvent, SandboxStepStatus } from '../../shared/sandbox';
import { api, Icon } from '../lib/ui';

const STATUS_CLASS: Record<SandboxStepStatus, string> = {
  ok: 'text-success', missing: 'text-danger', outdated: 'text-danger', unsupported: 'text-tertiary', error: 'text-danger', 'not-applicable': 'text-tertiary',
};

function logLine(e: SandboxInstallEvent): string {
  switch (e.kind) {
    case 'start': return `▶ ${e.title}${e.dryRun ? ' (dry run)' : ''}${e.elevation ? `, elevation: ${e.elevation}` : ''}`;
    case 'log': return e.stream === 'stderr' ? `! ${e.line}` : e.line;
    case 'progress': return `[${Math.round(e.fraction * 100)}%] ${e.label}`;
    case 'done': return '✓ Done';
    case 'error': return `✗ ${e.message}`;
    default: { const never: never = e; return String(never); }
  }
}

export function SandboxDebug() {
  const [checklist, setChecklist] = useState<SandboxChecklist | null>(null);
  const [checking, setChecking] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState('');

  const check = async (startVms = false) => {
    setChecking(true); setError('');
    try { setChecklist(await api().getSandboxChecklist({ startVms })); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setChecking(false); }
  };
  useEffect(() => api().onEvent(event => {
    if (event.type !== 'sandbox-install') return;
    const e = event.event;
    setLog(l => [...l.slice(-300), logLine(e)]);
    if (e.kind === 'done' || e.kind === 'error') { setRunning(null); if (e.kind === 'done' && e.recheck) void check(); }
  }), []);

  const install = async (actionId: SandboxChecklist['steps'][number]['installActionId']) => {
    setError(''); setLog([]);
    try { setRunning((await api().runSandboxInstall(actionId)).runId); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <section className="settings-section">
      <h3 className="settings-section__title">Agent sandbox runtime (dev preview)</h3>
      <div className="settings-card">
        {!checklist && <div className="settings-row"><span className="text-secondary">Not checked yet.</span></div>}
        {checklist?.steps.map(s => (
          <div key={s.id} className="settings-row">
            <span className="settings-row__stack">
              <span>{s.label}{s.version ? ` ${s.version}` : ''}{s.required || s.status === 'not-applicable' ? '' : ' (optional)'}</span>
              <span className="text-secondary">{s.details}</span>
            </span>
            <span className="settings-row__controls">
              <span className={STATUS_CLASS[s.status]}>{s.status}</span>
              {s.status !== 'ok' && s.status !== 'not-applicable' && (
                <button className="pill-button pill-button--small" disabled={!!running} onClick={() => install(s.installActionId)}>Install</button>
              )}
            </span>
          </div>
        ))}
      </div>
      {checklist && <p className="settings-section__note">{checklist.platform} / {checklist.arch}: {checklist.ready ? 'ready for agent boxes' : 'not ready yet'}. Docker: {checklist.docker.daemonReachable ? `engine ${checklist.docker.serverVersion}${checklist.docker.rootless ? ', rootless' : ''}, runtimes ${checklist.docker.runtimes.join(', ') || 'none'}` : 'engine not reachable'}.</p>}
      {error && <p className="settings-section__note text-danger">{error}</p>}
      {log.length > 0 && <pre className="sandbox-log">{log.join('\n')}</pre>}
      <div className="settings-row__controls">
        <button className="pill-button" disabled={checking} onClick={() => check()}><Icon name="refresh-cw" size={14} /> {checking ? 'Checking…' : 'Check sandbox runtime'}</button>
        {checklist?.platform === 'win32' && <button className="pill-button" disabled={checking} onClick={() => check(true)}>Check inside WSL</button>}
        {running && <button className="text-button" onClick={() => api().cancelSandboxInstall(running)}>Cancel install</button>}
      </div>
    </section>
  );
}
