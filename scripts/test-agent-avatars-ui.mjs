import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/avatar-ui-'));
const capture = path.resolve('scratch/agent-avatar-preview');
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app"; @source "./fixture.tsx";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import './fixture.css';
import {agents} from '../../src/app/features/agents';
import {startAppState,useReady} from '../../src/app/state/store';
import {TooltipProvider} from '../../src/app/components/ui/tooltip';
import {navigate,setQuery,useRoute} from '../../src/app/state/ui';
import {mockBridge} from '../../src/app/dev/mockBridge';
import {AgentActivityAvatar} from '../../src/app/components/AgentActivityAvatar';
const bot={id:'a',name:'Luna',label:'A task',avatar:{shape:'circle',color:'violet'},runtime:'codex',status:'idle',activeSessionId:'task',lastActivityAt:2};
const peer={...bot,id:'b',name:'Bingo',lastActivityAt:1,avatar:{shape:'circle',color:'#cc8844'}};
let emit,settings; window.__calls=[];window.relay={getState:async()=>{const sample=await mockBridge.getState();settings={...sample.settings,pinnedAgentIds:[]};return {...sample,settings,bots:[bot,peer],messages:{}}},onEvent:fn=>{emit=fn},listModels:async()=>({ok:true,models:[]}),
updateBot:async(id,patch)=>{window.__calls.push(['updateBot',id,patch]);if(window.__failPin)throw Error('Pin could not be saved');const next={...(id==='a'?bot:peer),...patch};if(patch.pinned!==undefined){settings={...settings,pinnedAgentIds:patch.pinned?[...settings.pinnedAgentIds,id]:settings.pinnedAgentIds.filter(x=>x!==id)};emit({type:'settings',settings})}emit({type:'bot',bot:next});return next},
startTask:async(id,carry)=>{window.__calls.push(['startTask',id,carry])},interrupt:async(id)=>{window.__calls.push(['interrupt',id]);emit({type:'bot',bot:{...(id==='a'?bot:peer),status:'idle'}})}};
window.emit=e=>emit(e); window.bot=bot; window.navigate=navigate;window.setQuery=setQuery;
const states=['idle','listening','working','responding','attention','error'];
function Fixture(){const Panel=agents.Panel;return <main className="bg-background text-foreground min-h-screen p-8"><div id="panel" className="w-64 bg-sidebar p-2"><Panel/></div><div className="mt-12 flex gap-10">{states.map(state=><figure key={state} className="flex flex-col items-center gap-8"><AgentActivityAvatar avatar={bot.avatar} presence={{activity:state==='attention'||state==='error'?'idle':state,indicator:state,label:state}} seed={state}/><AgentActivityAvatar size={128} avatar={bot.avatar} presence={{activity:state==='attention'||state==='error'?'idle':state,indicator:state,label:state}} seed={state}/><figcaption>{state}</figcaption></figure>)}</div><div style={{marginTop:2000}}><AgentActivityAvatar avatar={bot.avatar} presence={{activity:'working',indicator:'working',label:'Working'}} seed="offscreen"/></div></main>}
function Surfaces(){const [page,setPage]=React.useState(false);const route=useRoute();window.__route=route;window.showPage=()=>{navigate({feature:'agents',id:'a'});setPage(true)};const Page=agents.Page;return page?<div id="chat-page" className="h-screen"><Page route={route}/></div>:<Fixture/>}
function Ready(){return useReady()?<TooltipProvider><Surfaces/></TooltipProvider>:null}
startAppState();createRoot(document.getElementById('root')).render(<Ready/>);
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true } });
  const check = async function () {
    const wait = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const row = () => document.querySelector('#panel button');
    const avatar = () => row().querySelector('.agent-activity-avatar');
    const indicator = () => avatar().querySelector('[data-indicator]');
    const status = value => window.emit({ type: 'bot', bot: { ...window.bot, status: value } });
    await wait(() => row());
    assert(avatar().getBoundingClientRect().width === 40, 'Panel avatar should be 40 px');
    assert(row().getBoundingClientRect().height === 56, 'Panel row layout changed: '+row().getBoundingClientRect().height);
    assert(row().getAttribute('aria-current') === 'page', 'Initial selection lost');
    assert(indicator().dataset.indicator === 'idle', 'Initial idle badge missing');
    assert(row().textContent.includes('Idle'), 'Accessible status missing');
    const circle = avatar().querySelector('[data-slot="avatar"]');
    const badge = indicator().getBoundingClientRect(), frame = circle.getBoundingClientRect();
    assert(badge.right > frame.right && badge.left < frame.right && badge.bottom > frame.bottom, 'Badge does not overlap bottom-right frame');
    assert(!circle.contains(indicator()), 'Indicator is inside the face');
    assert(avatar().querySelector('.lucide-bot') && avatar().getAttribute('aria-hidden') === 'true', 'Lucide shape/decorative accessibility lost');
    assert(!row().querySelector('[aria-live]'), 'Status must not announce animation frames');
    status('working'); await wait(() => avatar().dataset.activity === 'working');
    const msg = {id:'m',botId:'a',role:'assistant',sessionId:'task',runId:'r',streaming:true,text:''};
    window.emit({type:'message',message:msg}); await wait(() => avatar().dataset.activity === 'responding');
    assert(indicator().dataset.indicator === 'responding', 'Face/badge state diverged');
    const oldNode = avatar();
    window.emit({type:'message-delta',botId:'a',messageId:'m',delta:'Hi'});
    assert(avatar() === oldNode, 'Token replaced avatar');
    status('waiting'); await wait(() => indicator().dataset.indicator === 'attention');
    assert(avatar().dataset.activity === 'idle' && row().textContent.includes('Needs you'), 'Approval precedence/accessibility lost');
    status('error'); await wait(() => indicator().dataset.indicator === 'error');
    status('idle'); await wait(() => indicator().dataset.indicator === 'idle');
    document.querySelectorAll('#panel button')[1].click(); await wait(() => document.querySelectorAll('#panel button')[1].getAttribute('aria-current') === 'page');
    window.setQuery('Luna'); await wait(() => document.querySelectorAll('#panel button').length === 1);
    window.setQuery(''); await wait(() => document.querySelectorAll('#panel button').length === 2);
    const color = getComputedStyle(document.querySelectorAll('#panel [data-slot="avatar"]')[1]).color;
    assert(color === 'rgb(204, 136, 68)', 'Custom avatar color lost');
    const glyph = state => document.querySelector('figure [data-indicator="'+state+'"] svg');
    assert(glyph('listening').querySelectorAll('path').length === 3, 'Waveform missing');
    assert(glyph('responding').querySelectorAll('circle').length === 3, 'Typing dots missing');
    assert(glyph('working').querySelector('[stroke-dasharray]'), 'Working arc missing');
    const speech = document.querySelector('figure [data-activity="responding"] .agent-bot');
    const nod = speech.getAnimations().find(a => a.animationName === 'bot-nod');
    assert(nod, 'Responding head animation missing');
    nod.pause(); nod.currentTime = 0;
    const before = getComputedStyle(speech).transform;
    nod.currentTime = 1032;
    assert(getComputedStyle(speech).transform !== before, 'Bot does not nod across animation frames');
    nod.play();
    const arc = glyph('working').querySelector('circle');
    const spin = arc.getAnimations()[0];
    spin.pause(); spin.currentTime = 0;
    const rotation = getComputedStyle(arc).transform;
    spin.currentTime = 375;
    assert(getComputedStyle(arc).transform !== rotation, 'Badge arc does not rotate');
    spin.play();
    await wait(() => [...document.querySelectorAll('.agent-activity-avatar')].at(-1).dataset.paused === 'true');
    const offscreen = [...document.querySelectorAll('.agent-activity-avatar')].at(-1).querySelector('.agent-bot');
    assert(getComputedStyle(offscreen).animationPlayState === 'paused', 'Offscreen animation still running');
    return 'PASS: panel lifecycle, attention, navigation, search, sizing, badge glyphs, configured colors, accessibility and offscreen pause.';
  };
  const checkMenu = async function () {
    const wait = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const row = name => [...document.querySelectorAll('#panel button')].find(el => el.textContent.includes(name));
    const item = label => [...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.trim() === label);
    const open = async name => {
      const el = row(name), r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true,clientX:r.x+25,clientY:r.y+25,button:2}));
      await wait(() => document.querySelector('[role="menu"]'));
    };
    const click = async label => { item(label).click(); await wait(() => !document.querySelector('[role="menu"]')); };
    window.navigate({feature:'agents',id:'a'});
    await open('Bingo');
    assert(window.__route.id === 'a', 'Right click navigated away from current chat');
    assert(item('Open chat') && item('Pin') && item('Edit agent') && item('New task'), 'Agent actions missing');
    assert(!item('Stop agent'), 'Idle agent has a stop action');
    await click('Pin');
    await wait(() => document.querySelector('#panel button').textContent.includes('Bingo') && row('Bingo').textContent.includes('Pinned'));
    assert(window.__calls.some(c => c[0] === 'updateBot' && c[1] === 'b' && c[2].pinned === true), 'Pin not persisted through existing API');
    row('Bingo').focus();
    row('Bingo').dispatchEvent(new KeyboardEvent('keydown', {key:'F10',shiftKey:true,bubbles:true,cancelable:true}));
    await wait(() => item('Unpin'));
    document.querySelector('[role="menu"]').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
    await wait(() => !document.querySelector('[role="menu"]'));
    await wait(() => document.activeElement === row('Bingo'));
    assert(window.__route.id === 'a', 'Keyboard menu changed selection');
    await open('Bingo'); await click('Open chat');
    await wait(() => window.__route.id === 'b');
    await open('Bingo'); await click('New task');
    await wait(() => window.__calls.some(c => c[0] === 'startTask' && c[1] === 'b' && c[2] === false));
    window.emit({type:'bot',bot:{...window.bot,id:'b',name:'Bingo',status:'working'}});
    await open('Bingo');
    assert(item('New task').getAttribute('aria-disabled') === 'true', 'Busy agent can start a new task');
    assert(item('Stop agent'), 'Busy agent missing stop action');
    await click('Stop agent');
    await wait(() => window.__calls.some(c => c[0] === 'interrupt' && c[1] === 'b'));
    window.__failPin = true;
    await open('Bingo'); await click('Unpin');
    await wait(() => document.querySelector('#panel [role="alert"]'));
    assert(document.querySelector('#panel [role="alert"]').textContent.includes('Pin could not be saved'), 'Pin failure not shown');
    assert(row('Bingo').textContent.includes('Pinned'), 'Failed unpin changed saved state');
    window.__failPin = false;
    await open('Bingo'); await click('Unpin');
    await wait(() => !row('Bingo').textContent.includes('Pinned'));
    assert(document.querySelector('#panel button').textContent.includes('Luna'), 'Unpin did not restore activity order');
    await open('Bingo'); await click('Edit agent');
    await wait(() => window.__route.id === 'b' && window.__route.sub === 'settings');
    return 'PASS: right-click and keyboard menus, persisted pin/unpin ordering, edit routing, task/stop actions, failures and focus restoration.';
  };
  const checkDetails = async function () {
    const wait = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    window.showPage();
    const header = () => document.querySelector('#chat-page header .agent-activity-avatar');
    await wait(() => header());
    assert(header().getBoundingClientRect().width === 40, 'Chat header avatar should be 40 px');
    assert(getComputedStyle(header().querySelector('[data-slot="avatar-fallback"]')).backgroundColor === 'rgba(0, 0, 0, 0)', 'Chat header avatar should have no circle background');
    [...document.querySelectorAll('#chat-page button')].find(el => el.textContent === 'Details').click();
    const details = () => document.querySelector('[role="dialog"] .agent-activity-avatar');
    await wait(() => details());
    assert(details().getBoundingClientRect().width === 88, 'Details avatar size changed');
    const status = value => window.emit({type:'bot',bot:{...window.bot,status:value}});
    window.emit({type:'message',message:{id:'m',botId:'a',role:'assistant',sessionId:'task',streaming:false,text:'Hello'}});
    status('working');
    await wait(() => [header(),details()].every(el => el.dataset.activity === 'working'));
    window.emit({type:'message',message:{id:'next',botId:'a',role:'assistant',sessionId:'task',runId:'new-run',streaming:true,text:'Hello'}});
    await wait(() => [header(),details()].every(el => el.dataset.activity === 'responding'));
    for(const value of ['waiting','error','idle']) {
      status(value);
      const badge = value === 'waiting' ? 'attention' : value;
      await wait(() => [header(),details()].every(el => el.dataset.activity === 'idle' && el.querySelector('[data-indicator]').dataset.indicator === badge));
    }
    const color = el => getComputedStyle(el.querySelector('[data-slot="avatar"]')).color;
    const original = color(header());
    const blue = [...document.querySelectorAll('[role="radiogroup"][aria-label="Color"] [role="radio"]')].find(el => el.textContent.trim() === 'Blue');
    blue.click();
    await wait(() => color(details()) !== original);
    assert(color(header()) === original, 'Draft color leaked into chat header');
    [...document.querySelectorAll('[role="dialog"] button')].find(el => el.textContent === 'Discard').click();
    await wait(() => color(details()) === original);
    assert(details().querySelector('.lucide-bot') && header().querySelector('.lucide-bot'), 'Shared animated bot missing');
    return 'PASS: chat header and Agent Details share live activity, terminal/attention precedence, sizes and isolated draft colors.';
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const fs=require('node:fs');const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))});app.disableHardwareAcceleration();
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1120,height:650,webPreferences:{offscreen:true,backgroundThrottling:false}});win.webContents.on('console-message',event=>{if(event.level==='error')console.log('renderer:',event.message)});try{
await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))});
console.log(await win.webContents.executeJavaScript(${JSON.stringify('(' + check.toString() + ')()')}));
for(const theme of ['light','dark']){await win.webContents.executeJavaScript('document.documentElement.dataset.theme='+JSON.stringify(theme));await new Promise(r=>setTimeout(r,150));fs.writeFileSync(${JSON.stringify(capture)}+'-'+theme+'.png',(await win.webContents.capturePage()).toPNG());}
console.log(await win.webContents.executeJavaScript(${JSON.stringify('(' + checkMenu.toString() + ')()')}));
await win.webContents.executeJavaScript('(()=>{const el=[...document.querySelectorAll("#panel button")].find(el=>el.textContent.includes("Bingo")),r=el.getBoundingClientRect();el.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:r.x+25,clientY:r.y+25,button:2}))})()');
for(const theme of ['light','dark']){await win.webContents.executeJavaScript('document.documentElement.dataset.theme='+JSON.stringify(theme));await new Promise(r=>setTimeout(r,200));fs.writeFileSync(${JSON.stringify(capture)}+'-menu-'+theme+'.png',(await win.webContents.capturePage()).toPNG());}
await win.webContents.executeJavaScript('document.querySelector("[role=menu]").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
console.log(await win.webContents.executeJavaScript(${JSON.stringify('(' + checkDetails.toString() + ')()')}));
for(const theme of ['light','dark']){await win.webContents.executeJavaScript('document.documentElement.dataset.theme='+JSON.stringify(theme));await new Promise(r=>setTimeout(r,250));fs.writeFileSync(${JSON.stringify(capture)}+'-details-'+theme+'.png',(await win.webContents.capturePage()).toPNG());}
await win.webContents.executeJavaScript('Object.defineProperty(document,"hidden",{configurable:true,value:true});document.dispatchEvent(new Event("visibilitychange"))');
if(!await win.webContents.executeJavaScript('[...document.querySelectorAll(".agent-activity-avatar")].every(el=>el.dataset.paused==="true")'))throw Error('Hidden page not paused');
win.webContents.setBackgroundThrottling(false);
win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
if(!await win.webContents.executeJavaScript('[...document.querySelectorAll(".agent-bot,.activity-arc,.activity-wave path,.activity-dots circle")].every(el=>getComputedStyle(el).animationName==="none")'))throw Error('Reduced motion still animates');
console.log('PASS: light/dark captures, hidden-page pause and static reduced-motion indicators.');app.exit(0);
}catch(e){console.error(e);app.exit(1)}});
`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise(resolve => {
    const child = spawn(electron, [runner, '--no-sandbox'], { stdio: 'inherit', env });
    const timeout = setTimeout(() => child.kill(), 40000);
    child.on('error', e => { console.error(e); clearTimeout(timeout); resolve(1); });
    child.on('exit', code => { clearTimeout(timeout); resolve(code); });
  });
  if (code !== 0) process.exitCode = 1;
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
