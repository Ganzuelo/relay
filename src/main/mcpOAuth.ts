// Browser OAuth for remote MCP servers: the SDK runs discovery, client identification, PKCE and refresh;
// Relay supplies encrypted storage, the system browser and a one-shot loopback redirect (RFC 8252).
// Clients are identified by Relay's client-ID metadata document where the server supports one (SEP-991), and by
// dynamic client registration otherwise.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { auth, discoverOAuthServerInfo, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { getKey, setKey } from './store';

const CALLBACK_PATH = '/oauth/callback';
const SIGN_IN_TIMEOUT = 5 * 60_000;
/**
 * Public URL of oauth/client-metadata.json in the relay-marketing repo; it is Relay's client ID with every server that uses it, so it must
 * never move. Empty disables metadata documents: the SDK prefers them over registration, so an unreachable URL would
 * break sign-in for servers that offer both.
 */
const CLIENT_METADATA_URL = 'https://relay.zpln.io/oauth/client-metadata.json';

interface OAuthRecord { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; /** When the stored access token expires (from `expires_in` at receipt); absent on sessions saved before this was recorded. */ tokensExpiresAt?: number; verifier?: string; redirectUrl?: string; port?: number }

export class SignInRequiredError extends Error {
  constructor() { super('Sign in required. Open this service in Extensions and choose Sign in.'); }
}

const keyFor = (id: string) => 'mcp-oauth:' + id;
function load(id: string): OAuthRecord {
  try { return JSON.parse(getKey(keyFor(id)) ?? '{}'); } catch { return {}; }
}
function store(id: string, record: OAuthRecord) { setKey(keyFor(id), Object.keys(record).length ? JSON.stringify(record) : null); }

export const oauthRecord = {
  hasTokens: (id: string) => !!load(id).tokens?.access_token,
  /** A session Relay can still use: a refresh token, or an access token not known to be expired. Legacy sessions without a recorded expiry count until the server rejects them. */
  hasSession: (id: string) => { const r = load(id); if (!r.tokens?.access_token) return false; if (r.tokens.refresh_token) return true; return !r.tokensExpiresAt || r.tokensExpiresAt > Date.now(); },
  /** Token strings to scrub from any server text before Relay stores or shows it. */
  secrets: (id: string) => { const t = load(id).tokens; return [t?.access_token, t?.refresh_token].filter((s): s is string => !!s); },
  signOut(id: string) { const r = load(id); store(id, { client: r.client, redirectUrl: r.redirectUrl, port: r.port }); },
  clear: (id: string) => store(id, {}),
};

/**
 * Storage-backed provider. Without `onAuthorizationUrl` it is non-interactive: an expired session that
 * cannot be refreshed raises SignInRequiredError instead of opening a browser behind the user's back.
 */
export class RelayOAuthProvider implements OAuthClientProvider {
  private expectedState?: string;
  constructor(private id: string, private onAuthorizationUrl?: (url: URL) => void) {}
  get redirectUrl() { return load(this.id).redirectUrl ?? `http://127.0.0.1${CALLBACK_PATH}`; }
  get clientMetadata(): OAuthClientMetadata {
    return { client_name: 'Relay', redirect_uris: [this.redirectUrl], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
  }
  get clientMetadataUrl() { return CLIENT_METADATA_URL || undefined; }
  state() { return (this.expectedState = randomBytes(24).toString('base64url')); }
  get issuedState() { return this.expectedState; }
  clientInformation() { return load(this.id).client; }
  saveClientInformation(client: OAuthClientInformationMixed) { store(this.id, { ...load(this.id), client }); }
  tokens() { return load(this.id).tokens; }
  saveTokens(tokens: OAuthTokens) { store(this.id, { ...load(this.id), tokens, tokensExpiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : undefined }); }
  saveCodeVerifier(verifier: string) { store(this.id, { ...load(this.id), verifier }); }
  codeVerifier() { const v = load(this.id).verifier; if (!v) throw new Error('Sign-in session expired. Try again.'); return v; }
  redirectToAuthorization(url: URL) {
    if (!this.onAuthorizationUrl) throw new SignInRequiredError();
    this.onAuthorizationUrl(url);
  }
  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    const r = load(this.id);
    if (scope === 'all' || scope === 'client') delete r.client;
    if (scope === 'all' || scope === 'tokens') { delete r.tokens; delete r.tokensExpiresAt; }
    if (scope === 'all' || scope === 'verifier') delete r.verifier;
    store(this.id, r);
  }
}

