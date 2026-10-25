// Relay owns this OAuth grant. Never consult Codex/ChatGPT credential stores.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomBytes, randomUUID, createHash, createPublicKey, verify, timingSafeEqual } from 'node:crypto';
import type { AccountStatus, RuntimeModel } from '../shared/types';

const ISSUER = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
const DIRECT = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${DIRECT}`;
interface Registration {
  id: string; clientId: string; subject: string; email?: string; label: string;
  accessToken?: string; refreshToken?: string; idToken?: string;
  scopes: string[]; expiresAt: number; generation: number;
  refreshPending?: boolean;
  planWelcomeShown?: boolean;
}
interface Vault { version: 1; hostId: string; active?: string; registrations: Registration[] }
export interface RuntimeCredentials { registrationId: string; accessToken: string; generation: number; home: string }
interface Options {
  directory: string;
  encrypt(value: string): string;
  decrypt(value: string): string;
  fetch?: typeof fetch;
  now?: () => number;
}
const random = () => randomBytes(32).toString('base64url');
const terminalRefresh = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

export class OpenAIAccounts {
  private pending?: { cancel(): void };
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  constructor(private readonly options: Options) { this.fetcher = options.fetch ?? fetch; this.now = options.now ?? Date.now; }
  private get file() { return path.join(this.options.directory, 'chatgpt-oauth.enc'); }
  private load(): Vault {
    if (!fs.existsSync(this.file)) return { version: 1, hostId: `urn:uuid:${randomUUID()}`, registrations: [] };
    try {
      const v = JSON.parse(this.options.decrypt(fs.readFileSync(this.file, 'utf8'))) as Vault;
      if (v.version !== 1 || !Array.isArray(v.registrations) || !v.hostId) throw new Error();
      return v;
    } catch { throw new Error('Relay could not unlock its ChatGPT credentials. Your saved file has been preserved.'); }
  }
  private save(v: Vault) {
    fs.mkdirSync(this.options.directory, { recursive: true, mode: 0o700 });
    const encrypted = this.options.encrypt(JSON.stringify(v));
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(tmp, encrypted, { mode: 0o600, flag: 'wx', flush: true }); fs.renameSync(tmp, this.file); }
    finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  }
  // A second Relay process cannot consume a rotating refresh token concurrently.
  private async transaction<T>(fn: (vault: Vault) => Promise<T> | T): Promise<T> {
    fs.mkdirSync(this.options.directory, { recursive: true, mode: 0o700 });
    const lock = `${this.file}.lock`;
    let fd: number | undefined;
    const deadline = Date.now() + 10_000;
    while (fd === undefined) {
      try { fd = fs.openSync(lock, 'wx', 0o600); fs.writeFileSync(fd, String(process.pid)); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        let alive = true;
        try { const pid = Number(fs.readFileSync(lock, 'utf8')); if (pid > 0) process.kill(pid, 0); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false; }
        // Do not replay a possibly consumed refresh token after a crashed refresh.
        if (!alive) { fs.unlinkSync(lock); continue; }
        if (Date.now() >= deadline) throw new Error('ChatGPT credentials are busy in another Relay process. Try again.');
        await new Promise(resolve => setTimeout(resolve, 40));
      }
    }
    try { return await fn(this.load()); }
    finally { fs.closeSync(fd); fs.unlinkSync(lock); }
  }
  status(): AccountStatus {
    const v = this.load(), a = v.registrations.find(r => r.id === v.active);
    return { signedIn: !!a?.idToken, registrationId: a?.id, email: a?.email,
      planEnabled: !!a?.accessToken && !!a.refreshToken && !a.refreshPending && a.scopes.includes(DIRECT),
      detail: a?.refreshPending ? 'Reconnect ChatGPT after an interrupted token renewal.' : a?.idToken ? (a.scopes.includes(DIRECT) ? 'Connected to Relay' : 'Signed in; ChatGPT plan use is not authorized.') : 'Connect ChatGPT to Relay. Existing Codex sign-ins are kept separate.',
      registrations: v.registrations.map(r => ({ id: r.id, label: r.label, signedIn: !!r.idToken })) };
  }
  cancelLogin() { this.pending?.cancel(); }
  async select(id: string): Promise<AccountStatus> {
    if (this.pending) throw new Error('Finish or cancel sign-in first.');
    await this.transaction(v => { if (!v.registrations.some(r => r.id === id)) throw new Error('Unknown ChatGPT registration.'); v.active = id; this.save(v); });
    return this.status();
  }
  private async json(url: string, init: RequestInit = {}) {
    let response: Response;
    try { response = await this.fetcher(url, { ...init, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(20_000) }); }
    catch { throw new Error('Could not reach OpenAI. Your saved connection has been preserved.'); }
    let body: any;
    try { body = await response.json(); } catch { body = {}; }
    if (!response.ok) {
      const code = typeof body.error === 'string' ? body.error : body.error?.code;
      const safeCode = typeof code === 'string' && /^[a-z0-9_]{1,100}$/.test(code) ? code : undefined;
      const requestId = response.headers.get('x-request-id');
      const error = new Error(`OpenAI request failed (HTTP ${response.status}${safeCode ? `, ${safeCode}` : ''}).${requestId && /^[\w-]{1,150}$/.test(requestId) ? ` Request ID: ${requestId}.` : ''} No API billing fallback was used.`);
      Object.assign(error, { code: safeCode, status: response.status, requestId,
        bodyShape: Array.isArray(body) ? 'array' : body && typeof body === 'object' ? Object.keys(body).filter(k => /^[a-z_]{1,50}$/.test(k)) : typeof body }); throw error;
    }
    return body;
  }
  private token(form: Record<string, string>) { return this.json(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) }); }
  private async identity(token: string, clientId: string, nonce: string) {
    try {
      const parts = token.split('.'); if (parts.length !== 3) throw new Error();
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
      if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error();
      const jwks = await this.json(`${ISSUER}/.well-known/jwks.json`);
      const jwk = jwks.keys?.find((k: any) => k.kid === header.kid && k.kty === 'RSA' && (!k.use || k.use === 'sig') && (!k.alg || k.alg === 'RS256'));
      if (!jwk || !verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw new Error();
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
      const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (claims.iss !== ISSUER || !audience.includes(clientId) || (audience.length > 1 && claims.azp !== clientId) || typeof claims.exp !== 'number' || claims.exp * 1000 <= this.now() || (claims.nbf && claims.nbf * 1000 > this.now() + 30_000) || claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub) throw new Error();
      return { subject: claims.sub as string, email: typeof claims.email === 'string' ? claims.email : undefined };
    } catch { throw new Error('OpenAI identity validation failed. The existing Relay connection was not replaced.'); }
  }
  private tokens(a: Registration, result: any) {
    if (typeof result.access_token !== 'string' || !result.access_token || typeof result.refresh_token !== 'string' || !result.refresh_token || result.token_type?.toLowerCase() !== 'bearer' || !Number.isFinite(result.expires_in) || result.expires_in <= 0) throw new Error('OpenAI returned incomplete credentials. Reconnect the account.');
    a.accessToken = result.access_token; a.refreshToken = result.refresh_token;
    if (typeof result.id_token === 'string') a.idToken = result.id_token;
    if (typeof result.scope === 'string') a.scopes = result.scope.split(/\s+/).filter(Boolean);
    a.expiresAt = this.now() + result.expires_in * 1000; a.generation++;
    delete a.refreshPending;
  }
  async login(openUrl: (url: string) => void | Promise<void>, registrationId?: string): Promise<AccountStatus> {
    if (this.pending) throw new Error('A ChatGPT sign-in is already pending.');
    let cancel!: () => void; let wasCanceled = false;
    const canceled = new Promise<never>((_, reject) => { cancel = () => { wasCanceled = true; reject(new Error('ChatGPT sign-in canceled. Your existing connection was kept.')); }; });
    void canceled.catch(() => {});
    this.pending = { cancel };
    const listener = http.createServer(); let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const snapshot = await this.transaction(v => { this.save(v); return structuredClone(v); });
      const selected = registrationId ? snapshot.registrations.find(r => r.id === registrationId) : undefined;
      if (registrationId && !selected) throw new Error('Unknown ChatGPT registration.');
      const state = random(), nonce = random(), verifier = random();
      const callback = new Promise<URL>((resolve, reject) => {
        listener.on('request', (req, res) => {
          const u = new URL(req.url ?? '/', 'http://127.0.0.1');
          if (req.method !== 'GET' || u.pathname !== '/auth/callback') { res.writeHead(404).end(); return; }
          const received = Buffer.from(u.searchParams.get('state') ?? ''), expected = Buffer.from(state);
          if (received.length !== expected.length || !timingSafeEqual(received, expected)) { res.writeHead(400).end('Invalid sign-in state.'); return; }
          res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Return to Relay to finish connecting ChatGPT.');
          if (u.searchParams.has('error')) reject(new Error('ChatGPT authorization was declined. Your existing connection was kept.')); else resolve(u);
        });
      });
      void callback.catch(() => {});
      await new Promise<void>((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
      const address = listener.address(); if (!address || typeof address === 'string') throw new Error('Could not start sign-in callback.');
      const redirect = `http://127.0.0.1:${address.port}/auth/callback`;
      const url = new URL(`${ISSUER}/api/accounts/authorize`);
      url.search = new URLSearchParams({ client_id: selected?.clientId ?? 'dynamic_agent_client', ext_agent_host_id: snapshot.hostId,
        ...(selected ? {} : { agent_name_hint: 'relay' }), response_type: 'code', redirect_uri: redirect, scope: SCOPES, resource: RESOURCE,
        ...(selected && !selected.scopes.includes(DIRECT) ? { prompt: 'consent' } : {}),
        state, nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
      // Deliberately omit id_token_hint from URLs to keep secrets out of browser diagnostics.
      timer = setTimeout(cancel, 5 * 60_000);
      await openUrl(url.toString());
      const result = await Promise.race([callback, canceled]);
      const clientId = result.searchParams.get('client_id') ?? selected?.clientId;
      const code = result.searchParams.get('code');
      if (!code || !clientId || clientId === 'dynamic_agent_client' || (selected && clientId !== selected.clientId)) throw new Error('OpenAI returned an incomplete or mismatched registration.');
      const tokens = await Promise.race([this.token({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource: RESOURCE }), canceled]);
      const identity = await Promise.race([this.identity(tokens.id_token, clientId, nonce), canceled]);
      if (selected && identity.subject !== selected.subject) throw new Error('A different ChatGPT account signed in. Add it as a separate connection.');
      let showPlanWelcome = false;
      await this.transaction(v => {
        if (wasCanceled) throw new Error('ChatGPT sign-in canceled. Your existing connection was kept.');
        const existing = v.registrations.find(r => r.clientId === clientId && r.subject === identity.subject);
        const a: Registration = existing ?? { id: randomUUID(), clientId, ...identity, label: `${identity.email ?? 'ChatGPT account'} · ${v.registrations.length + 1}`, scopes: [], expiresAt: 0, generation: 0 };
        a.scopes = typeof tokens.scope === 'string' ? tokens.scope.split(/\s+/).filter(Boolean) : [];
        if (a.scopes.includes(DIRECT)) this.tokens(a, tokens);
        else {
          // A validated identity without plan consent remains signed in, but cannot supply inference credentials.
          delete a.accessToken; delete a.refreshToken; delete a.refreshPending;
          a.idToken = tokens.id_token; a.expiresAt = 0; a.generation++;
        }
        a.email = identity.email;
        if (a.scopes.includes(DIRECT) && !a.planWelcomeShown) { showPlanWelcome = true; a.planWelcomeShown = true; }
        if (!existing) v.registrations.push(a);
        v.active = a.id; this.save(v);
      });
      return { ...this.status(), showPlanWelcome };
    } finally { clearTimeout(timer); if (listener.listening) listener.close(); this.pending = undefined; }
  }
  async credentials(expectedId?: string, rejectedGeneration?: number): Promise<RuntimeCredentials> {
    return this.transaction(async v => {
      const a = v.registrations.find(r => r.id === v.active);
      if (!a?.idToken) throw new Error('Connect ChatGPT to Relay in Models. Existing Codex credentials are not used.');
      if (expectedId && a.id !== expectedId) throw new Error('The active ChatGPT account changed. Review this task before sending.');
      if (!a.scopes.includes(DIRECT)) throw new Error('ChatGPT plan use is not authorized. Reconnect with plan permission or explicitly choose a separately billed API key.');
      if (a.refreshPending) throw new Error('The last token renewal was interrupted. Reconnect ChatGPT to Relay before continuing; the saved token will not be replayed.');
      if (!a.accessToken || !a.refreshToken) throw new Error('Reconnect ChatGPT to Relay to renew inference access.');
      if (a.expiresAt - this.now() < 120_000 || a.generation === rejectedGeneration) {
        a.refreshPending = true; this.save(v);
        try { const tokens = await this.token({ grant_type: 'refresh_token', client_id: a.clientId, refresh_token: a.refreshToken, resource: RESOURCE }); this.tokens(a, tokens); this.save(v); }
        catch (e) {
          if (terminalRefresh.has((e as any).code)) { delete a.accessToken; delete a.refreshToken; delete a.idToken; delete a.refreshPending; this.save(v); }
          else if ((e as any).status) { delete a.refreshPending; this.save(v); }
          throw e;
        }
      }
      if (!a.scopes.includes(DIRECT)) throw new Error('ChatGPT plan permission is no longer enabled. Reconnect the account.');
      return { registrationId: a.id, accessToken: a.accessToken!, generation: a.generation, home: path.join(this.options.directory, 'runtimes', 'codex', a.id) };
    });
  }
  async models(): Promise<RuntimeModel[]> {
    const a = await this.credentials();
    const result = await this.json(`${RESOURCE}/models`, { headers: { Authorization: `Bearer ${a.accessToken}` } });
    const active = this.status();
    if (active.registrationId !== a.registrationId || !active.planEnabled) throw new Error('The ChatGPT connection changed while loading models. Try again.');
    if (!Array.isArray(result.models)) throw new Error('OpenAI returned an unsupported model catalog.');
    return result.models.filter((m: any) => m.visibility === 'list' && typeof m.slug === 'string').map((m: any) => ({ value: m.slug, label: typeof m.display_name === 'string' ? m.display_name : m.slug }));
  }
  async logout(): Promise<AccountStatus> {
    if (this.pending) throw new Error('Finish or cancel sign-in first.');
    let confirmed = true;
    await this.transaction(async v => {
      const a = v.registrations.find(r => r.id === v.active); if (!a) return;
      if (a.refreshToken) {
        try {
          const discovery = await this.json(`${ISSUER}/.well-known/openid-configuration`);
          const endpoint = new URL(discovery.revocation_endpoint);
          if (endpoint.origin !== ISSUER) throw new Error();
          const response = await this.fetcher(endpoint, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: a.refreshToken, token_type_hint: 'refresh_token', client_id: a.clientId }), signal: AbortSignal.timeout(20_000) });
          confirmed = response.status === 200;
        } catch { confirmed = false; }
      }
      delete a.accessToken; delete a.refreshToken; delete a.idToken; delete a.refreshPending; a.scopes = []; a.expiresAt = 0; this.save(v);
    });
    return { ...this.status(), detail: confirmed ? 'Disconnected from Relay. Other applications were not signed out.' : 'Disconnected locally. Remote revocation was not confirmed; disconnect Relay in ChatGPT settings.' };
  }
}
