// New agent (src/app/features/agents/NewAgent.tsx) and the agent's scripted first chat (shared/onboarding), on the
// browser-preview bridge, in Electron. Covers: the dialog asks only for a name and a color (one row of swatches plus a
// custom hex); creating opens the agent's chat, where it greets the user, then asks for a model family and a role as
// choice cards that must be picked (the composer is locked); a saved role finishes setup, Help me decide hands off to
// guided setup.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/new-agent-ui-'));
const capture = path.resolve('scratch/new-agent');
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app"; @source "./fixture.tsx";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import './fixture.css';
import {mockBridge} from '../../src/app/dev/mockBridge';
// Every sample role already has an agent; one more that no agent has yet.
(await mockBridge.getState()).roles.push({id:'r9',title:'Product Designer',instructions:'Designs flows and screens.',defaultSkills:[],permissions:'standard',handoffTargets:[]});
window.__calls=[];
window.relay=new Proxy({}, {get:(_,name)=>{const fn=mockBridge[name];return typeof fn!=='function'?fn:async(...args)=>{window.__calls.push([name,...args]);return fn(...args)}}});
const {Shell}=await import('../../src/app/shell/Shell');
const {NewAgent}=await import('../../src/app/features/agents/NewAgent');
const {startAppState,useReady}=await import('../../src/app/state/store');
function Fixture(){const [key,setKey]=React.useState(0);const [open,setOpen]=React.useState(true);
  window.openNewAgent=()=>{window.__calls=[];setOpen(true);setKey(k=>k+1)};
  return <>{useReady()&&<Shell/>}{open&&<NewAgent key={key} onClose={()=>setOpen(false)}/>}</>}
