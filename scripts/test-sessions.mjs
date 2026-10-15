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

const c=new Coordinator();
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
assert.notEqual(a.activeSessionId,original);
assert.equal(a.sessionRef,undefined);
assert.match(a.sessions.at(-1).carryover,/Resume original/);
c.switchTask(a.id,continuation);
assert.notEqual(a.activeSessionId,continuation,'Old config must create continuation');
assert.equal(a.sessionRef,undefined);
const session=a.sessions.at(-1);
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
c.updateBot(e.id,{instructions:'Be brief'});
const sameEngine=e.sessions.at(-1).carryover;
assert.match(sameEngine,/^User: Who are you\?/m);assert.match(sameEngine,/^Engine: I'm Codex/m);assert.doesNotMatch(sameEngine,/^assistant:/m);
const codexTask=e.activeSessionId;
c.updateBot(e.id,{runtime:'claude-code',model:undefined});
assert.equal(e.sessions.at(-1).carryover,'');
assert.equal(e.sessions.at(-1).checkpoint.objective,'Keep this objective');
assert.match(c.state.messages[e.id].at(-1).text,/^Now on Claude Code \(default model\)/);
await c.sendPrompt(e.id,'Hello');
assert.doesNotMatch(calls.at(-1).bot.instructions+calls.at(-1).recoveryContext,/GPT-6/);
assert.match(calls.at(-1).bot.instructions,/running in Relay on Claude Code \(default model\)/);
assert.match(calls.at(-1).bot.instructions,new RegExp(`Your name is ${e.name}\\b`));
assert.match(calls.at(-1).bot.instructions,/Don't sign your messages/);assert.doesNotMatch(calls.at(-1).bot.instructions,/sign as yourself/);
assert.match(calls.at(-1).bot.instructions,/different runtime or model in earlier tasks/);
assert.match(calls.at(-1).bot.instructions,/Keep this objective/);assert.match(calls.at(-1).bot.instructions,/Engine notes/);
c.switchTask(e.id,codexTask);
assert.notEqual(e.activeSessionId,codexTask,'Reopening a task from another engine continues on the current one');
assert.equal(e.sessions.at(-1).carryover,'');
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
console.log('PASS: task/agent isolation, checkpoint carryover, engine switches (checkpoint only, labeled excerpts, engine instructions), clean tasks, durable notes, reopen/resume, configuration continuity, bounded API history, busy guards, context events, persistence and legacy migration. No vendor calls.');
