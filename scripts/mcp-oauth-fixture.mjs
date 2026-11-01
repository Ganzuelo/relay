// Local OAuth-protected MCP service for tests only: SDK auth router (metadata, dynamic registration, PKCE token
// exchange) with an auto-approving authorize step, refresh tokens, and switches for failure cases.
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { fixtureServer } from './mcp-fixture.mjs';

class FixtureAuthProvider {
  constructor(stats, behavior) {
    this.stats = stats; this.behavior = behavior;
    this.clients = new Map(); this.codes = new Map(); this.tokens = new Map(); this.refreshTokens = new Map();
    this.clientsStore = {
      // Stands in for fetching a client-ID metadata document; mirrors Relay's published one, without network access.
      getClient: async id => {
        if (!behavior.metadataDocuments || !id.startsWith('https://')) return this.clients.get(id);
        stats.metadataClients++;
        return { client_id: id, client_name: 'Relay', redirect_uris: ['http://127.0.0.1/oauth/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
      },
      registerClient: async client => { stats.registrations++; this.clients.set(client.client_id, client); return client; },
    };
  }
  async authorize(client, params, res) {
    this.stats.authorizations++; this.stats.lastAuthorizationScope = (params.scopes ?? []).join(' ');
    const target = new URL(params.redirectUri);
    if (this.behavior.decline) target.searchParams.set('error', 'access_denied');
    else {
      const code = randomUUID(); this.codes.set(code, { client, params });
      target.searchParams.set('code', code);
    }
    target.searchParams.set('state', this.behavior.wrongState ? 'forged' : params.state ?? '');
    res.redirect(target.toString());
  }
  async challengeForAuthorizationCode(_client, code) { return this.codes.get(code).params.codeChallenge; }
  issue(clientId, withRefresh = true) {
    const access = 'access-' + randomUUID(), refresh = 'refresh-' + randomUUID();
    this.tokens.set(access, { clientId, expiresAt: Date.now() + 3600_000 });
    this.stats.lastAccess = access;
    if (!withRefresh) return { access_token: access, token_type: 'bearer', expires_in: 3600 };
    this.refreshTokens.set(refresh, clientId);
    this.stats.lastRefresh = refresh;
    return { access_token: access, refresh_token: refresh, token_type: 'bearer', expires_in: 3600 };
  }
  async exchangeAuthorizationCode(client, code) {
    const data = this.codes.get(code);
    if (!data || data.client.client_id !== client.client_id) throw new Error('Invalid authorization code');
    this.codes.delete(code); this.stats.codeExchanges++;
    // Vercel-like mode: a refresh token is issued only when offline_access was requested at authorization time.
    const offline = (data.params.scopes ?? []).includes('offline_access');
    return this.issue(client.client_id, !this.behavior.offlineAccessRequired || offline);
  }
  async exchangeRefreshToken(client, refresh) {
    if (this.refreshTokens.get(refresh) !== client.client_id) {
      const { InvalidGrantError } = await import('@modelcontextprotocol/sdk/server/auth/errors.js');
      throw new InvalidGrantError('Refresh token revoked');
    }
    this.refreshTokens.delete(refresh); this.stats.refreshes++;
    return this.issue(client.client_id);
  }
  async verifyAccessToken(token) {
    const t = this.tokens.get(token);
    if (!t) { const { InvalidTokenError } = await import('@modelcontextprotocol/sdk/server/auth/errors.js'); throw new InvalidTokenError('Invalid or expired token'); }
    return { token, clientId: t.clientId, scopes: [], expiresAt: Math.floor(t.expiresAt / 1000) };
  }
  expireAccessTokens() { this.tokens.clear(); }
  revokeAll() { this.tokens.clear(); this.refreshTokens.clear(); }
}

export async function startOAuthFixture() {
  const stats = { registrations: 0, metadataClients: 0, authorizations: 0, codeExchanges: 0, refreshes: 0, calls: 0, writes: 0, failures: 0, lastAccess: '', lastRefresh: '' };
  const behavior = { decline: false, wrongState: false, unsafeAuthorizeUrl: false, metadataDocuments: false, offlineAccessRequired: false };
  let app;
  const server = http.createServer((req, res) => app(req, res));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = new URL(`http://127.0.0.1:${server.address().port}`);
  const mcpUrl = new URL('/mcp', base);
  const provider = new FixtureAuthProvider(stats, behavior);
  app = express();
  // Lets a test make the authorization server hand out a non-web sign-in URL, or accept client-ID metadata documents
  // instead of dynamic registration.
  app.get('/.well-known/oauth-authorization-server', (req, res, next) => {
    // Vercel-like split: the authorization server advertises offline_access even though the protected-resource
    // metadata (served by the router below, scopesSupported: []) does not.
    if (behavior.offlineAccessRequired) return res.json({ issuer: base.href, authorization_endpoint: new URL('/authorize', base).href, token_endpoint: new URL('/token', base).href,
      registration_endpoint: new URL('/register', base).href, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
      scopes_supported: ['openid', 'offline_access'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_post', 'none'] });
    if (behavior.metadataDocuments) return res.json({ issuer: base.href, authorization_endpoint: new URL('/authorize', base).href, token_endpoint: new URL('/token', base).href,
      response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], client_id_metadata_document_supported: true });
    if (!behavior.unsafeAuthorizeUrl) return next();
    res.json({ issuer: base.href, authorization_endpoint: 'file:///C:/Windows/System32/calc.exe', token_endpoint: new URL('/token', base).href,
      registration_endpoint: new URL('/register', base).href, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] });
  });
  app.use(mcpAuthRouter({ provider, issuerUrl: base, resourceServerUrl: mcpUrl, scopesSupported: [] }));
  const bearer = requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });
  app.post('/mcp', bearer, express.json(), async (req, res) => {
    const mcp = fixtureServer(stats);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); mcp.close(); });
    await mcp.connect(transport); await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', bearer, (_req, res) => res.status(405).end());
  return { url: mcpUrl.href, stats, behavior, provider, close: () => new Promise(r => { server.close(r); server.closeAllConnections(); }) };
}
