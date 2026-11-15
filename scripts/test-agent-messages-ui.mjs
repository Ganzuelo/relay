import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/agent-messages-ui-'));
const report = path.join(dir, 'result.json');
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import './fixture.css';
import {mockBridge} from '../../src/app/dev/mockBridge';
const state=await mockBridge.getState();
const at=Date.now();
const luna={id:'a1',name:'Luna'},mj={id:'a2',name:'Maryjane'};
const row=(botId,sessionId,i,m)=>({...m,id:botId+'-pair-'+i,botId,sessionId,createdAt:at+i});
state.messages.a1.push(
 row('a1','s1',1,{role:'user',text:'Ask Maryjane to review the fix'}),
 row('a1','s1',2,{role:'peer',text:'SECRET_ASK please review the fix',peer:{direction:'out',agent:mj,messageId:'pm1',threadId:'pm1'}}),
 row('a1','s1',5,{role:'peer',text:'SECRET_REPLY it looks good',peer:{direction:'in',agent:mj,messageId:'pm2',threadId:'pm1',replyTo:'pm1'}}),
 row('a1','s1',6,{role:'assistant',text:'COMBINED_ANSWER Maryjane approved the fix.'}));
(state.messages.a2 ??= []).push(
 row('a2','s3',3,{role:'peer',text:'SECRET_ASK please review the fix',peer:{direction:'in',agent:luna,messageId:'pm1',threadId:'pm1'}}),
 row('a2','s3',4,{role:'peer',text:'SECRET_REPLY it looks good',peer:{direction:'out',agent:luna,messageId:'pm2',threadId:'pm1',replyTo:'pm1'}}));
window.relay=new Proxy(mockBridge,{get:(target,key)=>key==='getState'?async()=>state:target[key]});
const {Shell}=await import('../../src/app/shell/Shell');
const {startAppState}=await import('../../src/app/state/store');
const {navigate}=await import('../../src/app/state/ui');
window.navigate=navigate;
startAppState();createRoot(document.getElementById('root')).render(<Shell/>);
`);
  const out = path.join(dir, 'dist');
  await build({ configFile:false,root:dir,base:'./',plugins:[react(),tailwindcss()],logLevel:'error',build:{outDir:out,emptyOutDir:true,target:'esnext'} });
  const check = async function () {
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const tick = () => new Promise(r => setTimeout(r, 250));
    const region = () => document.querySelector('[role="region"][aria-label^="Conversation"]');
    const field = () => document.querySelector('textarea');
    for(let i=0;i<100 && !region();i++) await new Promise(r=>setTimeout(r,30));
    assert(region() && field(), 'Chat did not render');
    const log = () => document.querySelector('[role="log"][aria-label="Messages"]');
    const text = () => log().innerText;
    assert(text().includes('COMBINED_ANSWER'), 'The primary answer is missing from the chat');
    assert(!text().includes('SECRET_ASK') && !text().includes('SECRET_REPLY'), 'Agent-to-agent text is shown in the chat');
    const indicator = () => [...log().querySelectorAll('button[aria-haspopup="dialog"]')].find(el => /Maryjane/.test(el.textContent));
    assert(indicator() && /2 messages with Maryjane/.test(indicator().textContent), 'No indicator that the agents talked: ' + text().slice(-300));
    assert(indicator().getAttribute('aria-expanded') === null && !log().querySelector('[data-pair-key]'), 'The indicator must not expand in the chat');
    const chat = region(), rect = chat.getBoundingClientRect(), trigger = indicator();
    trigger.focus(); trigger.click(); await tick();
    const sheet = document.querySelector('[data-slot="sheet-content"]');
    assert(sheet && getComputedStyle(sheet).position === 'fixed' && !document.querySelector('main').contains(sheet), 'The agents conversation must open in its own panel');
    assert(/Luna/.test(sheet.querySelector('h2').textContent) && /Maryjane/.test(sheet.querySelector('h2').textContent), 'Panel does not name both agents');
    const said = [...sheet.querySelectorAll('[data-pair-key]')].map(el => el.dataset.pairKey + ':' + (el.innerText.includes('SECRET_ASK') ? 'ask' : el.innerText.includes('SECRET_REPLY') ? 'reply' : '?'));
    assert(said.join() === 'pm1:ask,pm2:reply', 'Panel does not show the whole exchange in order: ' + said.join());
    assert(!sheet.querySelector('textarea, input'), 'The agents conversation is read-only');
    assert(sheet.contains(document.activeElement), 'Focus did not enter the panel');
    const open = chat.getBoundingClientRect(), box = sheet.getBoundingClientRect();
    assert(open.width === rect.width && open.left === rect.left && chat === region(), 'Opening the panel changed the chat');
    assert(box.right <= innerWidth + 1 && box.left >= 0 && sheet.scrollWidth <= sheet.clientWidth, 'Panel exceeds the viewport');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await tick();
    assert(!document.querySelector('[data-slot="sheet-content"]'), 'Escape did not close the panel');
    assert(document.activeElement === trigger, 'Focus did not return to the indicator');
    // It can be reopened at any time, and leads to the other agent's chat, which carries the same indicator.
    indicator().click(); await tick();
    const go = [...document.querySelectorAll('[data-slot="sheet-footer"] button')].find(el => /Open Maryjane/.test(el.textContent));
    assert(go, 'No way from the panel to the other agent');
    go.click(); await tick(); await tick();
    assert(/Maryjane/.test(region().getAttribute('aria-label')) && !document.querySelector('[data-slot="sheet-content"]'), 'Did not open the other agent');
    assert(!text().includes('SECRET_ASK') && [...log().querySelectorAll('button[aria-haspopup="dialog"]')].some(el => /Luna/.test(el.textContent)), 'The other agent chat lacks the indicator or shows the text');
    window.navigate({feature:'agents',id:'a1'}); await tick();
    return 'PASS: '+innerWidth+'x'+innerHeight+' agent messages stay out of the chat, the indicator opens a read-only panel with the whole exchange, focus restores';
  };
  const runner=path.join(dir,'runner.cjs');
  fs.writeFileSync(runner, `
