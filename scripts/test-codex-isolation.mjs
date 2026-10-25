import { build } from 'esbuild';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { codexAuthFixture } from './codex-auth-fixture.mjs';

const directory = fs.mkdtempSync(path.resolve('scratch', 'codex-isolation-'));
let mode = '', launches = [], methods = [], serial = 0, threads = [], turnCount = 0, killed = 0;
globalThis.__fakeSpawn = (executable, args, options) => {
  launches.push({ executable, args, options });
  const p = new EventEmitter(); p.stdout = new PassThrough(); p.stderr = new PassThrough();
  let threadId;
  const receive = msg => setImmediate(() => p.stdout.write(JSON.stringify(msg) + '\n'));
  const thread = () => {
    const location = path.join(mode === 'shared' || mode === 'resume-shared' ? directory : options.env.CODEX_HOME, `${threadId}.jsonl`);
    return { id: threadId, path: mode === 'resume-namespaced' ? path.toNamespacedPath(location) : location };
  };
  p.stdin = { end() {}, write(line) {
    const m = JSON.parse(line); if (m.method) methods.push(m.method);
    if (m.method === 'initialize') receive({ id: m.id, result: {} });
    if (m.method === 'thread/start') { threadId = `private-${++serial}`; threads.push(m.params); receive({ id: m.id, result: { thread: thread() } }); }
    if (m.method === 'thread/resume') {
      threadId = m.params.threadId;
      receive(mode === 'resume-network' ? { id: m.id, error: { code: -32000, message: 'Network unavailable' } } : { id: m.id, result: { thread: thread() } });
    }
    if (m.method === 'turn/start') {
      turnCount++;
      if (mode === 'start-failed') { receive({ id: m.id, error: { message: 'Turn rejected' } }); return; }
      receive({ id: m.id, result: { turn: { id: 'turn' } } });
      if (mode === 'cancel-early') { globalThis.__abortRun.abort(); return; }
      receive({ method: 'turn/started', params: { threadId, turn: { id: 'turn' } } });
      if (mode === 'overnight') {
        void (async () => {
          const baseUrl = threads.at(-1).config['model_providers.openai_chatgpt_plan.base_url'];
          const request = async input => {
            const result = await fetch(baseUrl + '/responses', { method: 'POST', headers: { Authorization: `Bearer ${options.env.ACCESS_TOKEN}` }, body: JSON.stringify({ input }) });
            assert.equal(result.status, 200); await result.text();
          };
          await request('before tools');
          receive({ method: 'item/completed', params: { threadId, item: { type: 'commandExecution', id: 'completed-before-idle', command: 'fixture tool', exitCode: 0 } } });
          globalThis.__codexClockExpired = true;
          await request('continue with existing tool result');
          receive({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } });
        })().catch(error => receive({ method: 'turn/completed', params: { threadId, turn: { status: 'failed', error: { message: error.message } } } }));
        return;
      }
      receive({ method: 'item/agentMessage/delta', params: { threadId, delta: `Echo: ${options.env.ACCESS_TOKEN}` } });
      receive({ method: 'turn/completed', params: { threadId, turn: { status: mode === 'interrupted' ? 'interrupted' : 'completed' } } });
    }
  } };
  p.kill = () => { killed++; setImmediate(() => p.emit('exit', 0)); }; return p;
};
await build({ stdin: { contents: "export {codexAdapter} from './src/main/adapters/codex';", resolveDir: process.cwd() }, outfile: path.join(directory, 'adapter.cjs'), bundle: true, platform: 'node', format: 'cjs',
  plugins: [codexAuthFixture(directory), { name: 'transport', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
    b.onLoad({ filter: /^electron$/, namespace: 'fixture' }, () => ({ contents: `export const app={getPath:()=>${JSON.stringify(directory)}};`, loader: 'js' }));
    b.onResolve({ filter: /^node:child_process$/ }, () => ({ path: 'spawn', namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const spawn=(...args)=>globalThis.__fakeSpawn(...args);', loader: 'js' }));
  } }] });
const { codexAdapter } = createRequire(import.meta.url)(path.join(directory, 'adapter.cjs'));
const events = [];
const context = () => ({ bot: { id: 'agent', runtime: 'codex', permissions: 'standard', sessionRef: 'legacy-shared' }, registrationId: 'fixture-account', prompt: 'fixture', history: [], recoveryContext: 'Saved Relay context', signal: new AbortController().signal, emit: e => events.push(e), requestApproval: async () => false });
await codexAdapter.run(context());
assert.ok(!methods.includes('thread/resume'), 'Legacy refs must never resume');
assert.ok(events.some(e => e.binding?.namespace === 'relay-codex-v1'));
assert.ok(events.some(e => e.text === 'Echo: [redacted]'));
assert.ok(events.every(e => !JSON.stringify(e).includes('synthetic-fixture-token')));
const launch = launches[0];
assert.equal(launch.options.shell, false); assert.equal(launch.options.cwd, globalThis.__codexCredentials.home);
assert.equal(launch.options.env.CODEX_HOME, globalThis.__codexCredentials.home);
assert.notEqual(launch.options.env.ACCESS_TOKEN, globalThis.__codexCredentials.accessToken, 'Only a local capability reaches the child');
assert.match(threads[0].config['model_providers.openai_chatgpt_plan.base_url'], /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
assert.ok(launch.args.includes('stdio://'));
assert.ok(launch.args.includes(`sqlite_home=${JSON.stringify(path.join(globalThis.__codexCredentials.home, 'sqlite'))}`));
assert.equal(launch.options.env.CODEX_APP_SERVER_PORT, undefined);
assert.equal(threads[0].modelProvider, 'openai_chatgpt_plan');
assert.equal(threads[0].config['model_providers.openai_chatgpt_plan.requires_openai_auth'], false);
const resume = context(); resume.runtimeBinding = events.find(e => e.binding).binding; resume.bot.sessionRef = 'private-resume';
methods = []; await codexAdapter.run(resume); assert.ok(methods.includes('thread/resume')); assert.ok(!methods.includes('thread/start'));
// Windows resumes load canonical rollout paths from SQLite (\\?\ prefix).
mode = 'resume-namespaced'; methods = []; const beforeResume = turnCount;
await codexAdapter.run(resume); assert.ok(methods.includes('thread/resume')); assert.equal(turnCount, beforeResume + 1);
mode = 'resume-shared'; const beforeSharedResume = turnCount;
await assert.rejects(codexAdapter.run(resume), /shared history outside Relay/); assert.equal(turnCount, beforeSharedResume);
mode = 'resume-network'; methods = []; await assert.rejects(codexAdapter.run(resume), /Network unavailable/); assert.ok(!methods.includes('thread/start'));
mode = 'shared'; const before = turnCount; await assert.rejects(codexAdapter.run(context()), /shared history outside Relay/); assert.equal(turnCount, before);
mode = 'interrupted'; await assert.rejects(codexAdapter.run(context()), /interrupted/);
mode = 'start-failed'; await assert.rejects(codexAdapter.run(context()), /Turn rejected/);
mode = 'cancel-early'; globalThis.__abortRun = new AbortController(); const canceled = context(); canceled.signal = globalThis.__abortRun.signal;
await assert.rejects(codexAdapter.run(canceled), /exited|closed|abort/i);
let upstreamCalls = 0, forcedRenewals = 0, expiredReply = true;
globalThis.__codexBeforeCredentials = async (_id, rejected) => {
  if (globalThis.__codexClockExpired || rejected === globalThis.__codexCredentials.generation) {
    if (rejected !== undefined) forcedRenewals++;
    globalThis.__codexCredentials.generation++;
    globalThis.__codexCredentials.accessToken = 'synthetic-renewed-' + globalThis.__codexCredentials.generation;
    globalThis.__codexClockExpired = false;
  }
};
globalThis.__codexUpstreamFetch = async (url, init) => {
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + globalThis.__codexCredentials.accessToken);
  upstreamCalls++;
  if (upstreamCalls === 2 && expiredReply) { expiredReply = false; return new Response(JSON.stringify({error:{code:'token_expired'}}), {status:401}); }
  return new Response('data: completed\n\n', {headers:{'Content-Type':'text/event-stream'}});
};
mode = 'overnight'; const beforeIdleTurn = turnCount, beforeIdleChild = launches.length;
const beforeIdleTools = events.filter(e => e.type === 'tool' && e.id === 'completed-before-idle').length;
await codexAdapter.run(context());
assert.equal(upstreamCalls, 3, 'One pre-tool request, one expired continuation and one renewed continuation');
assert.equal(forcedRenewals, 1);
assert.equal(turnCount, beforeIdleTurn + 1, 'Renewal must not replay turn/start');
assert.equal(launches.length, beforeIdleChild + 1, 'Renewal must not restart the child');
assert.equal(events.filter(e => e.type === 'tool' && e.id === 'completed-before-idle').length, beforeIdleTools + 1, 'Completed tools are emitted once');
await assert.rejects(fetch(threads.at(-1).config['model_providers.openai_chatgpt_plan.base_url'] + '/responses'), /fetch failed/, 'Releasing the run closes its transport');
delete globalThis.__codexBeforeCredentials; delete globalThis.__codexUpstreamFetch;
mode = ''; const wrong = context(); wrong.runtimeBinding = { version: 1, registrationId: 'other', namespace: 'relay-codex-v1' };
await assert.rejects(codexAdapter.run(wrong), /another ChatGPT/);
assert.equal(killed, launches.length, 'Every per-run child closes, including failures/cancellation');
console.log('PASS: actual adapter isolates launch/config, refuses shared thread paths and foreign accounts, never resumes legacy refs, resumes private refs, preserves network errors, scrubs bearer tokens, rejects interrupted turns and closes canceled/failed children. No real Codex or inference calls.');
