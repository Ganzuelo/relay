// Offline integration tests: real coordinator/store/skill service, isolated disk, no vendor calls.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'roles-unit-'));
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
assert.equal(c.state.roles.length,5);
const events=[]; c.onEvent(e=>events.push(e.type));
const a=c.createBot({name:'Test',runtime:'codex'});
const skill=(id,extra={})=>({id,name:id,description:'Test shared skill',origin:'folder',status:'active',hasScripts:false,installedAt:1,version:1,...extra});
c.state.skills=[skill('manual'),skill('role-default'),skill('private',{ownerAgentId:a.id}),skill('draft',{status:'draft'})];
a.instructions='Agent addition';
a.skills=['manual'];
a.sessionRef='old';
const input={title:'Quality Engineer',instructions:'Role instruction',defaultSkills:['role-default'],preferredRuntime:'claude-code',preferredModel:'test-model',permissions:'read-only',handoffTargets:[]};
const r=c.saveRole(input);
assert.throws(()=>c.saveRole({...input,title:' quality ENGINEER '}),/already exists/);
assert.throws(()=>c.saveRole({...input,title:'Private',defaultSkills:['private']}),/shared/);
assert.throws(()=>c.saveRole({...input,title:'Draft',defaultSkills:['draft']}),/shared/);
c.assignRole(a.id,r.id);
assert.equal(a.label,input.title);
// An existing agent keeps its runtime/model; the role's preference is only suggested.
assert.equal(a.runtime,'codex'); assert.equal(a.model,undefined);
assert.ok(c.state.messages[a.id].some(m=>m.role==='event'&&/Quality Engineer suggests Claude Code · test-model/.test(m.text)));
const fresh=c.createBot({name:'Fresh',roleId:r.id}); c.skills.cancelScout(fresh.id);
assert.equal(fresh.runtime,'claude-code'); assert.equal(fresh.model,'test-model');
assert.equal(a.permissions,'read-only'); assert.equal(a.sessionRef,undefined);
assert.deepEqual(a.skills,['manual','role-default']); assert.deepEqual(a.roleSkillIds,['role-default']);
assert.equal(a.instructions,'Agent addition');
await new Promise(r=>setTimeout(r,1650));
assert.equal(globalThis.__roleRuns.length,1);
c.state.skills.push(skill('pr-review',{name:'pr-review',description:'Review pull requests for regressions and missing tests'}));
await assert.rejects(()=>c.suggestAgentRole('short'),/sentence/);
const fromLibrary=await c.suggestAgentRole('Review pull requests for security issues and missing tests');
assert.equal(fromLibrary.source,'library');
assert.equal(fromLibrary.matchedRoleId,'starter-reviewer');
assert.ok(fromLibrary.skills.some(s=>s.key==='pr-review'));
c.state.runtimes.claudeCode.available=true;
const originalOneShot=c.oneShot.bind(c);
c.oneShot=async()=>'{"title":"Reviewer","instructions":"Look hard.","permissions":"standard","matchedRoleId":"starter-reviewer","skills":[{"key":"pr-review","reason":"Reviews changes"},{"key":"nope","reason":"x"}]}';
const fromModel=await c.suggestAgentRole('Review pull requests for security issues and missing tests');
assert.equal(fromModel.source,'model');
assert.equal(fromModel.title,'Reviewer');
assert.equal(fromModel.permissions,'read-only');
assert.deepEqual(fromModel.skills.map(s=>s.key),['pr-review']);
c.oneShot=originalOneShot;
c.state.runtimes.claudeCode.available=false;
assert.match(globalThis.__roleRuns[0].prompt,/Role instruction/);
assert.match(globalThis.__roleRuns[0].prompt,/Agent addition/);
await c.sendPrompt(a.id,'OK?');
assert.ok(globalThis.__roleRuns.at(-1).bot.instructions.startsWith('Role instruction\n\nAgent addition'));
c.saveRole({...input,instructions:'Updated template'},r.id);
assert.equal(a.role.instructions,'Role instruction');
c.assignRole(a.id,r.id); c.skills.cancelScout(a.id);
assert.equal(a.role.instructions,'Updated template');
c.assignRole(a.id,'starter-reviewer'); c.skills.cancelScout(a.id);
assert.deepEqual(a.skills,['manual']); assert.equal(a.model,undefined);
c.assignRole(a.id,r.id); c.skills.cancelScout(a.id);
c.skills.setAgentSkill(a.id,'role-default',true);
c.assignRole(a.id,null);
assert.deepEqual(a.skills,['manual','role-default']);
assert.equal(a.label,''); assert.equal(a.role,undefined);
c.updateBot(a.id,{label:'  quality engineer  '}); c.skills.cancelScout(a.id);
assert.equal(a.role.id,r.id); assert.equal(a.label,'Quality Engineer');
c.updateBot(a.id,{label:'Field Observer'}); c.skills.cancelScout(a.id);
assert.equal(a.role.adHoc,true);
const count=c.state.roles.length;
c.updateBot(a.id,{label:'field observer'}); c.skills.cancelScout(a.id);
assert.equal(c.state.roles.length,count);
const many=Array.from({length:12},(_,i)=>skill('extra-'+i));
c.state.skills.push(...many);
a.skills=many.map(s=>s.id); a.roleSkillIds=[];
const before=JSON.stringify(a);
assert.throws(()=>c.assignRole(a.id,r.id),/exceed/);
assert.equal(JSON.stringify(a),before);
a.skills=[];

