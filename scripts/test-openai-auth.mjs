import { build } from 'esbuild';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { generateKeyPairSync, sign, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const directory = fs.mkdtempSync(path.resolve('scratch', 'chatgpt-auth-'));
await build({ entryPoints: ['src/main/openaiAuth.ts', 'src/main/codexLaunch.ts'], outdir: directory, bundle: true, platform: 'node', format: 'cjs', outExtension: { '.js': '.cjs' } });
const require = createRequire(import.meta.url);
const { OpenAIAccounts } = require(path.join(directory, 'openaiAuth.cjs'));
const { codexLaunch } = require(path.join(directory, 'codexLaunch.cjs'));
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture-key', alg: 'RS256', use: 'sig' };
const key = randomBytes(32);
const options = {
  directory,
  encrypt(value) { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); const data = Buffer.concat([cipher.update(value), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64'); },
  decrypt(value) { const data = Buffer.from(value, 'base64'), decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); decipher.setAuthTag(data.subarray(12, 28)); return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString(); },
};
let now = Date.now(), auth, subject = 'person-a', serial = 0, refreshes = 0, mode = '', clientSerial = 0;
const requests = [], originalFetch = globalThis.fetch;
function jwt(client, nonce) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture-key' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss: mode === 'bad-issuer' ? 'https://example.test' : 'https://auth.openai.com', sub: subject, email: 'same@example.test', aud: mode === 'bad-audience' ? 'other-client' : client, nonce: mode === 'bad-nonce' ? 'wrong' : nonce, exp: Math.floor(now / 1000) + (mode === 'expired' ? -10 : 3600) })).toString('base64url');
  const value = `${header}.${payload}`;
  const signature = sign('RSA-SHA256', Buffer.from(value), privateKey);
  if (mode === 'bad-signature') signature[0] ^= 1;
  return `${value}.${signature.toString('base64url')}`;
}
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'x-request-id': 'fixture-request' } });
const fakeFetch = async (input, init = {}) => {
  const url = String(input); requests.push({ url, init });
  if (url.endsWith('/.well-known/jwks.json')) return response({ keys: [jwk] });
  if (url.endsWith('/.well-known/openid-configuration')) return response({ revocation_endpoint: 'https://auth.openai.com/revoke' });
  if (url.endsWith('/revoke')) return mode === 'revocation-network' ? Promise.reject(Error('offline')) : new Response('', { status: 200 });
  if (url.endsWith('/models')) return response({ models: [{ slug: 'hidden', visibility: 'hidden' }, { slug: 'eligible-model', display_name: 'Eligible', visibility: 'list' }] });
  assert.equal(url, 'https://auth.openai.com/api/accounts/oauth/token');
  const form = new URLSearchParams(init.body); assert.equal(form.get('resource'), 'https://api.openai.com/v1');
  if (form.get('grant_type') === 'refresh_token') {
    refreshes++;
    if (mode === 'transient') return response({ detail: 'temporarily unavailable' }, 503);
    if (mode === 'revoked') return response({ error: 'invalid_grant' }, 400);
    if (mode === 'uncertain') throw Error('connection lost');
    await new Promise(resolve => setTimeout(resolve, 80));
  } else {
    assert.equal(form.get('redirect_uri'), auth.searchParams.get('redirect_uri'));
    assert.ok(form.get('code_verifier'));
  }
  serial++;
  return response({ ...(mode === 'no-plan' ? {} : { access_token: `synthetic-access-${serial}`, refresh_token: `synthetic-refresh-${serial}` }), token_type: 'Bearer', expires_in: 3600,
    scope: mode === 'no-plan' ? 'openid email offline_access' : 'openid email offline_access resource.invoke chatgpt.tokens.use.direct',
    ...(form.get('grant_type') === 'authorization_code' ? { id_token: jwt(form.get('client_id'), auth.searchParams.get('nonce')) } : {}) });
};
const service = new OpenAIAccounts({ ...options, fetch: fakeFetch, now: () => now });
async function browser(url) {
  auth = new URL(url); assert.equal(auth.origin, 'https://auth.openai.com');
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(auth.searchParams.get('ext_agent_host_id').startsWith('urn:uuid:'));
  const callback = new URL(auth.searchParams.get('redirect_uri')); assert.equal(callback.hostname, '127.0.0.1');
  const client = auth.searchParams.get('client_id') === 'dynamic_agent_client' ? `oaiapp_fixture_${++clientSerial}` : auth.searchParams.get('client_id');
  callback.search = new URLSearchParams({ state: auth.searchParams.get('state'), code: 'fixture-code', client_id: client }).toString();
  const wrong = new URL(callback); wrong.searchParams.set('state', 'wrong');
  assert.equal((await originalFetch(wrong)).status, 400, 'Reject unbound callback');
  assert.equal((await originalFetch(callback)).status, 200);
}
assert.equal(service.status().signedIn, false);
let status = await service.login(browser);
assert.equal(status.planEnabled, true); assert.equal(status.showPlanWelcome, true);
const a = status.registrationId, host = auth.searchParams.get('ext_agent_host_id');
assert.equal((await service.models())[0].value, 'eligible-model');
assert.ok(!fs.readFileSync(path.join(directory, 'chatgpt-oauth.enc'), 'utf8').includes('synthetic-'));
const restarted = new OpenAIAccounts({ ...options, fetch: fakeFetch, now: () => now });
assert.equal(restarted.status().registrationId, a);
status = await restarted.login(browser, a);
assert.equal(auth.searchParams.get('ext_agent_host_id'), host); assert.equal(status.showPlanWelcome, false);
now += 3_500_000;
const before = refreshes;
const [first, second] = await Promise.all([service.credentials(a), restarted.credentials(a)]);
assert.equal(refreshes, before + 1, 'One rotating refresh across service instances');
assert.equal(first.accessToken, second.accessToken);
assert.equal(first.generation, second.generation);
const generation = first.generation;
const beforeRejected = refreshes;
const [renewed, sharedRenewal] = await Promise.all([service.credentials(a, generation), restarted.credentials(a, generation)]);
assert.equal(refreshes, beforeRejected + 1, 'Concurrent expired-token rejections rotate one generation only once');
assert.equal(renewed.accessToken, sharedRenewal.accessToken);
assert.ok(renewed.generation > generation);
await service.credentials(a, generation);
assert.equal(refreshes, beforeRejected + 1, 'A late rejection of an older generation reuses the replacement');
const beforeOvernight = refreshes;
now += 12 * 60 * 60 * 1000;
assert.ok((await restarted.credentials(a)).generation > renewed.generation);
assert.equal(refreshes, beforeOvernight + 1, 'First request after overnight idle renews credentials');
now += 3_500_000; mode = 'transient';
await assert.rejects(service.credentials(a), /HTTP 503/); assert.equal(service.status().signedIn, true);
mode = ''; assert.ok((await service.credentials(a)).generation > generation);
subject = 'person-b';
status = await service.login(browser); const b = status.registrationId;
assert.notEqual(a, b); assert.equal(status.registrations.length, 2, 'Same email does not merge registrations');
await assert.rejects(service.credentials(a), /account changed/);
assert.equal((await service.select(a)).registrationId, a);
for (mode of ['bad-nonce', 'bad-issuer', 'bad-audience', 'expired', 'bad-signature']) await assert.rejects(service.login(browser, a), /identity validation/);
assert.equal(service.status().registrationId, a, 'Bad identity does not replace active account');
mode = '';
await assert.rejects(service.login(async url => {
  const u = new URL(url), callback = new URL(u.searchParams.get('redirect_uri'));
  callback.search = new URLSearchParams({ state: u.searchParams.get('state'), error: 'access_denied' }).toString();
  await originalFetch(callback);
}, a), /declined/);
assert.equal(service.status().registrationId, a);
mode = '';
let opened; const ready = new Promise(resolve => { opened = resolve; });
const pending = service.login(url => { auth = new URL(url); opened(); });
await ready; service.cancelLogin(); await assert.rejects(pending, /canceled/);
assert.equal(service.status().registrationId, a);
subject = 'person-a'; mode = 'no-plan';
status = await service.login(browser, a); assert.equal(status.signedIn, true); assert.equal(status.planEnabled, false);
await assert.rejects(service.credentials(a), /not authorized|Connect ChatGPT/);
mode = ''; await service.login(browser, a);
now += 3_500_000; mode = 'uncertain';
await assert.rejects(service.credentials(a), /Could not reach/);
mode = ''; const ambiguousRefreshes = refreshes;
await assert.rejects(restarted.credentials(a), /renewal was interrupted/); assert.equal(refreshes, ambiguousRefreshes, 'Never replay an uncertain refresh');
await service.login(browser, a);
now += 3_500_000; mode = 'revoked';
await assert.rejects(service.credentials(a), /invalid_grant/); assert.equal(service.status().signedIn, false);
mode = ''; await service.select(b); const bToken = await service.credentials(b);
mode = 'revocation-network'; status = await service.logout();
assert.equal(status.signedIn, false); assert.match(status.detail, /not confirmed/);
assert.equal(status.registrations.length, 2, 'Signout retains registrations');
const launch = codexLaunch(bToken);
assert.equal(launch.env.CODEX_HOME, bToken.home); assert.equal(launch.env.OPENAI_API_KEY, undefined);
assert.equal(launch.config.sqlite_home, path.join(bToken.home, 'sqlite'));
assert.equal(launch.config['model_providers.openai_chatgpt_plan.base_url'], 'https://api.openai.com/v1');
assert.ok(!launch.args.join(' ').includes(bToken.accessToken));
assert.ok(launch.config['shell_environment_policy.exclude'].includes('ACCESS_TOKEN'));
assert.ok(requests.every(r => new URL(r.url).hostname === 'auth.openai.com' || new URL(r.url).hostname === 'api.openai.com'));
console.log('PASS: OAuth state/PKCE/JWT, encrypted restart, account ownership, rotating refresh concurrency, transient/revoked/uncertain renewal, consent, cancellation, revocation, catalog and isolated launch. Only synthetic credentials and loopback callbacks used.');
