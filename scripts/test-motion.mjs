import {build} from 'esbuild';
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
fs.mkdirSync('scratch',{recursive:true});const dir=fs.mkdtempSync(path.resolve('scratch/motion-'));
await build({entryPoints:['src/renderer/lib/avatarMotion.ts'],outfile:path.join(dir,'motion.cjs'),bundle:true,platform:'node',format:'cjs'});
const {createActor,setActorState,draw}=createRequire(import.meta.url)(path.join(dir,'motion.cjs'));
const actor=(seed='Muffin',compact=false)=>{const values={};const rig={body:{setAttribute:(k,v)=>values.body=v},eyes:{setAttribute:(k,v)=>values.eyes=v},cx:72,cy:72,unit:144};return {a:createActor(rig,{getBoundingClientRect:()=>({left:0,top:0,width:36,height:36})},{seed,compact,followPointer:false,state:'idle'},0),values};};
const numbers=s=>s.match(/-?\d+(?:\.\d+)?/g).map(Number);
for(const compact of [false,true]) {
 const {a,values}=actor('Muffin',compact);draw(a,0,false);for(let i=1;i<20;i++)draw(a,i/60,false);
 for(const state of ['working','checking','waiting','streaming','finished','working','failed','idle']) {
  const at=a.lastStep,before={...values};setActorState(a,state,at);draw(a,at,false);assert.deepEqual(values,before,`continuous entry to ${state}`);
  for(let i=1;i<=6;i++)draw(a,at+i/60,false);
  assert.ok([...numbers(values.body),...numbers(values.eyes)].every(Number.isFinite));
 }
 draw(a,10,true);const still={...values};draw(a,20,true);assert.deepEqual(values,still,'reduced motion stays still');
}
const slow=actor(),fast=actor();assert.equal(slow.a.phase,fast.a.phase);assert.notEqual(actor('Bandit').a.phase,fast.a.phase);
for(const {a} of [slow,fast]){draw(a,0,false);setActorState(a,'checking',0);}
for(let i=1;i<=30;i++)draw(slow.a,i/30,false);for(let i=1;i<=60;i++)draw(fast.a,i/60,false);
for(const key of ['wobble','breathe','bob','gaze'])assert.ok(Math.abs(slow.a.cur[key]-fast.a.cur[key])<1e-9,'time-based profile damping');
console.log('PASS: pose continuity across rapid states at both sizes, deterministic per-agent seeds, 30/60fps damping, reduced-motion stillness.');
