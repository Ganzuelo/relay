// Offline tests for environment tools and lifecycle: real coordinator and authenticated MCP, fake model and engine.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'environments-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__modelRun = async () => {};
const adapterStub = `
const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {RelayMcp} from './src/main/mcp';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : adapterStub, loader: 'js' }));
  } }],
});
const require = createRequire(import.meta.url);
const { Coordinator, RelayMcp } = require(path.join(dir, 'test.cjs'));
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

const c = new Coordinator(); c.state.skillSources = [];
const a = c.createBot({name:'Environment A',runtime:'codex'}), b = c.createBot({name:'Environment B',runtime:'codex'});
c.updateBot(a.id,{permissions:'auto'}); c.updateBot(b.id,{permissions:'auto'});
const calls=[];
c.setEnvironments({status:async id=>({owner:id}),exec:async(id,command,timeout,signal)=>{signal.throwIfAborted();calls.push({id,command});return {stdout:id,stderr:'',exitCode:command==='fail'?7:0};}});
const mcp = new RelayMcp(c.skills,c.connections,c.ui,c,c.memoryTools,c.setupTools); await mcp.start(); c.setMcp(mcp);
const client = new Client({name:'environment-tests',version:'1'});
await client.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(a.id))));
try {
 const list=await client.listTools();assert.ok(list.tools.some(t=>t.name==='environment_exec'));
 const status=await client.callTool({name:'environment_status',arguments:{}});assert.match(JSON.stringify(status),new RegExp(a.id));assert.equal(calls.length,0);
 assert.equal((await client.callTool({name:'environment_exec',arguments:{command:'echo hello'}})).isError,true,'no active run');
 let result;
 globalThis.__modelRun=async ctx=>{assert.match(ctx.relay.instructions,/environment_exec/);result=await client.callTool({name:'environment_exec',arguments:{command:ctx.prompt}});};
 await c.sendPrompt(a.id,'hello');assert.equal(calls.length,1);assert.equal(calls[0].id,a.id);
 await c.sendPrompt(a.id,'fail');assert.equal(result.isError,true,'nonzero shell exits reported as tool errors');
 c.updateBot(a.id,{permissions:'read-only'});await c.sendPrompt(a.id,'forbidden');assert.equal(result.isError,true);assert.equal(calls.length,2);
 c.updateBot(a.id,{permissions:'standard'});let allow=false;
 c.onEvent(e=>{if(e.type==='message'&&e.message.approval?.status==='pending')queueMicrotask(()=>c.respondApproval(a.id,e.message.approval.requestId,allow));});
 await c.sendPrompt(a.id,'declined');assert.equal(result.isError,true);assert.equal(calls.length,2);
 allow=true;await c.sendPrompt(a.id,'approved');assert.equal(calls.length,3);
 // An A-token cannot choose B as the command owner, even with extra parameters.
 c.updateBot(a.id,{permissions:'auto'});
 globalThis.__modelRun=async()=>{result=await client.callTool({name:'environment_exec',arguments:{command:'owner',agentId:b.id}});};
 await c.sendPrompt(a.id,'owner test');assert.equal(calls.at(-1).id,a.id);
 console.log('PASS: real MCP + coordinator: active runs, read-only denial, standard approval/denial, auto execution, nonzero exits, token-bound ownership.');
}finally{await client.close();await mcp.close();await c.connections.close();c.closeMemory();}

await build({stdin:{contents:"export * from './src/main/sandbox/environments';",resolveDir:process.cwd()},outfile:path.join(dir,'environments.cjs'),bundle:true,platform:'node',format:'cjs'});
const {AgentEnvironments,environmentId}=require(path.join(dir,'environments.cjs'));
const engine={argv:['docker','--host','unix:///test.sock'],env:{},kind:'docker',label:'test'};
const containers=new Map(), networks=new Map(), volumes=new Map(), commands=[];
let failCommand=false;
const okay=(stdout='')=>({stdout,stderr:'',exitCode:0});
const missing=what=>({stdout:'',stderr:`No such ${what}`,exitCode:1});
const runner=async(_engine,args,signal)=>{
 signal?.throwIfAborted(); commands.push(args);
 if(args[0]==='image')return okay('[]');
 if(args[0]==='container')return containers.has(args[2])?okay(JSON.stringify([containers.get(args[2])])):missing('container');
 if(args[0]==='network'){
  const name=args.at(-1);
  if(args[1]==='inspect')return networks.has(name)?okay(JSON.stringify([networks.get(name)])):{stdout:'',stderr:`Error response from daemon: network ${name} not found`,exitCode:1};
  networks.set(name,{Internal:true,Labels:{'relay.agent':args[args.indexOf('--label')+1].split('=')[1]},Options:{'com.docker.network.bridge.enable_icc':'false'}});return okay(name);
 }
 if(args[0]==='volume'){
  const name=args.at(-1);
  if(args[1]==='inspect')return volumes.has(name)?okay(JSON.stringify([volumes.get(name)])):missing('volume');
  volumes.set(name,{Labels:{'relay.agent':args[args.indexOf('--label')+1].split('=')[1]}});return okay(name);
 }
 if(args[0]==='run'){
  const name=args[args.indexOf('--name')+1],id=name.slice(4);
  containers.set(name,{Config:{Image:'relay/agent-env:1',User:'node',Labels:{'relay.agent':id,'relay.environment':'1'}},State:{Status:'running',Running:true},HostConfig:{ReadonlyRootfs:true,Privileged:false,NetworkMode:`box-${id}-net`,CapDrop:['ALL'],SecurityOpt:['no-new-privileges'],Memory:1073741824,PidsLimit:128,NanoCpus:1000000000},Mounts:[{Type:'volume',Name:`box-${id}-home`,Destination:'/home/agent'}],NetworkSettings:{Networks:{[`box-${id}-net`]:{}}}});return okay(name);
 }
 if(args[0]==='exec'){if(failCommand)throw new Error('timeout');return okay(args.at(-1));}
 if(args[0]==='stop'){const obj=containers.get(args.at(-1));obj.State={Status:'exited',Running:false};return okay();}
 if(args[0]==='start'){const obj=containers.get(args.at(-1));obj.State={Status:'running',Running:true};return okay();}
 throw new Error(`Unexpected command ${args}`);
};
const env=new AgentEnvironments(async()=>engine,runner);
assert.equal((await env.status('a')).state,'not-created');assert.equal(containers.size,0);
await Promise.all([env.exec('a','first'),env.exec('a','second')]);assert.equal(commands.filter(a=>a[0]==='run').length,1,'serialize concurrent creation');
await env.exec('b','other');assert.equal(containers.size,2);assert.notEqual(environmentId('a'),environmentId('b'));
assert.equal(commands.filter(a=>a[0]==='run').every(a=>a.includes('--read-only')&&a.includes('--cap-drop=ALL')),true);
failCommand=true;await assert.rejects(env.exec('a','sleep'),/timeout/);assert.equal((await env.status('a')).state,'exited');
failCommand=false;await env.exec('a','resume');assert.equal((await env.status('a')).state,'running');
const info=containers.get(`box-${environmentId('a')}`);info.Config.Labels['relay.agent']='b';await assert.rejects(env.exec('a','wrong'),/ownership/);info.Config.Labels['relay.agent']=environmentId('a');
const mounts=info.Mounts;info.Mounts=[];await assert.rejects(env.exec('a','missing-home'),/isolation/);info.Mounts=mounts;
info.HostConfig.Privileged=true;await assert.rejects(env.exec('a','unsafe'),/isolation/);info.HostConfig.Privileged=false;
networks.get(info.HostConfig.NetworkMode).Internal=false;await assert.rejects(env.exec('a','online'),/network isolation/);
const abort=new AbortController();abort.abort();await assert.rejects(env.exec('b','cancelled',1000,abort.signal));
await assert.rejects(env.exec('b','bad',120001),/timeoutMs/);
console.log('PASS: environment lifecycle: lazy creation, per-agent ownership, concurrent creation, limits, restart, timeout cleanup, tamper rejection, abort and bounds.');
fs.rmSync(dir,{recursive:true,force:true});
