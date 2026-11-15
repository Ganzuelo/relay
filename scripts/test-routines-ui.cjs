// Desktop acceptance in a private Electron profile. All model replies are served on loopback.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const cwd=path.resolve(__dirname,'..'),captures=path.resolve(cwd,'scratch','captures'); // inside the repo (gitignored)
fs.mkdirSync(path.join(cwd,'scratch'),{recursive:true});fs.mkdirSync(captures,{recursive:true});
const profile=fs.mkdtempSync(path.join(cwd,'scratch','routines-ui-'));
let electron,ws,server,requests=0; const errors=[];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,desc){for(let i=0;i<200;i++){try{const r=await fn();if(r)return r;}catch{}await delay(100);}throw Error('Timed out: '+desc);}
async function main(){
 server=http.createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;
  if(req.method==='GET'){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"data":[]}');return;}
  requests++;const payload=JSON.parse(body);assert.ok(payload.input.at(-1).content.includes('[Routine:'));
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: '+JSON.stringify({type:'response.output_text.delta',delta:'ROUTINE_OK'})+'\n\ndata: [DONE]\n\n');
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base=path.join(profile,'relay');fs.mkdirSync(path.join(base,'skills'),{recursive:true});
 fs.writeFileSync(path.join(base,'skills','sources.json'),JSON.stringify(['anthropic','openai'].map(id=>({id,builtIn:true,commit:'offline-fixture'}))));
 fs.writeFileSync(path.join(base,'state.json'),JSON.stringify({
  bots:[{id:'routines-test',name:'Briefing Agent',label:'',avatar:{shape:'hex',color:'blue'},runtime:'openai',skills:[],status:'idle',unread:false,createdAt:1,lastActivityAt:1}],messages:{'routines-test':[]},
  providers:{openai:{kind:'openai',authMode:'apiKey',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',defaultModel:'offline-fixture',hasKey:false,status:'unconfigured'}},
  settings:{userName:'Test',onboarded:true,primaryIntroSeen:true,memory:false,spellcheck:false}
 }));
 let send;
 const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||'Evaluation failed');return r.result.value;};
 const click=s=>evaluate(`document.querySelector(${JSON.stringify(s)}).click()`);
 const button=text=>evaluate(`(()=>{const b=[...document.querySelectorAll('.routines-tab button')].find(b=>(b.textContent.trim()===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)}));if(!b)throw Error('Missing button');b.click()})()`);
 const input=(s,v)=>evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(s)});const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${JSON.stringify(v)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 async function launch(){
  const portFile=path.join(profile,'DevToolsActivePort');if(fs.existsSync(portFile))fs.unlinkSync(portFile);
  electron=spawn(path.join(cwd,'node_modules/electron/dist/electron.exe'),['.','--user-data-dir='+profile,'--remote-debugging-port=0','--remote-debugging-address=127.0.0.1'],{cwd,windowsHide:true,stdio:'ignore',env:{...process.env,RELAY_RENDERER:'legacy'}});
  const port=await wait(()=>fs.existsSync(portFile)&&fs.readFileSync(portFile,'utf8').split('\n')[0],'debug port');
  const target=await wait(async()=> (await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'&&t.url.includes('/dist/renderer/index.html')),'renderer');
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  let id=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown')errors.push(m.params);const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
  send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});ws.send(JSON.stringify({id:n,method,params}));});
  globalThis.__captureFailure=async()=>{const img=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(captures,'routines-failure.png'),Buffer.from(img.data,'base64'));fs.writeFileSync(path.join(captures,'routines-failure.html'),await evaluate('document.documentElement.outerHTML'));};
  await send('Runtime.enable');await wait(()=>evaluate('Boolean(window.relay&&document.querySelector(".header-pill"))'),'Relay ready');
  assert.equal((await evaluate('window.relay.getState()')).bots[0].id,'routines-test');
 }
 async function close(){const done=new Promise(r=>electron.once('exit',r));await Promise.race([send('Browser.close').catch(()=>{}),delay(1000)]);await Promise.race([done,delay(5000)]);ws.close();}
 async function shot(label){await delay(150);const img=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(captures,label+'.png'),Buffer.from(img.data,'base64'));assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'),false);}
 const open=async()=>{await click('.header-pill');await evaluate('[...document.querySelectorAll("[role=tab]")].find(b=>b.textContent==="Routines").click()');};
 await launch();await evaluate('window.relay.setProviderKey("openai","relay-offline-fixture")');await open();
 assert.match(await evaluate('document.querySelector(".routines-tab").textContent'),/Ask it in chat/);
 await button('Ask in chat to set a routine');assert.equal(await evaluate('document.querySelector("[aria-label=Prompt]").value'),'Set up a routine to ');
 await click('[aria-label="New routine"]');await input('[aria-label="Routine name"]','Morning briefing');await input('[aria-label="Routine instructions"]','Give me a concise briefing.');
 await input('[aria-label="Routine time zone"]','America/New_York');await shot('routines-01-editor');
 await input('[aria-label="Routine schedule"]','invalid');await click('.routine-editor form button:not([type])');
 await wait(()=>evaluate('Boolean(document.querySelector(".routine-editor [role=alert]"))'),'invalid schedule');
 await input('[aria-label="Routine schedule"]','0 9 * * *');await click('.routine-editor form button:not([type])');
 await wait(()=>evaluate('!document.querySelector(".routine-editor")&&document.querySelector(".routine-title")?.textContent==="Morning briefing"'),'saved routine');
 assert.match(await evaluate('document.querySelector(".routines-tab").textContent'),/Daily at 09:00/);
 await button('Pause routine');await wait(()=>evaluate('document.querySelector(".routines-tab .chip").textContent==="Paused"'),'pause');
 await button('Test run');await wait(()=>evaluate('document.querySelector(".routines-tab").textContent.includes("Completed")'),'completed run');
 assert.equal(requests,1);await shot('routines-02-detail');
 assert.equal((await evaluate('window.relay.getState()')).routines[0].enabled,false);
 assert.ok((await evaluate('window.relay.getState()')).messages['routines-test'].some(m=>m.text==='ROUTINE_OK'));
 await button('Edit in chat');assert.match(await evaluate('document.querySelector("[aria-label=Prompt]").value'),/^Edit your routine: Morning briefing/);
 await button('Resume routine');await wait(()=>evaluate('document.querySelector(".routines-tab .chip").textContent==="Active"'),'resume');
 await close();await launch();await open();await click('.routine-row');
 assert.equal((await evaluate('window.relay.getState()')).routines[0].runs[0].status,'done');
 await click('[aria-label="Edit routine"]');await input('[aria-label="Routine name"]','Updated briefing');await click('.routine-editor form button:not([type])');
 await wait(()=>evaluate('document.querySelector(".routine-title")?.textContent==="Updated briefing"'),'edit');
 await click('[aria-label="Delete routine"]');await wait(()=>evaluate('Boolean(document.querySelector(".confirm-dialog"))'),'delete confirmation');
 await evaluate('[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent==="Delete routine").click()');
 await wait(()=>evaluate('(async()=>!(await window.relay.getState()).routines.length)()'),'deleted');
 await shot('routines-03-empty');assert.deepEqual(errors,[]);
 await close();
 const report={verified:['empty state','chat prompt seeding','editor and validation','schedule and timezone','pause and resume','test run result in chat','history','restart persistence','editing','delete confirmation'],fixturePrompts:requests,vendorPrompts:0,rendererExceptions:errors.length,profile};
 fs.writeFileSync(path.join(captures,'routines-verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}
main().catch(async e=>{console.error(e);await globalThis.__captureFailure?.().catch(()=>{});process.exitCode=1;}).finally(()=>{ws?.close();if(electron&&electron.exitCode===null)electron.kill();server?.close();});
