import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/chat-layout-ui-'));
const report = path.join(dir, 'result.json');
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import './fixture.css';
import {mockBridge} from '../../src/app/dev/mockBridge';
const state=await mockBridge.getState();
const long='long_identifier_'.repeat(60);
const extra=[
 {role:'user',text:'https://example.com/'+long},
 {role:'assistant',text:long+'\\n\\n'+'\`\`\`ts\\nconst '+long+' = true;\\n\`\`\`'},
 {role:'tool',text:'',tool:{name:'Bash',detail:long,status:'error',output:long}},
 {role:'table',text:'',table:{title:'Wide results',columns:['Name','Value','Description'],rows:[[long,long,long]]}},
];
state.messages.a1.push(...extra.map((m,i)=>({...m,id:'layout-'+i,botId:'a1',sessionId:'s1',createdAt:Date.now()+i})));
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
    assert(document.querySelector('header h1').clientWidth>0,'Agent name has no room in narrow header');
    const log = document.querySelector('[role="log"]');
    assert(region().scrollWidth <= region().clientWidth, 'Chat has horizontal overflow: '+JSON.stringify([...region().querySelectorAll('*')].filter(el=>el.getBoundingClientRect().right>region().getBoundingClientRect().right).slice(0,12).map(el=>({tag:el.tagName,classes:el.className,width:el.getBoundingClientRect().width,right:el.getBoundingClientRect().right,wrap:getComputedStyle(el).overflowWrap}))));
    // Check actual content bounds too: clipping the scrollbar alone is insufficient.
    const bounds=log.getBoundingClientRect();
    for(const el of log.querySelectorAll('p,pre,figure,[data-slot="activity-marker"]')) {
      const box=el.getBoundingClientRect();
      assert(box.left>=bounds.left-1 && box.right<=bounds.right+1, 'Content exceeds chat width: '+el.tagName+' '+el.className);
    }
    const chat=region(), input=field();
    const rect=chat.getBoundingClientRect(), inputRect=input.getBoundingClientRect();
    assert(inputRect.bottom<=innerHeight,'Input is below viewport');
    chat.scrollTop=0; chat.dispatchEvent(new Event('scroll')); await tick();
    assert(field().getBoundingClientRect().top===inputRect.top,'Scrolling moved input');
    const top=chat.scrollTop;
    const trigger=[...document.querySelectorAll('header button')].find(el=>el.textContent==='Details');
    trigger.click(); await tick();
    const sheet=document.querySelector('[data-slot="sheet-content"]');
    assert(sheet && getComputedStyle(sheet).position==='fixed','Details must overlay chat');
    assert(!document.querySelector('main').contains(sheet),'Details is not portalled');
    const open=chat.getBoundingClientRect(), sheetRect=sheet.getBoundingClientRect();
    assert(open.width===rect.width && open.left===rect.left,'Details resized chat');
    assert(chat===region() && input===field() && chat.scrollTop===top,'Details remounted or scrolled chat');
    assert(sheetRect.right<=innerWidth+1 && sheetRect.left>=0,'Details exceeds viewport');
    assert(sheet.contains(document.activeElement),'Focus did not enter details');
    document.querySelector('[aria-label="Close details"]').click(); await tick();
    assert(document.activeElement===trigger,'Focus did not return to details trigger');
    // The same conversation is used for project tasks.
    window.navigate({feature:'projects',id:'p1',sub:'s1'}); await tick();
    assert(region().scrollWidth<=region().clientWidth,'Project chat has horizontal overflow');
    window.navigate({feature:'agents',id:'a1'}); await tick();
    return 'PASS: '+innerWidth+'x'+innerHeight+' chat fits, input stays pinned, details overlays without layout/scroll changes, focus restores, project task fits';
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
for(const theme of ['light','dark']){await win.webContents.executeJavaScript('document.documentElement.dataset.theme='+JSON.stringify(theme));await new Promise(r=>setTimeout(r,100));fs.writeFileSync(${JSON.stringify(path.resolve('scratch/chat-responsive-'))}+width+'-'+theme+'.png',(await win.webContents.capturePage()).toPNG());}
if(width===820){await win.webContents.executeJavaScript('[...document.querySelectorAll("header button")].find(el=>el.textContent==="Details").click()');await new Promise(r=>setTimeout(r,300));fs.writeFileSync(${JSON.stringify(path.resolve('scratch/chat-responsive-details.png'))},(await win.webContents.capturePage()).toPNG());await win.webContents.executeJavaScript(${JSON.stringify('[...document.querySelectorAll("button")].find(el=>el.getAttribute("aria-label")==="Close details").click()')});await new Promise(r=>setTimeout(r,300));}
}
fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:true,results}));app.exit(0);
}catch(e){fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:false,error:String(e),results}));app.exit(1)}});
`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve,reject)=>{
    const child=spawn(electron,[runner,'--no-sandbox'],{stdio:'inherit',env});
    const timeout=setTimeout(()=>{child.kill();reject(Error('Electron layout check timed out'));},45000);
    child.on('error',e=>{clearTimeout(timeout);reject(e);});
    child.on('exit',()=>{clearTimeout(timeout);resolve();});
  });
  const result=JSON.parse(fs.readFileSync(report,'utf8'));
  result.results.forEach(line=>console.log(line));
  if(!result.ok)throw Error(result.error);
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
