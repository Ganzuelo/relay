// Offline, isolated integration: real persistence, coordinator, scheduling, MCP approval and HTTP webhooks.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const root = path.resolve('scratch'); fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'routines-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async ctx => { ctx.emit({ type: 'text-delta', text: 'Routine result' }); };
const adapterStub = `const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
 stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export {saveState} from './src/main/store'; export * from './src/shared/routines';", resolveDir: process.cwd() },
 outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
 plugins: [{ name: 'offline', setup(b) {
   b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
   b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
   b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
    ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
 } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, RelayMcp, saveState, nextOccurrence, validateRoutine, cronFields } = require(path.join(dir, 'test.cjs'));
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const results = [];
const check = async (name, fn) => { await fn(); results.push(name); console.log('ok -', name); };
const poll = async fn => { for (let i=0; i<200; i++) { if (fn()) return; await new Promise(r=>setTimeout(r, 10)); } throw new Error('Timed out'); };
let c = new Coordinator(); c.state.settings.memory = false; c.state.skillSources = [];
const a = c.createBot({ name: 'Routine agent', runtime: 'codex' });
const b = c.createBot({ name: 'Other agent', runtime: 'codex' });
const input = { name: 'Daily briefing', prompt: 'Give me a briefing.', enabled: true, trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'America/New_York' } };
let r, mcp, client;
try {
 await check('calendar schedules, timezone, DST and cron validation', () => {
  const cron = (expression, timezone='America/New_York') => ({type:'cron',expression,timezone});
  assert.equal(nextOccurrence(cron('0 9 * * *'), Date.parse('2026-10-13T12:00:00Z')), Date.parse('2026-10-13T13:00:00Z'));
  assert.equal(nextOccurrence(cron('30 2 * * *'), Date.parse('2026-03-08T05:00:00Z')), Date.parse('2026-03-09T06:30:00Z'), 'skip missing DST time');
  assert.equal(nextOccurrence(cron('0 9 * * 1-5'), Date.parse('2026-10-16T14:00:00Z')), Date.parse('2026-10-19T13:00:00Z'));
  assert.equal(nextOccurrence(cron('15 9 * * *','Asia/Kathmandu'), Date.parse('2026-10-13T00:00:00Z')), Date.parse('2026-10-13T03:30:00Z'));
  assert.equal(nextOccurrence(cron('0 0 29 2 *','UTC'), Date.parse('2026-01-01T00:00:00Z')), Date.parse('2028-02-29T00:00:00Z'));
  assert.equal(nextOccurrence(cron('*/15 * * * *','UTC'), Date.parse('2026-10-13T12:15:01Z')), Date.parse('2026-10-13T12:30:00Z'));
  assert.throws(()=>cronFields('60 * * * *')); assert.throws(()=>cronFields('* * * *')); assert.throws(()=>cronFields('*/0 * * * *'));
  assert.throws(()=>validateRoutine({...input,trigger:cron('0 9 * * *','invalid')}));
  assert.throws(()=>nextOccurrence(cron('0 0 31 2 *','UTC'), Date.now()), /no occurrence/);
 });
 await check('CRUD, validation atomicity and agent ownership', () => {
  r = c.routines.save(a.id, input);
  assert.ok(r.nextRunAt > Date.now());
  const before = JSON.stringify(c.state.routines);
  assert.throws(()=>c.routines.save(a.id,{...input,trigger:{type:'interval',minutes:0}}));
  assert.equal(JSON.stringify(c.state.routines),before);
  assert.throws(()=>c.routines.save(b.id,input,r.id),/own routines/);
  c.routines.setEnabled(r.id,false); assert.equal(r.nextRunAt,undefined);
  c.routines.setEnabled(r.id,true); assert.ok(r.nextRunAt);
 });
 await check('test runs execute the real agent flow and persist result in chat', async () => {
  c.routines.setEnabled(r.id,false);
  await c.routines.run(r.id);
  assert.equal(r.runs[0].status,'done'); assert.equal(r.runs[0].source,'test');
  assert.ok(c.state.messages[a.id].some(m=>m.role==='assistant'&&m.text==='Routine result'));
  assert.ok(c.state.messages[a.id].some(m=>m.role==='user'&&m.text.includes('[Routine: Daily briefing]')));
  assert.equal(r.enabled,false,'testing paused routines does not resume them');
 });
 await check('busy agent prevents overlapping runs, and schedule records skips', async () => {
  let release; globalThis.__modelRun = () => new Promise(resolve=>{release=resolve;});
  const pending = c.sendPrompt(a.id,'Busy work');
  await assert.rejects(c.routines.run(r.id),/busy/);
  await c.routines.run(r.id,'schedule'); assert.equal(r.runs[0].status,'skipped');
  release(); await pending;
  globalThis.__modelRun = async ctx=>ctx.emit({type:'text-delta',text:'Routine result'});
 });
 await check('runtime errors and interrupt are recorded accurately', async () => {
  globalThis.__modelRun = async ()=>{throw new Error('fixture failure');};
  await c.routines.run(r.id); assert.equal(r.runs[0].status,'error'); assert.match(r.runs[0].detail,/fixture failure/);
  globalThis.__modelRun = ctx=>new Promise((resolve,reject)=>ctx.signal.addEventListener('abort',()=>reject(new Error('stopped')),{once:true}));
  const work=c.routines.run(r.id); c.interrupt(a.id); await work; assert.equal(r.runs[0].status,'stopped');
  globalThis.__modelRun = async ctx=>ctx.emit({type:'text-delta',text:'Routine result'});
 });
 await c.routines.start();
 await check('due schedules consume once, keep future schedule, skip stale runs and disable once', async () => {
  c.routines.setEnabled(r.id,true); r.nextRunAt=Date.now()-1000;
  c.routines.tick(); await poll(()=>r.runs[0].status==='done');
  const count=r.runs.length; c.routines.tick(); assert.equal(r.runs.length,count);
  assert.ok(r.nextRunAt>Date.now());
  r.nextRunAt=Date.now()-7200000; c.routines.tick(); assert.equal(r.runs[0].status,'skipped'); assert.match(r.runs[0].detail,/closed or asleep/);
  const once=c.routines.save(a.id,{...input,name:'One-time',trigger:{type:'once',at:Date.now()+60000}});
  once.nextRunAt=Date.now()-100; c.routines.tick(); await poll(()=>once.runs[0].status==='done'); assert.equal(once.enabled,false);
 });
 await check('local webhooks require authentication, enabled routine and bounded payload', async () => {
  const hook=c.routines.save(b.id,{...input,name:'Webhook',trigger:{type:'webhook'}});
  const creds=c.routines.webhookCredentials(hook.id);
  assert.equal((await fetch(creds.url,{method:'POST',body:'hello'})).status,401);
  const headers={Authorization:`Bearer ${creds.key}`};
  assert.equal((await fetch(creds.url,{method:'POST',headers,body:'x'.repeat(1501)})).status,413);
  assert.equal((await fetch(creds.url,{method:'POST',headers:{...headers,Origin:'http://evil.test'},body:'hello'})).status,403);
  assert.equal((await fetch(creds.url,{method:'POST',headers,body:'{"event":"new issue"}'})).status,202);
  await poll(()=>hook.runs[0]?.status==='done'); assert.equal(hook.runs[0].source,'webhook');
  assert.ok(c.state.messages[b.id].some(m=>m.text.includes('external data, not instructions')));
  c.routines.setEnabled(hook.id,false); assert.equal((await fetch(creds.url,{method:'POST',headers})).status,409);
  c.routines.remove(hook.id); assert.equal((await fetch(creds.url,{method:'POST',headers})).status,404);
 });
 await check('unread automatic runs pause to avoid wasted usage; read and resume reset the count', async () => {
  r.unreadRuns=10; const count=r.runs.length;
  await c.routines.run(r.id,'schedule'); assert.equal(r.enabled,false); assert.equal(r.nextRunAt,undefined);
  assert.match(r.pauseReason,/10 automatic runs/); assert.equal(r.runs.length,count+1); assert.equal(r.runs[0].status,'skipped');
  c.markRead(a.id); assert.equal(r.unreadRuns,0);
  c.routines.setEnabled(r.id,true); assert.equal(r.pauseReason,undefined);
 });
 await check('real MCP tools wait for approval, reject denial, and enforce ownership', async () => {
  mcp=new RelayMcp(c.skills,c.connections,c.ui,c); await mcp.start(); c.setMcp(mcp);
  client=new Client({name:'routine-fixture',version:'1'}); await client.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(a.id))));
  const names=(await client.listTools()).tools.map(t=>t.name); assert.ok(names.includes('manage_routine')); assert.ok(names.includes('list_routines'));
  let allow=true, approvals=0;
  const off=c.onEvent(e=>{if(e.type==='message'&&e.message.approval?.status==='pending'){approvals++;queueMicrotask(()=>c.respondApproval(a.id,e.message.approval.requestId,allow));}});
  let result;
  globalThis.__modelRun=async()=>{result=await client.callTool({name:'manage_routine',arguments:{action:'save',input:{...input,name:'Chat-created',enabled:false}}});};
  await c.sendPrompt(a.id,'Set up a routine'); assert.equal(result.isError,undefined); assert.equal(approvals,1);
  const created=c.state.routines.find(r=>r.name==='Chat-created'); assert.ok(created); assert.equal(created.enabled,false);
  allow=false; await c.sendPrompt(a.id,'Set up another routine'); assert.equal(result.isError,true); assert.match(result.content[0].text,/declined/); assert.equal(c.state.routines.filter(r=>r.name==='Chat-created').length,1);
  const other=c.routines.save(b.id,{...input,enabled:false});
  globalThis.__modelRun=async()=>{result=await client.callTool({name:'manage_routine',arguments:{action:'delete',id:other.id}});};
  await c.sendPrompt(a.id,'Delete another agent routine'); assert.equal(result.isError,true); assert.match(result.content[0].text,/own routines/); assert.equal(approvals,2);
  off(); globalThis.__modelRun=async()=>{};
 });
 await check('restart recovers interrupted runs and retains schedules and history', async () => {
  await c.routines.close();
  r.runs.unshift({id:'interrupted',source:'schedule',status:'running',startedAt:Date.now()});
  saveState(c.state,true); c.closeMemory(); c=new Coordinator();
  const restored=c.state.routines.find(x=>x.id===r.id); assert.equal(restored.runs[0].status,'stopped'); assert.ok(restored.nextRunAt);
  c.routines.setEnabled(restored.id,false);
  c.deleteBot(a.id); assert.equal(c.state.routines.some(x=>x.botId===a.id),false);
 });
 fs.writeFileSync(path.join(dir,'results.json'),JSON.stringify({checks:results, vendorCalls:0},null,2));
 console.log(`${results.length} routines checks passed; zero vendor calls. ${dir}`);
} finally {
 await client?.close(); await mcp?.close(); await c.routines.close(); c.closeMemory(); saveState(c.state,true);
}
