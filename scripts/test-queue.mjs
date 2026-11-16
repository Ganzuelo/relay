// Offline, isolated integration: real persistence, coordinator, scheduling, MCP approval and HTTP webhooks.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const root = path.resolve('scratch'); fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'queue-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async ctx => { ctx.emit({ type: 'text-delta', text: 'Routine result' }); };
const adapterStub = `const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
 stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp'; export {saveState} from './src/main/store'; export * from './src/shared/routines'; export {configuration} from './src/main/sessions';", resolveDir: process.cwd() },
 outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
 plugins: [{ name: 'offline', setup(b) {
   b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
   b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
   b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
    ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
 } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, RelayMcp, saveState, configuration } = require(path.join(dir, 'test.cjs'));
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const poll = async fn => { for (let i=0;i<300;i++) { if (fn()) return; await new Promise(r=>setTimeout(r,10)); } throw Error('Timed out'); };
const tick = () => new Promise(r=>setImmediate(r));
const results=[];
let c=new Coordinator(); c.state.settings.memory=false; c.state.skillSources=[];
const a=c.createBot({name:'Queue agent',runtime:'codex'});
const b=c.createBot({name:'Peer',runtime:'codex'});
const bot=()=>c.state.bots.find(x=>x.id===a.id);
const users=()=>c.state.messages[a.id].filter(m=>m.role==='user'&&!m.fromAgent);
const calls=[]; let behavior=async()=>{};
globalThis.__modelRun=async ctx=>{calls.push(ctx.prompt); await behavior(ctx); ctx.emit({type:'text-delta',text:'OK'});};
const submit=(text,mentions=[])=>c.submitPrompt(a.id,text,mentions);
const command=cmd=>c.queueCommand(a.id,cmd);
const idle=()=>!c.runs.has(a.id)&&!c.dispatching.has(a.id);
const drained=()=>idle()&&!bot().queue?.length;
const pause=()=>{ bot().queuePaused={reason:'Fixture pause',at:Date.now()}; };
const clear=()=>{command({action:'clear'});behavior=async()=>{};};
const check=async(name,fn)=>{await fn();results.push(name);console.log('ok -',name);};
try {
 await check('FIFO, idle/busy race and one transcript insertion per accepted item',async()=>{
  let release;behavior=()=>new Promise(r=>{release=r;});
  submit('first');submit('second');submit('third');
  await poll(()=>calls.includes('first'));assert.equal(bot().queue.length,2);
  const accepted=users().length;
  behavior=async()=>{};release();await poll(drained);
  assert.deepEqual(calls.slice(-3),['first','second','third']);assert.equal(users().length,accepted+2);
  assert.equal(users().filter(m=>m.text==='first').length,1);
 });
 await check('edit hold before completion, cancel original, reorder and Run next',async()=>{
  let release;behavior=()=>new Promise(r=>{release=r;});submit('active');await poll(()=>calls.at(-1)==='active');
  submit('original');submit('last');const [item,last]=bot().queue;
  command({action:'hold',id:item.id,token:'editor'});behavior=async()=>{};release();await poll(idle);await tick();
  assert.equal(calls.at(-1),'active');assert.throws(()=>command({action:'resume'}),/edit/);
  assert.throws(()=>command({action:'edit',id:item.id,token:'wrong',text:'bad',mentions:[]}),/active/);
  command({action:'cancel',id:item.id,token:'editor'});assert.equal(item.text,'original');
  command({action:'hold',id:item.id,token:'save'});command({action:'edit',id:item.id,token:'save',text:'edited',mentions:[]});
  command({action:'move',id:last.id,index:0});command({action:'delete',id:item.id});
  assert.deepEqual(bot().queue.map(x=>x.text),['last']);command({action:'resume'});await poll(drained);assert.equal(calls.at(-1),'last');
 });
 await check('limits and invalid submissions keep queue unchanged',async()=>{
  pause();for(let i=0;i<10;i++)submit('limit '+i);
  assert.throws(()=>submit('eleventh'),/full/);assert.equal(bot().queue.length,10);
  assert.throws(()=>submit('x'.repeat(16001)),/16,000/);assert.throws(()=>submit(' '),/16,000/);
  clear();assert.throws(()=>submit('bad mention',['deleted']),/no longer/);
  const peers=Array.from({length:6},(_,i)=>c.createBot({name:'Limit peer '+i,runtime:'codex'}));
  assert.throws(()=>submit('too many',peers.map(x=>x.id)),/Mention up to/);
 });
 await check('approval wait cannot drain; approval resumes and success drains',async()=>{
  let request;behavior=async ctx=>{if(ctx.prompt==='approval')await ctx.requestApproval({title:'Allow fixture',detail:'offline'});};
  const off=c.onEvent(e=>{if(e.type==='message'&&e.message.approval?.status==='pending')request=e.message.approval.requestId;});
  submit('approval');await poll(()=>bot().status==='waiting');submit('after approval');await tick();assert.equal(calls.at(-1),'approval');
  c.respondApproval(a.id,request,true);await poll(drained);assert.equal(calls.at(-1),'after approval');off();
 });
 await check('plain Stop, even an adapter resolving after abort, pauses queued work',async()=>{
  let release;behavior=()=>new Promise(r=>{release=r;});submit('stop me');await poll(()=>calls.at(-1)==='stop me');submit('after stop');
  c.interrupt(a.id);command({action:'resume'});assert.equal(calls.at(-1),'stop me');release();await poll(idle);assert.equal(bot().lastRun.outcome,'stopped');assert.ok(bot().queuePaused);assert.equal(bot().queue.length,1);
  behavior=async()=>{};command({action:'resume'});await poll(drained);
 });
 await check('Send now interrupts once, waits for cleanup, prioritizes selected follow-up and preserves task',async()=>{
  let release;let signal;behavior=async ctx=>{signal=ctx.signal;await new Promise(r=>{release=r;});};
  submit('redirect active');await poll(()=>calls.at(-1)==='redirect active');
  const session=bot().activeSessionId;submit('retained earlier');submit('steer now');
  command({action:'send-now',id:bot().queue[1].id});assert.ok(signal.aborted);
  await tick();assert.equal(calls.at(-1),'redirect active');
  behavior=async()=>{};release();await poll(drained);
  assert.deepEqual(calls.slice(-3),['redirect active','steer now','retained earlier']);
  assert.equal(bot().activeSessionId,session);assert.equal(users().filter(m=>m.text==='steer now').length,1);
 });
 await check('Send now rejects stale bindings and edit holds without interrupting',async()=>{
  let release;let signal;behavior=async ctx=>{signal=ctx.signal;await new Promise(r=>{release=r;});};
  submit('validation active');await poll(()=>calls.at(-1)==='validation active');submit('validation queued');
  const item=bot().queue[0];command({action:'hold',id:item.id,token:'redirect-editor'});
  assert.throws(()=>command({action:'send-now',id:item.id}),/edit/);assert.equal(signal.aborted,false);
  command({action:'cancel',id:item.id,token:'redirect-editor'});
  bot().queue[0].sessionId='stale';assert.throws(()=>command({action:'send-now',id:item.id}),/task changed/);assert.equal(signal.aborted,false);
  behavior=async()=>{};release();await poll(idle);clear();
 });
 await check('Send now exits an approval wait and starts the follow-up',async()=>{
  behavior=async ctx=>{if(ctx.prompt==='redirect approval')await ctx.requestApproval({title:'Redirect approval',detail:'offline'});};
  submit('redirect approval');await poll(()=>bot().status==='waiting');submit('approval steering');
  command({action:'send-now',id:bot().queue[0].id});await poll(drained);
  assert.equal(calls.at(-1),'approval steering');
  assert.ok(c.state.messages[a.id].some(m=>m.approval?.title==='Redirect approval'&&m.approval.status==='expired'));
 });
 await check('plain Stop overrides a pending Send now',async()=>{
  let release;behavior=()=>new Promise(r=>{release=r;});submit('override active');await poll(()=>calls.at(-1)==='override active');submit('override retained');
  command({action:'send-now',id:bot().queue[0].id});c.interrupt(a.id);
  behavior=async()=>{};release();await poll(idle);await tick();
  assert.equal(calls.at(-1),'override active');assert.ok(bot().queuePaused);assert.equal(bot().queue.length,1);
  command({action:'resume'});await poll(drained);
 });
 await check('failed Send now persistence preserves queue order and leaves the run active',async()=>{
  let release;let signal;behavior=async ctx=>{signal=ctx.signal;await new Promise(r=>{release=r;});};
  submit('durable redirect active');await poll(()=>calls.at(-1)==='durable redirect active');submit('durable first');submit('durable selected');
  const old=fs.renameSync;fs.renameSync=()=>{throw Error('redirect disk failure');};
  try { assert.throws(()=>command({action:'send-now',id:bot().queue[1].id}),/disk failure/); }
  finally { fs.renameSync=old; }
  assert.equal(signal.aborted,false);assert.deepEqual(bot().queue.map(q=>q.text),['durable first','durable selected']);
  c.interrupt(a.id);behavior=async()=>{};release();await poll(idle);clear();
 });
 await check('runtime error and preflight start failure pause without replay or loss',async()=>{
  behavior=async()=>{throw Error('fixture error');};submit('will fail');submit('retained');await poll(()=>idle()&&bot().queuePaused);
  assert.equal(users().filter(m=>m.text==='will fail').length,1);assert.equal(bot().queue[0].text,'retained');
  behavior=async()=>{};const original=c.connections.assertReady;c.connections.assertReady=()=>{throw Error('fixture preflight');};
  command({action:'resume'});await poll(()=>bot().queue[0]?.error?.includes('preflight'));
  assert.equal(users().filter(m=>m.text==='retained').length,0);assert.equal(bot().queue.length,1);
  c.connections.assertReady=original;command({action:'resume'});await poll(drained);
 });
 await check('configuration edits preserve queued IDs, task, FIFO and exactly-once delivery',async()=>{
  pause();submit('configuration first');submit('configuration second');
  const task=bot().activeSessionId;
  const bindings=bot().queue.map(q=>({id:q.id,sessionId:q.sessionId,text:q.text}));
  c.updateBot(a.id,{instructions:'Keep queued follow-ups in this task'});
  assert.equal(bot().activeSessionId,task);
  assert.deepEqual(bot().queue.map(q=>({id:q.id,sessionId:q.sessionId,text:q.text})),bindings);
  assert.ok(bot().queue.every(q=>q.configuration===configuration(bot(),c.state)));
  command({action:'resume'});await poll(drained);
  assert.deepEqual(calls.slice(-2),['configuration first','configuration second']);
  for(const {text} of bindings)assert.equal(users().filter(m=>m.text===text&&m.sessionId===task).length,1);
 });
 await check('task switch, config drift and stale mentions require explicit review',async()=>{
  pause();submit('old task');c.startTask(a.id,false);command({action:'resume'});await poll(()=>bot().queue[0]?.error?.includes('task changed'));
  command({action:'rebind',id:bot().queue[0].id});command({action:'resume'});await poll(drained);
  pause();submit('old config');bot().instructions='changed outside UI';command({action:'resume'});await poll(()=>bot().queue[0]?.error?.includes('configuration changed'));
  const configTask=bot().activeSessionId,configItem=bot().queue[0].id;
  command({action:'rebind',id:configItem});
  assert.equal(bot().activeSessionId,configTask);assert.equal(bot().queue[0].id,configItem);assert.equal(bot().queue[0].sessionId,configTask);
  command({action:'resume'});await poll(drained);
  const gone=c.createBot({name:'Gone peer',runtime:'codex'});pause();submit('@Gone peer help',[gone.id]);c.deleteBot(gone.id);command({action:'resume'});
  await poll(()=>bot().queue[0]?.error?.includes('no longer'));assert.equal(bot().queue.length,1);clear();
 });
 await check('renamed mentions keep their exact agent id and use the current name at dispatch',async()=>{
  pause();submit('@Peer help',[b.id]);const item=bot().queue[0];assert.equal(item.mentions[0].name,'Peer');
  c.updateBot(b.id,{name:'Renamed peer'});behavior=async()=>{};command({action:'resume'});await poll(drained);
  const message=users().find(m=>m.text==='@Peer help');assert.equal(message.mentions[0].id,b.id);assert.equal(message.mentions[0].name,'Renamed peer');
 });
 await check('agent-message arbitration: user pause/hold does not block messages from agents; alternating lanes avoid starvation',async()=>{
  const peerB=()=>c.state.bots.find(x=>x.id===b.id),tell=text=>c.postPeer(peerB(),bot(),text,{hop:1,initiatedBy:'user'});
  pause();submit('user after reports');let release;behavior=ctx=>ctx.prompt.includes('report one')?new Promise(r=>{release=r;}):Promise.resolve();
  tell('report one');
  await poll(()=>calls.some(x=>x.includes('report one')));tell('report two');assert.equal(bot().queue.length,1);
  command({action:'hold',id:bot().queue[0].id,token:'reports-editor'});release();await poll(()=>calls.some(x=>x.includes("report two")));await poll(idle);
  assert.equal(bot().queue.length,1);command({action:'cancel',id:bot().queue[0].id,token:'reports-editor'});clear();
  pause();submit('fair user');let releaseFair;behavior=ctx=>ctx.prompt.includes('fair report one')?new Promise(r=>{releaseFair=r;}):Promise.resolve();
  c.preferQueue.delete(a.id);tell('fair report one');
  await poll(()=>calls.some(x=>x.includes('fair report one')));tell('fair report two');command({action:'resume'});releaseFair();await poll(()=>calls.some(x=>x.includes('fair report two')));await poll(idle);
  // Alternating lanes: the user's message runs before the second waiting agent message.
  assert.ok(calls.indexOf('fair user')>=0&&calls.indexOf('fair user')<calls.findIndex(x=>x.includes('fair report two')));
 });
 await check('immediate durable queue-to-transcript boundary precedes runtime, and restart never replays',async()=>{
  let release;
  behavior=async ctx=>{
   const disk=JSON.parse(fs.readFileSync(path.join(dir,'relay','state.json'),'utf8'));
   const saved=disk.bots.find(x=>x.id===a.id);
   assert.equal(saved.queue.some(x=>x.text==='durable active'),false);
   assert.equal(disk.messages[a.id].filter(m=>m.role==='user'&&m.text==='durable active').length,1);
   await new Promise(r=>{release=r;});
  };
  submit('durable active');submit('restart retained');await poll(()=>!!release);
  command({action:'hold',id:bot().queue[0].id,token:'restart-editor'});
  c.closeMemory();const restarted=new Coordinator();restarted.state.settings.memory=false;const restored=restarted.state.bots.find(x=>x.id===a.id);
  assert.equal(restored.queuePaused.reason,'Relay restarted');assert.deepEqual(restored.queue.map(x=>x.text),['restart retained']);
  assert.equal(restored.queueEditing,undefined);const n=calls.length;restarted.flushInbox();await tick();assert.equal(calls.length,n);restarted.closeMemory();
  c.interrupt(a.id);release();await poll(idle);command({action:'cancel',id:bot().queue[0].id,token:'restart-editor'});clear();
 });
 await check('failed acceptance and hold saves roll back without ghost items or stuck edits',async()=>{
  pause();const old=fs.renameSync;let fail=true;
  fs.renameSync=(...args)=>{if(fail){fail=false;throw Error('fixture acceptance failure');}return old(...args);};
  try {assert.throws(()=>submit('rejected submission'),/acceptance failure/);}finally{fs.renameSync=old;}
  assert.equal(bot().queue.length,0);submit('hold save failure');const item=bot().queue[0];fail=true;
  fs.renameSync=(...args)=>{if(fail){fail=false;throw Error('fixture hold failure');}return old(...args);};
  try {assert.throws(()=>command({action:'hold',id:item.id,token:'failed'}),/hold failure/);}finally{fs.renameSync=old;}
  assert.equal(bot().queueEditing,undefined);assert.equal(bot().queue[0].text,'hold save failure');clear();
 });
 await check('failed durable dispatch save restores item and does not invoke runtime',async()=>{
  pause();submit('save failure');const old=fs.renameSync;let fail=true;
  fs.renameSync=(...args)=>{if(fail){fail=false;throw Error('fixture disk failure');}return old(...args);};
  // Resume is a separate durable write. Inject only at the dispatch boundary.
  fs.renameSync=old;command({action:'resume'});
  fs.renameSync=(...args)=>{if(fail){fail=false;throw Error('fixture disk failure');}return old(...args);};
  const count=calls.length;await poll(()=>bot().queuePaused?.reason.includes('disk failure'));fs.renameSync=old;
  assert.equal(calls.length,count);assert.equal(users().filter(m=>m.text==='save failure').length,0);assert.equal(bot().queue[0].text,'save failure');clear();
 });
 console.log(`${results.length} queue checks passed; zero vendor calls.`);
 fs.writeFileSync(path.join(dir,'results.json'),JSON.stringify({checks:results,vendorCalls:0},null,2));
} finally { c.closeMemory();saveState(c.state,true); }
