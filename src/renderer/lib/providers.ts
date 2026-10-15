import type { AppState, ProviderKind } from '../../shared/types';
import { ACCOUNT_PROVIDERS } from '../../shared/types';

/** True when this provider signs in with a subscription account (the default where supported). */
export const usesAccount = (state: AppState, kind: ProviderKind) =>
  (ACCOUNT_PROVIDERS as readonly string[]).includes(kind) && (state.providers[kind].authMode ?? 'account') === 'account';

export function providerConnected(state: AppState, kind: ProviderKind) {
  return usesAccount(state, kind)
    ? kind === 'openai' ? !!state.accounts.openai.planEnabled : state.accounts.anthropic.signedIn
    : state.providers[kind].status === 'ok';
}
