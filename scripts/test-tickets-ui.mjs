// Drive the real ticket components (Tickets page, project Tickets, Inbox triage, quick capture, shortcut setting) in a
// hidden Electron window with a stubbed preload API. Screenshots land in scratch/tickets-ui. No server/model calls.
import { build } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
fs.mkdirSync('scratch', { recursive: true });
const shots = path.resolve('scratch', 'tickets-ui');
fs.mkdirSync(shots, { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch', 'tickets-ui-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), `<div id="root"></div><script type="module" src="/${path.relative(process.cwd(), dir)}/fixture.tsx"></script>`);
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import '../../src/renderer/styles/tokens.css'; import '../../src/renderer/styles/app.css';
import {TicketsPage,ProjectTickets,QuickCapture,CaptureShortcutSetting,ticketsBadge} from '../../src/renderer/components/Tickets';
import {Sidebar} from '../../src/renderer/components/Sidebar';
const calls=[]; const now=Date.now(), h=3600e3;
const avatar={color:'blue',shape:'circle'};
const bots=[{id:'b1',name:'Bea',label:'Frontend',status:'working',avatar,queue:[]},{id:'b2',name:'Cy',label:'Backend',status:'waiting',avatar,queue:[]},{id:'b3',name:'Dee',status:'idle',avatar,queue:[]}];
bots[2].sessions=[{id:'review-session',title:'Supervised delivery',contract:{ownerId:'b3',coordinatorId:'b1',deliverable:'Supervised delivery',scope:'Implement checkout',acceptance:'Checkout test passes',progress:{id:'assignment-ui',state:'review',result:'Checkout implemented',evidence:'Checkout regression passed',gaps:'none',followups:1}}}];
const projects=[{id:'p1',name:'Relay',path:'/code/relay',ticketPrefix:'REL',icon:'folder',color:'blue',instructions:'',instructionFilePolicy:'ask',pinned:false,createdAt:1,lastActivityAt:1},
  {id:'p3',name:'Garden',path:'/code/garden',icon:'leaf',color:'green',instructions:'',instructionFilePolicy:'ask',pinned:false,createdAt:1,lastActivityAt:1},
  {id:'p2',name:'Site',path:'/code/site',ticketPrefix:'SIT',icon:'globe',color:'green',instructions:'',instructionFilePolicy:'ask',pinned:false,createdAt:1,lastActivityAt:1}];
const t=(key,title,extra)=>({id:key.toLowerCase(),key,aliases:[],type:'task',title,notes:'',status:'todo',priority:'normal',labels:[],links:[],createdBy:'user',createdAt:now-5*h,updatedAt:now-2*h,updatedBy:'user',...extra});
const tickets=[
  t('REL-7','Badge on the Tickets button',{projectId:'p1',status:'doing',assigneeId:'b1',type:'story',notes:'Count = needs you + inbox. Layout done, wiring the count next.'}),
  t('REL-9','Migrate project task lists',{projectId:'p1',status:'doing',assigneeId:'b2',priority:'high'}),
  t('REL-4','Codex sign-in loops on Linux',{projectId:'p1',status:'blocked',assigneeId:'b3',type:'bug',priority:'urgent',notes:'Needs a ChatGPT account without 2FA to reproduce.'}),
  t('RLY-3','Look at Linear-style keyboard shortcuts',{status:'inbox',createdAt:now-20*60e3}),
  t('SIT-2','Pricing page copy is out of date',{projectId:'p2',status:'inbox',type:'bug',createdBy:'b1',links:[{kind:'session',botId:'b1',sessionId:'s1'}]}),
  t('REL-11','Quick capture shortcut setting',{projectId:'p1',labels:['settings']}),
  t('REL-12','Document tickets in the README',{projectId:'p1',priority:'low',notes:'The statement still shows both charges. '.repeat(200)}),
  t('SIT-3','Add a cart',{projectId:'p2',priority:'high',assigneeId:'b1'}),
  t('RLY-1','Try a standing desk timer',{}),
  t('REL-2','Ticket keys',{projectId:'p1',status:'done',updatedAt:now-26*h,assigneeId:'b2'}),
];
const state={projects,tickets,bots,messages:{},mcpConnections:[],settings:{userName:'Josh',captureShortcut:'CommandOrControl+Shift+K',primaryAgentId:'b1'}};
const record=name=>async(...args)=>{calls.push([name,...args]);return {...tickets[0],key:'RLY-4'}};
window.relay={reviewWork:record('reviewWork'),updateTicket:record('updateTicket'),mergeTicket:record('mergeTicket'),removeTicket:record('removeTicket'),captureTicket:record('captureTicket'),
  addTicket:record('addTicket'),sendTicket:record('sendTicket'),setTicketPrefix:record('setTicketPrefix'),updateSettings:record('updateSettings'),onEvent:()=>()=>{}};
