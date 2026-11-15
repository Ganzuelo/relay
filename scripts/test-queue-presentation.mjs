// Render real queue states without a vendor connection or live user profile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

fs.mkdirSync('scratch', { recursive: true });
const directory = fs.mkdtempSync(path.resolve('scratch/queue-presentation-'));
const file = path.join(directory, 'queue.cjs');
await build({ entryPoints: ['src/app/features/conversation/Queue.tsx'], outfile: file,
  bundle: true, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic' });
const { Queue } = createRequire(import.meta.url)(file);
const item = { id: 'queued', botId: 'agent', text: 'Hello', sessionId: 'task', mentions: [], createdAt: 1 };
const agent = { id: 'agent', status: 'idle', activeSessionId: 'task', queue: [] };
const render = changes => renderToStaticMarkup(React.createElement(Queue, { agent: { ...agent, ...changes }, agents: [] }));
const visible = changes => render(changes).includes('aria-label="Queued messages"');

assert.equal(visible({}), false, 'Empty queue stays hidden');
assert.equal(visible({ queue: [item] }), false, 'Idle durable acceptance does not flash a queue card');
assert.equal(visible({ status: 'working' }), false, 'Committed delivery starts without a queue card');
for (const status of ['working', 'waiting']) {
  assert.equal(visible({ status, queue: [item] }), true, 'Follow-up behind an active turn is visible');
}
assert.equal(visible({ queue: [item, { ...item, id: 'second' }] }), true, 'Backlog remains visible');
assert.equal(visible({ queue: [item], queuePaused: { reason: 'Stopped', at: 1 } }), true, 'Paused idle queue remains recoverable');
assert.equal(visible({ queue: [item], queueEditing: { id: item.id, token: 'edit' } }), true, 'Editing hold remains visible');
assert.equal(visible({ queue: [{ ...item, error: 'Preflight failed' }] }), true, 'Failed delivery remains visible');
assert.equal(visible({ queue: [{ ...item, sessionId: 'old-task' }] }), true, 'Stale task binding remains visible');
assert.equal(visible({ status: 'error', queue: [item], queuePaused: { reason: 'Last run failed', at: 1 } }), true);
assert.equal(visible({ status: 'error', queue: [item] }), false, 'New delivery after an error does not flash either');
console.log('PASS: idle send has no queue flash; busy follow-ups, backlog, pause, edit, failure and task recovery remain visible.');