// A role change while an old scout is in flight must discard its result.
let release;
c.oneShot=()=>new Promise(resolve=>{release=resolve});
const oldScout=c.skills.scout(a.id);
await new Promise(r=>setTimeout(r,0));
c.assignRole(a.id,'starter-researcher'); c.skills.cancelScout(a.id);
release('{"picks":[],"gaps":[{"name":"stale-skill","description":"Old role suggestion","reason":"old"}]}');
await oldScout;
assert.deepEqual(a.skillSuggestions,[]);
assert.equal(a.skillScout,undefined);

// No-op instruction save must not spend a scout.
let scheduled=0;
const realSchedule=c.skills.scheduleScout.bind(c.skills);
c.skills.scheduleScout=()=>{scheduled++};
c.updateBot(a.id,{instructions:a.instructions}); assert.equal(scheduled,0);
c.updateBot(a.id,{instructions:'Changed addition'}); assert.equal(scheduled,0);
c.updateBot(a.id,{label:'Scout Probe'}); assert.equal(scheduled,1);
c.skills.scheduleScout=realSchedule;
// Back to the role the persistence check below expects.
c.assignRole(a.id,'starter-researcher'); c.skills.cancelScout(a.id);

// Busy roles cannot change, and run contexts keep the role instructions.
let finish;
c.adapterFor=()=>({run:()=>new Promise(resolve=>{finish=resolve})});
const run=c.sendPrompt(a.id,'tiny');
assert.throws(()=>c.assignRole(a.id,r.id),/Stop/);
finish(); await run;
saveState(c.state,true);
const restored=loadState();
assert.equal(restored.bots.find(b=>b.id===a.id).role.id,'starter-researcher');
assert.equal(restored.roles.find(x=>x.id===r.id).instructions,'Updated template');

// Explicit agent permissions ('auto') are preserved when assigning a 'standard' role, clearing a role, or setting an ad-hoc label.
const pBot = c.createBot({ name: 'CoordinatorBot', runtime: 'codex' });
c.updateBot(pBot.id, { permissions: 'auto' });
assert.equal(pBot.permissions, 'auto');
c.assignRole(pBot.id, 'starter-software-engineer'); c.skills.cancelScout(pBot.id);
assert.equal(pBot.permissions, 'auto', 'assigning a standard role does not downgrade an auto agent');
assert.equal(pBot.role.permissions, 'auto');
c.assignRole(pBot.id, null);
assert.equal(pBot.permissions, 'auto', 'clearing a role keeps the agent permission mode');
c.updateBot(pBot.id, { label: 'Team Lead' }); c.skills.cancelScout(pBot.id);
assert.equal(pBot.permissions, 'auto', 'setting an ad-hoc label keeps auto permissions');
c.assignRole(pBot.id, 'starter-reviewer'); c.skills.cancelScout(pBot.id);
assert.equal(pBot.permissions, 'read-only', 'assigning an explicitly read-only role still enforces read-only');

// Migration preserves old instructions/runtime/skills and performs no scout.
const legacy=structuredClone(c.state);
delete legacy.roles;
delete legacy.bots[0].role;
legacy.bots[0].label='Legacy specialist';
legacy.bots[0].instructions='Preserve me';
legacy.bots[0].runtime='codex';
fs.writeFileSync(path.join(dir,'relay','state.json'),JSON.stringify(legacy));
const migrated=loadState();
assert.equal(migrated.bots[0].instructions,'Preserve me');
assert.equal(migrated.bots[0].runtime,'codex');
assert.equal(migrated.bots[0].role.instructions,'');
assert.equal(migrated.bots[0].role.adHoc,true);
assert.ok(events.includes('roles'));
console.log('PASS: starters, validation, inheritance, runtime/model/permissions, session reset, real debounce, composed run/scout instructions, snapshot edits, manual skills, matching/ad-hoc labels, cap atomicity, stale scout, busy guard, persistence, migration.');
console.log('Isolated fixture:',dir);