window.__calls=calls; window.__count=ticketsBadge(state);
const root=createRoot(document.getElementById('root'));
window.__badges=(ticketCount,notificationCount)=>root.render(<Sidebar
  state={{...state,bots:[],projects:[],tickets:Array.from({length:ticketCount},(_,i)=>t('RLY-'+i,'Inbox '+i,{status:'inbox'})),
    notifications:Array.from({length:notificationCount},(_,i)=>({id:'n'+i,title:'Notice',createdAt:now}))}}
  selectedId={null} selectedProjectId={null} missingFolders={new Set()} ticketsSelected={true}
  onSelect={()=>{}} onSearch={()=>{}} onNewAgent={()=>{}} onSettings={()=>{}} onMarkUnread={()=>{}}
  onChoosePrimary={()=>{}} onOpenProject={()=>{}} onOpenTask={()=>{}} onOpenTickets={()=>{}} onNewTicket={()=>{}}/>);

window.__render=page=>root.render(<div className="app" style={{height:'100vh'}}><main className="main">{
  page==='work'?<TicketsPage state={state} onOpenAgent={id=>calls.push(['openAgent',id])} onCapture={()=>calls.push(['capture'])}/>
  :page==='project'?<section className="project-page"><div className="project-page__content"><ProjectTickets state={state} project={projects.find(p=>p.id===window.__project)} onOpenAgent={()=>{}}/></div></section>
  :page==='capture'?<QuickCapture state={state} projectId="p1" onClose={()=>calls.push(['closed'])}/>
  :<div className="settings-card" style={{margin:40}}><CaptureShortcutSetting settings={state.settings}/></div>}</main></div>);
`);
  const out = path.join(dir, 'dist');
  await build({ root: process.cwd(), base: './', logLevel: 'error', build: { outDir: out, emptyOutDir: true, rollupOptions: { input: path.join(dir, 'index.html') } } });
  const html = path.join(out, path.relative(process.cwd(), dir), 'index.html');
  const runner = path.join(dir, 'runner.cjs');
  const page = js => JSON.stringify(`(async()=>{
    const delay=(ms=40)=>new Promise(r=>setTimeout(r,ms));
    const wait=async fn=>{for(let i=0;i<100;i++){if(fn())return;await delay()}throw Error('UI timed out')};
    const button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text||b.getAttribute('aria-label')===text);
    const click=text=>{const el=button(text);if(!el)throw Error('Missing button '+text);el.click()};
    const text=()=>document.body.textContent;
    ${js}
  })()`);
  fs.writeFileSync(runner, `
