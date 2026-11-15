// Isolated Electron acceptance test. All agent responses are scripted; native toasts are intercepted.
const fs=require('node:fs'), path=require('node:path'), net=require('node:net'), assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const cwd=path.resolve(__dirname,'..');
const captures=path.resolve(cwd,'scratch','captures'); // screenshots stay inside the repo (gitignored)
fs.mkdirSync(captures,{recursive:true});
const scratch=path.join(cwd,'scratch');
fs.mkdirSync(scratch,{recursive:true}); fs.mkdirSync(captures,{recursive:true});
const profile=fs.mkdtempSync(path.join(scratch,'notifications-ui-'));
let electron, ws;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,description) { for(let i=0;i<100;i++) { try { const r=await fn(); if(r) return r; }catch{} await delay(100); } throw Error('Timed out: '+description); }
async function main() {
  // Real coordinator/MCP/approvals, with only the Codex runtime replaced by an offline peer fixture.
  const fixtureMain=path.join(cwd,'dist','main','notifications-ui-fixture.cjs');
  await require('esbuild').build({entryPoints:[path.join(cwd,'src/main/main.ts')],outfile:fixtureMain,bundle:true,platform:'node',format:'cjs',packages:'external',plugins:[{name:'notification-fixture',setup(b){
    b.onLoad({filter:/[\\/]src[\\/]main[\\/]main\.ts$/},args=>({contents:fs.readFileSync(args.path,'utf8')
      .replace("import fs from 'node:fs';", "import fs from 'node:fs';\nimport {EventEmitter} from 'node:events';\nconst fixtureAlerts=[]; class FixtureNotification extends EventEmitter { constructor(options){super();this.options=options;} show(){fixtureAlerts.push(this);} }")
      .replace('  ensureStartMenuShortcut();','')
      .replace(/  coordinator = new Coordinator\((.*)\);/,'  coordinator = new Coordinator($1); globalThis.__fixtureCoordinator = coordinator;')
      .replace('  revealWindow(win);','')
      .replace('  guardWidgetFrames(win.webContents);','  win.isFocused = () => globalThis.__fixtureFocused !== false;\n  guardWidgetFrames(win.webContents);')
      .replace("handle('getState', () => coordinator.state)","handle('getState', () => ({...coordinator.state, fixtureAlerts:fixtureAlerts.map(n=>n.options)}))")
      .replace("handle('updateSettings', patch => {", "handle('updateSettings', patch => { if ('fixtureFocus' in patch) {globalThis.__fixtureFocused=patch.fixtureFocus;return;} if (patch.fixtureClick) {fixtureAlerts.at(-1)?.emit('click');return;}")
      .replace('!Notification.isSupported()','!true').replace('new Notification({','new FixtureNotification({'),resolveDir:path.dirname(args.path),loader:'ts'}));
  }},{name:'peer-runtime',setup(b){
    b.onResolve({filter:/^\.\/adapters\/codex$/},()=>({path:'codex',namespace:'peer-runtime'}));
    b.onLoad({filter:/.*/,namespace:'peer-runtime'},()=>({contents:`
      const adapter={run:async ctx=>{
        const ok=await ctx.requestApproval({title:ctx.bot.name+' wants to run a command',detail:'Allow this offline peer action?'});
        ctx.emit({type:'text-delta',text:ok?'PEER_ALLOWED_REPLY':'PEER_DECLINED_REPLY'}); if(ok)globalThis.__fixtureCoordinator.notifyUser(ctx.bot.id,'Fixture ping');
      }};
      export const codexAdapter=adapter,codexChatAdapter=adapter;
      export const detectCodex=async()=>({available:true});
      export const readOpenAIAccount=async()=>({signedIn:false}),signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{},closeCodexServers=()=>{};
    `,loader:'js'}));
  }}]});
  await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',reject);probe.listen(9249,'127.0.0.1',()=>probe.close(resolve));});
  const base=path.join(profile,'relay');
  fs.mkdirSync(path.join(base,'skills'),{recursive:true});
  fs.writeFileSync(path.join(base,'skills','sources.json'),JSON.stringify(['anthropic','openai'].map(id=>({id,builtIn:true,commit:'offline-fixture'}))));
  fs.writeFileSync(path.join(base,'state.json'),JSON.stringify({
    bots:[{id:'viewer-agent',name:'Viewer',label:'',avatar:{shape:'hex',color:'blue'},runtime:'codex',skills:[],status:'idle',createdAt:2,lastActivityAt:2},
      {id:'other-agent',name:'Other Agent',label:'',avatar:{shape:'square',color:'yellow'},runtime:'codex',skills:[],status:'idle',createdAt:1,lastActivityAt:1}],
    messages:{'viewer-agent':[],'other-agent':[]},
    settings:{onboarded:true,primaryIntroSeen:true,notificationSound:false,userName:'Test',spellcheck:false}
  }));
  async function launch() {
    electron=spawn(path.join(cwd,'node_modules','electron','dist','electron.exe'),[fixtureMain,'--user-data-dir='+profile,'--remote-debugging-port=9249','--remote-debugging-address=127.0.0.1'],{cwd,windowsHide:true,stdio:'ignore',env:{...process.env,RELAY_RENDERER:'legacy'}});
    electron.on('error',e=>{throw e});
    const target=await wait(async()=>{const list=await(await fetch('http://127.0.0.1:9249/json/list')).json();return list.find(x=>x.type==='page'&&x.url.includes('/dist/renderer/index.html'));},'test renderer');
    ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
    let id=0;const pending=new Map();
    ws.onmessage=e=>{const m=JSON.parse(e.data);const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}};
    global.send=(method,params={})=>new Promise((resolve,reject)=>{const i=++id;pending.set(i,{resolve,reject});ws.send(JSON.stringify({id:i,method,params}))});
    await wait(()=>evaluate('Boolean(window.relay && document.querySelector(".header-pill"))'),'Relay ready');
    const state=await evaluate('window.relay.getState()');
    assert.equal(state.bots[0].id,'viewer-agent','Must only drive our isolated profile');
  }
  global.evaluate=async expression=>{
    const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||'Evaluation failed');
    return r.result.value;
  };
  const click=selector=>evaluate('(()=>{const el=document.querySelector('+JSON.stringify(selector)+');if(!el)throw Error("Missing "+'+JSON.stringify(selector)+');el.click();return true})()');
  async function capture(label) {
    await delay(250);
    // Hidden/background Electron windows can throttle animation clocks; capture settled dialogs.
    await evaluate('document.querySelectorAll(".scrim,.modal,.notifications-dropdown").forEach(el=>el.getAnimations().forEach(a=>a.finish()))');
    const image=await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(captures,label+'.png'),Buffer.from(image.data,'base64'));
    fs.writeFileSync(path.join(captures,label+'.html'),await evaluate('document.documentElement.outerHTML'));
    const metrics=await evaluate('({font:getComputedStyle(document.body).fontFamily,viewport:[innerWidth,innerHeight],overflow:document.documentElement.scrollWidth>innerWidth})');
    fs.writeFileSync(path.join(captures,label+'.json'),JSON.stringify(metrics,null,2)); assert.equal(metrics.overflow,false);
  }
  async function close() {const exited=new Promise(r=>electron.once('exit',r)); await Promise.race([send('Browser.close').catch(()=>{}),delay(1500)]); await Promise.race([exited,delay(5000)]);ws.close();}
  await launch();
  const state=()=>evaluate('window.relay.getState()');
  await evaluate('window.__notificationAlerts=0; window.relay.onEvent(e=>{if(e.type==="notification-alert")window.__notificationAlerts++})');
  const clickIn=(scope,text)=>evaluate('(()=>{const b=[...document.querySelectorAll('+JSON.stringify(scope+' button')+')].find(b=>(b.textContent.trim()||b.getAttribute("aria-label"))==='+JSON.stringify(text)+');if(!b)throw Error("Missing button");b.click()})()');
  const clickText=text=>clickIn('.notifications-dropdown',text), clickModal=text=>clickIn('.approval-modal',text);
  const modalOpen=()=>evaluate('!!document.querySelector(".approval-modal")');
  const start=()=>evaluate('void window.relay.sendPrompt("other-agent","Offline approval")');
  const pending=async()=>{const s=await state();return s.notifications.findLast(n=>n.approval?.status==='pending')};
  await start(); await wait(pending,'pending approval');
  assert.equal((await state()).fixtureAlerts.length,0,'focused Relay is quiet');
  assert.equal(await evaluate('window.__notificationAlerts'),0);
  await wait(modalOpen,'approval opens the modal');
  assert.equal(await evaluate('document.querySelectorAll(".approval-stack__ghost").length'),0,'a single request has no stack');
  await capture('notifications-00-modal');
  await clickModal('Close, decide later');await wait(async()=>!(await modalOpen()),'Later closes the modal');
  await wait(()=>evaluate('document.querySelector(".notification-badge")?.textContent==="1"'),'badge');
  await click('.notification-bell:not(.tickets-button)');
  assert.equal(await evaluate('document.querySelectorAll(".notification-row").length'),1);
  assert.equal(await evaluate('document.querySelectorAll(".notification-row > .pill-button").length'),0,'pending cannot dismiss');
  await capture('notifications-00-pending');
  await click('.notification-item');await wait(()=>evaluate('!!document.querySelector(".notifications-dropdown .request-panel")'),'review');
  await wait(async()=>(await state()).notifications[0].readAt,'read persisted');
  assert.equal(await evaluate('document.querySelector(".notification-badge")'),null);
  await capture('notifications-01-approval');
  await clickText('Approve');await wait(async()=>!(await pending()),'approved');
  assert.equal((await state()).notifications[0].approval.status,'approved');
  assert.ok((await state()).notifications[0].dismissedAt,'approved requests leave the inbox');
  await wait(()=>evaluate('!document.querySelector(".notifications-dropdown .request-panel") && document.querySelectorAll(".notification-row").length===1'),'answering returns to the inbox; only the ping remains');
  await capture('notifications-02-inbox');
  await clickText('Close');

  // Two requests at once: the oldest in front, one card peeking behind; answering it brings the next forward.
  await evaluate('void window.relay.sendPrompt("viewer-agent","First approval")');
  await wait(modalOpen,'first stacked request');
  await start();
  await wait(()=>evaluate('document.querySelectorAll(".approval-stack__ghost").length===1'),'stacked requests');
  assert.match(await evaluate('document.querySelector(".approval-modal .request-panel__meta").textContent'),/1 of 2/);
  assert.match(await evaluate('document.querySelector(".approval-modal .request-panel__title").textContent'),/^Viewer/,'oldest request in front');
  await capture('notifications-02-stack');
  await clickModal('Approve');
  await wait(()=>evaluate('/^Other Agent/.test(document.querySelector(".approval-modal .request-panel__title")?.textContent)'),'next request comes forward');
  assert.equal(await evaluate('document.querySelectorAll(".approval-stack__ghost").length'),0);
  await clickModal('Approve');await wait(async()=>!(await modalOpen()),'queue empties');
  await wait(async()=>!(await pending()),'both approved');

  await evaluate('window.relay.updateSettings({fixtureFocus:false})');
  await start();await wait(pending,'second approval');
  assert.equal((await state()).fixtureAlerts.length,1,'unfocused approval desktop alert');
  await wait(()=>evaluate('window.__notificationAlerts===1'),'background chime event');
  await wait(modalOpen,'second approval modal');
  await clickModal('Close, decide later');await wait(async()=>!(await modalOpen()),'set aside');
  await evaluate('window.relay.updateSettings({fixtureClick:true})');
  await wait(modalOpen,'toast brings the request back to the modal');
  assert.equal(await evaluate('document.querySelector(".notifications-dropdown")'),null,'pending approvals open in the modal, not the inbox');
  await clickModal('Reject');await wait(async()=>!(await pending()),'rejected');
  await wait(async()=>!(await modalOpen()),'modal closes after answering');
  const denied=(await state()).notifications.find(n=>n.approval?.status==='denied'); assert.ok(denied);
  assert.ok(denied.dismissedAt,'rejected requests leave the inbox');
  await click('.notification-bell:not(.tickets-button)');
  assert.equal(await evaluate('document.querySelectorAll(".notification-row .notification-status").length'),0,'no answered requests listed');
  await click('.notification-row .notification-item');
  await wait(()=>evaluate('!!document.querySelector(".notifications-dropdown .request-panel")'),'review ping');
  await clickText('Dismiss');await wait(()=>evaluate('!document.querySelector(".notifications-dropdown .request-panel")'),'dismiss returns to inbox');
  await clickText('Close');

  await start();await wait(pending,'restart pending');await wait(modalOpen,'restart modal');
  await close();await launch();
  const restored=await state();
  assert.equal(restored.notifications.filter(n=>n.approval?.status==='pending').length,0);
  assert.ok(restored.notifications.some(n=>n.approval?.status==='expired'));
  assert.ok(restored.notifications.find(n=>n.id===denied.id).dismissedAt);
  assert.ok(restored.notifications.some(n=>n.readAt));
  await click('.notification-bell:not(.tickets-button)');await clickText('Mark all read');
  await wait(()=>evaluate('!document.querySelector(".notification-badge")'),'all read');
  await send('Emulation.setDeviceMetricsOverride',{width:720,height:520,deviceScaleFactor:1,mobile:false});
  await capture('notifications-03-small');
  assert.equal(await evaluate('document.querySelector(".notifications-dropdown").getBoundingClientRect().bottom <= innerHeight'),true);
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await wait(()=>evaluate('!document.querySelector(".notifications-dropdown")'),'Escape closes inbox');
  assert.equal(await evaluate('document.activeElement.matches(".notification-bell:not(.tickets-button)")'),true);
  await close();
  console.log('Verified approval modal and stack, approved requests leaving the inbox, bell badge, quick approve/reject, ping inbox, read and dismiss state, desktop focus gating and click routing, restart expiry/history, small window and keyboard close. No vendor calls.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{if(ws)ws.close();if(electron&&electron.exitCode===null)electron.kill();});
