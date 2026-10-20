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
      .replace('  coordinator = new Coordinator();','  coordinator = new Coordinator(); globalThis.__fixtureCoordinator = coordinator;')
      .replace('    width: 1055,','    show: false, width: 1055,')
      .replace('  guardWidgetFrames(win.webContents);','  win.isFocused = () => globalThis.__fixtureFocused !== false;\n  guardWidgetFrames(win.webContents);')
      .replace("handle('getState', () => coordinator.state)","handle('getState', () => ({...coordinator.state, fixtureAlerts:fixtureAlerts.map(n=>n.options)}))")
      .replace("handle('updateSettings', patch => coordinator.updateSettings(patch))", "handle('updateSettings', patch => { if ('fixtureFocus' in patch) {globalThis.__fixtureFocused=patch.fixtureFocus;return;} if (patch.fixtureClick) {fixtureAlerts.at(-1)?.emit('click');return;} return coordinator.updateSettings(patch);})")
      .replace('!Notification.isSupported()','!true').replace('new Notification({','new FixtureNotification({'),resolveDir:path.dirname(args.path),loader:'ts'}));
  }},{name:'peer-runtime',setup(b){
    b.onResolve({filter:/^\.\/adapters\/codex$/},()=>({path:'codex',namespace:'peer-runtime'}));
    b.onLoad({filter:/.*/,namespace:'peer-runtime'},()=>({contents:`
      const adapter={run:async ctx=>{
        const ok=await ctx.requestApproval({title:ctx.bot.name+' wants to run a command to check the notification layout with a long request and verify that all of its text remains readable',detail:'Allow this offline peer action?'});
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
    electron=spawn(path.join(cwd,'node_modules','electron','dist','electron.exe'),[fixtureMain,'--user-data-dir='+profile,'--remote-debugging-port=9249','--remote-debugging-address=127.0.0.1'],{cwd,windowsHide:true,stdio:'ignore'});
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
  async function capture(label, allowAppOverflow=false) {
    await delay(250);
    // Hidden/background Electron windows can throttle animation clocks; capture settled dialogs.
    await evaluate('document.querySelectorAll(".scrim,.modal,.notifications-dropdown").forEach(el=>el.getAnimations().forEach(a=>a.finish()))');
    const image=await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(captures,label+'.png'),Buffer.from(image.data,'base64'));
    fs.writeFileSync(path.join(captures,label+'.html'),await evaluate('document.documentElement.outerHTML'));
    const metrics=await evaluate('({font:getComputedStyle(document.body).fontFamily,viewport:[innerWidth,innerHeight],overflow:document.documentElement.scrollWidth>innerWidth})');
    fs.writeFileSync(path.join(captures,label+'.json'),JSON.stringify(metrics,null,2));
    if(!allowAppOverflow) assert.equal(metrics.overflow,false);
    assert.equal(await evaluate('(()=>{const p=document.querySelector(".notifications-dropdown");const r=p.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&p.scrollWidth<=p.clientWidth})()'),true,'notification surface fits viewport');
  }
  async function close() {const exited=new Promise(r=>electron.once('exit',r)); await Promise.race([send('Browser.close').catch(()=>{}),delay(1500)]); await Promise.race([exited,delay(5000)]);ws.close();}
  await launch();
  const state=()=>evaluate('window.relay.getState()');
  await evaluate('window.__notificationAlerts=0; window.relay.onEvent(e=>{if(e.type==="notification-alert")window.__notificationAlerts++})');
  const clickText=text=>evaluate('(()=>{const b=[...document.querySelectorAll(".notifications-dropdown button")].find(b=>(b.textContent.trim()||b.getAttribute("aria-label"))==='+JSON.stringify(text)+');if(!b)throw Error("Missing button");b.click()})()');
  const start=()=>evaluate('void window.relay.sendPrompt("other-agent","Offline approval")');
  const pending=async()=>{const s=await state();return s.notifications.findLast(n=>n.approval?.status==='pending')};
  await start(); await wait(pending,'pending approval');
  assert.equal((await state()).fixtureAlerts.length,0,'focused Relay is quiet');
  assert.equal(await evaluate('window.__notificationAlerts'),0);
  await wait(()=>evaluate('document.querySelector(".notification-badge")?.textContent==="1"'),'badge');
  await click('.notification-bell');
  assert.equal(await evaluate('document.querySelectorAll(".notification-row").length'),1);
  assert.equal(await evaluate('document.querySelectorAll(".notification-row > .pill-button").length'),0,'pending cannot dismiss');
  assert.equal(await evaluate('document.querySelectorAll(".notification-row .notification-dismiss").length'),0,'pending cannot dismiss');
  assert.equal(await evaluate('[...document.querySelectorAll(".notification-row__actions button")].map(b=>b.textContent).join(",")'),'Approve,Reject');
  await capture('notifications-00-pending');
  assert.equal(await evaluate('(()=>{const p=document.querySelector(".notifications-dropdown"),r=p.getBoundingClientRect(),a=document.querySelector(".notification-bell").getBoundingClientRect();return r.width<=380&&Math.abs(r.top-a.bottom-8)<1&&Math.abs(r.left-Math.max(8,Math.min(a.right-r.width,innerWidth-r.width-8)))<1})()'),true,'compact dropdown stays anchored to the bell');
  assert.equal(await evaluate('(()=>{const t=document.querySelector(".notification-item__title");return t.offsetHeight>parseFloat(getComputedStyle(t).lineHeight)&&t.scrollWidth<=t.clientWidth})()'),true,'long notice wraps without clipping');
  await click('.notification-item');await wait(()=>evaluate('!!document.querySelector(".notification-review")'),'review');
  await wait(async()=>(await state()).notifications[0].readAt,'read persisted');
  assert.equal(await evaluate('document.querySelector(".notification-badge")'),null);
  await capture('notifications-01-approval');
  assert.equal(await evaluate('(()=>{const p=document.querySelector(".notifications-modal"),r=p.getBoundingClientRect();return p.getAttribute("aria-modal")==="true"&&Math.abs(r.left+r.width/2-innerWidth/2)<1&&Math.abs(r.top+r.height/2-innerHeight/2)<1})()'),true,'request modal is centered');
  assert.equal(await evaluate('document.querySelectorAll(".notification-review .question-card, .notification-review .msg").length'),0,'no nested cards');
  await evaluate('document.querySelector(".notification-review__actions button:last-child").focus();document.dispatchEvent(new KeyboardEvent("keydown",{key:"Tab",bubbles:true,cancelable:true}))');
  assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'),'Close','modal traps keyboard focus');
  await clickText('Close');await click('.notification-bell');
  await clickText('Approve');await wait(async()=>!(await pending()),'approved inline');
  assert.equal((await state()).notifications[0].approval.status,'approved');
  await wait(()=>evaluate('document.querySelectorAll(".notification-row").length===1'),'only ping remains');
  await capture('notifications-02-inbox');
  await clickText('Close');

  await evaluate('window.relay.updateSettings({fixtureFocus:false})');
  await start();await wait(pending,'second approval');
  assert.equal((await state()).fixtureAlerts.length,1,'unfocused approval desktop alert');
  await wait(()=>evaluate('window.__notificationAlerts===1'),'background chime event');
  await evaluate('window.relay.updateSettings({fixtureClick:true})');
  await wait(()=>evaluate('!!document.querySelector(".notification-review")'),'toast opens review');
  await clickText('Reject');await wait(async()=>!(await pending()),'rejected');
  const denied=(await state()).notifications.find(n=>n.approval?.status==='denied'); assert.ok(denied);
  await wait(()=>evaluate('!document.querySelector(".notification-review")'),'resolved review returns to inbox');
  assert.equal(await evaluate('document.querySelectorAll(".notification-row.is-pending").length'),0);
  await clickText('Close');

  await start();await wait(pending,'inline rejection pending');
  await click('.notification-bell');await clickText('Reject');
  await wait(()=>evaluate('document.querySelectorAll(".notification-row.is-pending").length===0'),'inline rejection disappears');
  await start();await wait(pending,'chat resolution pending');
  await evaluate('(async()=>{const s=await window.relay.getState();const n=s.notifications.find(n=>n.approval?.status==="pending");await window.relay.respondApproval(n.botId,n.approval.requestId,true)})()');
  await wait(()=>evaluate('document.querySelectorAll(".notification-row.is-pending").length===0'),'approval resolved elsewhere disappears');
  await clickText('Close');

  await start();await wait(pending,'restart pending');
  await close();await launch();
  const restored=await state();
  assert.equal(restored.notifications.filter(n=>n.approval?.status==='pending').length,0);
  assert.ok(restored.notifications.some(n=>n.approval?.status==='expired'));
  assert.equal(restored.notifications.find(n=>n.id===denied.id).approval.status,'denied','resolved history persists');
  assert.ok(restored.notifications.some(n=>n.readAt));
  await click('.notification-bell');await clickText('Mark all read');
  assert.equal(await evaluate('document.querySelectorAll(".notification-row").length'),restored.notifications.filter(n=>!n.dismissedAt&&!n.approval).length,'resolved approvals stay hidden after restart');
  await wait(()=>evaluate('!document.querySelector(".notification-badge")'),'all read');
  await send('Emulation.setDeviceMetricsOverride',{width:720,height:520,deviceScaleFactor:1,mobile:false});
  await capture('notifications-03-small');
  assert.equal(await evaluate('document.querySelector(".notifications-dropdown").getBoundingClientRect().bottom <= innerHeight'),true);
  await start();await wait(pending,'small window approval');
  await send('Emulation.setDeviceMetricsOverride',{width:360,height:520,deviceScaleFactor:1,mobile:false});
  await capture('notifications-04-narrow',true); // The full app has a minimum width; verify the notification surface independently.
  assert.equal(await evaluate('(()=>{const row=document.querySelector(".notification-row.is-pending");const title=row.querySelector(".notification-item__title").getBoundingClientRect();return [...row.querySelectorAll(".notification-row__actions button")].every(b=>{const r=b.getBoundingClientRect();return r.left>=title.right&&r.right<=innerWidth&&Math.abs((r.top+r.bottom)/2-(title.top+9))<2})})()'),true,'actions stay beside the first line of a wrapped notice');
  await click('.notification-row.is-pending .notification-item');
  await capture('notifications-05-narrow-modal',true);
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await wait(()=>evaluate('!document.querySelector(".notifications-dropdown")'),'Escape closes inbox');
  assert.equal(await evaluate('document.activeElement.classList.contains("notification-bell")'),true);
  await close();
  console.log('Verified inline approve/reject, resolution from chat, resolved-item removal, centered modal without nested cards, modal focus trapping, ping inbox, desktop focus gating and click routing, restart history, narrow layout and keyboard close. No vendor calls.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{if(ws)ws.close();if(electron&&electron.exitCode===null)electron.kill();});
