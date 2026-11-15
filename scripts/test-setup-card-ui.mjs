import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/setup-card-ui-'));
const report = path.join(dir, 'result.json');
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import './fixture.css';
import {mockBridge} from '../../src/app/dev/mockBridge';
const state=await mockBridge.getState();
const agent=state.bots.find(b=>b.id==='a1');agent.status='idle';
const proposal={summary:'A setup for careful reviews.',role:'Reviewer',instructions:'Review changes and explain risks.',status:'pending',skills:[
  {key:'review',name:'Review checklist',description:'Review code',reason:'Catch mistakes early.'},
  {key:'research',name:'Research',description:'Find sources',reason:'Check the evidence.'}
]};
state.messages.a1=['apply','skip','empty','failure'].map((id,i)=>({id:'setup-'+id,botId:'a1',sessionId:agent.activeSessionId,createdAt:Date.now()+i,role:'setup',text:'',setup:{...proposal,instructions:id==='empty'?'   ':proposal.instructions}}));
window.calls=[];
let receive;
window.setAgentStatus=status=>receive({type:'bot',bot:{...agent,status}});
window.relay=new Proxy(mockBridge,{get:(target,key)=>{
  if(key==='onEvent')return listener=>{receive=listener;return target.onEvent(listener)};
  if(key==='applySetup'||key==='dismissSetup')return async(...args)=>{
    window.calls.push({method:key,args});
    await new Promise(resolve=>{window.finishRequest=resolve});
    if(window.rejectRequest){window.rejectRequest=false;throw Error("Error invoking remote method 'setup:apply': Error: Setup could not be saved.")}
    return target[key](...args);
  };
  return target[key];
}});
const {Shell}=await import('../../src/app/shell/Shell');
const {startAppState}=await import('../../src/app/state/store');
startAppState();createRoot(document.getElementById('root')).render(<Shell/>);
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true, target: 'esnext' } });
  const check = async function () {
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const tick = () => new Promise(resolve => setTimeout(resolve, 100));
    const cards = () => [...document.querySelectorAll('[role="log"] [data-slot="card"]')];
    for (let i = 0; i < 100 && cards().length !== 4; i++) await tick();
    assert(cards().length === 4, 'Setup cards did not render');
    const [apply, skip, empty, failure] = cards();
    const button = (card, label) => [...card.querySelectorAll('button')].find(el => el.textContent === label);
    const edit = async (field, value) => {
      const proto = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true })); await tick();
    };
    assert(apply.textContent.includes("Luna's proposed setup") && apply.textContent.includes('A setup for careful reviews.'), 'Title or summary missing');
    assert(apply.querySelector('input').value === 'Reviewer' && apply.querySelector('input').maxLength === 80, 'Role or role limit missing');
    assert(apply.querySelector('textarea').value === 'Review changes and explain risks.' && apply.querySelector('textarea').maxLength === 4000, 'Instructions or limit missing');
    assert([...apply.querySelectorAll('input,textarea,[role="checkbox"]')].every(el => el.labels?.length), 'A field lacks a linked label');
    const skills = [...apply.querySelectorAll('[role="checkbox"]')];
    assert(skills.length === 2 && skills.every(el => el.getAttribute('aria-checked') === 'true'), 'Skills must start checked');
    assert(apply.textContent.includes('Review checklist') && apply.textContent.includes('Catch mistakes early.') && apply.textContent.includes('Research') && apply.textContent.includes('Check the evidence.'), 'Skill names or reasons missing');
    // Exercise a card at phone width independently of the desktop shell's minimum layout.
    apply.style.width = '280px'; apply.style.maxWidth = '100%'; await tick();
    assert(apply.scrollWidth <= apply.clientWidth, 'Setup card overflows at a narrow width');
    apply.style.width = ''; apply.style.maxWidth = '';
    assert(button(empty, 'Apply setup').disabled && !button(empty, 'Skip setup').disabled, 'Empty instructions must disable only apply');
    for (const status of ['working', 'waiting']) {
      window.setAgentStatus(status); await tick();
      assert(button(apply, 'Apply setup').disabled && !button(apply, 'Skip setup').disabled, status + ' must disable only apply');
      const reason = document.getElementById(button(apply, 'Apply setup').getAttribute('aria-describedby'));
      assert(reason && reason.textContent === 'Wait for Luna to finish its reply' && reason.getBoundingClientRect().height > 0 && getComputedStyle(reason).visibility === 'visible', 'Busy reason must be visible');
    }
    window.setAgentStatus('idle'); await tick();
    await edit(apply.querySelector('input'), 'Senior reviewer');
    await edit(apply.querySelector('textarea'), 'Review changes and explain risks. Ask before editing.');
    skills[1].click(); await tick();
    button(apply, 'Apply setup').click(); await tick();
    assert(button(apply, 'Applying…')?.disabled && button(apply, 'Skip setup').disabled, 'Both actions must be disabled while applying');
    assert(JSON.stringify(window.calls[0]) === JSON.stringify({method:'applySetup',args:['a1','setup-apply',{role:'Senior reviewer',instructions:'Review changes and explain risks. Ask before editing.',skillKeys:['review']}]}), 'Apply payload is wrong: ' + JSON.stringify(window.calls[0]));
    window.finishRequest(); await tick();
    assert(apply.textContent.includes("Luna's setup: Senior reviewer") && apply.textContent.includes('Applied') && !apply.querySelector('input,textarea,button'), 'Applied row must be compact and read-only');
    button(skip, 'Skip setup').click(); await tick();
    assert(button(skip, 'Apply setup').disabled && button(skip, 'Skip setup').disabled, 'Both actions must be disabled while skipping');
    assert(JSON.stringify(window.calls[1]) === JSON.stringify({method:'dismissSetup',args:['a1','setup-skip']}), 'Dismiss payload is wrong');
    window.finishRequest(); await tick();
    assert(skip.textContent.includes("Luna's setup: Reviewer") && skip.textContent.includes('Skipped') && !skip.querySelector('input,textarea,button'), 'Skipped row must be compact and read-only');
    for (const method of ['applySetup', 'dismissSetup']) {
      window.rejectRequest = true;
      button(failure, method === 'applySetup' ? 'Apply setup' : 'Skip setup').click(); await tick();
      window.finishRequest(); await tick();
      assert(failure.querySelector('[role="alert"]')?.textContent === 'Setup could not be saved.', 'Failure must announce a cleaned error');
      assert(!button(failure, 'Apply setup').disabled && !button(failure, 'Skip setup').disabled, 'Failure must leave both actions usable');
    }
    button(failure, 'Apply setup').click(); await tick(); window.finishRequest(); await tick();
    assert(failure.textContent.includes('Applied'), 'Retry after a failure must succeed');
    return 'PASS: ' + innerWidth + 'x' + innerHeight + ' setup fields, skills, apply/skip payloads, resolved rows, empty/busy/loading states, errors and retry, labels and narrow layout';
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const fs=require('node:fs');const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))});app.disableHardwareAcceleration();
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1120,height:760,webPreferences:{offscreen:true,backgroundThrottling:false}});const results=[];try{
for(const [width,height] of [[1120,760],[680,540]]){
win.setSize(width,height);await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))});
await win.webContents.executeJavaScript('new Promise(resolve=>{const ready=()=>{const card=document.querySelector("[role=log] [data-slot=card]");if(card){card.scrollIntoView({block:"start"});setTimeout(resolve,150)}else setTimeout(ready,30)};ready()})');
fs.writeFileSync(${JSON.stringify(path.resolve('scratch'))}+'/setup-card-'+width+'.png',(await win.webContents.capturePage()).toPNG());
results.push(await win.webContents.executeJavaScript(${JSON.stringify('(' + check.toString() + ')()')}));
}
fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:true,results}));app.exit(0);
}catch(e){fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:false,error:String(e),results}));app.exit(1)}});
`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve, reject) => {
    const child = spawn(electron, [runner, '--no-sandbox'], { stdio: 'inherit', env });
    const timeout = setTimeout(() => { child.kill(); reject(Error('Electron setup-card check timed out')); }, 45000);
    child.on('error', e => { clearTimeout(timeout); reject(e); });
    child.on('exit', () => { clearTimeout(timeout); resolve(); });
  });
  const result = JSON.parse(fs.readFileSync(report, 'utf8'));
  result.results.forEach(line => console.log(line));
  if (!result.ok) throw Error(result.error);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
