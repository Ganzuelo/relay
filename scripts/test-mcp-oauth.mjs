// Offline OAuth tests: real ConnectionService + SDK OAuth client against a local SDK OAuth server. No vendor calls.
// The "browser" is a fetch that follows the authorization redirect back to Relay's loopback listener.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'mcp-oauth-'));
globalThis.__rolesProfile = dir;
const adapterStub = `
const adapter={run:async()=>{}};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {loadState,saveState} from './src/main/store';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const protocol={}; export const app={getPath:()=>globalThis.__rolesProfile}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from("fixture-encrypted:"+s),decryptString:b=>b.toString().slice(18)};' : adapterStub, loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, saveState } = require(path.join(dir, 'test.cjs'));
const { startOAuthFixture } = await import('./mcp-oauth-fixture.mjs');
const fixture = await startOAuthFixture();
const secretsFile = path.join(dir, 'relay', 'secrets.json');
const readSecret = id => { const s = JSON.parse(fs.readFileSync(secretsFile, 'utf8'))['mcp-oauth:' + id]; return s ? JSON.parse(Buffer.from(s, 'base64').toString().slice(18)) : undefined; };

let opened = [];
const browser = async url => { opened.push(url); await fetch(url, { redirect: 'follow' }); };
let c = new Coordinator(); c.state.skillSources = [];
try {
  const conn = await c.connections.save({ name: 'OAuth fixture', transport: 'http', url: fixture.url, enabled: true, auth: 'oauth' });
  assert.equal(conn.signedIn, false);

  // Background use never opens a browser.
  await assert.rejects(c.connections.test(conn.id), /Sign in required/);
  assert.equal(fixture.stats.authorizations, 0); assert.equal(opened.length, 0); assert.equal(conn.status, 'error');

  // Interactive sign-in: discovery, dynamic registration, PKCE, loopback redirect, token exchange, tool discovery.
  await c.connections.signIn(conn.id, browser);
  assert.equal(opened.length, 1);
  const authUrl = new URL(opened[0]);
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.match(authUrl.searchParams.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
  assert.ok(authUrl.searchParams.get('state'));
  assert.equal(fixture.stats.registrations, 1); assert.equal(fixture.stats.codeExchanges, 1);
  assert.equal(conn.signedIn, true); assert.equal(conn.status, 'connected'); assert.equal(conn.tools.length, 3);
  const record = readSecret(conn.id);
  assert.equal(record.tokens.access_token, fixture.stats.lastAccess); assert.ok(!record.verifier || typeof record.verifier === 'string');

  // Nothing token-shaped reaches state.json.
  saveState(c.state, true);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'relay', 'state.json'), 'utf8'), /access-|refresh-/);

  // Restart: a fresh service reconnects from the encrypted session, no browser.
  await c.connections.close(); c = new Coordinator(); c.state.skillSources = [];
  const restored = c.state.mcpConnections.find(x => x.id === conn.id);
  assert.equal(restored.signedIn, true);
  await c.connections.test(conn.id); assert.equal(opened.length, 1);

  // Expired access token refreshes silently; refresh tokens are rotated and saved.
  await c.connections.close(); c = new Coordinator(); c.state.skillSources = [];
  fixture.provider.expireAccessTokens();
  await c.connections.test(conn.id);
  assert.equal(fixture.stats.refreshes, 1); assert.equal(opened.length, 1);
  assert.equal(readSecret(conn.id).tokens.refresh_token, fixture.stats.lastRefresh);

  // Revoked session: reports sign-in required instead of opening a browser.
  await c.connections.close(); c = new Coordinator(); c.state.skillSources = [];
  fixture.provider.revokeAll();
  await assert.rejects(c.connections.test(conn.id), /Sign in required/);
  assert.equal(opened.length, 1);

  // Re-sign-in reuses the registered client and its loopback port.
  const before = fixture.stats.registrations;
  await c.connections.signIn(conn.id, browser);
  assert.equal(fixture.stats.registrations, before); assert.equal(new URL(opened[1]).searchParams.get('redirect_uri'), authUrl.searchParams.get('redirect_uri'));

  // Forged state, user declining, cancellation and a non-web sign-in URL are all rejected.
  fixture.behavior.wrongState = true;
  await assert.rejects(c.connections.signIn(conn.id, browser), /did not match/);
  fixture.behavior.wrongState = false;
  fixture.behavior.decline = true;
  await assert.rejects(c.connections.signIn(conn.id, browser), /declined/);
  fixture.behavior.decline = false;
  const pending = c.connections.signIn(conn.id, () => {});
  await new Promise(r => setTimeout(r, 300)); c.connections.cancelSignIn(conn.id);
  await assert.rejects(pending, /cancelled/);
  const unsafe = await c.connections.save({ name: 'Unsafe', transport: 'http', url: fixture.url, enabled: true, auth: 'oauth' });
  fixture.behavior.unsafeAuthorizeUrl = true; const openedBefore = opened.length;
  await assert.rejects(c.connections.signIn(unsafe.id, browser), /unsafe sign-in address/);
  assert.equal(opened.length, openedBefore);
  fixture.behavior.unsafeAuthorizeUrl = false; await c.connections.remove(unsafe.id);

  // Sign out keeps the client registration but drops tokens; agents lose access until sign-in.
  await c.connections.signIn(conn.id, browser);
  await c.connections.signOut(conn.id);
  const after = readSecret(conn.id);
  assert.ok(after.client && !after.tokens);
  assert.equal(c.state.mcpConnections.find(x => x.id === conn.id).signedIn, false);

  // Changing the server URL ends the session; removing deletes the record.
  await c.connections.signIn(conn.id, browser);
  const current = c.state.mcpConnections.find(x => x.id === conn.id);
  await c.connections.save({ ...current, url: fixture.url.replace('127.0.0.1', 'localhost') }, conn.id);
  assert.equal(readSecret(conn.id), undefined);
  await c.connections.remove(conn.id);
  assert.equal(readSecret(conn.id), undefined);

  // A server without registration that accepts client-ID metadata documents gets Relay's document URL as the client ID,
  // on whatever loopback port is free; the sign-ins above show servers without them still register.
  fixture.behavior.metadataDocuments = true;
  const registrationsBefore = fixture.stats.registrations;
  const cimd = await c.connections.save({ name: 'Metadata client', transport: 'http', url: fixture.url, enabled: true, auth: 'oauth' });
  await c.connections.signIn(cimd.id, browser);
  const cimdUrl = new URL(opened.at(-1));
  assert.equal(cimdUrl.searchParams.get('client_id'), 'https://relay.zpln.io/oauth/client-metadata.json');
  assert.match(cimdUrl.searchParams.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
  assert.equal(fixture.stats.registrations, registrationsBefore); assert.ok(fixture.stats.metadataClients > 0);
  const signedInCimd = c.state.mcpConnections.find(x => x.id === cimd.id);
  assert.equal(signedInCimd.signedIn, true); assert.equal(signedInCimd.status, 'connected'); assert.equal(signedInCimd.tools.length, 3);
  fixture.behavior.metadataDocuments = false; await c.connections.remove(cimd.id);

  // Header connections still report the right advice on 401.
  const plain = await c.connections.save({ name: 'Headers', transport: 'http', url: fixture.url, enabled: true });
  assert.equal(plain.auth, 'headers');
  await assert.rejects(c.connections.test(plain.id), /Authentication required/);
  console.log('PASS: OAuth discovery, dynamic registration, PKCE, loopback redirect, encrypted session, restart reconnect, silent refresh with rotation, revoked-session handling without a browser, client reuse, forged state, decline, cancel, unsafe sign-in URL, sign out, URL change, removal, client-ID metadata documents. Zero model calls.');
} finally { await c.connections.close(); await fixture.close(); }
