// What can run an agent, and whether each is ready. Ported from the old app's runtimeReady (DetailsPanel) and the
// "supported" check on Extensions, so the new forms refuse the same runtimes the old ones flagged.
import { useMemo } from 'react';
import { ACCOUNT_PROVIDERS, RUNTIME_INFO, type AppState, type Bot, type RuntimeKind } from '../../../shared/types';
import { useApp } from '../../state/store';

export type Connections = Pick<AppState, 'providers' | 'runtimes' | 'accounts'>;

/** Runtimes an agent can use, best first (the old new-agent flow's order). xAI and Muse are "coming soon" and left out, as there. */
export const RUNTIMES: RuntimeKind[] = (['claude-code', 'codex', 'anthropic', 'openai'] as RuntimeKind[]).filter(k => !RUNTIME_INFO[k].comingSoon);

export function useConnections(): Connections {
  const providers = useApp(s => s.providers);
  const runtimes = useApp(s => s.runtimes);
  const accounts = useApp(s => s.accounts);
  return useMemo(() => ({ providers, runtimes, accounts }), [providers, runtimes, accounts]);
}

/** Claude and OpenAI sign in with a subscription account unless the user switched them to an API key. */
const usesAccount = (c: Connections, runtime: RuntimeKind) =>
  (ACCOUNT_PROVIDERS as readonly string[]).includes(runtime) && (c.providers[runtime as 'openai' | 'anthropic']?.authMode ?? 'account') === 'account';

export function runtimeReady(c: Connections, runtime: RuntimeKind): { ok: boolean; detail: string } {
  if (runtime === 'codex' || (runtime === 'openai' && usesAccount(c, 'openai'))) {
    if (!c.runtimes.codex.available) return { ok: false, detail: 'Install Codex to run this Relay ChatGPT connection.' };
    return c.accounts.openai.planEnabled ? { ok: true, detail: '' } : { ok: false, detail: 'Connect ChatGPT to Relay and authorize ChatGPT plan use.' };
  }
  if (runtime === 'claude-code') return c.runtimes.claudeCode.available ? { ok: true, detail: '' } : { ok: false, detail: 'Claude Code CLI not found.' };
  if (usesAccount(c, runtime)) {
    const account = c.accounts[runtime as 'openai' | 'anthropic'];
    return account.signedIn ? { ok: true, detail: '' } : { ok: false, detail: `Not signed in to your ${runtime === 'openai' ? 'ChatGPT' : 'Claude'} account.` };
  }
  const provider = c.providers[runtime as keyof Connections['providers']];
  if (provider?.status === 'ok') return { ok: true, detail: '' };
  // The Claude API may still work through ANTHROPIC_API_KEY or `ant login`.
  if (runtime === 'anthropic' && !provider?.hasKey && provider?.status !== 'error') return { ok: true, detail: '' };
  return { ok: false, detail: provider?.hasKey ? 'Connection not verified yet.' : `${RUNTIME_INFO[runtime].title} isn’t connected.` };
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
