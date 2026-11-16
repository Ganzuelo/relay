import { codexAuthFixture } from './codex-auth-fixture.mjs';
﻿// Exercise the actual adapters with fake vendor transports: no sign-in or model calls.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
const dir=fs.mkdtempSync(path.resolve('scratch','sessions-adapters-'));
globalThis.__permissionOptions=[];
globalThis.__permissionThreads=[];
globalThis.__permissionDecisions=[];
globalThis.__turnInputs=[];
globalThis.__elicitationDecisions=[];
globalThis.__resumeFail=false;
globalThis.__fakeSpawn=()=>{
  const p=new EventEmitter();p.stdout=new PassThrough();p.stderr=new PassThrough();
  let threadId='';let count=0;
  const receive=msg=>setImmediate(()=>p.stdout.write(JSON.stringify(msg)+'\n'));
  p.stdin={write(line){
    const m=JSON.parse(line);
    if(m.method==='initialize')receive({id:m.id,result:{}});
    if(m.method==='thread/resume') {threadId=m.params.threadId;receive(globalThis.__resumeFail?{id:m.id,error:{message:'Missing thread'}}:{id:m.id,result:{thread:{id:threadId,path:path.join(globalThis.__codexCredentials.home,threadId+'.jsonl')}}});}
    if(m.method==='thread/start') { threadId='test-'+ ++count;globalThis.__permissionThreads.push(m.params);receive({id:m.id,result:{thread:{id:threadId,path:path.join(globalThis.__codexCredentials.home,threadId+'.jsonl')}}}); }
    if(m.method==='turn/start') {
      globalThis.__turnInputs.push(m.params);
      receive({method:'thread/tokenUsage/updated',params:{threadId:'other-thread',tokenUsage:{last:{inputTokens:999}}}});
      receive({method:'thread/tokenUsage/updated',params:{threadId,tokenUsage:{last:{inputTokens:1200},modelContextWindow:100000}}});
      receive({method:'item/completed',params:{threadId,item:{type:'contextCompaction',id:'compact'}}});
      receive({id:m.id,result:{}});
      receive({method:'item/commandExecution/requestApproval',id:900,params:{threadId,command:'write a test file'}});
    }
    if(m.id===900 && m.result) {
      globalThis.__permissionDecisions.push(m.result.decision);
      receive({method:'mcpServer/elicitation/request',id:901,params:{serverName:'relay',mode:'form',message:'Allow relay to run tool "manage_project_task"?',requestedSchema:{type:'object',properties:{}}}});
    }
    if(m.id===901 && m.result) {
      globalThis.__elicitationDecisions.push(m.result);
      receive({method:'mcpServer/elicitation/request',id:902,params:{threadId,serverName:'relay',mode:'form',message:'Need a name',requestedSchema:{type:'object',properties:{name:{type:'string'}},required:['name']}}});
    }
    if(m.id===902 && m.result) {
      globalThis.__elicitationDecisions.push(m.result);
      receive({method:'turn/completed',params:{threadId,turn:{status:'completed'}}});
    }
  }};
  p.kill=()=>{p.emit('exit',0)};p.stdin.end=()=>{};return p;
};
await build({stdin:{contents:"export {codexAdapter} from './src/main/adapters/codex'; export {claudeCodeAdapter} from './src/main/adapters/claude-code'; export {importAttachments,attachmentPath} from './src/main/attachments'; export {contextPacket,engineHistory} from './src/main/sessions';",resolveDir:process.cwd()},outfile:path.join(dir,'adapters.cjs'),bundle:true,platform:'node',format:'cjs',plugins:[codexAuthFixture(dir),{name:'fake-transports',setup(b){
  b.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'fixture'}));
  b.onLoad({filter:/^electron$/,namespace:'fixture'},()=>({contents:`export const app={getPath:()=>${JSON.stringify(dir)}}; export const protocol={};`,loader:'js'}));
  b.onResolve({filter:/^node:child_process$/},()=>({path:'spawn',namespace:'fixture'}));
  b.onResolve({filter:/^@anthropic-ai\/claude-agent-sdk$/},()=>({path:'sdk',namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:a.path==='spawn'?'export const spawn=(...args)=>globalThis.__fakeSpawn(...args);':'export function query({options,prompt}) { globalThis.__permissionOptions.push({options,prompt});return (async function*(){yield {type:"system",subtype:"compact_boundary",compact_metadata:{post_tokens:500}};yield {type:"result",subtype:"success"}})(); }',loader:'js'}));
}}]});
const require=createRequire(import.meta.url);
const {codexAdapter,claudeCodeAdapter,importAttachments,attachmentPath,contextPacket,engineHistory}=require(path.join(dir,'adapters.cjs'));

