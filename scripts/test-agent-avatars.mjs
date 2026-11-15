import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/agent-avatars-'));
try {
  await build({ entryPoints: ['src/app/state/agentActivity.ts', 'src/app/state/reduce.ts'], outdir: dir, bundle: true, platform: 'node', format: 'cjs', outExtension: { '.js': '.cjs' } });
  const require = createRequire(import.meta.url);
  const { agentPresence } = require(path.join(dir, 'agentActivity.cjs'));
  const { reduce } = require(path.join(dir, 'reduce.cjs'));
  const bot = { id: 'a', status: 'idle', activeSessionId: 'task' };
  let state = { bots: [bot], messages: {} };
  const presence = () => agentPresence(state.bots[0], state.bots, state.messages.a);
  const event = e => { state = reduce(state, e); return presence(); };
  const status = value => event({ type: 'bot', bot: { ...state.bots[0], status: value } });
  const stream = { id: 'm', botId: 'a', role: 'assistant', sessionId: 'task', runId: 'run', streaming: true, text: '' };
  assert.equal(presence().activity, 'idle');
  assert.equal(status('working').activity, 'working');
  assert.equal(event({ type: 'message', message: stream }).activity, 'responding');
  const beforeDelta = presence();
  assert.deepEqual(event({ type: 'message-delta', botId: 'a', messageId: 'm', delta: 'Hello' }), beforeDelta, 'tokens do not change activity');
  assert.equal(status('waiting').indicator, 'attention');
  assert.equal(presence().activity, 'idle', 'approval stops speech even with stale streaming');
  assert.equal(status('working').activity, 'responding');
  assert.equal(event({ type: 'message', message: { ...stream, streaming: false } }).activity, 'working', 'text-break returns to work');
  event({ type: 'message', message: stream });
  for (const outcome of ['done', 'stopped', 'error']) {
    event({ type: 'bot', bot: { ...bot, status: outcome === 'error' ? 'error' : 'idle', lastRun: { id: 'run', outcome } } });
    assert.equal(presence().activity, 'idle', outcome + ' must stop active animation');
    assert.equal(presence().indicator, outcome === 'error' ? 'error' : 'idle');
    assert.equal(status('working').activity, 'working', 'a completed run must not animate on restart');
  }
  state = { bots: [{ ...bot, status: 'working' }], messages: { a: [{ ...stream, sessionId: 'old-task' }] } };
  assert.equal(presence().activity, 'working', 'historical task streams ignored');
  state.messages.a = [stream, { id: 'tool', role: 'tool', sessionId: 'task' }];
  assert.equal(presence().activity, 'working', 'later tool wins over stale stream');
  state.messages.a = [{ ...stream, role: 'ui' }];
  assert.equal(presence().activity, 'working', 'UI drafts are not speech');
  state.bots = [{ ...bot, waitingOn: [{ id: 'peer', name: 'Peer' }] }, { id: 'peer', name: 'Peer', status: 'waiting' }];
  assert.equal(presence().indicator, 'attention');
  assert.match(presence().label, /Peer.*approval/);
  state.bots[1].status = 'working';
  assert.equal(presence().activity, 'idle');
  assert.equal(presence().label, 'Waiting for Peer');
  console.log('PASS: lifecycle events, terminal precedence, stale streams/tasks, UI drafts and peer attention.');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
