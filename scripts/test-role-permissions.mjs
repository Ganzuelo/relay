// Exercise the actual adapters with fake vendor transports: no sign-in or model calls.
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
globalThis.__fakeSpawn=()=>{
  const p=new EventEmitter();p.stdout=new PassThrough();p.stderr=new PassThrough();
  let threadId='';let count=0;
  const receive=msg=>setImmediate(()=>p.stdout.write(JSON.stringify(msg)+'\n'));
  p.stdin={write(line){
    const m=JSON.parse(line);
    if(m.method==='initialize')receive({id:m.id,result:{}});
    if(m.method==='thread/start') { threadId='test-'+ ++count;globalThis.__permissionThreads.push(m.params);receive({id:m.id,result:{thread:{id:threadId}}}); }
    if(m.method==='turn/start') {
      receive({id:m.id,result:{}});
      receive({method:'item/commandExecution/requestApproval',id:900,params:{threadId,command:'write a test file'}});
    }
    if(m.id===900 && m.result) {
      globalThis.__permissionDecisions.push(m.result.decision);
      receive({method:'turn/completed',params:{threadId,turn:{status:'completed'}}});
    }
  }};
  return p;
};
await build({stdin:{contents:"export {codexAdapter} from './src/main/adapters/codex'; export {claudeCodeAdapter} from './src/main/adapters/claude-code';",resolveDir:process.cwd()},outfile:path.join(dir,'adapters.cjs'),bundle:true,platform:'node',format:'cjs',plugins:[{name:'fake-transports',setup(b){
  b.onResolve({filter:/^node:child_process$/},()=>({path:'spawn',namespace:'fixture'}));
  b.onResolve({filter:/^@anthropic-ai\/claude-agent-sdk$/},()=>({path:'sdk',namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:a.path==='spawn'?'export const spawn=(...args)=>globalThis.__fakeSpawn(...args);':'export function query({options}) { globalThis.__permissionOptions.push(options);return (async function*(){yield {type:"result",subtype:"success"}})(); }',loader:'js'}));
}}]});
const require=createRequire(import.meta.url);
const {codexAdapter,claudeCodeAdapter}=require(path.join(dir,'adapters.cjs'));
let approvals=0;
const ctx=permissions=>({bot:{id:'fixture',runtime:'codex',instructions:'Role and agent instructions',permissions},history:[],prompt:'OK',signal:new AbortController().signal,emit:()=>{},requestApproval:async()=>{approvals++;return true;}});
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
console.log('PASS: actual Codex adapter selects read-only and denies escalation; standard retains workspace-write and approvals. Actual Claude adapter restricts tools, denies writes, and retains standard approvals. Vendor transports mocked.');

