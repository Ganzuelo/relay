// A per-run loopback transport keeps renewable OAuth tokens in Relay, not a long-lived child.
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { RuntimeCredentials } from './openaiAuth';

interface Options {
  registrationId: string;
  credentials(expectedId: string, rejectedGeneration?: number): Promise<RuntimeCredentials>;
  fetch?: typeof fetch;
}
export interface ChatGPTTransport { baseUrl: string; token: string; close(): void }
const OMIT_HEADERS = new Set(['authorization', 'host', 'connection', 'content-length', 'content-encoding',
  'accept-encoding', 'cookie', 'set-cookie', 'proxy-authorization', 'proxy-authenticate', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);
const MAX_BODY = 64 * 1024 * 1024;

export async function startChatGPTTransport(options: Options): Promise<ChatGPTTransport> {
  const token = randomBytes(32).toString('base64url');
  const expectedAuth = Buffer.from(`Bearer ${token}`);
  const fetcher = options.fetch ?? fetch;
  const requests = new Set<AbortController>();
  let closed = false;
  const server = http.createServer((request, response) => {
    const abort = new AbortController();
    requests.add(abort);
    request.once('aborted', () => abort.abort());
    response.once('close', () => { if (!response.writableFinished) abort.abort(); });
    const error = (status: number, code: string, message: string) => {
      if (response.headersSent || response.destroyed) { response.destroy(); return; }
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ error: { code, message, type: 'relay_connection_error' } }));
    };
    const run = async () => {
      const supplied = Buffer.from(request.headers.authorization ?? '');
      if (closed || supplied.length !== expectedAuth.length || !timingSafeEqual(supplied, expectedAuth)) {
        error(401, 'unauthorized', 'This Relay model connection is no longer available.'); request.resume(); return;
      }
      // Never accept an arbitrary destination or forward a bearer token across a redirect.
      const route = request.url ?? '';
      if (!((request.method === 'POST' && /^\/v1\/responses(?:\?[^#]*)?$/.test(route))
        || (request.method === 'GET' && /^\/v1\/models(?:\?[^#]*)?$/.test(route)))) {
        error(404, 'unsupported_route', 'Unsupported Relay model request.'); request.resume(); return;
      }
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of request) {
        const data = Buffer.from(chunk); size += data.length;
        if (size > MAX_BODY) { error(413, 'request_too_large', 'This model request exceeds Relay’s 64 MiB limit.'); return; }
        chunks.push(data);
      }
      const body = request.method === 'POST' ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      const connectionHeaders = new Set((request.headers.connection ?? '').split(',').map(h => h.trim().toLowerCase()));
      for (const [key, value] of Object.entries(request.headers)) {
        if (value !== undefined && !OMIT_HEADERS.has(key) && !connectionHeaders.has(key)) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      // Fetch decodes response bodies, so compressed length/encoding headers must not be forwarded.
      headers.set('Accept-Encoding', 'identity');
      const send = async (credentials: RuntimeCredentials) => {
        abort.signal.throwIfAborted();
        if (credentials.registrationId !== options.registrationId) throw new Error('The active ChatGPT account changed.');
        headers.set('Authorization', `Bearer ${credentials.accessToken}`);
        return fetcher(`https://api.openai.com${route}`, { method: request.method, headers, body, redirect: 'error', signal: abort.signal });
      };
      let credentials = await options.credentials(options.registrationId);
      let upstream = await send(credentials);
      let rejectedBody: string | undefined;
      if (upstream.status === 401) {
        rejectedBody = await upstream.text();
        let code: unknown;
        try { const failure = JSON.parse(rejectedBody); code = typeof failure.error === 'string' ? failure.error : failure.error?.code ?? failure.code; } catch { /* Ordinary unauthorized replies are not retried. */ }
        if (code === 'token_expired') {
          abort.signal.throwIfAborted();
          // The vault coalesces callers rejecting the same token generation into one rotation.
          credentials = await options.credentials(options.registrationId, credentials.generation);
          upstream = await send(credentials);
          rejectedBody = undefined;
        }
      }
      abort.signal.throwIfAborted();
      response.statusCode = upstream.status;
      const upstreamConnectionHeaders = new Set((upstream.headers.get('connection') ?? '').split(',').map(h => h.trim().toLowerCase()));
      upstream.headers.forEach((value, key) => { if (!OMIT_HEADERS.has(key) && !upstreamConnectionHeaders.has(key)) response.setHeader(key, value); });
      response.setHeader('Cache-Control', 'no-store');
      if (rejectedBody !== undefined) { response.end(rejectedBody); return; }
      if (upstream.body) await pipeline(Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream), response, { signal: abort.signal });
      else response.end();
    };
    void run().catch(cause => {
      if (abort.signal.aborted || closed) { response.destroy(); return; }
      const code = (cause as { code?: string }).code;
      const reconnect = ['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'].includes(code ?? '')
        || /connect ChatGPT|not authorized|permission is no longer|account changed|renewal was interrupted/i.test((cause as Error).message);
      // Never reflect fetch diagnostics, request headers, or credential values to the child.
      error(reconnect ? 401 : 503, reconnect ? 'chatgpt_reconnect_required' : 'chatgpt_connection_unavailable', reconnect
        ? 'Reconnect ChatGPT in Relay’s Models settings, then retry. Your conversation is preserved.'
        : 'Relay could not renew or reach the ChatGPT connection. Try again. No API billing fallback was used.');
    }).finally(() => requests.delete(abort));
  });
  server.requestTimeout = 0; // Long inference streams are bounded by the owning run's cancellation.
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.unref();
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); throw new Error('Could not open Relay’s private model transport.'); }
  return { token, baseUrl: `http://127.0.0.1:${address.port}/v1`, close() {
    if (closed) return; closed = true;
    for (const controller of requests) controller.abort();
    server.close(); server.closeAllConnections();
  } };
}
