// What can run an agent, and whether each is ready. Ported from the old app's runtimeReady (DetailsPanel) and the
// "supported" check on Extensions, so the new forms refuse the same runtimes the old ones flagged.
import { useMemo } from 'react';
import { RUNTIME_INFO, type Bot, type RuntimeKind } from '../../../shared/types';
import { runtimeReady, usesAccount, type Connections } from '../../../shared/runtimeReady';
import { useApp } from '../../state/store';

export { runtimeReady, type Connections };

/** Runtimes an agent can use, best first (the old new-agent flow's order). xAI and Muse are "coming soon" and left out, as there. */
export const RUNTIMES: RuntimeKind[] = (['claude-code', 'codex', 'anthropic', 'openai'] as RuntimeKind[]).filter(k => !RUNTIME_INFO[k].comingSoon);

export function useConnections(): Connections {
  const providers = useApp(s => s.providers);
  const runtimes = useApp(s => s.runtimes);
  const accounts = useApp(s => s.accounts);
  return useMemo(() => ({ providers, runtimes, accounts }), [providers, runtimes, accounts]);
}

/** Plugins reach an agent through Relay's tools, which only the local runtimes and account sign-ins have. */
export const hasRelayTools = (c: Connections, runtime: RuntimeKind) =>
  runtime === 'codex' || runtime === 'claude-code' || ((runtime === 'openai' || runtime === 'anthropic') && usesAccount(c, runtime));

/** Changes whenever a runtime's model list could, so a list loaded for one connection never fills in another's. */
export function connectionKey(c: Connections, runtime: RuntimeKind) {
  const provider = c.providers[runtime as keyof Connections['providers']];
  const account = runtime === 'codex' ? c.accounts.openai : c.accounts[runtime as keyof Connections['accounts']];
  return JSON.stringify([runtime, provider?.authMode, provider?.baseUrl, provider?.hasKey, provider?.status, account?.signedIn, account?.registrationId, account?.planEnabled]);
}

/** A run is in progress or paused on the user: the main process refuses configuration changes until it ends. */
export const isBusy = (agent: Bot) => agent.status === 'working' || agent.status === 'waiting';