const events=[];
const ctx=()=>({bot:{id:'fixture',runtime:'codex',permissions:'standard'},history:[],prompt:'CURRENT',recoveryContext:'CHECKPOINT',signal:new AbortController().signal,emit:e=>events.push(e),requestApproval:async()=>false});
await codexAdapter.run(ctx());
assert.deepEqual(globalThis.__elicitationDecisions[0],{action:'accept',content:{}});
assert.equal(globalThis.__elicitationDecisions[1].action,'decline');
assert.ok(events.some(e=>e.type==='notice'&&e.text.includes("can't collect")));
assert.match(globalThis.__turnInputs.at(-1).input[0].text,/CHECKPOINT/);
assert.equal(events.filter(e=>e.type==='context'&&e.compacted).length,1);
assert.equal(events.find(e=>e.type==='context'&&e.inputTokens).inputTokens,1200);
assert.ok(!events.some(e=>e.inputTokens===999));
const resumed=ctx();resumed.bot.sessionRef='existing';resumed.runtimeBinding={version:1,registrationId:'fixture-account',namespace:'relay-codex-v1'};
await codexAdapter.run(resumed);
assert.equal(globalThis.__turnInputs.at(-1).input[0].text,'CURRENT');
globalThis.__resumeFail=true;
await codexAdapter.run(resumed);
assert.match(globalThis.__turnInputs.at(-1).input[0].text,/CHECKPOINT/);
assert.ok(events.some(e=>e.type==='notice'&&e.text.includes("Couldn't resume")));
await claudeCodeAdapter.run(ctx());
assert.match(globalThis.__permissionOptions.at(-1).prompt,/CHECKPOINT/);
assert.ok(events.some(e=>e.compacted&&e.inputTokens===500));
await claudeCodeAdapter.run(resumed);
assert.equal(globalThis.__permissionOptions.at(-1).options.resume,'existing');
assert.equal(globalThis.__permissionOptions.at(-1).prompt,'CURRENT');
// Replacement threads receive same-task recovery after each kind of configuration edit.
const task={id:'continuity-task',checkpoint:{objective:'CHECKPOINT_OBJECTIVE',decisions:'',files:'',completed:'',remaining:''},carryover:''};
const transcript=[
  {id:'before-user',role:'user',text:'BEFORE_ENGINE_USER'},
  {id:'before-assistant',role:'assistant',text:'BEFORE_ENGINE_ASSISTANT'},
  {id:'boundary',role:'event',text:'Engine changed'},
  {id:'after-user',role:'user',text:'AFTER_ENGINE_USER'},
].map((m,i)=>({...m,botId:'fixture',sessionId:task.id,createdAt:i}));
for(const change of ['instructions','role','working folder','connections','project instructions','model','runtime']){
  const engineChange=change==='model'||change==='runtime';
  const session={...task,...(engineChange?{engineChangedAfterMessageId:'boundary'}:{})};
  const recoveryContext=contextPacket({name:'Fixture'},session,transcript);
  const next={...ctx(),history:engineHistory(session,transcript),recoveryContext};
  for(const adapter of [codexAdapter,claudeCodeAdapter]){
    await adapter.run(next);
    const delivered=adapter===codexAdapter?globalThis.__turnInputs.at(-1).input[0].text:globalThis.__permissionOptions.at(-1).prompt;
    assert.match(delivered,/CHECKPOINT_OBJECTIVE/,change);
    assert.match(delivered,/AFTER_ENGINE_USER/,change);
    if(engineChange)assert.doesNotMatch(delivered,/BEFORE_ENGINE_USER|BEFORE_ENGINE_ASSISTANT/,change);
    else assert.match(delivered,/BEFORE_ENGINE_USER[^]*BEFORE_ENGINE_ASSISTANT/,change);
  }
}
assert.equal(transcript.length,4,'Recovery leaves the visible transcript intact');
assert.deepEqual(engineHistory({...task,engineChangedAfterMessageId:'missing'},transcript),[],'Missing boundary fails closed');
console.log('PASS: actual adapters receive same-task configuration recovery and checkpoint-only engine boundaries with later messages. Vendor transports mocked.');
const attachments=importAttachments([
  {name:'notes.md',bytes:Buffer.from('ATTACHED_RUNTIME_TEXT')},
  {name:'photo.png',bytes:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')},
  {name:'document.pdf',bytes:Buffer.from('%PDF-1.7\nfixture')},
]);
await codexAdapter.run({...ctx(),attachments});
const input=globalThis.__turnInputs.at(-1).input;
assert.match(input[0].text,/ATTACHED_RUNTIME_TEXT/);
assert.ok(input[0].text.includes(JSON.stringify(attachmentPath(attachments[2].id))), 'Codex receives the durable PDF path');
assert.deepEqual(input[1],{type:'localImage',path:attachmentPath(attachments[1].id)});
await claudeCodeAdapter.run({...ctx(),attachments});
const streamed=globalThis.__permissionOptions.at(-1).prompt;
const user=(await streamed[Symbol.asyncIterator]().next()).value;
assert.equal(user.type,'user');
assert.deepEqual(user.message.content.map(c=>c.type),['text','image','document']);
assert.match(user.message.content[0].text,/ATTACHED_RUNTIME_TEXT/);
assert.equal(user.message.content[1].source.media_type,'image/png');
console.log('PASS: actual Codex and Claude adapters deliver text, image, and PDF attachments using durable copies; vendor transports mocked.');
console.log('PASS: actual adapters bootstrap new sessions, resume without replay, Codex fallback carries checkpoint, context events stay thread-scoped, Claude compaction normalized. Vendor transports mocked.');

// Reproduce the reported Claude Standard outside-cwd read prompt category.
const trustedRoot = path.join(dir, 'trusted-project'); fs.mkdirSync(trustedRoot);
const trustedFile = path.join(trustedRoot, 'file.txt'); fs.writeFileSync(trustedFile, 'fixture');
let trustLive = true, trustPrompts = 0;
const trustedCtx = { ...ctx(), bot: { ...ctx().bot, name: 'Bluey', runtime: 'claude-code', cwd: dir, permissions: 'standard' },
  projectReadAllowed: file => trustLive && (file === trustedRoot || file.startsWith(trustedRoot + path.sep)),
  requestApproval: async () => { trustPrompts++; return false; } };
await claudeCodeAdapter.run(trustedCtx);
const permission = globalThis.__permissionOptions.at(-1).options;
assert.equal(permission.additionalDirectories, undefined, 'no cached SDK-wide directory grant');
trustLive = false;
for (let i = 0; i < 20; i++) assert.equal((await permission.canUseTool('Read', { file_path: trustedFile })).behavior, 'deny');
assert.equal(trustPrompts, 20, 'reproduces repeated outside-workspace Standard read approval without trust');
trustLive = true; trustPrompts = 0;
for (let i = 0; i < 20; i++) assert.equal((await permission.canUseTool('Read', { file_path: trustedFile })).behavior, 'allow');
for (const tool of ['Glob', 'Grep']) assert.equal((await permission.canUseTool(tool, { path: trustedRoot, pattern: '*.txt' })).behavior, 'allow');
assert.equal(trustPrompts, 0, 'repeated routine trusted reads do not prompt');
for (const [tool, input] of [['Edit', { file_path: trustedFile }], ['Write', { file_path: trustedFile }], ['Bash', { command: 'echo hello' }], ['Bash', { command: 'git push' }]]) {
  assert.equal((await permission.canUseTool(tool, input)).behavior, 'deny');
}
assert.equal(trustPrompts, 4, 'Standard edits/commands and risky commands keep approval');
for (const pattern of ['{../outside,inside}/**', '{..,inside}/**', '@(../outside|inside)/**', '[.][.]/**']) {
  assert.equal((await permission.canUseTool('Glob', { path: trustedRoot, pattern })).behavior, 'deny');
}
assert.equal(trustPrompts, 8, 'ambiguous native Glob patterns reach Standard approval');

trustLive = false;
assert.equal((await permission.canUseTool('Read', { file_path: trustedFile })).behavior, 'deny');
assert.equal(trustPrompts, 9, 'live revoke restores approval in the same runtime callback');
await claudeCodeAdapter.run({ ...trustedCtx, bot: { ...trustedCtx.bot, permissions: 'read-only' }, projectReadAllowed: () => true });
const readonlyPermission = globalThis.__permissionOptions.at(-1).options;
assert.equal((await readonlyPermission.canUseTool('Read', { file_path: trustedFile })).behavior, 'allow');
assert.equal((await readonlyPermission.canUseTool('Write', { file_path: trustedFile })).behavior, 'deny');
console.log('PASS: actual Claude canUseTool skips 22 trusted Standard read prompts, retains edit/command/risky approvals, preserves read-only, and rechecks revoke live. SDK transport mocked.');
