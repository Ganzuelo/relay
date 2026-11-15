import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build as bundle } from 'esbuild';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', {recursive:true});
const dir=fs.mkdtempSync(path.resolve('scratch/window-controls-'));
const report=path.join(dir,'result.json');
try {
  fs.writeFileSync(path.join(dir,'index.html'),'<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir,'fixture.css'),'@import "../../src/app/styles.css"; @source "../../src/app";');
  fs.writeFileSync(path.join(dir,'fixture.tsx'),`
import React from 'react';import {createRoot} from 'react-dom/client';
import './fixture.css';import {WindowControls} from '../../src/app/shell/WindowControls';
createRoot(document.getElementById('root')).render(<><WindowControls/><div className="h-full bg-sidebar p-2"><main className="h-full rounded-xl bg-background"><header className="drag flex h-14 items-center border-b px-6"><h1>Relay</h1></header><p className="p-6 text-muted-foreground">The window bar opens above the app when you point at the top edge or focus it with the keyboard.</p></main></div></>);
`);
  const out=path.join(dir,'dist');
  await build({configFile:false,root:dir,base:'./',plugins:[react(),tailwindcss()],logLevel:'error',build:{outDir:out,emptyOutDir:true}});
  const runnerSource=path.join(dir,'runner.ts');
  fs.writeFileSync(runnerSource,`
import fs from 'node:fs';import {app,BrowserWindow} from 'electron';
import {attachWindowControls,registerWindowControls} from '../../src/main/windowControls';
app.setPath('userData',${JSON.stringify(path.join(dir,'profile'))});app.disableHardwareAcceleration();
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
const results=[];let win;
const save=(ok,error='')=>fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok,results,error}));
const wait=async(fn,label)=>{for(let i=0;i<100;i++){if(await fn())return;await new Promise(r=>setTimeout(r,30));}throw Error('Timed out: '+label)};
const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
try{
win=new BrowserWindow({show:false,width:900,height:600,titleBarStyle:'hidden',titleBarOverlay:false,webPreferences:{offscreen:true,backgroundThrottling:false,preload:${JSON.stringify(path.resolve('dist/main/preload.cjs'))},contextIsolation:true,nodeIntegration:false,sandbox:true}});
registerWindowControls(()=>win);attachWindowControls(win);
await win.loadFile(${JSON.stringify(path.join(out,'index.html'))});
const js=code=>win.webContents.executeJavaScript(code);
const button=label=>'[...document.querySelectorAll("button")].find(el=>el.getAttribute("aria-label")==='+JSON.stringify(label)+')';
await wait(()=>js('!!document.querySelector(".window-controls")'),'controls mount');
const shown=async()=>await js('document.querySelector(".window-bar").getBoundingClientRect().top')===0;
const hidden=async()=>await js('document.querySelector(".window-bar").getBoundingClientRect().bottom')<=0;
const padding=()=>js('getComputedStyle(document.getElementById("root")).paddingTop');
win.setBounds({x:100,y:200,width:900,height:600});await new Promise(r=>setTimeout(r,100));
const start=win.getBounds();
assert(await hidden(),'Window bar must start above the top edge');
win.webContents.sendInputEvent({type:'mouseMove',x:450,y:3});await wait(shown,'top-edge hover reveal');
const near=(a,b)=>['x','y','width','height'].every(k=>Math.abs(a[k]-b[k])<=2);
await wait(()=>near(win.getBounds(),{...start,y:start.y-40,height:start.height+40}),'window grows upward for the bar');
const grownBounds=win.getBounds();
assert(near(grownBounds,{...start,y:start.y-40,height:start.height+40}),'Window must grow upward only: '+JSON.stringify(grownBounds));
assert(await padding()==='40px','App must sit below the open bar');
win.webContents.sendInputEvent({type:'mouseMove',x:450,y:45});await new Promise(r=>setTimeout(r,700));assert(await shown(),'Bar must stay open with the pointer just under it after growing');
win.webContents.sendInputEvent({type:'mouseMove',x:880,y:20});await new Promise(r=>setTimeout(r,700));assert(await shown(),'Bar must stay while pointing at its controls');
for(const theme of ['light','dark']){await js('document.documentElement.dataset.theme='+JSON.stringify(theme));await new Promise(r=>setTimeout(r,150));fs.writeFileSync(${JSON.stringify(path.resolve('scratch/window-controls-'))}+theme+'.png',(await win.webContents.capturePage()).toPNG());}
win.webContents.sendInputEvent({type:'mouseMove',x:300,y:300});await wait(hidden,'hide after hover');
await wait(()=>near(win.getBounds(),start),'window shrinks back');
const afterFirst=win.getBounds();
for(let i=0;i<3;i++){win.webContents.sendInputEvent({type:'mouseMove',x:450,y:3});await wait(shown,'reopen '+i);await new Promise(r=>setTimeout(r,100));win.webContents.sendInputEvent({type:'mouseMove',x:300,y:300});await wait(hidden,'reclose '+i);await new Promise(r=>setTimeout(r,100));}
assert(JSON.stringify(win.getBounds())===JSON.stringify(afterFirst),'Repeated open/close must not drift: '+JSON.stringify({afterFirst,now:win.getBounds()}));
assert(await padding()==='0px','App must return to the top when the bar closes');
// The hidden test window never has OS focus, so Chromium would hold back focus events; emulate a focused page.
win.webContents.debugger.attach();await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled",{enabled:true});await js('document.body.tabIndex=-1;document.body.focus()');
win.webContents.sendInputEvent({type:'keyDown',keyCode:'Tab'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Tab'});
await wait(()=>js('document.activeElement?.getAttribute("aria-label")==="Minimize window"'),'keyboard access');
await wait(shown,'focus reveal');
assert(await js('getComputedStyle(document.querySelector(".window-bar > .no-drag")).getPropertyValue("-webkit-app-region")')==='no-drag','Control buttons must not drag window');
assert(await js('getComputedStyle(document.querySelector(".window-controls > .no-drag:last-of-type")).getPropertyValue("-webkit-app-region")')==='no-drag','Top-edge hot strip must not drag window');
await js('document.activeElement.blur()');await wait(hidden,'hide after blur');
await wait(()=>near(win.getBounds(),start),'window shrinks after blur');
results.push('PASS: hidden default, top-edge reveal grows window upward and shrinks back without drift, app padded below bar, keyboard focus reveal; light/dark captures');
await js(button('Maximize window')+'.click()');
await wait(()=>win.isMaximized(),'maximize action');
await wait(()=>js('!!'+button('Restore window')),'maximize state notification');
const maxBounds=win.getBounds();
win.webContents.sendInputEvent({type:'mouseMove',x:450,y:3});await wait(shown,'reveal while maximized');
await wait(async()=>await padding()==='40px','app pushed down while maximized');
await new Promise(r=>setTimeout(r,200));assert(JSON.stringify(win.getBounds())===JSON.stringify(maxBounds),'Maximized window must not grow');
results.push('PASS: maximized window keeps its size and pushes the app down instead');
await js(button('Restore window')+'.click()');await wait(()=>!win.isMaximized(),'restore action');
await js(button('Minimize window')+'.click()');await wait(()=>win.isMinimized(),'minimize action');win.restore();
results.push('PASS: real maximize/restore/minimize actions and state notifications');
let closeRequested=false;const cancel=e=>{closeRequested=true;e.preventDefault()};win.on('close',cancel);
await js(button('Close window')+'.click()');await wait(()=>closeRequested,'close action');
assert(!win.isDestroyed(),'Close action bypassed normal close handlers');
win.removeListener('close',cancel);
results.push('PASS: close action honors normal Electron close handlers');
win.close();await wait(()=>win.isDestroyed(),'window closes');save(true);app.exit(0);
}catch(e){save(false,String(e));app.exit(1)}
});
`);
  const runner=path.join(dir,'runner.cjs');
  await bundle({entryPoints:[runnerSource],outfile:runner,bundle:true,platform:'node',format:'cjs',external:['electron'],logLevel:'error'});
  const env={...process.env,RELAY_RENDERER:'next'};delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve,reject)=>{
    const child=spawn(electron,[runner,'--no-sandbox'],{stdio:'inherit',env});
    const timeout=setTimeout(()=>{child.kill();reject(Error('Window controls test timed out'))},45000);
    child.on('error',e=>{clearTimeout(timeout);reject(e)});child.on('exit',()=>{clearTimeout(timeout);resolve()});
  });
  const result=JSON.parse(fs.readFileSync(report,'utf8'));result.results.forEach(line=>console.log(line));
  if(!result.ok)throw Error(result.error);
}finally{fs.rmSync(dir,{recursive:true,force:true})}
