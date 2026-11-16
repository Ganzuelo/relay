// Offline integration tests: real coordinator/store/skill service, isolated disk, no vendor calls.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'sessions-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__roleRuns = [];
const adapterStub = `
const adapter = { run: async ctx => {
  globalThis.__roleRuns.push(ctx);
  ctx.emit({type: 'text-delta', text: ctx.ephemeral ? '{"picks":[],"gaps":[]}' : 'OK'});
}};
export const codexAdapter=adapter, codexChatAdapter=adapter, claudeCodeAdapter=adapter, claudeChatAdapter=adapter;
export const anthropicAdapter=adapter, openaiAdapter=adapter, xaiAdapter=adapter, museAdapter=adapter;
export const detectCodex=async()=>({available:true}), detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}), readClaudeAccount=readOpenAIAccount;
export const signInOpenAI=readOpenAIAccount, signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {loadState,saveState} from './src/main/store';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'offline'}));
    b.onResolve({filter:/^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/},()=>({path:'adapters',namespace:'offline'}));
    b.onLoad({filter:/.*/,namespace:'offline'},args=>({contents:args.path==='electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={};' : adapterStub,loader:'js'}));
  }}],
});
const require=createRequire(import.meta.url);
const {Coordinator,loadState,saveState}=require(path.join(dir,'test.cjs'));

const c=new Coordinator(async()=>({response:1}));
c.state.skillSources=[];
const a=c.createBot({name:'Agent A',runtime:'codex'});
const b=c.createBot({name:'Agent B',runtime:'codex'});
const calls=[];
// Different objects model stateful vs stateless adapter routing.
let finish;
c.adapterFor=()=>({run:async ctx=>{calls.push(ctx);ctx.emit({type:'session',ref:'vendor-'+ctx.bot.activeSessionId});ctx.emit({type:'text-delta',text:'ANSWER'});}});
await c.sendPrompt(a.id,'A_PRIVATE_OBJECTIVE');
const original=a.activeSessionId;
const oldRef=a.sessionRef;
const cp={objective:'Ship Relay',decisions:'Use task sessions',files:'src/main/sessions.ts',completed:'Model added',remaining:'Verify it'};
c.saveTaskContext(a.id,'Relay work',cp,'Durable preference');
c.startTask(a.id,true);
assert.notEqual(a.activeSessionId,original);
assert.equal(a.sessionRef,undefined);
assert.equal(a.sessions.at(-1).checkpoint.decisions,cp.decisions);
assert.match(a.sessions.at(-1).carryover,/A_PRIVATE_OBJECTIVE/);
await c.sendPrompt(a.id,'Continue');
assert.match(calls.at(-1).recoveryContext,/A_PRIVATE_OBJECTIVE/);
assert.match(calls.at(-1).bot.instructions,/Durable preference/);
assert.equal(calls.at(-1).history.length,0);
const continuation=a.activeSessionId;
c.startTask(a.id,false);
await c.sendPrompt(a.id,'B_CLEAN_TASK');
assert.doesNotMatch(JSON.stringify(calls.at(-1).history)+calls.at(-1).recoveryContext,/A_PRIVATE_OBJECTIVE|Use task sessions/);
assert.match(calls.at(-1).bot.instructions,/Durable preference/);
c.switchTask(a.id,original);
assert.equal(a.sessionRef,oldRef);
await c.sendPrompt(a.id,'Resume original');
assert.ok(calls.at(-1).history.some(m=>m.text==='A_PRIVATE_OBJECTIVE'));
assert.ok(!calls.at(-1).history.some(m=>m.text==='B_CLEAN_TASK'));
await c.sendPrompt(b.id,'B_ONLY');
assert.doesNotMatch(JSON.stringify(calls.at(-1)),/A_PRIVATE_OBJECTIVE|Durable preference/);
assert.throws(()=>c.switchTask(b.id,original),/not found/);
c.assignRole(a.id,'starter-reviewer');c.skills.cancelScout(a.id);
assert.equal(a.activeSessionId,original, 'Role changes preserve the visible task');
assert.equal(a.sessionRef,undefined);
assert.ok(c.state.messages[a.id].some(m => m.sessionId === original && m.text === 'Resume original'));
const taskCount = a.sessions.length;
c.state.mcpConnections.push({ id: 'extension-fixture', name: 'Fixture', transport: 'http', url: 'https://example.invalid', enabled: true });
c.connections.setAccess(a.id, 'extension-fixture', true);
assert.equal(a.activeSessionId, original);
assert.equal(a.sessions.length, taskCount);
c.connections.setAccess(a.id, 'extension-fixture', false);
await c.sendPrompt(a.id, 'Continue after extensions changed');
assert.equal(a.activeSessionId, original);
assert.match(calls.at(-1).recoveryContext, /Resume original/);
assert.ok(calls.at(-1).history.some(m => m.text === 'A_PRIVATE_OBJECTIVE'));

c.switchTask(a.id,continuation);
assert.equal(a.activeSessionId,continuation,'Old configuration resumes the selected task');
assert.equal(a.sessionRef,undefined);
const session=a.sessions.find(s=>s.id===continuation);
for(let i=0;i<80;i++)c.state.messages[a.id].push({id:'large'+i,botId:a.id,sessionId:session.id,role:i%2?'assistant':'user',text:'L'.repeat(2000),createdAt:i});
await c.sendPrompt(a.id,'Latest request');
assert.ok(calls.at(-1).history.reduce((n,m)=>n+m.text.length,0)<32000);
assert.equal(session.historyLimited,true);
assert.equal(c.state.messages[a.id].filter(m=>m.id.startsWith('large')).length,80);
c.adapterFor=()=>({run:ctx=>new Promise(r=>{finish=r;ctx.emit({type:'context',compacted:true,inputTokens:1000,contextWindow:100000});})});
const working=c.sendPrompt(a.id,'Busy');
assert.throws(()=>c.startTask(a.id,false),/Stop/);
assert.throws(()=>c.switchTask(a.id,original),/Stop/);
assert.throws(()=>c.saveTaskContext(a.id,'x',cp,''),/Stop/);
finish();await working;
assert.equal(session.inputTokens,1000);assert.ok(session.compactedAt);
// Engine switch: the setup and checkpoint carry over, the old model's conversation doesn't.
const e=c.createBot({name:'Engine',runtime:'codex'});
c.adapterFor=()=>({run:async ctx=>{calls.push(ctx);ctx.emit({type:'text-delta',text:"I'm Codex, based on GPT-6"});}});
await c.sendPrompt(e.id,'Who are you?');
c.saveTaskContext(e.id,'Engine work',{...cp,objective:'Keep this objective'},'Engine notes');
const engineTask=e.activeSessionId;
const engineMessages=c.state.messages[e.id].map(m=>m.id);
c.updateBot(e.id,{instructions:'Be brief'});
assert.equal(e.activeSessionId,engineTask);
await c.sendPrompt(e.id,'Same engine');
const sameEngine=calls.at(-1).recoveryContext;
assert.match(sameEngine,/^User: Who are you\?/m);assert.match(sameEngine,/^Engine: I'm Codex/m);assert.doesNotMatch(sameEngine,/^assistant:/m);
const codexTask=e.activeSessionId;
c.updateBot(e.id,{runtime:'claude-code',model:undefined});
c.adapterFor=()=>({run:async ctx=>{calls.push(ctx);ctx.emit({type:'text-delta',text:'NEW_ENGINE_REPLY'});}});
assert.equal(e.activeSessionId,engineTask);
assert.ok(engineMessages.every(id=>c.state.messages[e.id].some(m=>m.id===id&&m.sessionId===engineTask)));
assert.equal(e.sessions.at(-1).carryover,'');
assert.equal(e.sessions.at(-1).checkpoint.objective,'Keep this objective');
assert.match(c.state.messages[e.id].at(-1).text,/^Now on Claude Code \(default model\)/);
await c.sendPrompt(e.id,'Hello');
assert.doesNotMatch(calls.at(-1).bot.instructions+calls.at(-1).recoveryContext,/GPT-6/);
assert.match(calls.at(-1).bot.instructions,/running in Relay on Claude Code \(default model\)/);
assert.match(calls.at(-1).bot.instructions,new RegExp(`You are ${e.name}\\b`));
assert.match(calls.at(-1).bot.instructions,/Speak in the first person as Engine/);
assert.match(calls.at(-1).bot.instructions,/Never refer to yourself in the third person/);
assert.match(calls.at(-1).bot.instructions,/not Claude, Claude Code, Codex, ChatGPT/);
assert.match(calls.at(-1).bot.instructions,/Don't sign your messages/);assert.doesNotMatch(calls.at(-1).bot.instructions,/sign as yourself/);
assert.match(calls.at(-1).bot.instructions,/You previously ran on a different runtime or model/);
assert.match(calls.at(-1).bot.instructions,/Keep this objective/);assert.match(calls.at(-1).bot.instructions,/Engine notes/);
c.switchTask(e.id,codexTask);
assert.equal(e.activeSessionId,codexTask,'Engine changes keep the task');
assert.equal(e.sessions.at(-1).carryover,'');
await c.sendPrompt(e.id,'AFTER_RUNTIME_CHANGE');
await c.sendPrompt(e.id,'Recover new engine history');
assert.match(calls.at(-1).recoveryContext,/AFTER_RUNTIME_CHANGE/);
assert.doesNotMatch(calls.at(-1).recoveryContext,/Who are you|Same engine|GPT-6/);
const modelMessages=c.state.messages[e.id].map(m=>m.id);
c.updateBot(e.id,{model:'fixture-model'});
assert.equal(e.activeSessionId,engineTask);
assert.equal(e.sessionRef,undefined);
await c.sendPrompt(e.id,'AFTER_MODEL_CHANGE');
assert.match(calls.at(-1).recoveryContext,/Keep this objective/);
assert.doesNotMatch(calls.at(-1).recoveryContext,/AFTER_RUNTIME_CHANGE|Recover new engine history|GPT-6/);
assert.ok(modelMessages.every(id=>c.state.messages[e.id].some(m=>m.id===id&&m.sessionId===engineTask)));
await c.sendPrompt(e.id,'Recover model history');
assert.match(calls.at(-1).recoveryContext,/AFTER_MODEL_CHANGE/);
// Same-engine changes retain identity, all messages, and recover this task on the next run.
const matrix=c.createBot({name:'Configuration matrix',runtime:'claude-code'});
c.adapterFor=()=>({run:async ctx=>{calls.push(ctx);ctx.emit({type:'session',ref:'matrix-thread'});ctx.emit({type:'text-delta',text:'MATRIX_REPLY'});}});
await c.sendPrompt(matrix.id,'MATRIX_ORIGINAL');
const matrixId=matrix.activeSessionId;
const project=await c.projects.save({name:'Continuity fixture',path:dir,instructions:'Original project rules',instructionFilePolicy:'never'});
project.isolateAgentTasks=false;
await c.projectTrust.confirm(project.id);
await c.setTaskProject(matrix.id,project.id,'shared');
await c.sendPrompt(matrix.id,'Project attached');
const changes=[
  ['instructions',()=>c.updateBot(matrix.id,{instructions:'New matrix rules'})],
  ['role',()=>{c.assignRole(matrix.id,'starter-reviewer');c.skills.cancelScout(matrix.id);}],
  ['working folder',()=>c.updateBot(matrix.id,{cwd:dir})],
  ['connections',()=>c.connections.setAccess(matrix.id,'extension-fixture',true)],
  ['project instructions',async()=>{await c.projects.save({...project,instructions:'Updated project rules'},project.id);}],
];
for(const [name,change] of changes){
  const ids=c.state.messages[matrix.id].map(m=>m.id);
  await change();
  // Project edits are detected at send time; other edits refresh immediately.
  if(name!=='project instructions')assert.equal(matrix.sessionRef,undefined,name);
  await c.sendPrompt(matrix.id,'Continue after '+name);
  assert.equal(matrix.activeSessionId,matrixId,name);
  assert.equal(calls.at(-1).bot.sessionRef,undefined,name);
  assert.match(calls.at(-1).recoveryContext,/MATRIX_ORIGINAL/,name);
  assert.ok(ids.every(id=>c.state.messages[matrix.id].some(m=>m.id===id&&m.sessionId===matrixId)),name);
}
// Provider model defaults keep every task; destination edits retain their safety fork.
const providerBots=[c.createBot({name:'Provider A',runtime:'anthropic'}),c.createBot({name:'Provider B',runtime:'anthropic'})];
for(const bot of providerBots)await c.sendPrompt(bot.id,'PROVIDER_OLD_WORDS');
const providerTasks=providerBots.map(bot=>bot.activeSessionId);
for(const bot of providerBots)bot.sessions.at(-1).checkpoint.objective='';
c.updateProvider('anthropic',{defaultModel:'fixture-default'});
for(const [i,bot] of providerBots.entries()){
  assert.equal(bot.activeSessionId,providerTasks[i]);
  assert.equal(bot.sessionRef,undefined);
  assert.equal(bot.sessions.at(-1).checkpoint.objective,'PROVIDER_OLD_WORDS');
  await c.sendPrompt(bot.id,'Provider model changed');
  assert.doesNotMatch(JSON.stringify(calls.at(-1).history),/PROVIDER_OLD_WORDS/);
  assert.match(calls.at(-1).recoveryContext,/objective when this task started.*PROVIDER_OLD_WORDS/);
  assert.doesNotMatch(calls.at(-1).recoveryContext,/Recent transcript excerpts[^]*PROVIDER_OLD_WORDS/);
}
c.updateProvider('anthropic',{baseUrl:'https://continuity.invalid/v1'});
for(const [i,bot] of providerBots.entries())assert.notEqual(bot.activeSessionId,providerTasks[i]);
// A permission change keeps the task, the vendor thread, and queued messages.
const p=c.createBot({name:'Perm',runtime:'codex'});
c.adapterFor=()=>({run:async ctx=>{calls.push(ctx);ctx.emit({type:'session',ref:'perm-thread'});ctx.emit({type:'text-delta',text:'OK'});}});
await c.sendPrompt(p.id,'Remember this plan');
const permSession=p.activeSessionId;
assert.equal(p.sessionRef,'perm-thread');
c.submitPrompt(p.id,'Send this later');
c.updateBot(p.id,{permissions:'read-only'});
assert.equal(p.activeSessionId,permSession);
assert.equal(p.sessionRef,'perm-thread');
assert.equal(p.permissions,'read-only');
assert.equal(p.queuePaused,undefined);
assert.equal(p.queue[0].sessionId,permSession);
assert.equal(p.queue[0].configuration,p.sessions.find(s=>s.id===permSession).configuration);
assert.match(c.state.messages[p.id].at(-1).text,/Permissions changed to Read only\. This conversation continues\./);
p.queue=[];
await c.sendPrompt(p.id,'Still the same task');
assert.equal(p.activeSessionId,permSession);
assert.equal(calls.at(-1).bot.sessionRef,'perm-thread');
assert.ok(calls.at(-1).history.some(m=>m.text==='Remember this plan'));
assert.match(calls.at(-1).bot.instructions,/Your permissions are read only/);
c.updateBot(p.id,{permissions:'auto',instructions:'New rules'});
assert.equal(p.activeSessionId,permSession);
assert.equal(p.sessionRef,undefined);
const stale=c.createBot({name:'Stale',runtime:'codex'});
await c.sendPrompt(stale.id,'Old thread');
const staleId=stale.activeSessionId;
const staleRef=stale.sessionRef;
const stored=JSON.parse(stale.sessions.find(s=>s.id===staleId).configuration);
stored[5]='auto';
stale.sessions.find(s=>s.id===staleId).configuration=JSON.stringify(stored);
c.switchTask(stale.id,staleId);
assert.equal(stale.activeSessionId,staleId,'A permissions-only mismatch resumes the task');
assert.equal(stale.sessionRef,staleRef);
assert.match(c.state.messages[stale.id].at(-1).text,/Permissions changed to Standard approvals\. This conversation continues\./);
const drifted=JSON.parse(stale.sessions.find(s=>s.id===staleId).configuration);
drifted[5]='read-only';
stale.sessions.find(s=>s.id===staleId).configuration=JSON.stringify(drifted);
await c.sendPrompt(stale.id,'Continue old thread');
assert.equal(stale.activeSessionId,staleId);
assert.ok(calls.at(-1).history.some(m=>m.text==='Old thread'));
c.deleteBot(stale.id);c.deleteBot(p.id);
saveState(c.state,true);
const restored=loadState();
assert.equal(restored.bots.find(x=>x.id===a.id).activeSessionId,a.activeSessionId);
assert.equal(restored.bots.find(x=>x.id===a.id).sessions.length,a.sessions.length);
const legacy=structuredClone(c.state);delete legacy.bots[0].sessions;delete legacy.bots[0].activeSessionId;legacy.bots[0].sessionRef='legacy-thread';
for(const m of legacy.messages[legacy.bots[0].id])delete m.sessionId;
fs.writeFileSync(path.join(dir,'relay','state.json'),JSON.stringify(legacy));
const migrated=loadState();
assert.equal(migrated.bots[0].sessions[0].sessionRef,'legacy-thread');
assert.ok(migrated.messages[migrated.bots[0].id].every(m=>m.sessionId===migrated.bots[0].activeSessionId));
console.log('PASS: task/agent isolation, checkpoint carryover, engine switches (checkpoint only, labeled excerpts, engine instructions), permission changes keep the thread, clean tasks, durable notes, reopen/resume, configuration continuity, bounded API history, busy guards, context events, persistence and legacy migration. No vendor calls.');
