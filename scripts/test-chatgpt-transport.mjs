// Synthetic OAuth and loopback requests only. Never reads a user vault or calls a remote API.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const directory = fs.mkdtempSync(path.resolve('scratch', 'chatgpt-transport-'));
await build({ entryPoints: ['src/main/chatgptTransport.ts'], outfile: path.join(directory, 'transport.cjs'), bundle: true, platform: 'node', format: 'cjs' });
const { startChatGPTTransport } = createRequire(import.meta.url)(path.join(directory, 'transport.cjs'));
const calls = [], renewals = [], upstream = [];
let now = 0, expiresAt = 3600000, generation = 1, mode = '', active = true, failure, canceled = false;
const originalFetch = globalThis.fetch;
const credentials = async (expected, rejected) => {
  calls.push({ expected, rejected });
  if (!active) throw Error('The active ChatGPT account changed.');
  if (failure) throw failure;
  if (now >= expiresAt || rejected === generation) {
    generation++; expiresAt = now + 3600000; renewals.push(generation);
  }
  return { registrationId: expected, generation, accessToken: `synthetic-access-${generation}`, home: directory };
};
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fakeFetch = async (url, init) => {
  assert.ok(String(url).startsWith('https://api.openai.com/v1/'));
  assert.equal(init.redirect, 'error');
  const headers = new Headers(init.headers);
  upstream.push({ url: String(url), authorization: headers.get('authorization'), body: init.body?.toString(), headers });
  if (mode === 'expired-once') { mode = ''; return response({ error: { code: 'token_expired' } }, 401); }
  if (mode === 'expired-always') return response({ error: { code: 'token_expired' } }, 401);
  if (mode === 'unauthorized') return response({ error: { code: 'invalid_token' } }, 401);
  if (mode === 'rate-limit') return response({ error: { code: 'rate_limit_exceeded' } }, 429);
  if (mode === 'network') throw Error(`unsafe diagnostic synthetic-access-${generation}`);
  if (mode === 'slow') {
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: first\n\n'));
      init.signal.addEventListener('abort', () => { canceled = true; controller.error(Error('aborted')); }, { once: true });
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
  }
  return new Response('data: {"type":"response.completed"}\n\n', { headers: { 'Content-Type': 'text/event-stream', 'Content-Encoding': 'identity', 'x-request-id': 'fixture-id' } });
};
const transport = await startChatGPTTransport({ registrationId: 'account-a', credentials, fetch: fakeFetch });
const options = (body = '{"input":"continue","stream":true}') => ({ method: 'POST', headers: { Authorization: `Bearer ${transport.token}`, 'Content-Type': 'application/json', 'OpenAI-Beta': 'responses=experimental', Cookie: 'must-not-forward' }, body });
const request = async body => { const result = await originalFetch(transport.baseUrl + '/responses', options(body)); return { result, text: await result.text() }; };
try {
  assert.ok(!transport.token.startsWith('synthetic-access-'), 'Child capability is not an OAuth access token');
  let result = await originalFetch(transport.baseUrl + '/responses', { method: 'POST', body: '{}' });
  assert.equal(result.status, 401); await result.text(); assert.equal(calls.length, 0);
  result = await originalFetch(transport.baseUrl + '/other', options()); assert.equal(result.status, 404); await result.text();
  assert.equal(calls.length, 0, 'Invalid credentials/routes cannot trigger a refresh');
  result = (await request()).result; assert.equal(result.status, 200); assert.equal(result.headers.get('content-encoding'), null);
  assert.equal(result.headers.get('x-request-id'), 'fixture-id');
  assert.equal(upstream.at(-1).authorization, 'Bearer synthetic-access-1');
  assert.equal(upstream.at(-1).headers.get('cookie'), null);
  assert.equal(upstream.at(-1).headers.get('openai-beta'), 'responses=experimental');

  // Same transport/child, after tools have run and the user leaves an approval overnight.
  const beforeIdle = upstream.length;
  now += 12 * 60 * 60 * 1000;
  assert.equal((await request('{"input":"tool result","stream":true}')).result.status, 200);
  assert.equal(upstream.length, beforeIdle + 1, 'Only the next model request is sent after idle');
  assert.equal(upstream.at(-1).authorization, 'Bearer synthetic-access-2');

  const beforeExpiry = upstream.length, beforeRenewal = renewals.length;
  mode = 'expired-once'; const payload = '{"input":"existing tool outputs","stream":true}';
  assert.equal((await request(payload)).result.status, 200);
  assert.equal(upstream.length, beforeExpiry + 2);
  assert.deepEqual(upstream.slice(beforeExpiry).map(x => x.body), [payload, payload], 'Retry only the rejected HTTP payload');
  assert.equal(renewals.length, beforeRenewal + 1);
  assert.equal(upstream.at(-1).authorization, 'Bearer synthetic-access-3');

  for (const [nextMode, status, attempts] of [['expired-always', 401, 2], ['unauthorized', 401, 1], ['rate-limit', 429, 1], ['network', 503, 1]]) {
    mode = nextMode; const before = upstream.length; const reply = await request();
    assert.equal(reply.result.status, status); assert.equal(upstream.length, before + attempts, nextMode + ' retry boundary');
    assert.ok(!reply.text.includes('synthetic-access-') && !reply.text.includes(transport.token));
  }
  mode = ''; active = false; const beforeAccountChange = upstream.length;
  const changed = await request(); assert.equal(changed.result.status, 401); assert.match(changed.text, /Reconnect ChatGPT/);
  assert.equal(upstream.length, beforeAccountChange, 'Never forward using a different active account');
  active = true;
  failure = Object.assign(Error('synthetic secret must not escape'), { code: 'invalid_grant' });
  const revoked = await request(); assert.equal(revoked.result.status, 401); assert.match(revoked.text, /Reconnect ChatGPT/); assert.ok(!revoked.text.includes('synthetic secret'));
  failure = undefined;
  mode = 'slow'; const stream = await originalFetch(transport.baseUrl + '/responses', options());
  const reader = stream.body.getReader(); assert.ok((await reader.read()).value.length > 0, 'SSE reaches the child before completion');
  transport.close();
  try { await reader.read(); } catch { /* Closing the owning run terminates its stream. */ }
  await new Promise(r => setTimeout(r, 20)); assert.equal(canceled, true);
  await assert.rejects(originalFetch(transport.baseUrl + '/responses', options()), /fetch failed/);
  console.log('PASS: overnight idle within a run, per-request renewal, one expired-token retry, no unauthorized/rate-limit/network retries, SSE, cancellation, account binding, secret isolation and closed-transport cleanup.');
} finally { transport.close(); }
