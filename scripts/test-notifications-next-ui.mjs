import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/notifications-next-ui-'));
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
state.notifications.push({...state.notifications[2],id:'hidden',dismissedAt:Date.now(),createdAt:Date.now()+1000});
if(scenario==='empty')state.notifications=[];
if(scenario==='resolved')state.notifications[0].approval={...state.notifications[0].approval,status:'expired'};
if(scenario==='remember'){const approval={...state.notifications[0].approval,canRemember:true,rememberLabel:'Allow for task'};state.notifications[0].approval=approval;state.messages.a1.find(m=>m.id==='l13').approval=approval;}
window.calls=[];window.fail='';const listeners=new Set();
window.emit=e=>listeners.forEach(fn=>fn(e));
window.relay=new Proxy(mockBridge,{get:(target,key)=>{
  if(key==='onEvent')return fn=>{listeners.add(fn);const off=target.onEvent(fn);return()=>{listeners.delete(fn);off()}};
  if(['markRead','updateBot','markNotificationRead','dismissNotification','respondApproval','switchTask'].includes(key))return async(...args)=>{window.calls.push({method:key,args});if(window.fail===key)throw Error('Fixture failure: '+key);return target[key](...args)};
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
    const button=(root,text)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
    const bell=()=>document.querySelector('button[aria-label^="Notifications,"]');
    const inbox=()=>[...document.querySelectorAll('[role="dialog"]')].find(d=>d.querySelector('[data-slot]')?.textContent==='Notifications'||d.textContent.includes('Messages and approval requests'));
    const approval=()=>[...document.querySelectorAll('[role="dialog"]')].find(d=>d.textContent.includes('Approval request'));
    const called=(method,first)=>window.calls.some(c=>c.method===method&&(first===undefined||c.args[0]===first));
    const escape=async(get)=>{(get()??document).dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await wait(()=>!get(),'Escape closes surface');await wait(()=>document.activeElement===bell(),'focus returns to bell')};
    const openInbox=async()=>{bell().click();return wait(inbox,'inbox opens')};
    const entries=()=>[...inbox().querySelectorAll('li')];
    const entry=id=>entries().find(e=>e.textContent.includes(id));
    const openMenu=async name=>{row(name).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:50,clientY:90}));return wait(()=>document.querySelector('[role="menu"]'),'menu')};
    const choose=async(name,label)=>{const menu=await openMenu(name);const item=[...menu.querySelectorAll('[role="menuitem"]')].find(i=>i.textContent.trim()===label);assert(item,'Missing '+label);item.click();await wait(()=>!document.querySelector('[role="menu"]'),'menu leaves page')};
    await wait(()=>bell()&&row('Maryjane'),'shell');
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
    if(scenario==='empty'){
      await openInbox();assert(inbox().textContent.includes('No notifications.'),'Empty message');assert(!button(inbox(),'Mark all as read'),'Empty mark all');await escape(inbox);return 'PASS: empty inbox, Escape and focus';
    }
    if(scenario==='inbox'){
      assert(bell().getAttribute('aria-label')==='Notifications, 2 unread'&&bell().textContent==='2','Bell count');
      await openInbox();assert(entries().length===3,'Dismissed notification listed');
      assert(entries().map(e=>e.querySelector('button').textContent).map(t=>t.includes('Review ready')?'ping':t.includes('run a command')?'approval':'read').join(',')==='ping,approval,read','Newest first');
      entry('Review ready').querySelector('button').click();await wait(()=>bell().getAttribute('aria-label')==='Notifications, 1 unread','Count drops');assert(called('markNotificationRead','n2'),'Open did not mark notification');
      button(inbox(),'Mark all as read').click();await wait(()=>bell().getAttribute('aria-label')==='Notifications, 0 unread','Mark all count');assert(window.calls.some(c=>c.method==='markNotificationRead'&&c.args.length===0),'Mark all has an id');
      entry('Review ready').querySelector('button[aria-label^="Dismiss"]').click();await wait(()=>!entry('Review ready'),'Dismiss removes item');assert(called('dismissNotification','n2'),'Dismiss call');await escape(inbox);
      return 'PASS: bell count, newest first, read one/all, dismiss, Escape and focus';
    }
    if(['approval','event','remember','denied','resolved'].includes(scenario)){
      if(scenario==='event')window.emit({type:'open-notification',notificationId:'n1'});
      else{await openInbox();entry('run a command').querySelector('button').click()}
      let d=await wait(approval,'approval dialog');await wait(()=>d.contains(document.activeElement),'dialog focus');
      if(scenario==='resolved'){assert(d.textContent.includes('Expired')&&!button(d,'Approve'),'Resolved request actions');}
      else{
        const label=scenario==='remember'?'Allow for task':scenario==='denied'?'Deny':'Approve';button(d,label).click();
        await wait(()=>approval().textContent.includes(scenario==='remember'?'Allowed for this task':scenario==='denied'?'Denied':'Approved'),'Outcome');
        const call=window.calls.find(c=>c.method==='respondApproval');assert(call&&call.args[0]==='a1'&&call.args[1]==='q2'&&call.args[2]===(scenario!=='denied')&&call.args[3]===(scenario==='remember'),'Approval arguments');assert(!button(approval(),'Approve'),'Actions remain');
      }
      await escape(approval);return 'PASS: '+scenario+' dialog, shared response/outcome, Escape and focus';
    }
    if(scenario==='errors'){
      await openInbox();window.fail='markNotificationRead';entry('Review ready').querySelector('button').click();await wait(()=>inbox().querySelector('[role="alert"]')?.textContent.includes('Fixture failure'),'Read error');
      window.fail='dismissNotification';entry('Review ready').querySelector('button[aria-label^="Dismiss"]').click();await wait(()=>inbox().querySelector('[role="alert"]')?.textContent.includes('dismissNotification'),'Dismiss error');
      window.fail='';entry('run a command').querySelector('button').click();await wait(approval,'approval');window.fail='respondApproval';button(approval(),'Approve').click();await wait(()=>approval().querySelector('[role="alert"]')?.textContent.includes('respondApproval'),'Approval error');await escape(approval);
      return 'PASS: read, dismiss and approval errors visible';
    }
    if(scenario==='task'){
      const state=await window.relay.getState();const agent=state.bots.find(a=>a.id==='a2');const task=agent.sessions[0];
      const notifications=state.notifications.map(n=>n.id==='n2'?{...n,sessionId:task.id}:n);
      await window.relay.updateBot('a2',{activeSessionId:'other'});window.emit({type:'notifications',notifications});await openInbox();button(entry('Review ready'),'Open chat with Maryjane').click();await wait(()=>called('switchTask','a2'),'switchTask');await wait(()=>!inbox(),'inbox closes');await wait(()=>document.querySelector('[aria-label="Conversation with Maryjane"]'),'navigates agent');assert(window.calls.find(c=>c.method==='switchTask').args[1]===task.id,'Wrong task');
      return 'PASS: switch originating task before agent navigation';
    }
    if(scenario==='sound'){
      window.emit({type:'notification-alert',notificationId:'n2'});await wait(()=>window.chimes===2,'chime');await window.relay.updateSettings({notificationSound:false});await tick();window.emit({type:'notification-alert',notificationId:'n2'});await tick();assert(window.chimes===2,'Muted sound played');
      window.emit({type:'open-notification',notificationId:'n2'});await wait(inbox,'ping event inbox');assert(called('markNotificationRead','n2'),'Ping event not marked read');await escape(inbox);return 'PASS: alert chime respects settings, ping event opens inbox';
    }
    throw Error('Unknown scenario: '+scenario);
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const fs=require('node:fs');const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))});app.disableHardwareAcceleration();
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1120,height:760,webPreferences:{offscreen:true,backgroundThrottling:false}});win.webContents.on('console-message',event=>{if(event.level==='error')console.log('renderer:',event.message)});const results=[];try{
for(const scenario of ['unread','inbox','empty','approval','event','remember','denied','resolved','errors','task','sound']){
await win.loadURL('about:blank');await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))},{hash:scenario});
results.push(scenario+': '+(await win.webContents.executeJavaScript(${JSON.stringify('(' + check.toString() + ')()')})));
}
fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:true,results}));app.exit(0);
}catch(e){fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:false,error:String(e&&e.stack||e),results}));app.exit(1)}});
`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve, reject) => {
    const child = spawn(electron, [runner, '--no-sandbox'], { stdio: 'inherit', env });
    const timeout = setTimeout(() => { child.kill(); reject(Error('Electron notifications check timed out')); }, 90000);
    child.on('error', e => { clearTimeout(timeout); reject(e); });
    child.on('exit', () => { clearTimeout(timeout); resolve(); });
  });
  const result = JSON.parse(fs.readFileSync(report, 'utf8'));
  result.results.forEach(line => console.log(line));
  if (!result.ok) throw Error(result.error);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
