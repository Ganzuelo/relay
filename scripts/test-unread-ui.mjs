import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/unread-ui-'));
const report = path.join(dir, 'result.json');
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import './fixture.css';
import {mockBridge} from '../../src/app/dev/mockBridge';
const scenario=location.hash.slice(1)||'unread';
const state=await mockBridge.getState();
state.settings.primaryIntroSeen=true;
state.bots.forEach(a=>{a.unread=a.id==='a2';a.status='idle'});
window.calls=[];window.fail='';const listeners=new Set();
window.emit=e=>listeners.forEach(fn=>fn(e));
window.relay=new Proxy(mockBridge,{get:(target,key)=>{
  if(key==='onEvent')return fn=>{listeners.add(fn);const off=target.onEvent(fn);return()=>{listeners.delete(fn);off()}};
  if(['markRead','updateBot'].includes(key))return async(...args)=>{window.calls.push({method:key,args});if(window.fail===key)throw Error('Fixture failure: '+key);return target[key](...args)};
  return target[key];
}});
window.chimes=0;
window.AudioContext=class{state='running';currentTime=0;destination={};createOscillator(){window.chimes++;return {frequency:{value:0},connect(){return {connect(){}}},start(){},stop(){}}}createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}}}}};
const {Shell}=await import('../../src/app/shell/Shell');
const {startAppState}=await import('../../src/app/state/store');
const {navigate}=await import('../../src/app/state/ui');window.navigate=navigate;
startAppState();createRoot(document.getElementById('root')).render(<Shell/>);
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true, target: 'esnext' } });
  const check = async function () {
    const assert=(ok,label)=>{if(!ok)throw Error(label)};
    const tick=(ms=100)=>new Promise(r=>setTimeout(r,ms));
    const wait=async(fn,label)=>{for(let i=0;i<120;i++){const value=fn();if(value)return value;await tick(50)}throw Error('Timed out: '+label)};
    const scenario=location.hash.slice(1);
    const row=name=>[...document.querySelectorAll('aside[aria-label="Agents"] button')].find(b=>b.textContent.includes(name));
    const marker=r=>!!r&&[...r.querySelectorAll('.sr-only')].some(s=>s.textContent==='Unread');
    const called=(method,first)=>window.calls.some(c=>c.method===method&&(first===undefined||c.args[0]===first));
    const openMenu=async name=>{row(name).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:50,clientY:90}));return wait(()=>document.querySelector('[role="menu"]'),'menu')};
    const choose=async(name,label)=>{const menu=await openMenu(name);const item=[...menu.querySelectorAll('[role="menuitem"]')].find(i=>i.textContent.trim()===label);assert(item,'Missing '+label);item.click();await wait(()=>!document.querySelector('[role="menu"]'),'menu leaves page')};
    await wait(()=>row('Maryjane'),'shell');
    if(scenario==='unread'){
      assert(marker(row('Maryjane'))&&!marker(row('Luna')),'Unread markers');
      await choose('Maryjane','Mark as read');await wait(()=>!marker(row('Maryjane')),'mark read clears dot');assert(called('markRead','a2'),'markRead not called');
      row('Maryjane').click();await tick();
      await choose('Maryjane','Mark as unread');await wait(()=>marker(row('Maryjane')),'mark unread dot');await tick(300);assert(marker(row('Maryjane')),'Open chat cleared explicit unread');
      const count=window.calls.filter(c=>c.method==='markRead'&&c.args[0]==='a2').length;
      row('Luna').click();await tick();row('Maryjane').click();await wait(()=>!marker(row('Maryjane')),'return clears unread');assert(window.calls.filter(c=>c.method==='markRead'&&c.args[0]==='a2').length>count,'return did not markRead');
      await choose('Maryjane','Mark as unread');row('Maryjane').click();await wait(()=>!marker(row('Maryjane')),'reopening same agent clears unread');
      return 'PASS: unread markers, read/unread menus, keep open chat unread, reopen marks read';
    }
    throw Error('Unknown scenario: '+scenario);
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const fs=require('node:fs');const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))});app.disableHardwareAcceleration();
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1120,height:760,webPreferences:{offscreen:true,backgroundThrottling:false}});win.webContents.on('console-message',event=>{if(event.level==='error')console.log('renderer:',event.message)});const results=[];try{
for(const scenario of ['unread']){
await win.loadURL('about:blank');await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))},{hash:scenario});
results.push(scenario+': '+(await win.webContents.executeJavaScript(${JSON.stringify('(' + check.toString() + ')()')})));
}
fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:true,results}));app.exit(0);
}catch(e){fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:false,error:String(e&&e.stack||e),results}));app.exit(1)}});
`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve, reject) => {
    const child = spawn(electron, [runner, '--no-sandbox'], { stdio: 'inherit', env });
    const timeout = setTimeout(() => { child.kill(); reject(Error('Electron unread check timed out')); }, 90000);
    child.on('error', e => { clearTimeout(timeout); reject(e); });
    child.on('exit', () => { clearTimeout(timeout); resolve(); });
  });
  const result = JSON.parse(fs.readFileSync(report, 'utf8'));
  result.results.forEach(line => console.log(line));
  if (!result.ok) throw Error(result.error);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
