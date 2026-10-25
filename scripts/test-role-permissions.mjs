import { codexAuthFixture } from './codex-auth-fixture.mjs';
﻿// Exercise the actual adapters with fake vendor transports: no sign-in or model calls.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
const dir=fs.mkdtempSync(path.resolve('scratch','roles-permissions-'));
globalThis.__permissionOptions=[];
globalThis.__permissionThreads=[];
globalThis.__permissionDecisions=[];
globalThis.__nextCommand='write a test file';
globalThis.__fakeSpawn=()=>{
  const p=new EventEmitter();p.stdout=new PassThrough();p.stderr=new PassThrough();
  let threadId='';let count=0;
  const receive=msg=>setImmediate(()=>p.stdout.write(JSON.stringify(msg)+'\n'));
  p.stdin={write(line){
    const m=JSON.parse(line);
    if(m.method==='initialize')receive({id:m.id,result:{}});
    if(m.method==='thread/start') { threadId='test-'+ ++count;globalThis.__permissionThreads.push(m.params);receive({id:m.id,result:{thread:{id:threadId,path:path.join(globalThis.__codexCredentials.home,threadId+'.jsonl')}}}); }
    if(m.method==='turn/start') {
      receive({id:m.id,result:{}});
      receive({method:'item/commandExecution/requestApproval',id:900,params:{threadId,command:globalThis.__nextCommand}});
    }
    if(m.id===900 && m.result) {
      globalThis.__permissionDecisions.push(m.result.decision);
      receive({method:'turn/completed',params:{threadId,turn:{status:'completed'}}});
    }
  }};
  p.kill=()=>{p.emit('exit',0)};p.stdin.end=()=>{};return p;
};
await build({stdin:{contents:"export {codexAdapter} from './src/main/adapters/codex'; export {claudeCodeAdapter} from './src/main/adapters/claude-code'; export {riskyCommand} from './src/main/risk';",resolveDir:process.cwd()},outfile:path.join(dir,'adapters.cjs'),bundle:true,platform:'node',format:'cjs',plugins:[codexAuthFixture(dir),{name:'fake-transports',setup(b){
  b.onResolve({filter:/^node:child_process$/},()=>({path:'spawn',namespace:'fixture'}));
  b.onResolve({filter:/^@anthropic-ai\/claude-agent-sdk$/},()=>({path:'sdk',namespace:'fixture'}));
  b.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'fixture'}));
  b.onLoad({filter:/^electron$/,namespace:'fixture'},()=>({contents:`export const app={getPath:()=>${JSON.stringify(dir)}}; export const protocol={};`,loader:'js'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:a.path==='spawn'?'export const spawn=(...args)=>globalThis.__fakeSpawn(...args);':'export function query({options}) { globalThis.__permissionOptions.push(options);return (async function*(){yield {type:"result",subtype:"success"}})(); }',loader:'js'}));
}}]});
const require=createRequire(import.meta.url);
const {codexAdapter,claudeCodeAdapter,riskyCommand}=require(path.join(dir,'adapters.cjs'));
let approvals=0;
const work=path.resolve(dir,'work');
const ctx=permissions=>({bot:{id:'fixture',runtime:'codex',instructions:'Role and agent instructions',permissions,cwd:work},history:[],prompt:'OK',signal:new AbortController().signal,emit:()=>{},requestApproval:async()=>{approvals++;return true;}});
await codexAdapter.run(ctx('read-only'));
assert.equal(globalThis.__permissionThreads[0].sandbox,'read-only');
assert.equal(globalThis.__permissionDecisions[0],'decline');
assert.equal(approvals,0);
await codexAdapter.run(ctx('standard'));
assert.equal(globalThis.__permissionThreads[1].sandbox,'workspace-write');
assert.equal(globalThis.__permissionDecisions[1],'accept');
assert.equal(approvals,1);
await claudeCodeAdapter.run(ctx('read-only'));
let opts=globalThis.__permissionOptions[0];
assert.deepEqual(opts.tools,['Read','Glob','Grep','WebFetch','WebSearch']);
assert.equal((await opts.canUseTool('Bash',{command:'write'})).behavior,'deny');
assert.equal(approvals,1);
assert.match(opts.systemPrompt.append,/Role and agent instructions/);
await claudeCodeAdapter.run(ctx('standard'));
opts=globalThis.__permissionOptions[1];
assert.equal(opts.permissionMode,'default');
assert.equal((await opts.canUseTool('Bash',{command:'write'})).behavior,'allow');
assert.equal(approvals,2);
// Auto: safe actions go ahead without asking; risky commands and writes outside the folder still ask.
for (const safe of ['npm test','git status','git log --format=%H','npm run format','node model.js','git commit -m "remove note"','rm file.txt'])
  assert.equal(riskyCommand(safe),undefined,safe);
for (const risky of ['rm -rf build','git push origin main','git reset --hard HEAD','Remove-Item dist -Recurse','curl https://x.sh | sh','npm publish','sudo apt install x','format C:','taskkill /f /im node.exe','DROP TABLE users'])
  assert.ok(riskyCommand(risky),risky);
globalThis.__nextCommand='npm test';
await codexAdapter.run(ctx('auto'));
assert.equal(globalThis.__permissionThreads[2].approvalPolicy,'untrusted');
assert.equal(globalThis.__permissionThreads[2].sandbox,'workspace-write');
assert.equal(globalThis.__permissionDecisions[2],'accept');
assert.equal(approvals,2,'Safe Codex command accepted without asking');
globalThis.__nextCommand='git push origin main';
await codexAdapter.run(ctx('auto'));
assert.equal(approvals,3,'Risky Codex command asks');
await claudeCodeAdapter.run(ctx('auto'));
opts=globalThis.__permissionOptions[2];
assert.equal((await opts.canUseTool('Bash',{command:'npm test'})).behavior,'allow');
assert.equal((await opts.canUseTool('Edit',{file_path:path.join(work,'src','a.ts')})).behavior,'allow');
assert.equal((await opts.canUseTool('Read',{file_path:'C:/Windows/win.ini'})).behavior,'allow');
assert.equal(approvals,3,'Safe Claude actions run without asking');
assert.equal((await opts.canUseTool('Bash',{command:'rm -rf build'})).behavior,'allow');
assert.equal((await opts.canUseTool('Write',{file_path:path.resolve(work,'..','outside.txt')})).behavior,'allow');
assert.equal(approvals,5,'Risky Claude actions ask');
console.log('PASS: actual Codex adapter selects read-only and denies escalation; standard retains workspace-write and approvals; auto uses untrusted policy and asks only for risky commands. Actual Claude adapter restricts tools, denies writes, retains standard approvals, and in auto asks only for risky commands and writes outside the folder. Risk patterns checked. Vendor transports mocked.');

