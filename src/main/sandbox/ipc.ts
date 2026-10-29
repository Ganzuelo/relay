import { isSandboxActionId, SANDBOX_CONSENTS, SANDBOX_ENGINES, type SandboxConsent, type SandboxEngine, type SandboxPreferences } from '../../shared/sandbox';
import type { AppEvent } from '../../shared/types';
import type { SandboxService } from './service';

/** Channel names match the RelayApi method names, like every other Relay IPC call. */
export const SANDBOX_CHANNELS = [
  'getSandboxChecklist', 'runSandboxInstall', 'cancelSandboxInstall',
  'sandboxGetState', 'sandboxResume', 'sandboxDiscardRun', 'sandboxChooseEngine', 'sandboxSetPreferences',
  'sandboxStartVm', 'sandboxGetCommands', 'sandboxRunTest',
  'sandboxSetup', 'sandboxSetupStatus',
] as const;

/**
 * Whether this build gets the sandbox backend at all. Packaged builds get nothing: no service and no IPC channels,
 * because no packaged UI uses it yet, and unused channels that can start VMs or (in live mode) run elevated installs are
 * pure attack surface. Development installs execute by default; RELAY_SANDBOX_INSTALL=dry-run previews them.
 */
export function sandboxRuntimeConfig(isPackaged: boolean, env: Record<string, string | undefined>): { enabled: false } | { enabled: true; mode: 'dry-run' | 'live' } {
  if (isPackaged) return { enabled: false };
  return { enabled: true, mode: env.RELAY_SANDBOX_INSTALL === undefined || env.RELAY_SANDBOX_INSTALL === 'live' ? 'live' : 'dry-run' };
}

type Handle = (channel: (typeof SANDBOX_CHANNELS)[number], fn: (...args: unknown[]) => unknown) => void;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const actionId = (v: unknown) => {
  if (!isSandboxActionId(v)) throw new Error(`Unknown sandbox install action: ${String(v)}`);
  return v;
};

/** Renderer input is untrusted: only known ids, enums and booleans get through. */
export function registerSandboxIpc(handle: Handle, service: SandboxService, send: (event: AppEvent) => void): () => void {
  handle('getSandboxChecklist', options => service.checklist({ startVms: obj(options).startVms === true }));
  handle('runSandboxInstall', (id, options) => {
    const consent = obj(options).consent;
    const valid = Array.isArray(consent) ? consent.filter((c): c is SandboxConsent => SANDBOX_CONSENTS.includes(c as SandboxConsent)) : [];
    return service.install(actionId(id), { consent: valid });
  });
  handle('cancelSandboxInstall', runId => { if (typeof runId === 'string') service.cancel(runId); });
  handle('sandboxGetState', () => service.getState());
  handle('sandboxResume', () => service.resume());
  handle('sandboxDiscardRun', () => service.discardRun());
  handle('sandboxChooseEngine', engine => {
    if (!SANDBOX_ENGINES.includes(engine as SandboxEngine)) throw new Error(`Unknown engine: ${String(engine)}`);
    return service.chooseEngine(engine as SandboxEngine);
  });
  handle('sandboxSetPreferences', patch => {
    const p = obj(patch);
    const clean: Partial<Pick<SandboxPreferences, 'linuxMode' | 'macEngine'>> = {};
    if ('linuxMode' in p) clean.linuxMode = p.linuxMode as SandboxPreferences['linuxMode'];
    if ('macEngine' in p) clean.macEngine = p.macEngine as SandboxPreferences['macEngine'];
    return service.setPreferences(clean);
  });
  handle('sandboxStartVm', () => service.startVm());
  handle('sandboxGetCommands', id => service.getCommands(actionId(id)));
  handle('sandboxRunTest', () => service.runTest());
  handle('sandboxSetup', options => {
    const consent = obj(options).consent;
    return service.startSetup({ consent: Array.isArray(consent) ? consent.filter((c): c is SandboxConsent => SANDBOX_CONSENTS.includes(c as SandboxConsent)) : [] });
  });
  handle('sandboxSetupStatus', () => service.getSetupProgress());
  return service.onEvent(event => send({ type: 'sandbox-install', event }));
}
