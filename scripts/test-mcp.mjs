// Offline integration tests: real coordinator/store/skill service, isolated disk, no vendor calls.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'mcp-unit-'));
globalThis.__rolesProfile = dir;
globalThis.__roleRuns = [];
globalThis.__modelRun = async()=>{};
const adapterStub = `
const adapter={run:ctx=>globalThis.__modelRun(ctx)};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {loadState,saveState} from './src/main/store'; export {RelayMcp} from './src/main/mcp';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'offline'}));
    b.onResolve({filter:/^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/},()=>({path:'adapters',namespace:'offline'}));
    b.onLoad({filter:/.*/,namespace:'offline'},args=>({contents:args.path==='electron'
      ? 'export const protocol={}; export const app={getPath:()=>globalThis.__rolesProfile}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from("fixture-encrypted:"+s),decryptString:b=>b.toString().slice(18)};' : adapterStub,loader:'js'}));
  }}],
});
const require=createRequire(import.meta.url);
const {Coordinator,loadState,saveState,RelayMcp}=require(path.join(dir,'test.cjs'));


const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
const {StreamableHTTPClientTransport}=await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {startFixture}=await import('./mcp-fixture.mjs');
const fixture=await startFixture();
const c=new Coordinator();c.state.skillSources=[];
const mcp=new RelayMcp(c.skills,c.connections);await mcp.start();c.setMcp(mcp);
const a=c.createBot({name:'A',runtime:'codex'}),b=c.createBot({name:'B',runtime:'codex'});
let bridge;
try {
 const connection=await c.connections.save({name:'Fixture service',transport:'http',url:fixture.url,enabled:true},undefined,{headers:{Authorization:'Bearer fixture-secret'},env:{}});
 assert.equal(fixture.stats.authenticated,0,'Save must not connect');
 await c.connections.test(connection.id);assert.equal(connection.tools.length,3);
 c.connections.setAccess(a.id,connection.id,true);
 assert.equal(c.connections.listApps(b.id).length,0);
 await assert.rejects(c.connections.listTools(b.id,connection.id),/not enabled/);
 bridge=new Client({name:'fake-runtime',version:'1.0.0'});
 await bridge.connect(new StreamableHTTPClientTransport(new URL(mcp.urlFor(a.id))));
 assert.ok((await bridge.listTools()).tools.some(t=>t.name==='call_app_tool'));
 let approve=true, approvals=0, result, remember=false, offered=[];
 c.onEvent(e=>{if(e.type==='message'&&e.message.approval?.status==='pending'){approvals++;offered.push(!!e.message.approval.canRemember);queueMicrotask(()=>c.respondApproval(a.id,e.message.approval.requestId,approve,remember));}});
 globalThis.__modelRun=async ctx=>{result=await bridge.callTool({name:'call_app_tool',arguments:{connectionId:connection.id,tool:ctx.prompt,arguments:ctx.prompt==='echo'?{message:'HELLO'}:ctx.prompt==='write_note'?{text:'tiny'}:{}}});ctx.emit({type:'text-delta',text:JSON.stringify(result)});};
 await c.sendPrompt(a.id,'echo');assert.equal(fixture.stats.calls,1);assert.equal(approvals,1);assert.match(JSON.stringify(result),/HELLO/);
 approve=false;await c.sendPrompt(a.id,'write_note');assert.equal(fixture.stats.writes,0);assert.equal(result.isError,true);
 approve=true;c.updateBot(a.id,{permissions:'read-only'});await c.sendPrompt(a.id,'write_note');assert.equal(fixture.stats.writes,0);assert.match(JSON.stringify(result),/read-only/);
 c.updateBot(a.id,{permissions:'standard'});await c.sendPrompt(a.id,'write_note');assert.equal(fixture.stats.writes,1);
 // Always allow: offered only for read-only tools; repeated calls skip prompts without transcript notices.
 assert.deepEqual([offered[0],offered[1]],[true,false],'Always allow offered for read-only echo, not write_note');
 assert.ok(offered.slice(1).every(o=>o===false),'write tools never offer Always allow');
 remember=true;let n=approvals;await c.sendPrompt(a.id,'echo');assert.equal(approvals,n+1);assert.deepEqual(a.appGrants[connection.id],['echo']);
 remember=false;n=approvals;const calls=fixture.stats.calls;await c.sendPrompt(a.id,'echo');assert.equal(approvals,n,'no prompt once always allowed');assert.equal(fixture.stats.calls,calls+1);
 for(let poll=0;poll<3;poll++) await c.sendPrompt(a.id,'echo');
 assert.equal(approvals,n,'repeated allowed polling never asks again');
 assert.equal(fixture.stats.calls,calls+4,'all repeated calls execute');
 assert.equal(c.state.messages[a.id].filter(m=>m.role==='event'&&/Fixture service: echo \(always allowed\)/.test(m.text)).length,0,'no redundant connector notices');
 assert.throws(()=>c.updateBot(a.id,{appGrants:{[connection.id]:['write_note']}}),/task controls/,'renderer cannot grant directly');
 n=approvals;await c.sendPrompt(a.id,'write_note');assert.equal(approvals,n+1,'writes still ask');
 c.connections.resetGrants(a.id,connection.id);assert.equal(a.appGrants[connection.id],undefined);
 n=approvals;await c.sendPrompt(a.id,'echo');assert.equal(approvals,n+1,'reset asks again');
 remember=true;await c.sendPrompt(a.id,'echo');remember=false;assert.ok(a.appGrants[connection.id]);
 c.connections.setAccess(a.id,connection.id,false);assert.equal(a.appGrants[connection.id],undefined,'removing access clears grants');c.connections.setAccess(a.id,connection.id,true);
 await c.sendPrompt(a.id,'fail');assert.equal(fixture.stats.failures,1);assert.doesNotMatch(JSON.stringify(result),/fixture-secret/);
 await c.connections.save({...connection,enabled:false},connection.id);
 await assert.rejects(c.connections.listTools(a.id,connection.id),/not enabled/);
 await c.connections.save({...connection,enabled:true},connection.id);
 // Invalid connection data and unsupported auth fail without exposing a token.
 await assert.rejects(c.connections.save({name:'bad',transport:'http',url:'http://example.com/mcp',enabled:true}),/HTTPS/);
 await assert.rejects(c.connections.save({name:'bad',transport:'http',url:'https://example.com/mcp?token=secret',enabled:true}),/Headers/);
 const noAuth=await c.connections.save({name:'Needs auth',transport:'http',url:fixture.url,enabled:true});
 await assert.rejects(c.connections.test(noAuth.id),/Authentication required/);
 assert.equal(noAuth.status,'error');await c.connections.remove(noAuth.id);
 const stdio=await c.connections.save({name:'Local fixture',transport:'stdio',command:process.execPath,args:[path.resolve('scripts/mcp-fixture.mjs'),'--stdio'],enabled:true},undefined,{env:{RELAY_FIXTURE_SECRET:'local-secret'},headers:{}});
 await c.connections.test(stdio.id);assert.equal(stdio.tools.length,3);
 c.connections.setAccess(a.id,stdio.id,true);
 globalThis.__modelRun=async()=>{result=await bridge.callTool({name:'call_app_tool',arguments:{connectionId:stdio.id,tool:'echo',arguments:{message:'LOCAL'}}});};
 await c.sendPrompt(a.id,'Local fixture');assert.match(JSON.stringify(result),/LOCAL/);assert.doesNotMatch(JSON.stringify(result),/local-secret/);
 // Abort an approval before execution and verify no remote write.
 let pendingApproval;
 c.onEvent(e=>{if(e.type==='message'&&e.message.approval?.status==='pending')pendingApproval=e.message;});
 globalThis.__modelRun=async()=>{const work=c.connections.callTool(a.id,connection.id,'write_note',{text:'blocked'});queueMicrotask(()=>c.interrupt(a.id));await work.catch(()=>{});};
 const before=fixture.stats.writes;await c.sendPrompt(a.id,'Abort');assert.equal(fixture.stats.writes,before);
 saveState(c.state,true);
 const disk=fs.readFileSync(path.join(dir,'relay','state.json'),'utf8');assert.doesNotMatch(disk,/fixture-secret|local-secret/);
 const secrets=fs.readFileSync(path.join(dir,'relay','secrets.json'),'utf8');assert.doesNotMatch(secrets,/fixture-secret|local-secret/);
 const restored=loadState();assert.equal(restored.mcpConnections.length,2);assert.equal(restored.mcpConnections[0].status,'untested');
 await c.connections.remove(stdio.id);assert.ok(!a.mcpConnectionIds.includes(stdio.id));
 assert.equal(c.state.mcpConnections.length,1);
 console.log('PASS: HTTP auth/discovery, always-allow for read-only tools (offer, skip, notice, reset, access removal, writes still ask), real Relay MCP bridge, per-agent isolation, allow/deny, read-only restrictions, no failed-write retry, stdio env/tool execution, credential redaction, encrypted-store boundary, persistence, disconnect/removal. Zero model calls.');
} finally {await bridge?.close();await c.connections.close();await mcp.close();await fixture.close();}
