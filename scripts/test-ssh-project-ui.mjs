// Drive the real project components in a hidden Electron window and disposable profile. No server/model calls.
import { build } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch', 'ssh-project-ui-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), `<div id="root"></div><script type="module" src="/${path.relative(process.cwd(), dir)}/fixture.tsx"></script>`);
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import '../../src/renderer/styles/tokens.css'; import '../../src/renderer/styles/app.css';
import {NewProjectDialog,ProjectPage} from '../../src/renderer/components/Projects';
import {McpCards} from '../../src/renderer/components/McpConnections';
const calls=[]; const connection={id:'ssh-project',name:'Remote app',transport:'ssh',ssh:{host:'example.test'},enabled:true,status:'untested',hasCredentials:false,tools:[]};
const project={id:'p1',name:'Remote app',path:'/srv/app',location:{type:'ssh',connectionId:connection.id},icon:'folder',color:'blue',instructions:'',instructionFilePolicy:'ask',createdAt:1,lastActivityAt:1};
const state={projects:[project],tickets:[],bots:[],mcpConnections:[connection],messages:{},providers:{}};
window.relay={listSshServers:async()=>window.__servers??[],browseSshFolder:async(server,folder)=>{calls.push(['browseSshFolder',server,folder]);const path=!folder||folder==='~'?'/home/josh':(folder.startsWith('~/')?'/home/josh/'+folder.slice(2):folder);if(path==='/home/josh/missing')throw Error('missing');return {path,home:'/home/josh',truncated:false,folders:path==='/home/josh'?[{name:'projects',git:false}]:path==='/home/josh/projects'?[{name:'app',git:true}]:[]}},projectGit:async(id)=>{calls.push(['projectGit',id]);return {repo:true,current:'main',base:'main',uncommitted:2,branches:[{name:'main',current:true,relayTask:false,last:{hash:'abc1234',subject:'Remote commit',author:'Dev',at:1}}],branchCount:1,recent:[]}},saveMcpConnection:async(input,id)=>{calls.push(['saveMcpConnection',input,id]);return {...input,id}},updateProject:async(id,patch)=>{calls.push(['updateProject',id,patch]);return {...project,...patch}},chooseDirectory:async()=>{calls.push(['chooseDirectory']);return '/local/app'},createSshProject:async(input,server)=>{calls.push(['createSshProject',input,server]);return project},createProject:async(input)=>{calls.push(['createProject',input]);return {...project,location:undefined}},testMcpConnection:async(id)=>{calls.push(['testMcpConnection',id])},checkSshProject:async(server,folder)=>{calls.push(['checkSshProject',server,folder]);return window.__trusted?{path:folder.replace(/^~/,'/home/josh')}:{hostKey:{host:server.host,keys:[{type:'ssh-ed25519',label:'ED25519',fingerprint:'SHA256:'+'A'.repeat(43)}]}}},trustSshServer:async(server,fp)=>{calls.push(['trustSshServer',server,fp]);window.__trusted=true}};
window.__calls=calls; const root=createRoot(document.getElementById('root'));
window.__render=(page)=>root.render(page==='project'?<ProjectPage state={state} project={project} folderMissing={false} onOpenTask={()=>{}} onOpenAgent={()=>{}}/>:page==='extensions'?<McpCards state={state} query="" onOpen={()=>{}}/>:<NewProjectDialog onClose={()=>{}} onCreated={id=>calls.push(['created',id])}/>);
window.__render('create');
`);
  const out = path.join(dir, 'dist');
  await build({ root: process.cwd(), base: './', logLevel: 'error', build: { outDir: out, emptyOutDir: true, rollupOptions: { input: path.join(dir, 'index.html') } } });
  const html = path.join(out, path.relative(process.cwd(), dir), 'index.html');
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const {app,BrowserWindow}=require('electron'); const assert=require('node:assert/strict');
app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))}); app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,nodeIntegration:false}});
 try {
  await win.loadFile(${JSON.stringify(html)});
  const result=await win.webContents.executeJavaScript(
   ${JSON.stringify(`(async()=>{
    const delay=()=>new Promise(r=>setTimeout(r,30));
    const wait=async(fn)=>{for(let i=0;i<100;i++){if(fn())return;await delay()}throw Error('UI timed out')};
    const clickText=text=>{const el=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text||b.getAttribute('aria-label')===text);if(!el)throw Error('Missing button '+text);el.click()};
    const input=(label,value)=>{const el=document.querySelector('input[aria-label="'+label+'"]');if(!el)throw Error('Missing input '+label);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}))};
    await wait(()=>document.querySelector('.project-drop__source'));
    const fieldStyle=el=>{const s=getComputedStyle(el);return JSON.stringify(['height','fontSize','borderRadius','paddingLeft','paddingRight','backgroundColor','borderTopWidth'].map(k=>s[k]))};
    const standardStyle=fieldStyle(document.querySelector('#project-name'));
    if(getComputedStyle(document.querySelector('#project-name')).height!=='30px')throw Error('Project name must use the standard field height');
    const checkFields=()=>{for(const el of document.querySelectorAll('[role="dialog"] input.field'))if(fieldStyle(el)!==standardStyle)throw Error('Inconsistent project field: '+(el.getAttribute('aria-label')||el.id))};
    document.querySelector('.project-drop__source').click();await delay();clickText('GitHub');await wait(()=>document.querySelector('[aria-label="Repository"]'));checkFields();
    document.querySelector('.project-drop__source').click();await delay();clickText('Remote server (SSH)');await wait(()=>document.querySelector('[aria-label="SSH host"]'));
    checkFields();
    const name=document.querySelector('#project-name');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(name,'Remote app');name.dispatchEvent(new Event('input',{bubbles:true}));await delay();
    input('SSH host','example.test');await delay();input('SSH username','josh');await delay();input('Remote project folder','~/srv/app');await delay();clickText('Create project');
    await wait(()=>document.body.textContent.includes('Confirm this server'));if(window.__calls.some(c=>c[0]==='createSshProject'))throw Error('Created before the host key was trusted');
    clickText('Trust and connect');
    await wait(()=>window.__calls.some(c=>c[0]==='created'));
    const createCalls=[...window.__calls];
    window.__render('project');await wait(()=>document.querySelector('[aria-label="Remote project connection"]'));
    await wait(()=>document.body.textContent.includes('2 uncommitted changes'));if(!window.__calls.some(c=>c[0]==='projectGit'&&c[1]==='p1'))throw Error('Remote page did not read Git');
    if([...document.querySelectorAll('button')].some(b=>b.textContent.includes('Open folder')))throw Error('Remote page exposes local folder action');
    if(!document.querySelector('.project-page__host[title^="example.test"]')||document.querySelector('.project-page__path-text').textContent!=='/srv/app')throw Error('Missing remote location');
    if(!document.querySelector('.connection-badge'))throw Error('Missing connection status badge');
    if([...document.querySelectorAll('.project-page__actions button')].some(b=>b.textContent.includes('Test connection')))throw Error('Test connection should live in Edit project');
    await wait(()=>window.__calls.filter(c=>c[0]==='testMcpConnection').length===2);
    clickText('Edit project');await wait(()=>document.querySelector('input[aria-label="Project location"]'));
    checkFields();
    clickText('Test connection');await wait(()=>document.querySelector('.project-dialog__test.is-ok')?.textContent.trim()==='Connected');
    await wait(()=>window.__calls.filter(c=>c[0]==='testMcpConnection').length===3);
    if(document.querySelector('[aria-label="SSH host"]').value!=='example.test')throw Error('SSH host not prefilled');
    input('SSH host','changed.test');await delay();input('SSH username','deploy');await delay();input('SSH port','2222');await delay();input('SSH identity file','~/.ssh/deploy');await delay();
    input('Project location','/srv/moved-app');await delay();clickText('Save');
    await wait(()=>window.__calls.some(c=>c[0]==='updateProject'));
    await wait(()=>!document.querySelector('[role="dialog"][aria-label="Edit project"]')); 
    window.__render('extensions');await delay();
    if(document.querySelector('[aria-label="Open Remote app"]'))throw Error('Remote project leaked into Extensions');
    window.__servers=[{server:{host:'dev.test',username:'josh'},source:'project',label:'josh@dev.test',detail:'Used by Tracker'},{server:{host:'work'},source:'config',label:'work',detail:'SSH config'}];
    window.__render('create');await wait(()=>document.querySelector('.project-drop__source'));
    document.querySelector('.project-drop__source').click();await delay();clickText('Remote server (SSH)');await wait(()=>document.querySelector('.project-server'));
    if(!document.querySelector('.project-server').textContent.includes('josh@dev.test')||document.querySelector('[aria-label="SSH host"]'))throw Error('Most recent server not preselected');
    clickText('Edit connection details');await wait(()=>document.querySelector('[aria-label="SSH host"]'));
    if(document.querySelector('[aria-label="SSH username"]').value!=='josh')throw Error('Saved server details not prefilled');
    clickText('SSH server');await delay();[...document.querySelectorAll('.context-menu button,[role=menuitem]')].find(b=>b.textContent.includes('New server')).click();await delay();
    if(document.querySelector('[aria-label="SSH host"]').value!=='')throw Error('New server kept the saved details');
    input('SSH host','dev.test');await delay();input('Remote project folder','~/missing');await delay();clickText('Browse…');
    await wait(()=>document.querySelector('[aria-label="Choose remote folder"] .remote-browser__item'));
    if(document.querySelector('.remote-browser__path').textContent!=='~')throw Error('Browser did not fall back to the home folder');
    clickText('projects');await wait(()=>document.querySelector('.remote-browser__path').textContent==='~/projects');
    clickText('app');await wait(()=>document.querySelector('.remote-browser__path').textContent==='~/projects/app');
    clickText('Use this folder');await wait(()=>!document.querySelector('[aria-label="Choose remote folder"]'));
    if(document.querySelector('[aria-label="Remote project folder"]').value!=='~/projects/app')throw Error('Browsed folder not filled in');
    if(document.querySelector('#project-name').value!=='app')throw Error('Project name not taken from the browsed folder');
    if(!window.__calls.some(c=>c[0]==='browseSshFolder'&&c[1].host==='dev.test'))throw Error('Browsed with the wrong server');
    return {createCalls,calls:window.__calls};
   })()`)});
  assert.equal(result.createCalls.find(c=>c[0]==='trustSshServer')[2],'SHA256:'+'A'.repeat(43));
  const call=result.createCalls.find(c=>c[0]==='createSshProject'); assert.equal(call[1].path,'/home/josh/srv/app');assert.equal(call[2].host,'example.test');assert.equal(call[2].username,'josh');
  assert.equal(result.calls.some(c=>c[0]==='chooseDirectory'||c[0]==='createProject'),false);
  assert.deepEqual(result.calls.filter(c=>c[0]==='testMcpConnection').map(c=>c[1]),['ssh-project','ssh-project','ssh-project','ssh-project'],'Verified after create, when the untested page opens, from Edit project, and after saving');
  const saved=result.calls.find(c=>c[0]==='saveMcpConnection');assert.equal(saved[2],'ssh-project');assert.equal(saved[1].enabled,true);assert.deepEqual(saved[1].ssh,{host:'changed.test',username:'deploy',port:2222,identityFile:'~/.ssh/deploy'});
  assert.deepEqual(result.calls.find(c=>c[0]==='updateProject'),['updateProject','p1',{name:'Remote app',path:'/srv/moved-app'}]);
  console.log('PASS: Projects location picker, inline SSH fields, remote project creation, remote page testing, remote Git status, no local folder actions, and SSH projects hidden from Extensions.'); app.exit(0);
 }catch(e){console.error(e);app.exit(1)}
});
`);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY && process.platform === 'linux') {
    env.XDG_RUNTIME_DIR = `/run/user/${process.getuid()}`; env.WAYLAND_DISPLAY = 'wayland-0';
    env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${env.XDG_RUNTIME_DIR}/bus`;
  }
  const child = spawn(electron, [runner, '--no-sandbox', '--disable-gpu', ...(env.WAYLAND_DISPLAY ? ['--ozone-platform=wayland'] : [])], { env, stdio: 'inherit' });
  const timer = setTimeout(() => child.kill('SIGTERM'), 30000);
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
  clearTimeout(timer);
  if (code !== 0) throw new Error(`SSH project UI test failed (${code})`);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
