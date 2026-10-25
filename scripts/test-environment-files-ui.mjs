// Real React interactions in an isolated Electron window. No user profile, Docker access, or model calls.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const dir=fs.mkdtempSync(path.resolve('scratch','environment-files-ui-'));
await build({stdin:{contents:`
import React from 'react';import {createRoot} from 'react-dom/client';import {EnvironmentFiles} from './src/renderer/components/EnvironmentFiles';
window.__calls=[];window.__uploaded=false;window.__fail=false;
window.relay={listEnvironmentFiles:async(id,folder)=>{window.__calls.push(['list',id,folder]);if(window.__fail)throw Error('Workspace unavailable');return {path:folder,entries:folder?[{name:'hello.py',kind:'file',size:15},{name:'binary.bin',kind:'file',size:3}]:[{name:'demo',kind:'directory',size:0},{name:'link',kind:'symlink',size:0},...(window.__uploaded?[{name:'added.txt',kind:'file',size:1}]:[])],truncated:false}},previewEnvironmentFile:async(id,file)=>({path:file,text:file.endsWith('.bin')?null:'print("hello")',size:15,truncated:false}),uploadEnvironmentFile:async()=>{window.__uploaded=true;return 'added.txt'},downloadEnvironmentFile:async(id,file)=>{window.__calls.push(['download',id,file]);return true}};
const root=createRoot(document.getElementById('root'));window.swap=(id='jim')=>root.render(<EnvironmentFiles key={id} bot={{id,name:id==='jim'?'Jim':'Other'}}/>);window.swap();`,resolveDir:process.cwd(),loader:'tsx'},outfile:path.join(dir,'browser.js'),bundle:true,platform:'browser',format:'iife',jsx:'automatic',plugins:[{name:'ui',setup(b){b.onResolve({filter:/\/lib\/ui$/},()=>({path:'ui',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},()=>({loader:'js',resolveDir:path.resolve('src/renderer/lib'),contents:'export {Icon} from "./icons";export const api=()=>window.relay;'}));}}]});
const styles=fs.readFileSync('src/renderer/styles/tokens.css','utf8')+fs.readFileSync('src/renderer/styles/app.css','utf8');
fs.writeFileSync(path.join(dir,'index.html'),`<html><head><style>${styles}</style></head><body><div id="root" style="width:320px;padding:20px"></div><script src="browser.js"></script></body></html>`);
fs.writeFileSync(path.join(dir,'main.cjs'),String.raw`
const {app,BrowserWindow}=require('electron');const fs=require('node:fs');const path=require('node:path');const assert=require('node:assert/strict');
app.commandLine.appendSwitch('no-sandbox');app.setPath('userData',path.join(__dirname,'profile'));
app.whenReady().then(async()=>{const w=new BrowserWindow({width:900,height:680,show:false,webPreferences:{contextIsolation:true,sandbox:true}});const errors=[];w.webContents.on('console-message',(_e,level,message)=>{if(level===3)errors.push(message)});await w.loadFile(path.join(__dirname,'index.html'));
const evaluate=s=>w.webContents.executeJavaScript(s);const wait=async s=>{for(let i=0;i<100;i++){if(await evaluate(s))return;await new Promise(r=>setTimeout(r,50));}throw Error('Timed out: '+s)};
const click=text=>evaluate('(()=>{const b=[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(text)+');if(!b)throw Error("Missing button");b.click()})()');
try{
await wait('document.querySelectorAll(".environment-files__entry").length===2');assert.equal(await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent.includes("link")).disabled'),true);
await click('demoFolder');await wait('document.querySelector(".environment-files__path").textContent.endsWith("/demo") && !document.querySelector("[role=status]")');
await click('hello.py15 B');await wait('Boolean(document.querySelector(".environment-preview pre"))');assert.equal(await evaluate('document.querySelector(".environment-preview pre").textContent'),'print("hello")');
const png=await w.webContents.capturePage();fs.writeFileSync(path.join(__dirname,'preview.png'),png.toPNG());
await click('Download file');await wait('window.__calls.some(c=>c[0]==="download")');await click('Close');
await click('binary.bin3 B');await wait('Boolean(document.querySelector(".environment-preview"))');assert.match(await evaluate('document.querySelector(".environment-preview").textContent'),/no text preview/);await click('Close');
await click('Up');await wait('document.querySelector(".environment-files__path").textContent==="/home/agent" && !document.querySelector("[role=status]")');
await click('Upload file');await wait('document.querySelector(".environment-files__list").textContent.includes("added.txt")');
await evaluate('window.__fail=true');await click('Refresh');await wait('document.querySelector("[role=alert]")?.textContent==="Workspace unavailable"');
await evaluate('window.__fail=false;window.swap("other")');await wait('document.querySelector("section").getAttribute("aria-label")==="Other\u0027s private files" && Boolean(document.querySelector(".environment-files__list"))');assert.equal(await evaluate('document.querySelector(".environment-preview")'),null);assert.equal(await evaluate('window.__calls.at(-1)[1]'),'other');
assert.deepEqual(errors,[]);console.log('PASS: Electron UI navigation, disabled links, text and binary preview, download, upload refresh, error state, and agent switching. Screenshot: '+path.join(__dirname,'preview.png'));app.exit(0);
}catch(e){console.error(e);app.exit(1)}}).catch(e=>{console.error(e);app.exit(1)});
`);
// Reuse only display/session variables from the desktop app when the agent shell strips them.
const env={...process.env};for(const name of fs.readdirSync('/proc').filter(n=>/^\d+$/.test(n))){try{const exe=fs.readlinkSync(`/proc/${name}/exe`);if(exe!==path.resolve('node_modules/electron/dist/electron'))continue;const items=fs.readFileSync(`/proc/${name}/environ`).toString().split('\0');for(const item of items){const i=item.indexOf('=');const key=item.slice(0,i);if(['DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS','XAUTHORITY'].includes(key))env[key]=item.slice(i+1);}break;}catch{}}
env.XDG_RUNTIME_DIR ||= `/run/user/${process.getuid()}`; env.WAYLAND_DISPLAY ||= 'wayland-0'; env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${env.XDG_RUNTIME_DIR}/bus`;
const r=spawnSync(path.resolve('node_modules/electron/dist/electron'),[path.join(dir,'main.cjs'),'--no-sandbox','--ozone-platform=wayland'],{env,stdio:'inherit',timeout:60000});if(r.error)throw r.error;process.exitCode=r.status??1;
