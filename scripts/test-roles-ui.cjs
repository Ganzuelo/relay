// Isolated Electron acceptance test. All model responses come from a loopback fixture.
const fs=require('node:fs'), path=require('node:path'), http=require('node:http'), net=require('node:net'), assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const cwd=path.resolve(__dirname,'..');
const captures=path.resolve(cwd,'scratch','captures'); // screenshots stay inside the repo (gitignored)
fs.mkdirSync(captures,{recursive:true});
const scratch=path.join(cwd,'scratch');
fs.mkdirSync(scratch,{recursive:true}); fs.mkdirSync(captures,{recursive:true});
const profile=fs.mkdtempSync(path.join(scratch,'roles-ui-'));
const requests=[]; let electron, ws, server;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,description) { for(let i=0;i<100;i++) { try { const r=await fn(); if(r) return r; }catch{} await delay(100); } throw Error('Timed out: '+description); }
async function main() {
  await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',reject);probe.listen(9225,'127.0.0.1',()=>probe.close(resolve));});
  server=http.createServer(async(req,res)=>{
    let body='';for await(const c of req)body+=c;
    // Model-list lookups (GET /models from the role editor's model picker) aren't model calls or scouts.
    if(req.method!=='POST'){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"data":[]}');return;}
    const payload=JSON.parse(body||'{}');requests.push(payload);
    const scout=payload.instructions?.includes('configure an AI agent');
    const text=scout?'{"picks":[],"gaps":[]}':'ROLE_OK';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: '+JSON.stringify({type:'response.output_text.delta',delta:text})+'\n\ndata: [DONE]\n\n');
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
    bots:[{id:'roles-test-agent',name:'Roles Test Agent',label:'',avatar:{shape:'hex',color:'blue'},runtime:'openai',instructions:'Agent addition: be concise.',skills:['manual-checklist'],status:'idle',unread:false,createdAt:1,lastActivityAt:1}],
    messages:{'roles-test-agent':[]},
    providers:{openai:{kind:'openai',authMode:'apiKey',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',defaultModel:'offline-fixture',hasKey:false,status:'unconfigured'}},
    settings:{userName:'Test',skillAutonomy:'suggest',accent:'bot',spellcheck:false}
  }));
  async function launch() {
    electron=spawn(path.join(cwd,'node_modules','electron','dist','electron.exe'),['.','--user-data-dir='+profile,'--remote-debugging-port=9225','--remote-debugging-address=127.0.0.1'],{cwd,windowsHide:true,stdio:'ignore',env:{...process.env,RELAY_RENDERER:'legacy'}});
    electron.on('error',e=>{throw e});
    const target=await wait(async()=>{const list=await(await fetch('http://127.0.0.1:9225/json/list')).json();return list.find(x=>x.type==='page'&&x.url.includes('/dist/renderer/index.html'));},'test renderer');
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
  const input=(selector,value)=>evaluate('(()=>{const el=document.querySelector('+JSON.stringify(selector)+'); const proto=el.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(el,'+JSON.stringify(value)+');el.dispatchEvent(new Event("input",{bubbles:true}));})()');
  async function capture(label) {
    await delay(180);
    const image=await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(captures,label+'.png'),Buffer.from(image.data,'base64'));
    fs.writeFileSync(path.join(captures,label+'.html'),await evaluate('document.documentElement.outerHTML'));
    const metrics=await evaluate('({font:getComputedStyle(document.body).fontFamily,viewport:[innerWidth,innerHeight],overflow:document.documentElement.scrollWidth>innerWidth})');
    fs.writeFileSync(path.join(captures,label+'.json'),JSON.stringify(metrics,null,2)); assert.equal(metrics.overflow,false);
  }
  async function close() {const exited=new Promise(r=>electron.once('exit',r)); await Promise.race([send('Browser.close').catch(()=>{}),delay(1500)]); await Promise.race([exited,delay(5000)]);ws.close();}
  await launch();
  await evaluate('window.relay.setProviderKey("openai","relay-offline-fixture")');
  const openSettings=async()=>{
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:",",ctrlKey:true,bubbles:true}))');
    await wait(()=>evaluate('Boolean(document.querySelector(".settings"))'),'settings');
    await evaluate('[...document.querySelectorAll(".settings__nav-item")].find(x=>x.textContent.endsWith("Roles")).click()');
  };
  await click('.header-pill');await click('[aria-label="Assign a Role"]');
  await wait(()=>evaluate('document.querySelectorAll(".role-menu .menu__item").length===6'),'roles dropdown');
  assert.equal(await evaluate('Boolean(document.querySelector(".role-dialog"))'),false);
  assert.equal(await evaluate('document.querySelector(".role-menu .menu__item:last-child .menu__label").textContent'),'New role');
  const alignment=await evaluate('(()=>{const t=document.querySelector(".role-trigger > span:not(.icon)").getBoundingClientRect(),a=document.querySelector(".role-trigger > .icon").getBoundingClientRect();return Math.abs((t.top+t.height/2)-(a.top+a.height/2));})()');
  assert.ok(alignment<1,'Arrow and label must have the same vertical center');
  await capture('roles-01-dropdown');
  await evaluate('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}))');
  assert.equal(await evaluate('document.activeElement.textContent'),'Software Engineer');
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await openSettings();
  await capture('roles-06-settings');
  await click('[aria-label="Edit Reviewer"]');
  await input('[aria-label="Role instructions"]','Review carefully. Return ROLE_OK for the verification prompt.');
  await click('[aria-label="Role runtime"]');
  await evaluate('[...document.querySelectorAll(".menu__item")].find(x=>x.textContent.includes("OpenAI")).click()');
  await input('[aria-label="Role model"]','offline-fixture');
  await evaluate('[...document.querySelectorAll(".role-skill")].find(x=>x.textContent.includes("review-checklist")).querySelector("input").click()');
  await capture('roles-02-editor');
  await click('.role-editor button[type="submit"]');
  await wait(()=>evaluate('!document.querySelector(".role-editor")'),'saved template');
  assert.equal(requests.length,0,'Settings edits must not scout');
  await click('.settings__close');
  await click('[aria-label="Assign a Role"]');
  await evaluate('[...document.querySelectorAll(".role-menu .menu__item")].find(x=>x.textContent==="Reviewer").click()');
  await wait(()=>evaluate('(async()=> (await window.relay.getState()).bots[0].skillScout?.state==="done")()'),'assigned scout');
  const agent=(await evaluate('window.relay.getState()')).bots[0];
  assert.equal(agent.label,'Reviewer');assert.equal(agent.permissions,'read-only');
  assert.deepEqual(agent.skills,['manual-checklist','review-checklist']);
  await capture('roles-03-assigned');
  await evaluate('[...document.querySelectorAll("[role=tab]")].find(x=>x.textContent==="Skills").click()');
  await capture('roles-04-skills');
  await evaluate('window.relay.sendPrompt("roles-test-agent","Return ROLE_OK.")');
  await wait(()=>evaluate('(async()=> (await window.relay.getState()).messages["roles-test-agent"].some(m=>m.text==="ROLE_OK"))()'),'offline run');
  assert.ok(requests.at(-1).instructions.includes('Review carefully.'));
  assert.ok(requests.at(-1).instructions.includes('Agent addition: be concise.'));
  await close();await launch();
  assert.equal((await evaluate('window.relay.getState()')).bots[0].role.id,'starter-reviewer');
  await click('.header-pill');await click('[aria-label="Assign a Role"]');
  await evaluate('[...document.querySelectorAll(".role-menu .menu__item")].find(x=>x.querySelector(".menu__label").textContent==="New role").click()');
  await input('[aria-label="Role title"]','Field Observer');
  await capture('roles-07-new');
  await click('.role-editor button[type="submit"]');
  await wait(()=>evaluate('(async()=>{const b=(await window.relay.getState()).bots[0];return b.label==="Field Observer"&&b.skillScout?.state==="done"})()'),'new role assigned');
  assert.deepEqual((await evaluate('window.relay.getState()')).bots[0].skills,['manual-checklist']);
  await capture('roles-05-created');
  await openSettings();await click('[aria-label="Delete Field Observer"]');
  await wait(()=>evaluate('(async()=> !(await window.relay.getState()).roles.some(r=>r.title==="Field Observer"))()'),'delete in Settings');
  assert.equal((await evaluate('window.relay.getState()')).bots[0].role.title,'Field Observer');
  assert.equal(requests.length,3,'Template management must not scout');
  await close();await launch();
  assert.equal((await evaluate('window.relay.getState()')).roles.some(r=>r.title==='Field Observer'),false);
  await close();
  const report={verified:['compact assignment dropdown','New role creates and assigns','keyboard arrows and Escape','arrow vertically centered','Settings role editing and deletion','editing does not scout','assignment and skills inheritance','composed instructions','restart persistence'],modelCalls:'3 loopback fixture requests; no vendor prompts',profile,captures};
  fs.writeFileSync(path.join(captures,'roles-verification.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{if(ws)ws.close();if(electron && electron.exitCode===null)electron.kill();if(server)server.close()});
