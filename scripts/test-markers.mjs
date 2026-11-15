import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/markers-'));
const outfile = path.join(dir, 'markers.cjs');
await build({ stdin: { contents: "export {buildLog, toolLine, memoryLabel} from './src/app/features/conversation/log'; export {MessageRow} from './src/app/features/conversation/Rows';", resolveDir: process.cwd() }, outfile, bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error' });
const { buildLog, toolLine, memoryLabel, MessageRow } = createRequire(import.meta.url)(outfile);
const note = { action: 'saved', factId: 1, content: 'Prefer short replies.', category: 'preference' };
for (const [action, label, undone] of [['saved', 'Memory saved', 'Memory removed'], ['updated', 'Memory updated', 'Memory change undone'], ['forgot', 'Memory forgotten', 'Memory restored']]) {
  assert.equal(memoryLabel({ ...note, action }), label);
  assert.equal(memoryLabel({ ...note, action, undone: true }), undone);
}
for (const prefix of ['mcp__relay__', 'relay · ']) {
  for (const [name, label] of [['remember', 'Memory saved'], ['update_memory', 'Memory updated'], ['forget_memory', 'Memory forgotten']]) {
    const tool = { name: prefix + name, status: 'done', detail: JSON.stringify({ content: note.content }) };
    assert.equal(toolLine(tool).verb, label);
    assert.equal(toolLine(tool).icon, 'memory');
    assert.equal(toolLine({ ...tool, status: 'running' }).verb.includes('…'), true);
    assert.match(toolLine({ ...tool, status: 'error' }).verb, /^Couldn't /);
  }
}
const ctx = { agent: { id: 'a1', name: 'Luna' }, agents: [], messages: [] };
const message = { id: 'm1', botId: 'a1', role: 'memory', text: note.content, memory: note, createdAt: Date.now() };
const markup = renderToStaticMarkup(React.createElement(MessageRow, { message, ctx }));
assert.match(markup, /lucide-brain/);
assert.match(markup, /Memory saved/);
assert.match(markup, /aria-expanded="false"/);
assert.doesNotMatch(markup, /Open this in the current app|Prefer short replies/);
const toolMessage = { ...message, id: 't1', role: 'tool', memory: undefined, tool: { name: 'mcp__relay__remember', status: 'done', detail: '' } };
const entries = buildLog([toolMessage, message], true).entries.filter(e => e.kind !== 'separator');
assert.equal(entries.length, 1, 'Successful memory tools must not duplicate the confirmed memory marker');
assert.equal(entries[0].message.id, message.id);
const failure = { ...toolMessage, tool: { ...toolMessage.tool, status: 'error', output: 'Memory is turned off.' } };
const failureEntries = buildLog([failure], true).entries.filter(e => e.kind !== 'separator');
assert.equal(failureEntries.length, 1, 'A failed save must remain visible');
const failureMarkup = renderToStaticMarkup(React.createElement(MessageRow, { message: failure, ctx }));
assert.match(failureMarkup, /Couldn&#x27;t save memory/);
assert.doesNotMatch(failureMarkup, /Memory saved/);
console.log('Marker tests passed: brain icon, labels, undo labels, both runtimes, disclosure, success deduplication and visible failures.');
