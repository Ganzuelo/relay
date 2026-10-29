// Offline integration tests for @mentions and agent-to-agent messages: real coordinator, store and Relay MCP
// server over HTTP; each agent's "model" is a script. No vendor calls, isolated disk.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'notifications-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `
const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export {loadState,saveState} from './src/main/store'; export * from './src/shared/mentions'; export * from './src/shared/agentPhase';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);
const { loadState, saveState, Coordinator, RelayMcp, mentionQuery, rankMentions, mentionSegments, mentionedAgents, agentPhase, exchangeView, exchangeLine, pairHistory, pairFocus, peerRuns } = require(path.join(dir, 'test.cjs'));
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');


const c = new Coordinator(); c.state.skillSources = [];
const a = c.createBot({ name: 'Ada', runtime: 'codex' });
const b = c.createBot({ name: 'Bea', runtime: 'codex' });
const events = []; c.onEvent(e => events.push(structuredClone(e)));
const until = async fn => { for (let i=0;i<100&&!fn();i++) await new Promise(r=>setTimeout(r,10)); assert.ok(fn()); };
let decision;
globalThis.__modelRun = async ctx => { decision = await ctx.requestApproval({ title: 'Run command', detail: 'npm test' }); c.notifyUser(ctx.bot.id, 'Finished checking'); };
try {
  const run = c.sendPrompt(a.id, 'go');
  await until(()=>c.state.notifications.some(n=>n.approval?.status==='pending'));
  const n = c.state.notifications.find(n=>n.approval?.status==='pending');
  assert.equal(events.filter(e=>e.type==='notify').length,1);
  c.markNotificationRead(n.id); assert.ok(n.readAt);
  c.dismissNotification(n.id); assert.equal(n.dismissedAt,undefined,'pending approvals cannot be dismissed even after reading');
  c.respondApproval(a.id,n.approval.requestId,true); await run;
  assert.equal(decision,true); assert.equal(n.approval.status,'approved');
  assert.ok(n.readAt && n.dismissedAt, 'approved requests leave the inbox');
  assert.equal(c.state.messages[a.id].find(m=>m.id===n.messageId).approval.status,'approved');
  assert.throws(()=>c.respondApproval(a.id,n.approval.requestId,false),/no longer pending/);
  assert.equal(c.state.notifications.filter(n=>n.kind==='ping').length,1);
  c.dismissNotification(n.id); assert.ok(n.dismissedAt);
  console.log('ok - approval and ping creation, read state, dismissal guards, single response and chat synchronization');

  globalThis.__modelRun = async ctx => { decision=await ctx.requestApproval({title:'Reject action',detail:'blocked'}); };
  const rejected = c.sendPrompt(a.id,'reject'); await until(()=>c.state.notifications.some(n=>n.title==='Reject action'));
  const denied=c.state.notifications.find(n=>n.title==='Reject action');
  c.respondApproval(a.id,denied.approval.requestId,false); await rejected;
  assert.equal(decision,false); assert.equal(denied.approval.status,'denied');
  assert.ok(denied.readAt && denied.dismissedAt,'rejected requests leave the inbox');
  console.log('ok - rejection updates approval history');

  const stopped=c.sendPrompt(b.id,'stop'); await until(()=>c.state.notifications.some(n=>n.botId===b.id&&n.approval?.status==='pending'));
  const expired=c.state.notifications.find(n=>n.botId===b.id); c.interrupt(b.id); await stopped;
  assert.equal(expired.approval.status,'expired');
  assert.ok(expired.dismissedAt,'expired requests leave the inbox');
  console.log('ok - stopping a runtime expires its approval');

  // Relay's own tools use authorize(), independently of the runtime approval callback.
  globalThis.__modelRun=async ctx=>{ await c.authorize(ctx.bot.id,'Use connected app','Read a record'); };
  const relayRun=c.sendPrompt(a.id,'tool'); await until(()=>c.state.notifications.some(n=>n.title==='Use connected app'));
  const tool=c.state.notifications.find(n=>n.title==='Use connected app');
  c.respondApproval(a.id,tool.approval.requestId,true); await relayRun;
  assert.equal(tool.approval.status,'approved');
  console.log('ok - Relay tool approvals also populate and resolve in the inbox');

  globalThis.__modelRun=async ctx=>{ await ctx.requestApproval({title:'Restart pending',detail:'Will expire'}); };
  const restartRun=c.sendPrompt(b.id,'restart'); await until(()=>c.state.notifications.some(n=>n.title==='Restart pending'));
  c.markNotificationRead();
  // History from before answered requests cleared themselves: still listed until the next load.
  denied.dismissedAt=undefined; tool.dismissedAt=undefined; saveState(c.state,true);
  const loaded=loadState();
  assert.equal(loaded.notifications.find(n=>n.title==='Restart pending').approval.status,'expired');
  assert.ok(loaded.notifications.filter(n=>n.approval).every(n=>n.dismissedAt),'restart clears every answered or expired request');
  assert.ok(loaded.notifications.some(n=>n.kind==='ping'&&!n.dismissedAt),'pings stay until dismissed');
  assert.ok(loaded.notifications.every(n=>n.readAt));
  assert.ok(loaded.notifications.find(x=>x.id===n.id).dismissedAt);
  c.interrupt(b.id); await restartRun;
  c.deleteBot(b.id);
  assert.ok(c.state.notifications.some(n=>n.botId===b.id),'history survives agent deletion');
  console.log('ok - restart persists read/dismissed history, expires pending requests, and deletion preserves history');
} finally { c.closeMemory(); }
await new Promise(r=>setTimeout(r,500));
fs.rmSync(dir,{recursive:true,force:true});