const {app,BrowserWindow}=require('electron'); const assert=require('node:assert/strict'); const fs=require('node:fs'); const path=require('node:path');
app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))}); app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:1000,height:1250,webPreferences:{contextIsolation:true,nodeIntegration:false,offscreen:true}});
 const run=js=>win.webContents.executeJavaScript(js);
 const shot=async name=>{await new Promise(r=>setTimeout(r,500));win.webContents.invalidate();await new Promise(r=>setTimeout(r,200));fs.writeFileSync(path.join(${JSON.stringify(shots)},name+'.png'),(await win.webContents.capturePage()).toPNG())};
 try {
  await win.loadFile(${JSON.stringify(html)});
  assert.equal(await run('window.__count'),4,'badge: blocked + waiting agent + 2 in the Inbox');

  await run(${page(`window.__render('work');await wait(()=>text().includes('Up next'));
    for(const s of ['Now','Needs you','Inbox','Up next','Done this week'])if(!text().includes(s))throw Error('Missing section '+s);
    const keyOf=row=>row.querySelector('.ticket-key')?.textContent;
    const sections=[...document.querySelectorAll('.settings-section:not(.work-board)')].map(s=>[s.querySelector('h2').textContent,[...s.querySelectorAll('.todo-row')].map(keyOf)]);
    const now=document.querySelector('.todo-row.is-doing');
    const end=[...now.querySelector('.todo-row__end').children].map(el=>el.tagName);
    if(now.querySelector('.ticket-title').textContent!=='Count = needs you + inbox. Layout done, wiring the count next.')throw Error('Board should show the description');
    if(end.join()!=='BUTTON,TIME')throw Error('Avatar then date, got '+end.join());
    if(now.querySelector('.todo-row__avatar').textContent.trim()!=='')throw Error('Avatar should not include the agent name');
    const key=now.querySelector('.ticket-key'), status=now.querySelector('.todo-status');
    if(!(key.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING))throw Error('Ticket number should sit left of the status');
    return sections;`)}).then(sections => assert.deepEqual(sections, [['Now', ['REL-7']], ['Needs you', ['REL-4', 'REL-9']], ['Inbox', ['RLY-3', 'SIT-2']], ['Up next', ['REL-11', 'REL-12', 'SIT-3', 'RLY-1']]]));
  await shot('work');
  await run(${page(`
    const board=document.querySelector('[aria-label="Delegated work"]');
    if(!board||!board.textContent.includes('Ready for review'))throw Error('Missing assignment lifecycle');
    board.querySelector('summary').click();await delay();
    if(!board.textContent.includes('Checkout regression passed')||!board.textContent.includes('none'))throw Error('Review must show evidence and gaps');
    if(!button('Request changes').disabled)throw Error('A change request needs a reason');
    click('Accept as complete');await wait(()=>window.__calls.some(c=>c[0]==='reviewWork'));
    const accepted=window.__calls.find(c=>c[0]==='reviewWork');
    if(JSON.stringify(accepted)!==JSON.stringify(['reviewWork','b3','review-session',true,'']))throw Error('Wrong acceptance target');
    const field=board.querySelector('[aria-label="Changes required"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'Add keyboard coverage');field.dispatchEvent(new Event('input',{bubbles:true}));await delay();
    click('Request changes');await wait(()=>window.__calls.filter(c=>c[0]==='reviewWork').length===2);
    const rejected=window.__calls.filter(c=>c[0]==='reviewWork')[1];
    if(JSON.stringify(rejected)!==JSON.stringify(['reviewWork','b3','review-session',false,'Add keyboard coverage']))throw Error('Missing change-request reason');`)});
  await shot('supervision-review');

  const calls=await run(${page(`
    const inbox=[...document.querySelectorAll('.todo-row.is-inbox')].find(r=>r.textContent.includes('SIT-2'));
    if(!inbox.textContent.includes("Filed by Bea")||!inbox.textContent.includes("Bea's chat"))throw Error('Missing filed-by line');
    [...inbox.querySelectorAll('button')].find(b=>b.textContent.trim()==='Accept').click();await delay();
    await wait(()=>inbox.querySelector('.ticket-accept'));
    inbox.querySelector('.ticket-accept button[type=submit]').click();await delay();
    const first=[...document.querySelectorAll('.todo-row.is-inbox')].find(r=>r.textContent.includes('RLY-3'));
    [...first.querySelectorAll('button')].find(b=>b.textContent.trim()==='Merge…').click();await wait(()=>document.querySelector('.menu'));
    const item=[...document.querySelectorAll('.menu [role=menuitem], .menu button')].find(b=>b.textContent.includes('RLY-1'));item.click();await delay();
    first.querySelector('[aria-label="Dismiss RLY-3"]').click();await delay();click('Delete it');await delay();
    click('New ticket');await delay();
    button('Open REL-12: Document tickets in the README').click();await wait(()=>document.querySelector('.ticket-dialog'));
    const dialog=document.querySelector('.ticket-dialog');
    if(dialog.querySelector('input, textarea'))throw Error('Opening a ticket should show it before editing');
    const head=dialog.querySelector('.ticket-dialog__head'), body=dialog.querySelector('.ticket-dialog__body'), foot=dialog.querySelector('.ticket-dialog__foot');
    if(!head.textContent.includes('Document tickets in the README')||!head.textContent.includes('Todo')||!head.textContent.includes('Low')||!head.textContent.includes('Unassigned'))throw Error('Header should be the title, then status, urgency, and assignee');
    if(head.querySelector('.ticket-key')||head.textContent.includes('REL-12'))throw Error('The key and type breadcrumb should be gone');
    if(foot.closest('.ticket-dialog__body')||head.closest('.ticket-dialog__body'))throw Error('Header and footer should stay outside the scrolling body');
    const box=dialog.getBoundingClientRect();
    if(box.bottom>window.innerHeight-8)throw Error('Ticket dialog extends past the window');
    if(body.scrollHeight<=body.clientHeight)throw Error('A long story should scroll inside the body');
    if(!document.querySelector('[aria-label="Open REL-12: Document tickets in the README"]'))throw Error('The list row should stay in place');
    return window.__calls;`)});
  assert.deepEqual(calls.find(c=>c[0]==='updateTicket'),['updateTicket','sit-2',{status:'todo',type:'bug',priority:'normal'}],'accepting keeps its project');
  assert.deepEqual(calls.find(c=>c[0]==='mergeTicket'),['mergeTicket','rly-3','rly-1']);
  assert.deepEqual(calls.find(c=>c[0]==='removeTicket'),['removeTicket','rly-3']);
  assert.ok(calls.some(c=>c[0]==='capture'));
  await shot('ticket');
  await run(${page(`button('Edit REL-12').click();await wait(()=>document.querySelector('.ticket-dialog [aria-label="Ticket title"]'));
    const title=document.querySelector('[aria-label="Ticket title"]');
    if(!title.closest('.ticket-dialog__head')||title.closest('.ticket-dialog__body'))throw Error('The title stays in the header');
    const save=[...document.querySelectorAll('.ticket-dialog button')].find(b=>b.textContent.trim()==='Save');
    if(!save||save.closest('.ticket-dialog__body'))throw Error('Save stays in the footer');`)});
  await shot('work-editing');

  await run(${page(`window.__project='p2';window.__render('project');await wait(()=>text().includes('Add a cart'));
    if(document.querySelector('.ticket-prefix__chip')||!text().includes('SIT'))throw Error('A project with tickets shows its prefix, not an editor');`)});
  await shot('project');
  await run(${page(`window.__project='p3';window.__render('project');await wait(()=>document.querySelector('.ticket-prefix__chip'));
    document.querySelector('.ticket-prefix__chip').click();await wait(()=>document.querySelector('.ticket-prefix__field'));
    const f=document.querySelector('.ticket-prefix__field');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(f,'gd1n');f.dispatchEvent(new Event('input',{bubbles:true}));await delay();
    document.querySelector('.ticket-prefix').requestSubmit();await wait(()=>window.__calls.some(c=>c[0]==='setTicketPrefix'));
    const call=window.__calls.find(c=>c[0]==='setTicketPrefix');if(call[1]!=='p3'||call[2]!=='GDN')throw Error('Prefix call '+JSON.stringify(call));`)});

  const captured=await run(${page(`window.__render('capture');await wait(()=>document.querySelector('.quick-capture'));
    const picker=document.querySelector('.quick-capture [aria-label="Project"]');
    if(picker.textContent.trim()!=='Relay')throw Error('Missing default project: '+picker.textContent);
    for (const [label, placeholder] of [['Type','Type'],['Status','Status'],['Priority','Priority']]) {
      const el=document.querySelector('[aria-label="'+label+'"]');
      if(el.textContent.trim()!==placeholder)throw Error(label+' shows '+el.textContent.trim());
      if(el.querySelector('.combo__leading'))throw Error(label+' placeholder should not include an icon');
    }
    const set=(el,value)=>{Object.getOwnPropertyDescriptor(el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}))};
    set(document.querySelector('[aria-label="Ticket title"]'),'Call the bank about the card');
    set(document.querySelector('[aria-label="Description"]'),'The annual fee posted twice.');
    await delay();
    return null;`)});
  await shot('capture');
  const typeColors=await run(${page(`
    document.querySelector('.quick-capture [aria-label="Type"]').click();await wait(()=>document.querySelector('.menu'));
    const color=name=>{const item=[...document.querySelectorAll('.menu button, .menu [role=menuitem]')].find(b=>b.textContent.includes(name));return getComputedStyle(item.querySelector('.ticket-type .icon')).color};
    return {bug:color('Bug'),story:color('Story'),task:color('Task'),spike:color('Spike')};`)});
  assert.deepEqual(typeColors,{bug:'rgb(255, 105, 97)',story:'rgb(0, 186, 105)',task:'rgb(77, 155, 255)',spike:'rgb(255, 214, 10)'},'type icons are red, green, blue, and yellow');
  await shot('type-menu');
  const afterCapture=await run(${page(`
    [...document.querySelectorAll('.menu button, .menu [role=menuitem]')].find(b=>b.textContent.includes('Bug')).click();await delay();
    const typeBtn=document.querySelector('.quick-capture [aria-label="Type"]');
    if(typeBtn.textContent.trim()!=='Bug'||!typeBtn.querySelector('.combo__leading'))throw Error('Selected type should show its icon and name');
    if(getComputedStyle(typeBtn.querySelector('.ticket-type .icon')).color!=='rgb(255, 105, 97)')throw Error('Selected bug icon should stay red');
    document.querySelector('.quick-capture [aria-label="Assignee"]').click();await wait(()=>document.querySelector('.menu'));
    const people=[...document.querySelectorAll('.menu [role=menuitem]')].map(b=>b.getAttribute('aria-label'));
    if(people.join()!=='Unassigned,Josh,Bea,Cy,Dee')throw Error('Assignees: '+people.join());
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    await wait(()=>!document.querySelector('.menu'));
    document.querySelector('.quick-capture [aria-label="Project"]').click();await wait(()=>document.querySelector('.menu'));
    const names=[...document.querySelectorAll('.menu .menu__label')].map(l=>l.textContent);
    if(names.join()!=='No project,Relay,Garden,Site')throw Error('Project choices: '+names.join());
    const relay=[...document.querySelectorAll('.menu button, .menu [role=menuitem]')].find(b=>b.textContent.includes('Relay'));
    if(!relay.querySelector('.ticket-project-icon'))throw Error('Project choices should show their icon');
    [...document.querySelectorAll('.menu button, .menu [role=menuitem]')].find(b=>b.textContent.includes('Site')).click();await delay();
    const projectBtn=document.querySelector('.quick-capture [aria-label="Project"]');
    if(projectBtn.textContent.trim()!=='Site'||!projectBtn.querySelector('.ticket-project-icon'))throw Error('Picked project should show its icon and name');
    document.querySelector('.quick-capture form').requestSubmit();await wait(()=>window.__calls.some(c=>c[0]==='closed'));
    return window.__calls;`)});
  const added=afterCapture.find(c=>c[0]==='addTicket');
  assert.deepEqual(added[1],{title:'Call the bank about the card',notes:'The annual fee posted twice.',type:'bug',status:'backlog',priority:'normal',labels:[],projectId:'p2',assigneeId:null,attachments:[]},'the composer saves every field');

  const shortcut=await run(${page(`window.__render('settings');await wait(()=>button('Change the quick capture shortcut'));
    const b=button('Change the quick capture shortcut');if(b.textContent!=='Ctrl+Shift+K')throw Error('Shortcut label '+b.textContent);
    b.focus();b.click();await delay();
    b.dispatchEvent(new KeyboardEvent('keydown',{key:'j',ctrlKey:true,altKey:true,bubbles:true}));await delay();
    return window.__calls.filter(c=>c[0]==='updateSettings');`)});
  assert.deepEqual(shortcut,[['updateSettings',{captureShortcut:'CommandOrControl+Alt+J'}]]);
  for (const [tickets, notifications] of [[1,1],[12,34],[1,12],[12,1],[100,1],[1,100]]) {
    const metrics=await run(${page(`
      window.__badges(TICKET_COUNT,NOTIFICATION_COUNT);
      await wait(()=>document.querySelectorAll('.sidebar__actions .notification-badge').length===2);
      await delay();
      return [...document.querySelectorAll('.sidebar__actions .notification-badge')].map(b=>{
        const r=b.getBoundingClientRect(),p=b.parentElement.getBoundingClientRect();
        return {text:b.textContent,top:r.top-p.top,right:p.right-r.right,height:r.height,padding:getComputedStyle(b).padding};
      });`)}.replace('TICKET_COUNT',tickets).replace('NOTIFICATION_COUNT',notifications));
    assert.deepEqual(metrics.map(m=>m.text),[tickets>99?'99+':String(tickets),notifications>99?'99+':String(notifications)]);
    const geometry=metrics.map(({text,...rest})=>rest);
    assert.deepEqual(geometry[0],geometry[1],'Sidebar badge alignment for '+tickets+'/'+notifications);
  }
  await shot('sidebar-badges');
  console.log('PASS: Sidebar badge alignment (single, multi, mixed, capped counts), Tickets page sections and order, Inbox accept/merge/dismiss, New ticket button, inline edit, project prefix chip and editor, quick capture default project and project picker, shortcut recording. Screenshots in scratch/tickets-ui.'); app.exit(0);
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
  const timer = setTimeout(() => child.kill('SIGTERM'), 45000);
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
  clearTimeout(timer);
  if (code !== 0) throw new Error(`Tickets UI test failed (${code})`);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
