import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/tool-stacks-'));
await build({ entryPoints: ['src/shared/toolStacks.ts'], outfile: path.join(dir, 'stacks.cjs'), bundle: true, platform: 'node', format: 'cjs' });
const { toolStacks } = createRequire(import.meta.url)(path.join(dir, 'stacks.cjs'));
let i = 0;
const message = (role, extra = {}) => ({ id: String(++i), botId: 'a', role, text: '', createdAt: i * 100, runId: 'run', sessionId: 'task', ...extra });
const tool = (status = 'done', extra = {}) => message('tool', { tool: { name: 'Edit', detail: 'file.ts', status }, ...extra });
const group = messages => toolStacks(messages, new Set());
const first = tool(), second = tool();
const legacy = message('event', { text: 'Used ElevenLabs: creative_get_flow_run_status (always allowed)' });
const saved = JSON.parse(JSON.stringify([first, legacy, second, {...legacy, id:'poll-2'}]));
assert.deepEqual(group(saved), [{kind:'stack',messages:[first,second]}], 'saved polling notices disappear without duplicate actions or broken grouping');
assert.equal(saved.length,4,'saved history is not mutated');
for (const extra of [{role:'assistant'}, {role:'user'}, {role:'error'}, {role:'approval'}, {text:legacy.text+' failed'}, {text:'Other event'}, {workIndicator:{transitions:[]}}]) {
  const keep = {...legacy,...extra};
  assert.equal(group([keep]).length,1,'unrelated text, errors, approvals and work events remain visible');
}
assert.equal(toolStacks([legacy],new Set([legacy.id])).length,1,'peer anchors remain visible');
assert.deepEqual(group([first, second])[0].messages, [first, second], 'completed cards retain order and content');
for (const boundary of [message('assistant'), message('user'), message('approval'), message('question'), message('event'), tool('error')]) {
  const result = group([first, boundary, second]);
  assert.equal(result.length, 3);
  assert.equal(result[1].kind, 'message', 'error/approval/text remain individually visible');
}
const running = tool('running');
assert.deepEqual(group([first, running])[0].messages, [first, running], 'live activity joins its completed actions');
assert.deepEqual(group([first, { ...running, tool: { ...running.tool, status: 'done' } }])[0].messages.map(m => m.id), [first.id, running.id], 'completion retains stable group identity');
assert.equal(group([first, tool('done', { runId: 'next' })]).length, 2);
assert.equal(group([first, tool('done', { sessionId: 'next' })]).length, 2);
assert.equal(group([first, tool('done', { createdAt: 3600100 })]).length, 2);
assert.equal(group([first, tool('done', { tool: { name: 'ToolSearch', status: 'done' } }), second]).length, 1);
assert.equal(group([tool('done', { tool: { name: 'relay · render_ui', status: 'done' } })]).length, 0);
for (const name of ['mcp__relay__show_table', 'relay · show_form']) {
  assert.equal(group([tool('done', { tool: { name, status: 'done' } })]).length, 0, name + ' done is hidden');
  assert.equal(group([tool('error', { tool: { name, status: 'error' } })]).length, 1, name + ' error stays visible');
}
assert.equal(toolStacks([first, second], new Set([first.id]))[0].kind, 'message', 'peer anchor stays an exchange line');
console.log('PASS: activity order, stable live/completed grouping, error/approval/message boundaries, run/task/time boundaries, hidden tools and peer anchors.');
