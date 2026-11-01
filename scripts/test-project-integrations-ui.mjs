// Exercise the real renderer with mocked IPC in a separate, disposable Electron profile.
import { build } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch', 'project-integrations-ui-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), `<div id="root"></div><script type="module" src="/${path.relative(process.cwd(), dir)}/fixture.tsx"></script>`);
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import '../../src/renderer/styles/tokens.css'; import '../../src/renderer/styles/app.css';
import {RepositoryFields} from '../../src/renderer/components/ProjectRepository';
import {NewProjectDialog,ProjectPage} from '../../src/renderer/components/Projects';
const calls=[]; const project={id:'p1',name:'App',path:'/app',icon:'folder',color:'blue',instructions:'',instructionFilePolicy:'ask',createdAt:1,lastActivityAt:1,repository:{url:'git@gitlab.com:team/app.git'},deploymentLinks:[{id:'site',provider:'vercel',label:'Review',environment:'Preview',url:'https://app.example.test',dashboardUrl:'https://vercel.com/team/app'}]};
const state={projects:[project],tickets:[],bots:[],mcpConnections:[],messages:{},providers:{},settings:{}};
window.relay={chooseDirectory:async()=>'/app',suggestRepository:async(folder)=>{calls.push(['suggest',folder]);return {url:'https://gitlab.com/team/app'}},projectGit:async()=>({repo:true,current:'main',uncommitted:0,branches:[],branchCount:0,recent:[],remote:{url:'https://github.com/origin/app',label:'origin/app',github:true}}),projectDocs:async()=>[],listDeploymentConnections:async()=>[{id:'c1',name:'Preview status',provider:'vercel',project:'prj_1',hasCredentials:true}],deploymentStatus:async()=>{calls.push(['status']);if(window.__fail==='throw')throw Error('Provider unavailable');if(window.__fail)return {error:'Token was rejected. Replace it to reconnect.',stale:true,lastSuccessAt:1000,checkedAt:Date.now(),state:'ready',url:'https://app.example.test',detail:'Token was rejected. Replace it to reconnect.',deployments:[]};return {connectionState:'connected',lastSuccessAt:Date.now(),checkedAt:Date.now(),state:'ready',url:'https://app.example.test',deployments:[{id:'d1',state:'ready',environment:'production',branch:'main',commit:'abcdef1234567',message:'Fix the login form',createdAt:Date.now()}]}},saveDeploymentConnection:async(projectId,input,id,token)=>{calls.push(['saveConnection',input,id,token]);return {...input,id:id||'new-connection',hasCredentials:true}},updateProject:async(id,patch)=>{calls.push(['update',patch]);return {...project,...patch}},createProject:async(input)=>{calls.push(['create',input]);return project}};
function RepoFixture(){const [value,setValue]=React.useState();return <RepositoryFields value={value} onChange={setValue} folder='/slow'/>}
window.__calls=calls; const root=createRoot(document.getElementById('root'));
window.__render=page=>root.render(page==='repo'?<RepoFixture/>:page==='create'?<NewProjectDialog onClose={()=>{}} onCreated={()=>{}}/>:<ProjectPage state={state} project={page==='cleared'?{...project,repository:null}:page==='origin'?{...project,repository:undefined}:page==='empty'?{...project,modules:[]}:page==='modules'?{...project,modules:[{kind:'docs'},{kind:'tickets',private:true}]}:project} folderMissing={false} onOpenTask={()=>{}} onOpenAgent={()=>{}}/>);
window.__render('project');
`);
  const out = path.join(dir, 'dist');
  await build({ root: process.cwd(), base: './', logLevel: 'error', build: { outDir: out, emptyOutDir: true, rollupOptions: { input: path.join(dir, 'index.html') } } });
  const html = path.join(out, path.relative(process.cwd(), dir), 'index.html');
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))});app.disableHardwareAcceleration();
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1100,height:850,webPreferences:{contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:!!process.env.RELAY_UI_SCREENSHOT}});try{
await win.loadFile(${JSON.stringify(html)});
console.log(await win.webContents.executeJavaScript(${JSON.stringify(`(async()=>{
 const delay=()=>new Promise(r=>setTimeout(r,30));
 const wait=async(fn)=>{for(let i=0;i<100;i++){if(fn())return;await delay()}throw Error('UI timed out: '+fn.toString().slice(0,160)+' calls='+JSON.stringify(window.__calls.map(c=>c[0])))};
 const button=label=>{const el=[...document.querySelectorAll('button')].find(el=>el.getAttribute('aria-label')===label||el.textContent.trim()===label);if(!el)throw Error('Missing button '+label);return el};
 const input=(label,value)=>{const el=document.querySelector('input[aria-label="'+label+'"]');if(!el)throw Error('Missing input '+label);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}))};
 await wait(()=>document.querySelector('[aria-label="Open GitLab repository team/app"]'));
 const repo=document.querySelector('[aria-label="Open GitLab repository team/app"]');if(repo.href!=='https://gitlab.com/team/app')throw Error('SSH remote not normalized');
 if(!document.querySelector('[aria-label="Open Review dashboard"]')||!document.body.textContent.includes('Preview'))throw Error('Missing deployment links/environment');
 // Recent activity is read once when the section opens, then only on Refresh.
 await wait(()=>window.__calls.length===1);for(let i=0;i<10;i++)await delay();if(window.__calls.length!==1||window.__calls[0][0]!=='status')throw Error('Status should be read once on open, never polled');
 if(!button('All modules added').disabled)throw Error('A project with every module should show a disabled Add module button');
 // Deployed commits link into the project's repository.
 await wait(()=>document.querySelector('.deployment-activity__commit'));const commit=document.querySelector('.deployment-activity__commit');
 if(commit.getAttribute('href')!=='https://gitlab.com/team/app/-/commit/abcdef1234567'||commit.textContent!=='abcdef1'||!document.body.textContent.includes('Fix the login form'))throw Error('Deployment commit not linked to the repository');
 await wait(()=>document.body.textContent.includes('Ready'));button('Refresh Preview status status').click();await delay();await wait(()=>window.__calls.length===2&&!button('Refresh Preview status status').disabled);
 window.__fail='throw';button('Refresh Preview status status').click();await wait(()=>document.body.textContent.includes('Stale'));
 if(!document.body.textContent.includes('Ready')||!document.body.textContent.includes('Provider unavailable'))throw Error('Last success was lost');
 window.__fail=true;button('Refresh Preview status status').click();await wait(()=>document.body.textContent.includes('Token was rejected'));
 if(!document.body.textContent.includes('Ready')||!document.body.textContent.includes('Stale'))throw Error('Returned provider failure lost last success');
 button('Edit Preview status connection').click();await wait(()=>document.querySelector('[aria-label="Access token"]'));window.relay.discoverDeploymentResources=async()=>({resources:[{id:'prj_new',name:'Discovered app',project:'prj_new'}]});button('Find resources').click();await wait(()=>document.querySelector('[aria-label="Discovered resource"]'));button('Discovered resource').click();await delay();button('Discovered app').click();await delay();if(document.querySelector('[aria-label="project"]').value!=='prj_new')throw Error('Resource selection not applied');input('Access token','replacement-test-token');await delay();window.relay.discoverDeploymentResourcesWithToken=async request=>{window.__calls.push(['discoverToken',request]);return {resources:[{id:'prj_replacement',name:'Replacement app',project:'prj_replacement'}]}};button('Find resources').click();await wait(()=>document.querySelector('[aria-label="Discovered resource"]'));button('Discovered resource').click();await delay();button('Replacement app').click();await delay();button('Save').click();await wait(()=>window.__calls.some(c=>c[0]==='saveConnection'));
 const credentialCall=window.__calls.find(c=>c[0]==='saveConnection');if(credentialCall[1].project!=='prj_replacement'||!window.__calls.some(c=>c[0]==='discoverToken'&&c[1].token==='replacement-test-token')||credentialCall[3]!=='replacement-test-token'||JSON.stringify(credentialCall[1]).includes('replacement-test-token'))throw Error('Token contract violated');
 // Discover before creating anything, paginate, select, then explicitly persist.
 const saveCount=()=>window.__calls.filter(c=>c[0]==='saveConnection').length;
 const beforeCreate=saveCount();
 window.relay.discoverDeploymentResourcesWithToken=async request=>{window.__calls.push(['discoverToken',request]);return request.cursor?{resources:[{id:'prj_page2',name:'Second page app',project:'prj_page2'}]}:{resources:[{id:'prj_first',name:'First page app',project:'prj_first'}],nextCursor:'123'}};
 button('Connect deployment status').click();await wait(()=>document.querySelector('[aria-label="Access token"]'));input('Connection name','New status');await delay();input('Access token','unsaved-token');await delay();input('teamId','team_1');await delay();button('Find resources').click();await wait(()=>document.querySelector('[aria-label="Discovered resource"]'));if(saveCount()!==beforeCreate)throw Error('Discovery persisted a token');button('Load more').click();await wait(()=>document.body.textContent.includes('2 resources found'));button('Discovered resource').click();await delay();button('Second page app').click();await delay();if(document.querySelector('[aria-label="project"]').value!=='prj_page2')throw Error('Paginated selection not applied');input('teamId','team_2');await delay();if(document.querySelector('[aria-label="Discovered resource"]')||document.querySelector('[aria-label="project"]').value)throw Error('Team change retained discovered resource');input('teamId','team_1');await delay();button('Find resources').click();await wait(()=>document.querySelector('[aria-label="Discovered resource"]'));button('Load more').click();await wait(()=>document.body.textContent.includes('2 resources found'));button('Discovered resource').click();await delay();button('Second page app').click();await delay();button('Connect').click();await wait(()=>saveCount()===beforeCreate+1);
 const newSave=window.__calls.filter(c=>c[0]==='saveConnection').at(-1);if(newSave[1].project!=='prj_page2'||newSave[1].teamId!=='team_1'||newSave[2]!==undefined||newSave[3]!=='unsaved-token'||JSON.stringify(newSave[1]).includes('unsaved-token'))throw Error('Unsaved connection contract failed');
 if(!window.__calls.some(c=>c[0]==='discoverToken'&&c[1].cursor==='123'&&c[1].teamId==='team_1'))throw Error('Discovery pagination/scope lost');
 // Provider switches clear secrets/results; Pages selection fills owner/repo; cancel writes nothing.
 button('Connect deployment status').click();await wait(()=>document.querySelector('[aria-label="Access token"]'));input('Access token','cancel-token');await delay();button('Find resources').click();await wait(()=>document.querySelector('[aria-label="Discovered resource"]'));button('Status provider').click();await delay();button('GitHub Pages').click();await delay();if(document.querySelector('[aria-label="Access token"]').value||document.querySelector('[aria-label="Discovered resource"]'))throw Error('Provider switch retained token/resources');
 window.relay.discoverDeploymentResourcesWithToken=async request=>{window.__calls.push(['discoverToken',request]);return {resources:[{id:'repo_1',name:'team/pages',owner:'team',repo:'pages'}]}};input('Access token','pages-token');await delay();button('Find resources').click();await wait(()=>document.querySelector('[aria-label="Discovered resource"]'));button('Discovered resource').click();await delay();button('team/pages').click();await delay();if(document.querySelector('[aria-label="owner"]').value!=='team'||document.querySelector('[aria-label="repo"]').value!=='pages')throw Error('Pages selection not applied');input('Access token','changed-pages-token');await delay();if(document.querySelector('[aria-label="Discovered resource"]')||[...document.querySelectorAll('button')].some(el=>el.textContent.trim()==='Load more'))throw Error('Token change retained discovery');button('Cancel').click();await wait(()=>!document.querySelector('[aria-label="Access token"]'));if(saveCount()!==beforeCreate+1)throw Error('Cancel persisted a token');
 // A canceled request cannot repopulate a later dialog, and provider errors never echo secrets.
 let resolveDiscovery;window.relay.discoverDeploymentResourcesWithToken=()=>new Promise(resolve=>{resolveDiscovery=resolve});button('Connect deployment status').click();await wait(()=>document.querySelector('[aria-label="Access token"]'));input('Access token','late-secret');await delay();button('Find resources').click();await wait(()=>resolveDiscovery);button('Cancel').click();await delay();button('Connect deployment status').click();await wait(()=>document.querySelector('[aria-label="Access token"]'));resolveDiscovery({resources:[{id:'late',name:'Late resource',project:'late'}]});await delay();if(document.querySelector('[aria-label="Access token"]').value||document.querySelector('[aria-label="Discovered resource"]'))throw Error('Late canceled discovery leaked into dialog');
 window.relay.discoverDeploymentResourcesWithToken=async()=>{throw Error('echo-secret')};input('Access token','echo-secret');await delay();button('Find resources').click();await wait(()=>document.querySelector('[role="alert"]'));if(document.body.textContent.includes('echo-secret'))throw Error('Discovery error exposed token');button('Cancel').click();await delay();
 const gear=()=>[...document.querySelectorAll('button')].find(el=>(el.getAttribute('aria-label')||'').startsWith('Project settings'));
 gear().click();await wait(()=>document.querySelector('[aria-label="Deployment environment"]'));
 if(document.querySelector('[aria-label="Repository URL"]')||document.body.textContent.includes('Folder origin'))throw Error('Repository URL stayed in Project settings');
 button('Status connection for Review').click();await delay();button('Preview status').click();await delay();input('Deployment environment','QA');await delay();button('Save links').click();await wait(()=>window.__calls.some(c=>c[0]==='update'));
 const patch=window.__calls.find(c=>c[0]==='update')[1];if(patch.deploymentLinks[0].environment!=='QA'||patch.deploymentLinks[0].connectionId!=='c1'||'repository' in patch||'instructions' in patch||'name' in patch)throw Error('Edit metadata not persisted');
 window.__render('origin');await wait(()=>gear());gear().click();await wait(()=>document.getElementById('project-settings-links'));
 if(document.querySelector('[aria-label="Repository URL"]')||document.body.textContent.includes('Folder origin'))throw Error('Project settings still edits a repository URL');
 const updates=window.__calls.filter(c=>c[0]==='update').length;await delay();if(window.__calls.filter(c=>c[0]==='update').length!==updates)throw Error('Opening settings saved a repository');
 window.__render('create');await wait(()=>document.querySelector('#project-name'));
 if(document.querySelector('.project-create input')?.id!=='project-name'||!document.querySelector('.project-name [aria-label="Choose icon and color"]'))throw Error('Name and icon must be first');
 const name=document.querySelector('#project-name');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(name,'New app');name.dispatchEvent(new Event('input',{bubbles:true}));await delay();button('Add').click();await delay();
 await wait(()=>document.querySelector('.source-folders__path')?.textContent==='/app');
 if(document.querySelector('[aria-label="Repository settings"]')||document.querySelector('[aria-label="Repository URL"]')||document.querySelector('[aria-label="Deployment label"]')||document.body.textContent.includes('Add site link'))throw Error('Create exposes repository or deployment settings');
 button('Instructions').click();await wait(()=>document.querySelector('#project-instructions'));const instructions=document.querySelector('#project-instructions');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(instructions,'Use the existing project conventions.');instructions.dispatchEvent(new Event('input',{bubbles:true}));await delay();button('Create project').click();await wait(()=>window.__calls.some(c=>c[0]==='create'));
 const created=window.__calls.find(c=>c[0]==='create')[1];if(created.name!=='New app'||created.path!=='/app'||created.instructions!=='Use the existing project conventions.'||'repository' in created||'deploymentLinks' in created)throw Error('Simplified create did not preserve folder/instructions and automatic repository fallback');
 window.relay.cloneRepository=async(repo,parent)=>{window.__calls.push(['clone',repo,parent]);return '/app/cloned'};
 window.relay.listGithubRepos=async()=>({repos:[{label:'team/cloned',url:'https://github.com/team/cloned'}],status:'ready'});
 window.__render('repo');await wait(()=>document.querySelector('[aria-label="Repository URL"]'));window.__render('create');await wait(()=>document.querySelector('#project-name'));const cloneName=document.querySelector('#project-name');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(cloneName,'New app');cloneName.dispatchEvent(new Event('input',{bubbles:true}));await delay();button('Folder location').click();await wait(()=>[...document.querySelectorAll('[role=menuitem]')].some(el=>el.getAttribute('aria-label')==='team/cloned'));button('team/cloned').click();await delay();button('Browse').click();await delay();button('Clone and create').click();await wait(()=>window.__calls.filter(c=>c[0]==='create').length===2);
 const cloned=window.__calls.filter(c=>c[0]==='create').at(-1)[1];if(cloned.path!=='/app/cloned'||cloned.name!=='New app'||!window.__calls.some(c=>c[0]==='clone'&&c[1]==='https://github.com/team/cloned'&&c[2]==='/app'))throw Error('Clone flow lost destination or the edited project name');
 let resolveOrigin;window.relay.suggestRepository=()=>new Promise(resolve=>{resolveOrigin=resolve});window.__render('repo');await wait(()=>resolveOrigin);input('Repository URL','https://cursor.com/codebase/zpln/PLTE/tree/main');await delay();resolveOrigin({url:'https://github.com/late/origin'});await delay();if(!document.body.textContent.includes('zpln/PLTE · Cursor Codebase'))throw Error('Late origin overwrote typed input or Cursor preview failed');
 input('Repository URL','git@internal.example:team/app.git');await delay();if(!document.querySelector('[title="internal.example"]')||!document.body.textContent.includes('team/app · internal.example'))throw Error('Unknown hostname unavailable');button('Repository provider').click();await delay();document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await delay();if(document.activeElement!==button('Repository provider'))throw Error('Provider menu did not restore keyboard focus');button('Clear repository').focus();if(document.activeElement!==button('Clear repository'))throw Error('Clear action is not focusable');button('Clear repository').click();await delay();if(document.querySelector('[aria-label="Repository URL"]').value)throw Error('Explicit clear lost');
 window.__render('cleared');await wait(()=>document.querySelector('.project-page'));if(document.querySelector('.git-section__repo'))throw Error('Explicitly cleared repository fell back to origin');
 // Modules: a project with none offers each one; a module's menu configures, moves and removes it.
 const item=label=>{const el=[...document.querySelectorAll('[role="menuitem"]')].find(el=>el.querySelector('.menu__label')?.firstChild?.textContent===label);if(!el)throw Error('Missing menu item '+label);return el};
 const lastUpdate=()=>window.__calls.filter(c=>c[0]==='update').at(-1)[1];
 window.__render('empty');await wait(()=>document.querySelector('.project-modules__choices'));
 if(document.querySelectorAll('.project-modules__choice').length!==4||document.querySelector('[aria-label="Project deployments"]'))throw Error('Empty project should only offer modules');
 [...document.querySelectorAll('.project-modules__choice')].find(el=>el.textContent.startsWith('Tickets')).click();await wait(()=>JSON.stringify(lastUpdate().modules)==='[{"kind":"tickets"}]');
 window.__render('modules');await wait(()=>document.querySelector('[aria-label="Tickets module options"]'));
 const titles=[...document.querySelectorAll('.project-page h2.settings-section__title')].map(el=>el.textContent);if(titles.join()!=='Docs,Tickets,Agent sessions')throw Error('Modules out of order: '+titles);
 if(!document.body.textContent.includes('Only you see this board')||document.querySelector('[aria-label="Assign new ticket to"]'))throw Error('Private board still offers assignment');
 button('Tickets module options').click();await delay();item('Share with agents').click();await wait(()=>JSON.stringify(lastUpdate().modules)==='[{"kind":"docs"},{"kind":"tickets"}]');
 button('Tickets module options').click();await delay();item('Move up').click();await wait(()=>JSON.stringify(lastUpdate().modules)==='[{"kind":"tickets","private":true},{"kind":"docs"}]');
 button('Docs module options').click();await delay();item('Remove Docs').click();await wait(()=>document.body.textContent.includes('Remove Docs from App?'));button('Remove').click();await wait(()=>JSON.stringify(lastUpdate().modules)==='[{"kind":"tickets","private":true}]');
 button('Add module').click();await delay();item('Deployments').click();await wait(()=>JSON.stringify(lastUpdate().modules)==='[{"kind":"docs"},{"kind":"tickets","private":true},{"kind":"deployments"}]');
 return 'Project integration UI checks passed: modules (empty-project choices, order, private board, menu settings, move, remove, add), deployed commits linked to the repository, unsaved/replacement discovery, pagination, selection, explicit token save, cancel/late-result cleanup, sanitized errors, create/edit metadata, origin fallback kept on edit, environments/dashboard/association, manual refresh and stale snapshot.';
})()`)}));
await win.webContents.executeJavaScript('window.__render('+JSON.stringify(process.env.RELAY_UI_SCREENSHOT_PAGE||'project')+')');win.webContents.invalidate();await new Promise(r=>setTimeout(r,250));
if(process.env.RELAY_UI_SCREENSHOT){
const screenshot=async(suffix)=>{win.webContents.invalidate();await new Promise(r=>setTimeout(r,200));require('node:fs').writeFileSync(process.env.RELAY_UI_SCREENSHOT.replace(/\\.png$/,suffix+'.png'),(await win.webContents.capturePage()).toPNG())};
await screenshot('');
if(process.env.RELAY_UI_SCREENSHOT_PAGE==='create'){
await win.webContents.executeJavaScript('document.querySelector("[aria-label=\\"Folder location\\"]").click()');await new Promise(r=>setTimeout(r,50));
await screenshot('-ssh');
await win.webContents.executeJavaScript('Array.from(document.querySelectorAll("[role=menuitem]")).find(b=>b.getAttribute("aria-label")==="This computer").click()');await new Promise(r=>setTimeout(r,50));
await screenshot('-clone');
win.setContentSize(390,650);await screenshot('-narrow');
if(await win.webContents.executeJavaScript('document.querySelector(".project-create").scrollWidth>document.querySelector(".project-create").clientWidth+1'))throw Error('Create project overflows a narrow viewport');
}
}
app.exit(0);
}catch(e){console.error(e);app.exit(1)}});
`);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const virtualDisplay = process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY;
  const code = await new Promise(resolve => {
    const child = spawn(virtualDisplay ? 'xvfb-run' : electron, virtualDisplay ? ['-a', electron, runner, '--no-sandbox'] : [runner, '--no-sandbox'], { stdio: 'inherit', env });
    const timer = setTimeout(() => child.kill('SIGTERM'), 30000);
    child.on('error', error => { clearTimeout(timer); console.error(error); resolve(1); });
    child.on('exit', code => { clearTimeout(timer); resolve(code); });
  });
  if (code !== 0) process.exitCode = 1;
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
