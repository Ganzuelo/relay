import { isSandboxActionId } from '../../shared/sandbox';
import type { AppEvent } from '../../shared/types';
import type { SandboxService } from './service';

/** Channel names match the RelayApi method names, like every other Relay IPC call. */
export const SANDBOX_CHANNELS = ['getSandboxChecklist', 'runSandboxInstall', 'cancelSandboxInstall'] as const;

type Handle = (channel: (typeof SANDBOX_CHANNELS)[number], fn: (...args: unknown[]) => unknown) => void;

/** Renderer input is untrusted: only known action ids and a boolean option get through. */
export function registerSandboxIpc(handle: Handle, service: SandboxService, send: (event: AppEvent) => void): () => void {
  handle('getSandboxChecklist', options => service.checklist({ startVms: (options as { startVms?: unknown } | undefined)?.startVms === true }));
  handle('runSandboxInstall', actionId => {
    if (!isSandboxActionId(actionId)) throw new Error(`Unknown sandbox install action: ${String(actionId)}`);
    return service.install(actionId);
  });
  handle('cancelSandboxInstall', runId => { if (typeof runId === 'string') service.cancel(runId); });
  return service.onEvent(event => send({ type: 'sandbox-install', event }));
}
