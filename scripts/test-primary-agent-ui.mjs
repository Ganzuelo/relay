import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/primary-agent-ui-'));
const report = path.join(dir, 'result.json');
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import './fixture.css';
import {mockBridge} from '../../src/app/dev/mockBridge';
const scenario=location.hash.slice(1)||'main';
const state=await mockBridge.getState();
const now=Date.now();
if(scenario.startsWith('intro-')){
  state.settings.primaryIntroSeen=false;
  if(scenario!=='intro-primary') state.settings.primaryAgentId=undefined;
  if(scenario==='intro-seen') state.settings.primaryIntroSeen=true;
  const byId=id=>state.bots.find(b=>b.id===id);
  if(byId('a2')) byId('a2').lastActivityAt=now;
  if(byId('a1')) byId('a1').lastActivityAt=now-10000;
  if(byId('a3')) byId('a3').lastActivityAt=now-20000;
  if(scenario==='intro-single') state.bots=state.bots.slice(0,1);
}
window.calls=[];
window.relay=new Proxy(mockBridge,{get:(target,key)=>{
  if(key==='setPrimaryAgent'||key==='createPrimaryAgent'||key==='updateSettings') return async(...args)=>{window.calls.push({method:key,args});return target[key](...args)};
  return target[key];
}});
const {Shell}=await import('../../src/app/shell/Shell');
const {startAppState}=await import('../../src/app/state/store');
const {navigate}=await import('../../src/app/state/ui');
window.navigate=navigate;
startAppState();createRoot(document.getElementById('root')).render(<Shell/>);
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true, target: 'esnext' } });
  const check = async function () {
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const tick = (ms = 100) => new Promise(r => setTimeout(r, ms));
    const wait = async (fn, label) => { for (let i = 0; i < 120; i++) { const v = fn(); if (v) return v; await tick(50); } throw Error('Timed out: ' + label); };
    const scenario = location.hash.slice(1) || 'main';
    const aside = () => document.querySelector('aside[aria-label="Agents"]');
    const rowFor = name => [...(aside()?.querySelectorAll('button') ?? [])].find(b => b.textContent.includes(name));
    const hasMarker = row => !!row && [...row.querySelectorAll('.sr-only')].some(el => el.textContent === 'Primary agent') && !!row.querySelector('svg.lucide-star');
    const dialog = () => document.querySelector('[role="dialog"]');
    const introDialog = () => [...document.querySelectorAll('[role="dialog"]')].find(d => d.textContent.includes('Introducing your primary agent'));
    const buttonIn = (root, label) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === label);
    const openMenu = async name => {
      const row = await wait(() => rowFor(name), 'row ' + name);
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      return wait(() => document.querySelector(`[role="menu"][aria-label="Actions for ${name}"]`), 'menu for ' + name);
    };
    const menuItem = (menu, label) => [...menu.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.trim() === label);
    // The menu leaves the page a moment after Escape; wait for that so the next menu found is the next row's.
    const closeMenu = async () => { (document.querySelector('[role="menu"]') ?? document).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(() => !document.querySelector('[role="menu"]'), 'menu closes'); };

    if (scenario === 'main') {
      await wait(() => rowFor('Luna') && rowFor('Maryjane') && rowFor('Ares'), 'agent rows');
      assert(hasMarker(rowFor('Luna')), 'Primary agent row lacks the star marker with accessible text');
      assert(!hasMarker(rowFor('Maryjane')) && !hasMarker(rowFor('Ares')), 'Non-primary rows show the primary marker');
      assert(!rowFor('Maryjane').textContent.includes('Primary agent') && !rowFor('Ares').textContent.includes('Primary agent'), 'Non-primary rows carry primary text');
      // Primary row offers no "Make primary agent"; a non-primary row does.
      let menu = await openMenu('Luna');
      assert(!menuItem(menu, 'Make primary agent'), 'Primary row offers Make primary agent');
      await closeMenu();
      menu = await openMenu('Maryjane');
      const make = menuItem(menu, 'Make primary agent');
      assert(make, 'Non-primary row lacks Make primary agent');
      make.click();
      await wait(() => window.calls.some(c => c.method === 'setPrimaryAgent' && c.args[0] === 'a2'), 'setPrimaryAgent(a2) call');
      await wait(() => hasMarker(rowFor('Maryjane')), 'marker moves to Maryjane');
      assert(!hasMarker(rowFor('Luna')), 'Marker stayed on the old primary agent');
      // Settings: create a primary agent.
      window.navigate({ feature: 'settings', id: 'agents' });
      const settings = await wait(() => [...document.querySelectorAll('[role="dialog"]')].find(d => d.textContent.includes('Primary agent')), 'settings dialog');
      const createBtn = await wait(() => buttonIn(settings, 'Create a primary agent'), 'Create a primary agent button');
      createBtn.click();
      await wait(() => window.calls.some(c => c.method === 'createPrimaryAgent'), 'createPrimaryAgent call');
      let after = null; for (let i = 0; i < 120 && !after; i++) { const s = await window.relay.getState(); if (s.settings.primaryAgentId && s.bots.find(b => b.id === s.settings.primaryAgentId && b.name === 'Relay Agent')) after = s; else await tick(50); } assert(after, 'New agent did not become primary');
      assert(after.bots.some(b => b.name === 'Relay Agent'), 'Created agent missing');
      await wait(() => !dialog() || !buttonIn(dialog(), 'Create a primary agent'), 'settings closes to open the new chat');
      await wait(() => hasMarker(rowFor('Relay Agent')), 'new agent shows the primary marker');
      return 'PASS: primary marker, Make primary agent menu, settings Create a primary agent';
    }

    if (scenario === 'intro-notnow') {
      const d = await wait(() => introDialog(), 'introduction opens');
      assert(d.textContent.includes('Your main point of contact. It coordinates work with your other agents, handing parts of a request to the agent whose role fits and bringing the results back to you.'), 'Introduction explanation missing');
      assert(buttonIn(d, 'Create primary agent') && buttonIn(d, 'Not now'), 'Introduction actions missing');
      const names = ['Maryjane', 'Luna', 'Ares'];
      const order = [...d.querySelectorAll('button')].map(b => names.find(n => b.textContent.includes(n))).filter(Boolean);
      assert(order.join(',') === 'Maryjane,Luna,Ares', 'Agents not most recently active first: ' + order.join(','));
      buttonIn(d, 'Not now').click();
      await wait(() => !introDialog(), 'Not now closes the introduction');
      assert(window.calls.some(c => c.method === 'updateSettings' && c.args[0] && c.args[0].primaryIntroSeen === true), 'Closing did not save primaryIntroSeen: ' + JSON.stringify(window.calls));
      const s = await window.relay.getState();
      assert(s.settings.primaryIntroSeen === true, 'primaryIntroSeen not stored');
      await tick(700);
      assert(!introDialog(), 'Introduction reopened after Not now');
      return 'PASS: introduction opens, Not now closes, saves primaryIntroSeen and does not reopen';
    }

    if (scenario === 'intro-choose') {
      const d = await wait(() => introDialog(), 'introduction opens');
      const choose = [...d.querySelectorAll('button')].find(b => b.textContent.includes('Ares'));
      assert(choose, 'No existing-agent choice for Ares');
      choose.click();
      await wait(() => window.calls.some(c => c.method === 'setPrimaryAgent' && c.args[0] === 'a3'), 'setPrimaryAgent(a3) call: ' + JSON.stringify(window.calls));
      await wait(() => !introDialog(), 'choosing an agent closes the introduction');
      const s = await window.relay.getState();
      assert(s.settings.primaryAgentId === 'a3', 'Chosen agent is not primary');
      return 'PASS: choosing an existing agent in the introduction makes it primary and closes';
    }

    if (scenario === 'intro-escape') {
      const d = await wait(() => introDialog(), 'introduction opens');
      await wait(() => d.contains(document.activeElement), 'focus enters the dialog');
      const focusables = [...d.querySelectorAll('button')].filter(b => !b.disabled);
      focusables[focusables.length - 1].focus();
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      await tick(150);
      assert(d.contains(document.activeElement), 'Focus escaped the dialog on Tab: ' + document.activeElement?.textContent);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (introDialog()) document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(() => !introDialog(), 'Escape closes the introduction');
      assert(window.calls.some(c => c.method === 'updateSettings' && c.args[0] && c.args[0].primaryIntroSeen === true), 'Escape did not save primaryIntroSeen');
      return 'PASS: introduction traps focus and Escape closes it';
    }

    // intro-primary, intro-single, intro-seen: the introduction must stay closed.
    await wait(() => aside() && rowFor('Luna'), 'shell renders');
    await tick(900);
    assert(!introDialog(), 'Introduction opened when it should not (' + scenario + ')');
    return 'PASS: introduction stays closed (' + scenario + ')';
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const fs=require('node:fs');const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))});app.disableHardwareAcceleration();
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1120,height:760,webPreferences:{offscreen:true,backgroundThrottling:false}});win.webContents.on('console-message',event=>{if(event.level==='error')console.log('renderer:',event.message)});const results=[];try{
for(const scenario of ['main','intro-notnow','intro-choose','intro-escape','intro-primary','intro-single','intro-seen']){
await win.loadURL('about:blank');await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))},{hash:scenario});
results.push(scenario+': '+(await win.webContents.executeJavaScript(${JSON.stringify('(' + check.toString() + ')()')})));
}
fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:true,results}));app.exit(0);
}catch(e){fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({ok:false,error:String(e&&e.stack||e),results}));app.exit(1)}});
`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve, reject) => {
    const child = spawn(electron, [runner, '--no-sandbox'], { stdio: 'inherit', env });
    const timeout = setTimeout(() => { child.kill(); reject(Error('Electron primary-agent check timed out')); }, 90000);
    child.on('error', e => { clearTimeout(timeout); reject(e); });
    child.on('exit', () => { clearTimeout(timeout); resolve(); });
  });
  const result = JSON.parse(fs.readFileSync(report, 'utf8'));
  result.results.forEach(line => console.log(line));
  if (!result.ok) throw Error(result.error);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
