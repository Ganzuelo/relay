// Isolated renderer acceptance test: no shared Relay instance, account, or model calls.
// Defaults to Electron. Set RELAY_UI_BROWSER to a sandboxed Chromium/Chrome executable when needed.
const fs = require('node:fs'), path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { build } = require('esbuild');
const cwd = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync(path.join(cwd, 'scratch', 'tool-activity-ui-'));
let child, ws, diagnostics = '';
const delay = ms => new Promise(r => setTimeout(r, ms));
async function wait(fn, label) {
  for (let i = 0; i < 100; i++) { try { const value = await fn(); if (value) return value; } catch {} await delay(100); }
  throw Error('Timed out: ' + label);
}
async function main() {
  await build({stdin: {contents: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ToolActivityLine, ToolOutline} from './src/renderer/components/ToolActivity';
    import {toolStacks as savedToolStacks} from './src/shared/toolStacks';
    // Simulate reloaded history with a legacy notice after every connector poll.
    const toolStacks=(messages,anchors)=>savedToolStacks(messages.flatMap(m=>[m,{id:m.id+':notice',role:'event',text:'Used ElevenLabs: creative_get_flow_run_status (always allowed)',createdAt:m.createdAt}]),anchors);
    const initial = Array.from({length: 3}, (_, i) => ({id:'tool-'+i,botId:'test',role:'tool',text:'',createdAt:i+1,runId:'run',sessionId:'task',tool:{name:i===2?'Shell':'Read',detail:i===2?'npm run build':'src/file-'+i+'.ts',status:i===2?'running':'done',output:i===2?undefined:'file contents '+i}}));
    function Fixture() {
      const [messages,setMessages]=useState(initial), [open,setOpen]=useState(null), [task,setTask]=useState('first');
      window.fixture={complete:()=>setMessages(ms=>ms.map(m=>m.id==='tool-2'?{...m,tool:{...m.tool,status:'done',output:'BUILD PASSED'}}:m)),append:()=>setMessages(ms=>[...ms,{...initial[0],id:'tool-'+ms.length,createdAt:ms.length+1,tool:{name:'Check',detail:'validation',status:'error',output:'FAILED EXAMPLE'}}]),long:()=>setMessages(ms=>[...ms,...Array.from({length:150},(_,i)=>({...initial[0],id:'long-'+i,createdAt:i+10}))])};
      return <section className="chat" style={{height:'100vh'}}><button id="switch" onClick={()=>{setTask('next');setOpen(null)}}>Switch task</button><div className="transcript"><div className="transcript__inner">{toolStacks(messages,new Set()).map(e=>e.kind==='stack'?<ToolActivityLine key={e.messages[0].id} messages={e.messages} onOpen={()=>setOpen(e.messages.at(-1).id)}/>:<p key={e.message.id}>Failed action remains visible</p>)}</div></div>{open&&<ToolOutline key={task} agentName="Test agent" messages={messages} focusId={open} onClose={()=>setOpen(null)}/>}</section>;
    }
    createRoot(document.getElementById('root')).render(<Fixture/>);
  `, resolveDir: cwd, loader:'tsx'}, outfile:path.join(dir,'fixture.js'), bundle:true, platform:'browser', format:'iife', jsx:'automatic'});
  const css = ['tokens.css','app.css'].map(f=>fs.readFileSync(path.join(cwd,'src/renderer/styles',f),'utf8')).join('\n');
  fs.writeFileSync(path.join(dir,'fixture.html'), '<!doctype html><meta charset="utf-8"><style>'+css+'</style><div id="root"></div><script src="fixture.js"></script>');
  fs.writeFileSync(path.join(dir,'main.cjs'), `const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:1055,height:800,webPreferences:{contextIsolation:true}});w.loadFile(${JSON.stringify(path.join(dir,'fixture.html'))});});app.on('window-all-closed',()=>app.quit());`);
  const browser = process.env.RELAY_UI_BROWSER;
  const launchArgs = ['--user-data-dir='+path.join(dir,'profile'),'--remote-debugging-port=0','--remote-debugging-address=127.0.0.1'];
  child=spawn(browser || path.join(cwd,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron'), browser ? [...launchArgs,'--headless=new','--no-first-run','--no-default-browser-check',require('node:url').pathToFileURL(path.join(dir,'fixture.html')).href] : [path.join(dir,'main.cjs'),...launchArgs],{cwd,env:{...process.env,ELECTRON_RUN_AS_NODE:''},stdio:['ignore','ignore','pipe']});
  child.stderr.on('data',b=>diagnostics=(diagnostics+b).slice(-3000));
  const port=await wait(()=>{if(child.exitCode!==null)throw Error(diagnostics);return Number(fs.readFileSync(path.join(dir,'profile','DevToolsActivePort'),'utf8').split('\n')[0])},'isolated Electron CDP');
  const target=await wait(async()=>{const targets=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());return targets.find(t=>t.type==='page'&&t.url.endsWith('fixture.html'))},'fixture page');
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
  let id=0;const pending=new Map();
  ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const key=++id;pending.set(key,{resolve,reject});ws.send(JSON.stringify({id:key,method,params}))});
  const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||'Evaluation failed');return r.result.value};
  const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await wait(()=>evaluate('Boolean(document.querySelector(".tool-activity__link"))'),'activity line');
  assert.equal(await evaluate('document.querySelectorAll(".tool-activity__link").length'),1,'running and completed actions share a compact line');
  assert.equal(await evaluate('Boolean(document.querySelector(".tool-deck"))'),false);
  assert.equal(await evaluate('document.querySelectorAll(".transcript__inner > p").length'),0,'saved notices create no transcript rows');
  await evaluate('document.querySelector(".tool-activity__link").focus()');await click('.tool-activity__link');
  await wait(()=>evaluate('document.querySelectorAll(".tool-outline__row").length===3'),'outline rows');
  assert.equal(await evaluate('document.activeElement.className'),'tool-outline__close');
  assert.equal(await evaluate('document.querySelectorAll(".tool-outline [aria-label=Running]").length'),1);
  const normal=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(dir,'normal.png'),Buffer.from(normal.data,'base64'));
  await click('[data-tool-id="tool-2"] summary');
  await evaluate('window.fixture.complete()');
  await wait(()=>evaluate('document.querySelector("[data-tool-id=tool-2] .tool-outline__detail").textContent.includes("BUILD PASSED")'),'live output');
  assert.equal(await evaluate('document.querySelector("[data-tool-id=tool-2] details").open'),true,'completion preserves expanded state');
  await evaluate('window.fixture.append()');
  await wait(()=>evaluate('Boolean(document.querySelector("[data-tool-id=tool-3]"))'),'new call');
  assert.equal(await evaluate('document.querySelectorAll(".tool-outline [aria-label=Failed]").length'),1);
  await click('[data-tool-id="tool-3"] summary');
  assert.ok(await evaluate('document.querySelector("[data-tool-id=tool-3] .tool-outline__detail").textContent.includes("FAILED EXAMPLE")'));
  await evaluate('document.querySelector(".tool-outline__close").focus();document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await wait(()=>evaluate('!document.querySelector(".tool-outline")'),'Escape closes');
  assert.equal(await evaluate('document.activeElement.className'),'tool-activity__link','closing restores trigger focus');
  await click('.tool-activity__link');
  await send('Emulation.setDeviceMetricsOverride',{width:360,height:760,deviceScaleFactor:1,mobile:false});
  await delay(100);
  assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true,'narrow layout does not overflow');
  assert.equal(await evaluate('document.querySelector(".tool-outline").getBoundingClientRect().right<=innerWidth'),true);
  const shot=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(dir,'narrow.png'),Buffer.from(shot.data,'base64'));
  await send('Emulation.setDeviceMetricsOverride',{width:1055,height:800,deviceScaleFactor:1,mobile:false});
  await evaluate('window.fixture.long()');await wait(()=>evaluate('document.querySelectorAll(".tool-outline__row").length===154'),'long outline');
  await evaluate('document.querySelector(".tool-outline__list").scrollTop=0');await delay(100);
  await evaluate('window.fixture.append()');await delay(100);
  assert.equal(await evaluate('document.querySelector(".tool-outline__list").scrollTop'),0,'new activity respects the reader scrolling up');
  await click('#switch');await wait(()=>evaluate('!document.querySelector(".tool-outline")'),'task switch closes outline');
  console.log('PASS: compact live grouping, outline status/details, live output, stable expansion, Escape/focus, narrow layout, scroll preservation, task switching.');
  console.log('Isolated fixture and screenshot: '+dir);
}
main().catch(e=>{console.error(e);console.error(diagnostics);process.exitCode=1}).finally(async()=>{ws?.close();if(child&&child.exitCode===null){child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('close',r)),delay(3000)]);if(child.exitCode===null)child.kill('SIGKILL')}});
