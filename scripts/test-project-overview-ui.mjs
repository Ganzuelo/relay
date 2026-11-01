// Exercise the real renderer with mocked IPC in a separate, disposable Electron profile.
import { build } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch', 'project-overview-ui-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), `<div id="root"></div><script type="module" src="/${path.relative(process.cwd(), dir)}/fixture.tsx"></script>`);
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import '../../src/renderer/styles/tokens.css'; import '../../src/renderer/styles/app.css';
import {ProjectPage} from '../../src/renderer/components/Projects';
const calls=[]; const project={id:'p1',name:'App',path:'/app',icon:'folder',color:'blue',instructions:'',instructionFilePolicy:'ask',createdAt:1,lastActivityAt:1,repository:{url:'git@gitlab.com:team/app.git'},deploymentLinks:[{id:'site',provider:'vercel',label:'Review',environment:'Preview',url:'https://app.example.test',dashboardUrl:'https://vercel.com/team/app'}]};
const state={projects:[project],tickets:[],bots:[],mcpConnections:[],messages:{},providers:{}};
window.relay={projectGit:async()=>({repo:true,current:'main',uncommitted:0,branches:[],branchCount:0,recent:[],remote:{url:'https://github.com/origin/app',label:'origin/app',github:true}}),projectDocs:async(id)=>{calls.push(['docs',id]);return []},listDeploymentConnections:async()=>[{id:'c1',name:'Preview status',provider:'vercel',project:'prj_1',hasCredentials:true}]};
window.__calls=calls; const root=createRoot(document.getElementById('root'));
const ssh={id:'ssh1',name:'Server',transport:'ssh',enabled:true,status:'connected',tools:[{name:'ssh_command',description:'Run an approved command',inputSchema:{}}],ssh:{host:'server.test',username:'josh'}};
window.relay.setAgentMcpConnection=async()=>{};
window.__render=page=>{const remote=page==='remote'||page==='problem'||page==='missingConnection';const selected=remote?{...project,id:'remote',name:'Remote',location:{type:'ssh',connectionId:'ssh1'}}:project;const connection=page==='problem'?{...ssh,status:'error',detail:'Connection refused'}:ssh;root.render(<ProjectPage state={{...state,settings:{},mcpConnections:page==='missingConnection'?[]:[connection]}} project={selected} folderMissing={page==='missingFolder'} onOpenTask={()=>{}} onOpenAgent={()=>{}}/>)};
window.__render('project');
`);
  const out = path.join(dir, 'dist');
  await build({ root: process.cwd(), base: './', logLevel: 'error', build: { outDir: out, emptyOutDir: true, rollupOptions: { input: path.join(dir, 'index.html') } } });
  const html = path.join(out, path.relative(process.cwd(), dir), 'index.html');
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))});app.disableHardwareAcceleration();
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1100,height:850,webPreferences:{contextIsolation:true,nodeIntegration:false}});try{
win.showInactive();await win.loadFile(${JSON.stringify(html)});
console.log(await win.webContents.executeJavaScript(${JSON.stringify(`(async()=>{
 const delay=()=>new Promise(r=>setTimeout(r,30));
 const wait=async(fn)=>{for(let i=0;i<100;i++){if(fn())return;await delay()}throw Error('UI timed out')};
 const headings=()=>[...document.querySelectorAll('.project-page h2')].map(el=>el.textContent);
 const common=['Repository','Docs','Tickets','Deployments','Agent sessions'];
 const gear=()=>[...document.querySelectorAll('button')].find(el=>(el.getAttribute('aria-label')||'').startsWith('Project settings'));
 const checkHeaders=()=>{const elements=[...document.querySelectorAll('.project-page h2')];const first=elements[0];const expected=getComputedStyle(first);for(const el of elements){const style=getComputedStyle(el);if(style.fontSize!==expected.fontSize||style.fontWeight!==expected.fontWeight||style.lineHeight!==expected.lineHeight||Math.abs(el.getBoundingClientRect().left-first.getBoundingClientRect().left)>1)throw Error('Inconsistent section heading '+el.textContent);const height=el.closest('.project-page__section-head').getBoundingClientRect().height;if(Math.abs(height-28)>1)throw Error('Inconsistent header height '+el.textContent+' '+height)}};
 await wait(()=>document.querySelector('[aria-label="Open GitLab repository team/app"]'));
 if(document.querySelector('[aria-label="Edit project"]')||document.querySelector('[aria-label="Instructions"]'))throw Error('Edit project or Instructions stayed on the overview');
 if(!gear()||document.querySelector('[aria-label="Isolate coding tasks in worktrees"]'))throw Error('Overview is missing settings or still shows coding-task controls');
 if(JSON.stringify(headings())!==JSON.stringify(common))throw Error('Local section order changed: '+JSON.stringify(headings()));checkHeaders();
 if(document.querySelector('.project-page__section-head .git-section__repo'))throw Error('Repository identity still in heading');
 if(!document.body.textContent.includes('No agent sessions for this project yet.'))throw Error('Missing sessions empty state');
 window.__calls.length=0;window.__render('remote');await wait(()=>gear()&&document.querySelector('.connection-badge'));await delay();
 if(JSON.stringify(headings())!==JSON.stringify(common))throw Error('Remote section order differs: '+JSON.stringify(headings()));checkHeaders();
 await wait(()=>window.__calls.some(c=>c[0]==='docs'&&c[1]==='remote')&&document.body.textContent.includes('No Markdown files in the project root or a docs folder.'));
 if(document.body.textContent.includes('Remote project docs aren’t available here yet.'))throw Error('Remote docs still disabled');
 document.querySelector('[aria-label="Docs module options"]').click();
 await wait(()=>document.querySelector('[aria-label="Choose folders…"]'));
 if(document.querySelector('[aria-label="Choose folders…"]').disabled)throw Error('Choose folders disabled on a remote project');
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 await delay();
 gear().click();await wait(()=>document.querySelector('.project-access-tools'));
 const tools=document.querySelector('.project-access-tools');if(!tools||tools.open)throw Error('Tools not nested/collapsed');tools.querySelector('summary').click();await delay();if(!tools.open)throw Error('Tools cannot expand');
 document.querySelector('.project-settings__back').click();await wait(()=>!document.querySelector('.project-access-tools'));
 window.__render('problem');await wait(()=>document.body.textContent.includes('Connection refused')&&[...document.querySelectorAll('button')].some(el=>el.textContent.trim()==='Settings'));const problem=document.querySelector('.mcp-status');if(!(problem.compareDocumentPosition(document.querySelector('.project-page h2'))&Node.DOCUMENT_POSITION_FOLLOWING))throw Error('SSH warning below content');
 window.__render('missingConnection');await wait(()=>document.body.textContent.includes('Connection unavailable'));if(JSON.stringify(headings())!==JSON.stringify(common))throw Error('Missing connection changed section order');
 window.__render('missingFolder');await wait(()=>document.body.textContent.includes('Locate the project folder to read docs.'));if(JSON.stringify(headings())!==JSON.stringify(common))throw Error('Missing folder changed section order');checkHeaders();
 window.__render('project');await delay();if(document.querySelector('[aria-label="Allow "]')||document.body.textContent.includes('Agent access'))throw Error('Remote controls leaked into local project');
 return 'PASS: uniform local/remote/missing-folder headings, stable section order, empty states, settings-hosted tools and prominent SSH errors.';

})()`)}));
await win.webContents.executeJavaScript('window.__render("project")');await new Promise(r=>setTimeout(r,300));
if(process.env.RELAY_UI_SCREENSHOT)require('node:fs').writeFileSync(process.env.RELAY_UI_SCREENSHOT,(await win.webContents.capturePage()).toPNG());
if(process.env.RELAY_UI_SCREENSHOT){await win.webContents.executeJavaScript('window.__render("remote")');await new Promise(r=>setTimeout(r,300));await win.webContents.executeJavaScript('document.querySelector(".connection-badge").scrollIntoView({block:"end"})');await new Promise(r=>setTimeout(r,150));require('node:fs').writeFileSync(process.env.RELAY_UI_SCREENSHOT+'.remote.png',(await win.webContents.capturePage()).toPNG());}
win.setSize(520,850);await new Promise(r=>setTimeout(r,100));await win.webContents.executeJavaScript('if(document.querySelector(".project-page").scrollWidth>document.querySelector(".project-page").clientWidth)throw Error("Overview overflows at narrow width")');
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
