// Whether a runtime can run an agent right now. Shared so the renderer's forms and the main process's scripted
// onboarding offer the same choices.
import { ACCOUNT_PROVIDERS, RUNTIME_INFO, type AppState, type RuntimeKind } from './types';

export type Connections = Pick<AppState, 'providers' | 'runtimes' | 'accounts'>;

/** Claude and OpenAI sign in with a subscription account unless the user switched them to an API key. */
export const usesAccount = (c: Connections, runtime: RuntimeKind) =>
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
