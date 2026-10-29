import {build} from 'esbuild';
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
fs.mkdirSync('scratch',{recursive:true});const dir=fs.mkdtempSync(path.resolve('scratch/motion-'));
await build({entryPoints:['src/renderer/lib/plush/character.ts'],outfile:path.join(dir,'character.cjs'),bundle:true,platform:'node',format:'cjs'});
await build({entryPoints:['src/shared/types.ts'],outfile:path.join(dir,'types.cjs'),bundle:true,platform:'node',format:'cjs'});
const {createCharacter,step,poke}=createRequire(import.meta.url)(path.join(dir,'character.cjs'));
const T=createRequire(import.meta.url)(path.join(dir,'types.cjs'));
const look={shape:'circle',eyes:'beads',glasses:'none',prop:'beanie',temperament:'curious'};
const drive=(state,extra={})=>({state,hovered:false,pointer:null,near:0,...extra});
const finite=p=>[...p.rotation,...p.offset,...p.scale,...p.eyeL,...p.eyeR,p.open,p.happy,...p.lid,...p.pupil,p.hatTilt,p.lift].every(Number.isFinite);
const body=p=>({rotation:[...p.rotation],offset:p.offset,scale:p.scale});

// Every look builds a finite pose (geometry, eye seating and prop placement on each shape).
for(const shape of T.AVATAR_SHAPES)for(const eyes of T.AVATAR_EYES)for(const prop of T.AVATAR_PROPS){
 const c=createCharacter('Muffin',0);assert.ok(finite(step(c,{...look,shape,eyes,prop},drive('idle'),0)),`${shape}/${eyes}/${prop}`);
}

// Changing state never jumps the body: the first frame in a new state matches the last frame of the old one.
for(const temperament of T.AVATAR_TEMPERAMENTS){
 const c=createCharacter('Muffin',0),L={...look,temperament};let t=0,prev;
 for(;t<1;t+=1/60)prev=step(c,L,drive('idle'),t);
 for(const state of ['working','checking','waiting','streaming','finished','working','failed','idle']){
  const at=c.last,before=body(step(c,L,drive(prev.state??'idle'),at));
  const p=step(c,L,drive(state),at);assert.deepEqual(body(p),before,`continuous entry to ${state} (${temperament})`);
  for(let i=1;i<=6;i++){prev=step(c,L,drive(state),at+i/60);assert.ok(finite(prev));}
  prev.state=state;
 }
}

// Each agent has its own rhythm, the same one every launch.
assert.equal(createCharacter('Muffin',0).off,createCharacter('Muffin',0).off);
assert.notEqual(createCharacter('Bandit',0).off,createCharacter('Muffin',0).off);

// Damping is time-based: 30fps and 60fps reach the same energy and state blends.
const slow=createCharacter('Muffin',0),fast=createCharacter('Muffin',0);
step(slow,look,drive('checking'),0);step(fast,look,drive('checking'),0);
for(let i=1;i<=30;i++)step(slow,look,drive('checking'),i/30);for(let i=1;i<=60;i++)step(fast,look,drive('checking'),i/60);
for(const key of ['E','scanA','wait'])assert.ok(Math.abs(slow[key]-fast[key])<1e-9,`time-based ${key}`);

// Still (reduced motion, tiny sizes) holds one resting pose, even through a poke or a reaction.
const still=createCharacter('Muffin',0);const rest=step(still,look,drive('working'),1,true);
poke(still,'curious',2);const later=step(still,look,drive('finished'),5,true);
assert.deepEqual(body(later),body(rest),'still stays still');
const face=step(still,look,drive('idle'),2.5,true);assert.ok(face.open===1&&face.happy===0,'a still keeps its eyes open through a poke');

// Avatars validate every field; older avatars without the new fields still pass.
assert.doesNotThrow(()=>T.assertAvatar({shape:'heart',color:'blue'}));
assert.doesNotThrow(()=>T.assertAvatar({shape:'cloud',color:'#aabbcc',eyes:'googly',glasses:'round',prop:'crown',temperament:'shy',propColor:'blue'}));
assert.doesNotThrow(()=>T.assertAvatar({shape:'circle',color:'red',prop:'beanie',propColor:'#123abc'}));
for(const bad of [{shape:'oval',color:'blue'},{shape:'circle',color:'url(x)'},{shape:'circle',color:'blue',prop:'hat'},{shape:'circle',color:'blue',temperament:'grumpy'},{shape:'circle',color:'blue',propColor:'red;}'}])
 assert.throws(()=>T.assertAvatar(bad));
assert.equal(T.LEGACY_AVATAR_SHAPES.oval,'circle');

console.log('PASS: every look builds, body continuity across rapid states for each personality, deterministic per-agent seeds, 30/60fps damping, still pose, avatar validation.');
