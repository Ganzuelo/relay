// Offline integration tests: real coordinator/store/skill service, isolated disk, no vendor calls.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'permission-persistence-'));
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
const c=new Coordinator();c.state.skillSources=[];
const bot=c.createBot({name:'Persistence test',runtime:'codex'});
c.assignRole(bot.id,'starter-software-engineer');c.skills.cancelScout(bot.id);
saveState(c.state,true);
for(const mode of ['auto','read-only','standard','auto']){
 c.updateBot(bot.id,{permissions:mode});
 // A restart must see the selected mode even before the ordinary debounced save runs.
 const restored=loadState().bots.find(b=>b.id===bot.id);
 assert.equal(restored.permissions,mode,'Permission choice must be durable before updateBot returns');
 assert.equal(restored.role.permissions,mode,'The assigned role snapshot must stay in sync');
 // Other agent activity keeps rescheduling the normal save. It must not postpone permission persistence.
 for(let i=0;i<10;i++)saveState(c.state);
 assert.equal(loadState().bots.find(b=>b.id===bot.id).permissions,mode);
}
const fresh=new Coordinator();fresh.state.skillSources=[];
assert.equal(fresh.state.bots.find(b=>b.id===bot.id).permissions,'auto');
assert.equal(fresh.state.bots.find(b=>b.id===bot.id).role.permissions,'auto');
saveState(c.state,true);c.closeMemory();fresh.closeMemory();
console.log('PASS: immediate permission persistence, restart reload, role snapshot agreement, and concurrent save debounce. No shared app restart.');
