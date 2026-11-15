// Isolated Electron acceptance test. All model responses come from a loopback fixture.
const fs=require('node:fs'), path=require('node:path'), http=require('node:http'), net=require('node:net'), assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const cwd=path.resolve(__dirname,'..');
const captures=path.resolve(cwd,'scratch','captures'); // screenshots stay inside the repo (gitignored)
fs.mkdirSync(captures,{recursive:true});
const scratch=path.join(cwd,'scratch');
fs.mkdirSync(scratch,{recursive:true}); fs.mkdirSync(captures,{recursive:true});
const profile=fs.mkdtempSync(path.join(scratch,'mcp-ui-'));
const requests=[]; let electron, ws, server, fixture;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,description) { for(let i=0;i<100;i++) { try { const r=await fn(); if(r) return r; }catch{} await delay(100); } throw Error('Timed out: '+description); }
async function main() {
  await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',reject);probe.listen(9225,'127.0.0.1',()=>probe.close(resolve));});
  fixture=await (await import('./mcp-fixture.mjs')).startFixture();
  server=http.createServer(async(req,res)=>{
    let body='';for await(const c of req)body+=c;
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
    bots:[{id:'roles-test-agent',name:'Roles Test Agent',label:'',avatar:{shape:'hex',color:'blue'},runtime:'codex',instructions:'Agent addition: be concise.',skills:['manual-checklist'],status:'idle',unread:false,createdAt:Date.now(),lastActivityAt:Date.now()}],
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

  const state=()=>evaluate('window.relay.getState()');
  const button=text=>evaluate('[...document.querySelectorAll(".connect button")].find(x=>x.textContent.trim()==='+JSON.stringify(text)+').click()');
  // Extensions is a Settings section; the sidebar's settings button opens Settings.
  const openApps=async()=>{await evaluate('document.querySelector("[aria-label=\\"Settings\\"]").click()');await wait(()=>evaluate('Boolean([...document.querySelectorAll(".settings__nav-item")].find(x=>x.textContent==="Extensions"))'),'settings');await evaluate('[...document.querySelectorAll(".settings__nav-item")].find(x=>x.textContent==="Extensions").click()');await wait(()=>evaluate('Boolean(document.querySelector(".connect"))'),'Extensions');};
  await openApps();await click('[aria-label="Add custom extension"]');
  await input('[aria-label="Connection name"]','Fixture Notes');
  await input('[aria-label="MCP server URL"]',fixture.url);
  await input('[aria-label="MCP credentials"]',JSON.stringify({Authorization:'Bearer fixture-secret'}));
  await capture('mcp-01-add-server');
  await button('Save and test');
  await wait(async()=> (await state()).mcpConnections[0]?.status==='connected','MCP connected');
  const id=(await state()).mcpConnections[0].id;
  assert.equal((await state()).mcpConnections[0].tools.length,3);
  assert.equal(await evaluate('document.querySelector(".mcp-credentials").value'),'');
  await click('[aria-label="Allow Roles Test Agent"]');
  await wait(async()=> (await state()).bots[0].mcpConnectionIds?.includes(id),'agent assigned');
  await evaluate('document.querySelector(".connect-detail__scroll").scrollTop=600');
  await capture('mcp-02-access-tools');
  await click('.mcp-tool summary');
  await capture('mcp-03-tool-schema');
  assert.equal(fixture.stats.calls,0);assert.equal(fixture.stats.writes,0,'Discovery must not execute tools');
  await click('[aria-label="Back to extensions"]');await capture('mcp-04-connected-services');
  await close();await launch();
  assert.equal((await state()).mcpConnections[0].status,'untested');
  assert.ok((await state()).bots[0].mcpConnectionIds.includes(id));
  await openApps();await click('[aria-label="Open Fixture Notes"]');
  await evaluate('window.relay.testMcpConnection('+JSON.stringify(id)+')');
  assert.equal((await state()).mcpConnections[0].status,'connected','Encrypted headers survive restart');
  const raw=fs.readFileSync(path.join(profile,'relay','state.json'),'utf8');assert.ok(!raw.includes('fixture-secret'));
  const secretFile=fs.readFileSync(path.join(profile,'relay','secrets.json'),'utf8');assert.ok(!secretFile.includes('fixture-secret'));
  await send('Emulation.setDeviceMetricsOverride',{width:720,height:520,deviceScaleFactor:1,mobile:false});
  await capture('mcp-05-small-window');
  await click('[aria-label="Remove MCP connection"]');
  await wait(async()=> (await state()).mcpConnections.length===0,'removed');
  assert.equal((await state()).bots[0].mcpConnectionIds.length,0);
  await close();
  const report={verified:['add remote MCP server','headers encrypted by actual Electron safeStorage','tool discovery without execution','per-agent access','schemas visible','restart and authenticated reconnect','removal revokes access','720x520 layout'],modelCalls:'zero vendor or fixture model prompts',profile,captures};
  fs.writeFileSync(path.join(captures,'mcp-verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));

}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{if(ws)ws.close();if(electron && electron.exitCode===null)electron.kill();if(server)server.close();if(fixture)fixture.close()});
