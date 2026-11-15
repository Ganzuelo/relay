// Isolated Electron acceptance test. All model responses come from a loopback fixture.
const fs=require('node:fs'), path=require('node:path'), http=require('node:http'), net=require('node:net'), assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const cwd=path.resolve(__dirname,'..');
const captures=path.resolve(cwd,'scratch','captures'); // screenshots stay inside the repo (gitignored)
fs.mkdirSync(captures,{recursive:true});
const scratch=path.join(cwd,'scratch');
fs.mkdirSync(scratch,{recursive:true}); fs.mkdirSync(captures,{recursive:true});
const profile=fs.mkdtempSync(path.join(scratch,'queue-ui-'));
const requests=[]; const held=[]; let electron, ws, server;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,description) { for(let i=0;i<100;i++) { try { const r=await fn(); if(r) return r; }catch{} await delay(100); } throw Error('Timed out: '+description); }
async function main() {
  // Real coordinator/MCP/approvals, with only the Codex runtime replaced by an offline peer fixture.
  const fixtureMain=path.join(cwd,'dist','main','queue-ui-fixture.cjs');
  await require('esbuild').build({entryPoints:[path.join(cwd,'src/main/main.ts')],outfile:fixtureMain,bundle:true,platform:'node',format:'cjs',packages:'external',plugins:[{name:'peer-runtime',setup(b){
    b.onResolve({filter:/^\.\/adapters\/codex$/},()=>({path:'codex',namespace:'peer-runtime'}));
    b.onLoad({filter:/.*/,namespace:'peer-runtime'},()=>({contents:`
      const adapter={run:async ctx=>{
        ctx.emit({type:'text-delta',text:'PRIVATE_PEER_DRAFT'});ctx.emit({type:'text-break'});
        ctx.emit({type:'tool',id:'peer-read',name:'Read',detail:'PRIVATE_PEER_TOOL',status:'done',output:'PRIVATE_PEER_OUTPUT'});
        const ok=await ctx.requestApproval({title:'Peer fixture approval',detail:'Allow this offline peer action?'});
        ctx.emit({type:'text-delta',text:ok?'PEER_ALLOWED_REPLY':'PEER_DECLINED_REPLY'});
      }};
      export const codexAdapter=adapter,codexChatAdapter=adapter;
      export const detectCodex=async()=>({available:true});
      export const readOpenAIAccount=async()=>({signedIn:false}),signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{},closeCodexServers=()=>{};
    `,loader:'js'}));
  }}]});
  await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',reject);probe.listen(9237,'127.0.0.1',()=>probe.close(resolve));});
  server=http.createServer(async(req,res)=>{
    if(req.method==='GET'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:[{id:'offline-fixture'}]}));return;}
    let body='';for await(const c of req)body+=c;
    const payload=JSON.parse(body||'{}');requests.push(payload);
    const reply=()=>{res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: '+JSON.stringify({type:'response.output_text.delta',delta:'QUEUE_UI_OK'})+'\n\ndata: [DONE]\n\n');};
    if(requests.length===1)held.push(reply);else reply();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base=path.join(profile,'relay');
  const skill=(id)=>({id,name:id,description:'Offline fixture for role inheritance.',origin:'folder',status:'active',hasScripts:false,installedAt:1,version:1});
  const skills=[skill('manual-checklist'),skill('review-checklist')];
  fs.mkdirSync(path.join(base,'skills'),{recursive:true});
  for(const s of skills) {
    const folder=path.join(base,'skills','library',s.id);fs.mkdirSync(folder,{recursive:true});
    fs.writeFileSync(path.join(folder,'SKILL.md'),'---\nname: '+s.name+'\ndescription: '+s.description+'\n---\n\nCheck the result.');
  }
  fs.writeFileSync(path.join(base,'skills','index.json'),JSON.stringify(skills));
  fs.writeFileSync(path.join(base,'skills','sources.json'),JSON.stringify(['anthropic','openai'].map(id=>({id,builtIn:true,commit:'offline-fixture'}))));
  fs.writeFileSync(path.join(base,'state.json'),JSON.stringify({
    bots:[{id:'roles-test-agent',name:'Roles Test Agent',label:'',avatar:{shape:'hex',color:'blue'},runtime:'openai',instructions:'Agent addition: be concise.',skills:['manual-checklist'],status:'idle',unread:false,createdAt:Date.now(),lastActivityAt:Date.now()},{id:'other-agent',name:'Other Agent',label:'',avatar:{shape:'square',color:'yellow'},runtime:'codex',skills:[],status:'idle',unread:false,createdAt:1,lastActivityAt:1}],
    messages:{'roles-test-agent':Array.from({length:40},(_,i)=>({id:'seed-'+i,botId:'roles-test-agent',role:i===6?'agent':i===5?'user':'assistant',text:i===5?'@Other Agent can you double-check this?':('Reader anchor '+i+' retains its position. ').repeat(25),...(i===5?{mentions:[{id:'other-agent',name:'Other Agent'}]}:{}),createdAt:i+1,...(i===6?{exchange:{agent:{id:'other-agent',name:'Other Agent'},request:'Read this earlier exchange. '.repeat(20),reply:'An offline reply. '.repeat(40),status:'done',initiatedBy:'user'}}:{})})),'other-agent':[]},
    providers:{openai:{kind:'openai',authMode:'apiKey',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',defaultModel:'offline-fixture',hasKey:false,status:'unconfigured'}},
    settings:{onboarded:true,primaryIntroSeen:true,notificationSound:false,userName:'Test',skillAutonomy:'suggest',accent:'bot',spellcheck:false}
  }));
  const seeded=JSON.parse(fs.readFileSync(path.join(base,'state.json'),'utf8'));
  seeded.messages['other-agent']=[
    {id:'legacy-incoming',botId:'other-agent',role:'user',text:seeded.messages['roles-test-agent'][6].exchange.request,fromAgent:{id:'roles-test-agent',name:'Roles Test Agent'},createdAt:8},
    {id:'legacy-reply',botId:'other-agent',role:'assistant',text:'LEGACY_PRIVATE_REPLY',runId:'legacy-run',createdAt:9},
    {id:'legacy-tool',botId:'other-agent',role:'tool',text:'',runId:'legacy-run',tool:{name:'Read',detail:'LEGACY_PRIVATE_TOOL',status:'done'},createdAt:10},
  ];
  fs.writeFileSync(path.join(base,'state.json'),JSON.stringify(seeded));
  async function launch() {
    electron=spawn(path.join(cwd,'node_modules','electron','dist',process.platform==='win32'?'electron.exe':'electron'),[fixtureMain,...(process.platform==='linux'?['--no-sandbox']:[]),'--user-data-dir='+profile,'--remote-debugging-port=9237','--remote-debugging-address=127.0.0.1'],{cwd,windowsHide:true,stdio:'ignore',env:{...process.env,RELAY_RENDERER:'legacy'}});
    electron.on('error',e=>{throw e});
    const target=await wait(async()=>{const list=await(await fetch('http://127.0.0.1:9237/json/list')).json();return list.find(x=>x.type==='page'&&x.url.includes('/dist/renderer/index.html'));},'test renderer');
    ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
    let id=0;const pending=new Map();
    ws.onmessage=e=>{const m=JSON.parse(e.data);const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}};
    global.send=(method,params={})=>new Promise((resolve,reject)=>{const i=++id;pending.set(i,{resolve,reject});ws.send(JSON.stringify({id:i,method,params}))});
    await wait(()=>evaluate('Boolean(window.relay && document.querySelector(".header-pill"))'),'Relay ready');
    const state=await evaluate('window.relay.getState()');
    assert.equal(state.bots[0].id,'roles-test-agent','Must only drive our isolated profile');
  }
  global.evaluate=async expression=>{
    const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||'Evaluation failed');
    return r.result.value;
  };
  const click=selector=>evaluate('(()=>{const el=document.querySelector('+JSON.stringify(selector)+');if(!el)throw Error("Missing "+'+JSON.stringify(selector)+');el.click();return true})()');
  const input=async(selector,value)=>{
    await wait(()=>evaluate('!!document.querySelector('+JSON.stringify(selector)+')'),'input '+selector);
    return evaluate('(()=>{const el=document.querySelector('+JSON.stringify(selector)+'); const proto=el.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(el,'+JSON.stringify(value)+');el.dispatchEvent(new Event("input",{bubbles:true}));})()');
  };
  async function capture(label) {
    await delay(250);
    // Hidden/background Electron windows can throttle animation clocks; capture settled dialogs.
    await evaluate('document.querySelectorAll(".scrim,.modal").forEach(el=>el.getAnimations().forEach(a=>a.finish()))');
    const image=await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(captures,label+'.png'),Buffer.from(image.data,'base64'));
    fs.writeFileSync(path.join(captures,label+'.html'),await evaluate('document.documentElement.outerHTML'));
    const metrics=await evaluate('({font:getComputedStyle(document.body).fontFamily,viewport:[innerWidth,innerHeight],overflow:document.documentElement.scrollWidth>innerWidth})');
    fs.writeFileSync(path.join(captures,label+'.json'),JSON.stringify(metrics,null,2)); assert.equal(metrics.overflow,false);
  }
  async function close() {const exited=new Promise(r=>electron.once('exit',r)); await Promise.race([send('Browser.close').catch(()=>{}),delay(1500)]); await Promise.race([exited,delay(5000)]);ws.close();}
  await launch();
  await evaluate('window.relay.setProviderKey("openai","relay-offline-fixture")');
  const state=()=>evaluate('window.relay.getState()');
  const agent=async()=>(await state()).bots.find(b=>b.id==='roles-test-agent');
  const press=async(key,extra={})=>evaluate('(()=>{const el=document.querySelector("[aria-label=Prompt]");const e=new KeyboardEvent("keydown",'+JSON.stringify({key,bubbles:true,cancelable:true,...extra})+');el.dispatchEvent(e);return e.defaultPrevented})()');
  const rowButton=async(index,text)=>{
    const ready=()=>evaluate(`(()=>{const row=document.querySelectorAll('.message-queue__list > li')[${index}];return !!row&&[...row.querySelectorAll('button')].some(b=>b.textContent.trim()===${JSON.stringify(text)})})()`);
    if(!await ready()){
      await evaluate(`(()=>{const row=document.querySelectorAll('.message-queue__list > li')[${index}];const more=[...row.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||'').startsWith('More actions'));if(!more)throw Error('Missing more actions');more.click();})()`);
      await wait(ready,'queue action '+text);
    }
    return evaluate(`(()=>{const row=document.querySelectorAll('.message-queue__list > li')[${index}];const button=[...row.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!button)throw Error('Missing queue action');button.click();})()`);
  };
  const choose=id=>click('[data-reorder-key="'+id+'"] .bot-row');
  await choose('other-agent');
  assert.equal(await evaluate('document.querySelectorAll(".exchange-line__row").length'),1,'legacy asked run is one line');
  assert.equal(await evaluate('document.querySelectorAll(".bubble,.tool-card").length'),0,'legacy reply and tools are hidden');
  await click('.exchange-line__row');await wait(()=>evaluate('!!document.querySelector(".pair-view")'),'legacy pair');
  assert.ok(await evaluate('document.querySelector(".pair-view").textContent.includes("An offline reply.")'),'canonical reply is in the pair view');
  await click('.pair-view__footer button');
  await capture('queue-02d-legacy-peer');await choose('roles-test-agent');
  await input('[aria-label="Prompt"]','HOLD_ACTIVE');await press('Enter');await wait(async()=>(await agent()).status==='working'&&held.length,'busy fixture');
  await input('[aria-label="Prompt"]','queued one');assert.equal(await press('Enter',{isComposing:true}),false);assert.equal((await agent()).queue.length,0,'IME Enter does not send');
  assert.equal(await press('Enter',{shiftKey:true}),false,'Shift Enter allows newline');
  await press('Enter');await wait(async()=>(await agent()).queue.length===1,'first queued item');
  assert.equal(await evaluate('Boolean(document.querySelector("[aria-label=Stop]"))'),true);
  await input('[aria-label="Prompt"]','queued two');
  assert.equal(await evaluate(`!!document.querySelector('[aria-label="Queue message"]')`),true);
  await click('[aria-label="Queue message"]');await wait(async()=>(await agent()).queue.length===2,'second queued item');
  await input('[aria-label="Prompt"]','UNSENT_DRAFT');await rowButton(0,'Edit');await wait(()=>evaluate(`!!document.querySelector('[aria-label="Edit queued message"]')`),'editor');
  assert.ok((await agent()).queueEditing,'hold exists before editor input');await input('[aria-label="Edit queued message"]','cancelled edit');await rowButton(0,'Cancel');
  assert.equal((await agent()).queue[0].text,'queued one');assert.equal(await evaluate('document.querySelector("[aria-label=Prompt]").value'),'UNSENT_DRAFT');
  await rowButton(0,'Edit');await input('[aria-label="Edit queued message"]','edited one');await rowButton(0,'Save');await wait(async()=>(await agent()).queue[0].text==='edited one','save edit');
  await rowButton(1,'Run next');await wait(async()=>(await agent()).queue[0].text==='queued two','reorder');
  await capture('queue-01-controls');
  // Navigation releases the hold but preserves both the original queued item and the composer draft.
  await rowButton(0,'Edit');await input('[aria-label="Edit queued message"]','NAV_EDIT_BUFFER');await choose('other-agent');await choose('roles-test-agent');
  await wait(async()=>!(await agent()).queueEditing,'navigation releases editor');
  assert.equal(await evaluate('document.querySelector("[aria-label=Prompt]").value'),'UNSENT_DRAFT');assert.equal((await agent()).queue[0].text,'queued two');
  await rowButton(0,'Edit');await wait(()=>evaluate(`document.querySelector('[aria-label="Edit queued message"]')?.value==="NAV_EDIT_BUFFER"`),'saved edit buffer');await rowButton(0,'Cancel');
  // Reader position survives switching away and returning, including expanding an older exchange.
  await evaluate('(()=>{const el=document.querySelector(".transcript");el.scrollTop=800;el.dispatchEvent(new Event("scroll"));})()');
  const before=await evaluate('document.querySelector(".transcript").scrollTop');await choose('other-agent');await choose('roles-test-agent');await delay(100);
  assert.ok(Math.abs(await evaluate('document.querySelector(".transcript").scrollTop')-before)<2,'reader scroll restored');
  // An exchange is one centred line per message; clicking it opens the read-only pair view over the chat.
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".exchange-line__row")].map(r=>r.innerText.replace(/\\s+/g," ").trim())'),['Messaged Other Agent','Message from Other Agent']);
  assert.equal(await evaluate('document.querySelector(".transcript").textContent.includes("Read this earlier exchange")'),false,'the request is not repeated in the chat');
  await evaluate('document.querySelector(".exchange-line__row.is-reply").scrollIntoView({block:"center"})');await delay(80);
  const readAt=await evaluate('document.querySelector(".transcript").scrollTop');
  await click('.exchange-line__row.is-reply');await wait(()=>evaluate('!!document.querySelector(".pair-view")'),'pair view');
  assert.equal(await evaluate('document.querySelector(".header-pill--pair").innerText.replace(/\\s+/g," ").trim()'),'Roles Test Agent Other Agent');
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".pair-msg__name")].map(n=>n.textContent)'),['Roles Test Agent','Other Agent']);
  assert.equal(await evaluate('document.querySelector(".pair-msg.is-focused")?.dataset.pairKey'),'seed-6:reply','opens at the clicked message');
  assert.equal(await evaluate('!!document.querySelector(".pair-view [aria-label=Prompt]")'),false,'read-only');
  await capture('queue-02a-pair-view');
  await evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await wait(()=>evaluate('!document.querySelector(".pair-view")'),'Escape closes the pair view');
  assert.ok(Math.abs(await evaluate('document.querySelector(".transcript").scrollTop')-readAt)<2,'closing returns to the same place');
  await capture('queue-02b-exchange-lines');
  assert.equal(await evaluate('document.querySelector(".bubble--user .mention").innerText.trim()'),'@Other Agent','sent chip keeps @Name text for copying');
  // Mention chips: avatar over the "@", name in the agent's color; Backspace turns a chip back into "@" with the list open.
  const draft=await evaluate('document.querySelector("[aria-label=Prompt]").value');
  await input('[aria-label="Prompt"]','ask @Other Agent');await evaluate('document.querySelector("[aria-label=Prompt]").setSelectionRange(16,16)');
  assert.equal(await evaluate('document.querySelectorAll(".composer__backdrop .mention__avatar *").length>0'),true,'chip avatar');
  assert.notEqual(await evaluate('getComputedStyle(document.querySelector(".composer__backdrop .mention")).color'),await evaluate('getComputedStyle(document.querySelector(".composer__backdrop")).color'),'chip in the agent color');
  await capture('queue-02c-composer-chip');
  await evaluate('(()=>{const el=document.querySelector("[aria-label=Prompt]");el.focus();el.setSelectionRange(el.value.length,el.value.length);})()');
  assert.equal(await press('Backspace'),true);await delay(50);
  assert.equal(await evaluate('document.querySelector("[aria-label=Prompt]").value'),'ask @');
  await wait(()=>evaluate('!!document.querySelector(".mention-menu")'),'mention list reopens');
  await input('[aria-label="Prompt"]',draft);
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await send('Emulation.setDeviceMetricsOverride',{width:720,height:520,deviceScaleFactor:1,mobile:false});await capture('queue-02-small-reduced-motion');
  assert.ok(await evaluate(`document.querySelector('[aria-label="Queue message"]').getBoundingClientRect().right<=innerWidth`));
  held.shift()();await wait(async()=>(await agent()).status==='idle','active done');assert.equal((await agent()).queue.length,2,'edit pause prevents auto drain');
  await evaluate('[...document.querySelectorAll(".message-queue button")].find(b=>b.textContent==="Resume").click()');
  await wait(async()=>(await agent()).queue.length===0&&(await agent()).status==='idle','queue drained');assert.equal(requests.length,3);
  assert.equal(await evaluate('document.querySelector("[aria-label=Prompt]").value'),'UNSENT_DRAFT');
  await capture('queue-03-drained');
  // Agent messages are one-way: the recipient's own work and approvals are normal, visible chat (Grok Bot's model).
  for(const decision of ['Approve','Reject']) {
    await evaluate('void window.relay.sendPrompt("roles-test-agent","@Other Agent review this",["other-agent"])');
    await wait(async()=>(await state()).bots.find(b=>b.id==='other-agent').status==='waiting','peer approval');
    await choose('other-agent');
    assert.ok(await evaluate('[...document.querySelectorAll(".exchange-line__row")].some(r=>r.innerText.replace(/\\s+/g," ").trim()==="Message from Roles Test Agent")'),'the incoming message is one row');
    assert.ok(await evaluate('document.querySelector(".transcript").textContent.includes("PRIVATE_PEER_DRAFT")'),"the recipient's own text is visible");
    await capture('queue-04-agent-message-'+decision.toLowerCase());
    await evaluate(`[...document.querySelectorAll('.transcript .request-panel__footer button')].find(b=>b.textContent===${JSON.stringify(decision)}).click()`);
    await wait(async()=>(await state()).bots.find(b=>b.id==='other-agent').status==='idle'&&(await agent()).status==='idle','peer decision completed');
    assert.equal((await state()).messages['other-agent'].filter(m=>m.approval).at(-1).approval.status,decision==='Approve'?'approved':'denied');
    await wait(()=>evaluate(`document.querySelector('.transcript').textContent.includes(${JSON.stringify(decision==='Approve'?'PEER_ALLOWED_REPLY':'PEER_DECLINED_REPLY')})`),'reply visible');
    await capture('queue-05-agent-message-answered-'+decision.toLowerCase());
    await evaluate('[...document.querySelectorAll(".exchange-line__row")].at(-1).click()');
    await wait(()=>evaluate('!!document.querySelector(".pair-view")'),'live pair');
    assert.ok(await evaluate('document.querySelector(".pair-view").textContent.includes("review this")'),'the pair view shows the message');
    await capture('queue-06-agent-pair-'+decision.toLowerCase());
    await click('.pair-view__footer button');await choose('roles-test-agent');
    assert.ok(await evaluate('[...document.querySelectorAll(".exchange-line__row")].some(r=>r.innerText.replace(/\\s+/g," ").trim()==="Messaged Other Agent")'),'the sender shows one row');
    assert.ok(await evaluate('document.querySelector(".transcript").textContent.includes("QUEUE_UI_OK")'),'asking agent answer to user stays visible');
  }
  // The recipient finishes after the sender now (sends are one-way), so the relaunch may open it first.
  await close();await launch();await choose('roles-test-agent');assert.equal(await evaluate('document.querySelector("[aria-label=Prompt]").value'),'UNSENT_DRAFT','draft survives restart');
  await close();
  const report={verified:['busy Stop + Queue','Enter queues, IME Enter and Shift Enter do not submit','inline Save/Cancel preserves unsent draft','main edit hold','Run next','navigation restores queue/draft/editor buffer','reader scroll restore','exchange lines open the pair view at the clicked message; Escape returns to the same place','legacy asked-run assistant and tool messages collapse into one line','agent messages are one row on each side; the recipient own text and approvals are visible and Approve/Reject work in its chat','pair view shows the message; user answer stays visible','mention chip color and Backspace back to @','720x520 and reduced motion controls','FIFO auto-drain after explicit Resume','draft restart'],loopbackCalls:requests.length,vendorCalls:0,profile};
  fs.writeFileSync(path.join(captures,'queue-verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{if(ws)ws.close();if(electron&&electron.exitCode===null)electron.kill();if(server)server.close()});