const fs=require('node:fs');const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(dir,'profile'))});app.disableHardwareAcceleration();
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1120,height:760,webPreferences:{offscreen:true,backgroundThrottling:false}});win.webContents.on('console-message',event=>console.log('renderer:',event.message));const results=[];try{
await win.loadFile(${JSON.stringify(path.join(out,'index.html'))});
for(const [width,height] of [[1120,760],[820,540],[680,540]]){
win.setSize(width,height);await new Promise(r=>setTimeout(r,250));
results.push(await win.webContents.executeJavaScript(${JSON.stringify('('+check.toString()+')()')}));
if(width===1120){fs.writeFileSync(${JSON.stringify(path.resolve('scratch/agent-messages-chat.png'))},(await win.webContents.capturePage()).toPNG());await win.webContents.executeJavaScript(${JSON.stringify(`[...document.querySelectorAll('[role="log"] button[aria-haspopup="dialog"]')].find(el=>/Maryjane/.test(el.textContent)).click()`)});await new Promise(r=>setTimeout(r,400));fs.writeFileSync(${JSON.stringify(path.resolve('scratch/agent-messages-panel.png'))},(await win.webContents.capturePage()).toPNG());await win.webContents.executeJavaScript(${JSON.stringify(`document.querySelector('[aria-label="Close details"]').click()`)});await new Promise(r=>setTimeout(r,300));}
}
fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:true,results}));app.exit(0);
}catch(e){fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:false,error:String(e),results}));app.exit(1)}});
`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve,reject)=>{
    const child=spawn(electron,[runner,'--no-sandbox'],{stdio:'inherit',env});
    const timeout=setTimeout(()=>{child.kill();reject(Error('Electron agent-messages check timed out'));},45000);
    child.on('error',e=>{clearTimeout(timeout);reject(e);});
    child.on('exit',()=>{clearTimeout(timeout);resolve();});
  });
  const result=JSON.parse(fs.readFileSync(report,'utf8'));
  result.results.forEach(line=>console.log(line));
  if(!result.ok)throw Error(result.error);
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
