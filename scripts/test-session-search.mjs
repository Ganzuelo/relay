// FTS5 session search: transcript indexing (MemoryStore) and the coordinator's session_search
// behavior (discovery, reading a session, browsing, per-agent privacy). Stubbed runtimes.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'session-search-'));
globalThis.__rolesProfile = dir;
globalThis.__captured = [];
const stub = `const adapter={run:async ctx=>{globalThis.__captured.push(ctx);}};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {MemoryStore} from './src/main/memory'; export {RELAY_TOOLS} from './src/main/adapters/types';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, a => a.importer.endsWith('coordinator.ts') ? { path: 'adapters', namespace: 'offline' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'offline' }, a => ({ loader: 'js', contents: a.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : stub }));
  } }],
});
const { Coordinator, MemoryStore, RELAY_TOOLS } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));

try {
  // Store level: indexing, ranked discovery with snippets, session reads, edits replace.
  const store = new MemoryStore(':memory:');
  const msg = (id, sessionId, role, text, createdAt) => ({ id, botId: 'b1', botName: 'Builder', sessionId, sessionTitle: 'Login work', role, text, createdAt });
  store.indexTranscriptMessage(msg('m1', 's1', 'user', 'We need to fix the login token refresh bug', 1000));
  store.indexTranscriptMessage(msg('m2', 's1', 'assistant', 'The token refresh failed because the cookie was SameSite strict; I relaxed it', 2000));
  store.indexTranscriptMessage(msg('m3', 's2', 'user', 'Deploy the marketing site on Friday', 3000));
  store.indexTranscriptMessage(msg('m4', 's1', 'event', 'login token event noise', 4000));
  const hits = store.searchTranscript('login token');
  assert.equal(hits.length, 2, 'user and assistant messages are indexed, events are not');
  assert.ok(hits[0].snippet.includes('login'), 'hits carry a snippet');
  assert.equal(hits[0].sessionId, 's1');
  assert.equal(store.searchTranscript('login token', { botId: 'other' }).length, 0, 'search can be scoped to one agent');
  assert.equal(store.searchTranscript('"token refresh"').length >= 1, true, 'phrase queries work');
  assert.deepEqual(store.searchTranscript(''), [], 'an empty query matches nothing');
  assert.deepEqual(store.searchTranscript('!!!'), [], 'punctuation-only queries match nothing');
  const session = store.readTranscriptSession('s1');
  assert.deepEqual(session.map(m => m.id), ['m1', 'm2'], 'reading a session returns its indexed messages in order');
  store.indexTranscriptMessage(msg('m2', 's1', 'assistant', 'Actually the root cause was a clock skew', 2000));
  assert.match(store.readTranscriptSession('s1')[1].text, /clock skew/, 're-indexing a message replaces the old text');
  assert.equal(store.searchTranscript('SameSite').length, 0, 'replaced text leaves the index');
  assert.deepEqual(store.browseTranscriptSessions({ botId: 'b1' }).map(s => s.sessionId), ['s2', 's1'], 'browse lists recent sessions first');
  store.close();

  // Coordinator level: putMessage indexes live, backfill covers history, the tool is scoped.
  const c = new Coordinator(async () => ({ response: 1 }));
  c.state.skillSources = [];
  const agent = (name) => { const { id } = c.createBot({ name, runtime: 'claude-code' }); return c.state.bots.find(b => b.id === id); };
  const a = agent('Searcher');
  const b = agent('Other');
  const put = (bot, text, at) => c.putMessage({ id: `m-${bot.id}-${at}`, botId: bot.id, role: 'assistant', text, createdAt: at, sessionId: bot.activeSessionId });
  put(a, 'Earlier we fixed the login token refresh by relaxing the cookie', Date.now() - 2000);
  put(b, 'Private note about a login token for someone else', Date.now() - 1000);
  const found = c.searchSessions(a.id, { query: 'login token' });
  assert.match(found, /login token refresh/, 'the agent finds its own earlier conversation');
  assert.doesNotMatch(found, /Private note/, 'one agent cannot search another agent\u2019s conversations');
  const read = c.searchSessions(a.id, { mode: 'read', sessionId: a.activeSessionId });
  assert.match(read, /login token refresh/, 'read mode returns the session transcript');
  const readOther = c.searchSessions(a.id, { mode: 'read', sessionId: b.activeSessionId });
  assert.doesNotMatch(readOther, /Private note/, 'read mode respects the same scoping');
  assert.match(c.searchSessions(a.id, { mode: 'browse' }), /earlier conversations/, 'browse lists the agent\u2019s sessions');
  assert.ok(RELAY_TOOLS.includes('session_search'), 'session_search is in the runtime tool list');
  c.closeMemory?.();

  console.log('session-search: all checks passed');
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* a just-closed SQLite file can stay locked briefly on Windows */ }
}