startAppState();createRoot(document.getElementById('root')).render(<Fixture/>);
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true, target: 'esnext' } });

  const helpers = `
    const wait = async (fn, label) => { for (let i = 0; i < 150; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + (label ?? fn)); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const dialog = () => document.querySelector('[role="dialog"]');
    const button = label => [...dialog().querySelectorAll('button')].find(b => b.textContent.trim() === label);
    const press = async label => { await wait(() => button(label) && !button(label).disabled, label); button(label).click(); };
    const field = label => { const l = [...(dialog()?.querySelectorAll('label') ?? [])].find(x => x.textContent.trim() === label); return l ? document.getElementById(l.htmlFor) : null; };
    const type = (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); };
    const called = name => window.__calls.filter(c => c[0] === name);
    const closed = () => !dialog();
    const agentNamed = async name => (await window.relay.getState()).bots.find(b => b.name === name);
    const STEP = { 'Model family': 'model', 'Version': 'version', 'Role': 'role' };
    const card = title => document.querySelector('[data-choice="' + STEP[title] + '"]');
    const options = title => [...(card(title)?.querySelectorAll('ol > li button') ?? [])];
    const option = (title, label) => options(title).find(b => b.lastElementChild.textContent.trim() === label);
    // The multiple-choice standard: the CircleQuestionMark icon, then the question, in the card header.
    const asked = (title, question) => {
      const header = card(title).querySelector('[data-slot="card-header"]');
      assert(header.firstElementChild.matches('svg.lucide-circle-question-mark'), title + ' header starts with the question icon');
      assert(header.textContent === question && card(title).getAttribute('aria-label') === question, title + ' header reads "' + question + '", got ' + header.textContent);
    };
    const lettered = title => {
      const list = options(title);
      assert(list.length >= 2 && list.every((b, i) => b.firstElementChild.textContent === String.fromCharCode(65 + i)), title + ' options are lettered A, B, C');
      assert(new Set(list.map(b => b.getBoundingClientRect().left)).size === 1 && new Set(list.map(b => b.getBoundingClientRect().top)).size === list.length, title + ' options form one list');
    };
    const composer = () => document.querySelector('textarea[id^="composer-"]');
    const said = text => [...document.querySelectorAll('main *')].some(e => e.children.length === 0 && e.textContent.includes(text));`;
  const page = body => `(async () => { ${helpers}\n${body} })()`;

  const dialogOnly = page(`
    await wait(() => field('Name'));
    assert(!field('Role') && !field('Model'), 'The dialog asks only for a name and a color');
    const nameLabel = dialog().querySelector('label[for="' + field('Name').id + '"]');
    assert(nameLabel.classList.contains('sr-only'), 'The Name label is for screen readers only');
    assert(field('Name').placeholder === 'Name Your Agent' && getComputedStyle(field('Name')).textAlign === 'center', 'Centered "Name Your Agent" placeholder');
    const swatches = [...dialog().querySelectorAll('[role="radiogroup"][aria-label="Color"] [role="radio"]')];
    assert(swatches.length === 11, 'Ten colors and a custom one, got ' + swatches.length);
    assert(swatches.every(s => s.querySelector('.sr-only')), 'Swatch names are for screen readers only');
    assert(new Set(swatches.map(s => s.getBoundingClientRect().top)).size === 1, 'Swatches sit in one row');
    assert(swatches.at(-1).textContent === 'Custom color', 'The last swatch is a custom color');
    const hexField = () => document.getElementById(field('Name').id.replace(/-name$/, '-hex'));
    assert(!hexField(), 'Hex field hidden until Custom');
    await press('Create agent');
    await wait(() => dialog().textContent.includes('Enter a name.'));
    assert(!called('createBot').length, 'No agent without a name');
    const preview = () => dialog().querySelector('.agent-activity-avatar');
    assert(preview() && !preview().querySelector('[data-indicator]'), 'Preview has no status badge');
    assert(preview().querySelector('.agent-bot').getAnimations().some(a => a.animationName === 'bot-idle-head'), 'Preview idles with motion');
    assert(getComputedStyle(preview().querySelector('[data-slot="avatar"] > *')).backgroundColor === 'rgba(0, 0, 0, 0)', 'Preview has no background');
    type(field('Name'), 'Nova');
    await wait(() => preview().dataset.activity === 'listening');
    await wait(() => preview().dataset.activity === 'idle');
    swatches.at(-1).click();
    await wait(() => hexField() && document.activeElement === hexField());
    type(hexField(), '#3fae6a');
    await wait(() => swatches.at(-1).querySelector('[aria-hidden]').style.background.includes('63, 174, 106'));
    swatches.find(s => s.textContent.includes('Violet')).click();
    await wait(() => !hexField());
    return 'PASS: the dialog asks for a name and a color only (one row of swatches, custom hex), name required, animated preview.';`);

  const savedRole = page(`
    await press('Create Nova');
    await wait(closed);
    const [, init] = called('createBot')[0];
    assert(init.name === 'Nova' && init.avatar.color === 'violet' && init.onboarding === true && !init.runtime && !init.model && !init.roleId, 'Create: ' + JSON.stringify(init));
    await wait(() => card('Model family'), 'model card');
    assert(said("I'm Nova!") && said('Hey '), 'The agent greets the user');
    asked('Model family', 'First, which model family should I run on?');
    assert(composer().disabled && composer().placeholder === 'Pick an option above to continue', 'The composer waits on the pick');
    assert(['Claude', 'GPT'].every(o => option('Model family', o)), 'Ready families are offered');
    lettered('Model family');
    option('Model family', 'GPT').click();
    await wait(() => card('Version'), 'version card');
    assert(option('Model family', 'GPT').getAttribute('aria-pressed') === 'true' && option('Model family', 'Claude').disabled, 'The pick stays marked');
    assert((await agentNamed('Nova')).runtime === 'codex', 'GPT runs on Codex');
    asked('Version', 'GPT it is. Which version?');
    lettered('Version');
    assert(option('Version', 'GPT Sol 6.1') && option('Version', 'GPT Sol 6.1 mini'), 'The models of the family are offered');
    option('Version', 'GPT Sol 6.1').click();
    await wait(() => card('Role'), 'role card');
    assert((await agentNamed('Nova')).model === 'gpt-sol-6.1', 'The version sets the model');
    assert(said("Great, I'll run on GPT Sol 6.1."), 'Confirms the version');
    asked('Role', 'What role should I take on?');
    lettered('Role');
    assert(options('Role').map(b => b.lastElementChild.textContent).join('|') === 'Product Designer|Help me decide', 'Only roles no agent has yet, then Help me decide: ' + options('Role').map(b => b.lastElementChild.textContent).join('|'));
    option('Role', 'Product Designer').click();
    await wait(() => said("I'm set up as your Product Designer."), 'role done');
    const nova = await agentNamed('Nova');
    assert(nova.label === 'Product Designer' && !nova.onboarding && !nova.setup, 'Role applied: ' + JSON.stringify({ label: nova.label, onboarding: nova.onboarding, setup: nova.setup }));
    await wait(() => !composer().disabled, 'composer unlocks');
    return 'PASS: create opens the chat; greeting, model family then role as required picks; a saved role finishes setup.';`);

  const helpMeDecide = page(`
    window.openNewAgent();
    await wait(() => field('Name'));
    type(field('Name'), 'Iris');
    await press('Create Iris');
    await wait(closed);
    await wait(() => card('Model family') && option('Model family', 'Claude') && !option('Model family', 'Claude').disabled, 'model card');
    option('Model family', 'Claude').click();
    await wait(() => option('Version', 'Claude Sonnet 5'), 'version card');
    option('Version', 'Claude Sonnet 5').click();
    await wait(() => option('Role', 'Help me decide'), 'role card');
    option('Role', 'Help me decide').click();
    await wait(() => said('will ask a few questions to set itself up'), 'guided setup');
    const iris = await agentNamed('Iris');
    assert(iris.runtime === 'claude-code' && iris.model === 'claude-sonnet-5' && iris.setup === 'pending' && !iris.onboarding && !iris.label, 'Help me decide: ' + JSON.stringify({ runtime: iris.runtime, setup: iris.setup }));
    return 'PASS: Help me decide hands off to guided setup on the chosen family.';`);

  const shot = page(`window.openNewAgent(); await wait(() => field('Name')); type(field('Name'), 'Nova'); await new Promise(r => setTimeout(r, 600)); return 'ok';`);

  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const fs=require('node:fs');const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))});app.disableHardwareAcceleration();
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1100,height:820,webPreferences:{offscreen:true,backgroundThrottling:false}});win.webContents.on('console-message',event=>{if(event.level==='error')console.log('renderer:',event.message)});try{
await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))});
const run=s=>win.webContents.executeJavaScript(s);
console.log(await run(${JSON.stringify(dialogOnly)}));
console.log(await run(${JSON.stringify(savedRole)}));
fs.writeFileSync(${JSON.stringify(capture)}+'-chat.png',(await win.webContents.capturePage()).toPNG());
console.log(await run(${JSON.stringify(helpMeDecide)}));
await run(${JSON.stringify(shot)});
for(const theme of ['light','dark']){await run('document.documentElement.dataset.theme='+JSON.stringify(theme));await new Promise(r=>setTimeout(r,250));fs.writeFileSync(${JSON.stringify(capture)}+'-'+theme+'.png',(await win.webContents.capturePage()).toPNG());}
app.exit(0);
}catch(e){console.error(e);app.exit(1)}});
`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise(resolve => {
    const child = spawn(electron, [runner, '--no-sandbox'], { stdio: 'inherit', env });
    const timeout = setTimeout(() => child.kill(), 90000);
    child.on('error', e => { console.error(e); clearTimeout(timeout); resolve(1); });
    child.on('exit', c => { clearTimeout(timeout); resolve(c); });
  });
  if (code !== 0) throw Error('New agent UI test failed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