/** Listens on 127.0.0.1 for exactly one authorization redirect. Reuses the last port so the registered redirect stays valid. */
async function startLoopback(preferredPort?: number) {
  // Created up front: a fast browser can complete the redirect before the caller starts waiting.
  let deliver!: (v: URLSearchParams) => void;
  const received = new Promise<URLSearchParams>(r => { deliver = r; });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH) { res.writeHead(404).end(); return; }
    const failed = url.searchParams.has('error');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Relay</title><body style="font:15px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#121212;color:#f5f5f5;display:grid;place-items:center;height:100vh;margin:0"><p>${failed ? 'Sign-in was not completed. You can close this tab.' : 'Signed in. You can close this tab and return to Relay.'}</p>`);
    deliver(url.searchParams);
  });
  const listen = (port: number) => new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  try { await listen(preferredPort ?? 0); } catch { await listen(0); }
  const port = (server.address() as { port: number }).port;
  return {
    port,
    redirectUrl: `http://127.0.0.1:${port}${CALLBACK_PATH}`,
    wait: (signal: AbortSignal) => new Promise<URLSearchParams>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Sign-in timed out after 5 minutes.')), SIGN_IN_TIMEOUT);
      const abort = () => { clearTimeout(timer); reject(new Error('Sign-in was cancelled.')); };
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      received.then(v => { clearTimeout(timer); signal.removeEventListener('abort', abort); resolve(v); });
    }),
    close: () => { server.close(); server.closeAllConnections(); },
  };
}

/** Only real web pages may be opened in the user's browser; a server cannot hand Relay a file: or custom-scheme URL. */
function assertBrowserUrl(url: URL) {
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('The service returned an unsafe sign-in address.');
}

/**
 * Scope to request at sign-in. Protected-resource metadata may advertise less than the authorization server
 * offers (Vercel: `openid` there, `offline_access` here); without `offline_access` such servers issue a
 * short-lived access token and no refresh token, so the session dies at expiry. Ask for it when offered.
 */
async function signInScope(serverUrl: string): Promise<string | undefined> {
  try {
    const info = await discoverOAuthServerInfo(serverUrl);
    if (!info.authorizationServerMetadata?.scopes_supported?.includes('offline_access')) return undefined;
    return [...new Set([...(info.resourceMetadata?.scopes_supported ?? []), 'offline_access'])].join(' ');
  } catch { return undefined; }
}

export async function signIn(id: string, serverUrl: string, openExternal: (url: string) => Promise<void> | void, signal: AbortSignal) {
  const previous = load(id);
  const loopback = await startLoopback(previous.port);
  try {
    const scope = await signInScope(serverUrl);
    // A registration is bound to its redirect URI; register again if the port had to change.
    const record: OAuthRecord = { ...previous, redirectUrl: loopback.redirectUrl, port: loopback.port, tokens: undefined, tokensExpiresAt: undefined, verifier: undefined };
    if (previous.redirectUrl !== loopback.redirectUrl) delete record.client;
    // A client registered for a narrower scope may not be granted the wider one; register again.
    if (scope?.includes('offline_access') && previous.client && !((previous.client as { scope?: string }).scope ?? '').split(' ').includes('offline_access')) delete record.client;
    store(id, record);
    let authorizationUrl: URL | undefined;
    const provider = new RelayOAuthProvider(id, url => { authorizationUrl = url; });
    const first = await auth(provider, { serverUrl, scope });
    if (first === 'AUTHORIZED') return;
    if (!authorizationUrl) throw new Error('The service did not provide a sign-in page.');
    assertBrowserUrl(authorizationUrl);
    signal.throwIfAborted();
    await openExternal(authorizationUrl.toString());
    const params = await loopback.wait(signal);
    if (params.get('error')) throw new Error(`Sign-in was declined: ${params.get('error_description') || params.get('error')}`.slice(0, 300));
    if (!provider.issuedState || params.get('state') !== provider.issuedState) throw new Error('Sign-in response did not match this request. Try again.');
    const code = params.get('code');
    if (!code) throw new Error('The service did not return an authorization code.');
    if (await auth(provider, { serverUrl, authorizationCode: code, scope }) !== 'AUTHORIZED') throw new Error('Sign-in did not complete.');
  } catch (e) {
    const r = load(id); delete r.verifier; store(id, r);
    throw e;
  } finally { loopback.close(); }
}
