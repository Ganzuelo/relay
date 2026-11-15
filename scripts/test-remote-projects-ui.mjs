// Remote projects in the new renderer: a project's backing SSH connection never appears in Plugins, and
// starting a task on a remote project grants SSH access explicitly and binds the task to the project.
// Electron fixture over the browser-preview bridge (mockBridge), no model, no network.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/remote-projects-ui-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app"; @source "./fixture.tsx";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import './fixture.css';
const { mockBridge } = await import('../../src/app/dev/mockBridge');
window.relay = mockBridge;
const { createElement: h, useEffect, useState } = React;
const { startAppState, useApp, useReady } = await import('../../src/app/state/store');
const { plugins } = await import('../../src/app/features/plugins');
const { NewTask } = await import('../../src/app/features/projects/NewTask');
const { TooltipProvider } = await import('../../src/app/components/ui/tooltip');
startAppState();
function Root() {
  const ready = useReady();
  const [stage, setStage] = useState('plugins');
  const projects = useApp(s => s.projects);
  useEffect(() => { window.__setStage = setStage; }, []);
  if (!ready) return h('p', null, 'loading');
  const remote = projects.find(p => p.name === 'RemoteProj');
  return h(TooltipProvider, null,
    stage === 'newtask' && remote ? h(NewTask, { key: remote.id, project: remote }) : h(plugins.Page, { route: { feature: 'plugins' } }));
}
createRoot(document.getElementById('root')).render(h(Root));
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true } });
  const check = async function () {
    const wait = async fn => { for (let i = 0; i < 120; i++) { const r = fn(); if (r) return r; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const text = () => document.body.textContent;
    const setValue = (el, value) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };

    // Plugins page on the preview data: the three sample MCP connections, nothing SSH-backed.
    await wait(() => text().includes('Linear'));
    assert(text().includes('GitHub') && text().includes('Context7'), 'sample plugins missing: ' + text().slice(0, 300));

    // Create a remote project through the bridge, as New Project does; its backing SSH connection is created too.
    const project = await window.relay.createSshProject({ name: 'RemoteProj', path: '/home/preview/tracker', instructions: '', instructionFilePolicy: 'ask', icon: 'folder', color: 'black' }, { host: 'example.test', username: 'josh' });
    const state = await window.relay.getState();
    const backing = state.mcpConnections.find(c => c.id === project.location.connectionId);
    assert(backing && backing.transport === 'ssh', 'remote project has no SSH backing connection');
    await new Promise(r => setTimeout(r, 100));
    assert(!text().includes('RemoteProj'), 'project-backed SSH connection leaked into Plugins: ' + text().slice(0, 400));
    assert(!text().includes('Over SSH'), 'an SSH transport card is shown in Plugins');

    // New task on the remote project: explicit grant switch, then a task bound to the project only.
    window.__setStage('newtask');
    await wait(() => text().includes('on another computer'));
    // Luna is waiting on an approval in the sample data; Ares is idle, so pick Ares for the task.
    [...document.querySelectorAll('button')].find(el => el.textContent.includes('Ares')).click();
    await wait(() => text().includes('Give Ares SSH access to RemoteProj'));
    const area = document.querySelector('textarea');
    setValue(area, 'Fix the remote build');
    [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Start task').click();
    let after;
    for (let i = 0; i < 120; i++) { after = await window.relay.getState(); const b = after.bots.find(x => x.id === 'a3'); if (b.sessions.find(s => s.id === b.activeSessionId)?.projectId === project.id) break; await new Promise(r => setTimeout(r, 30)); }
    const ares = after.bots.find(b => b.id === 'a3');
    const task = ares.sessions.find(s => s.id === ares.activeSessionId);
    assert(task && task.projectId === project.id, 'remote task is not bound to the project: ' + JSON.stringify(task));
    assert(!task.trustedProjectId && !task.workspaceMode, 'remote task picked up local trust/worktree state');
    assert(ares.mcpConnectionIds.includes(project.location.connectionId), 'starting the task did not grant SSH access');
    return 'PASS: SSH-backed project hidden from Plugins; remote task granted explicitly and bound to the project.';
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(dir, 'profile'))}); app.disableHardwareAcceleration();
app.whenReady().then(async () => { const win = new BrowserWindow({ show: false, width: 1000, height: 900, webPreferences: { offscreen: true } });
win.webContents.on('console-message', e => { if (e.level === 'error') console.log('renderer:', e.message); });
try { await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))});
console.log(await win.webContents.executeJavaScript(${JSON.stringify('(' + check.toString() + ')()')}));
app.exit(0); } catch (e) { console.error(e); app.exit(1); } });
`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise(resolve => {
    const child = spawn(electron, [runner, '--no-sandbox'], { stdio: 'inherit', env });
    const timeout = setTimeout(() => child.kill(), 90000);
    child.on('error', e => { console.error(e); clearTimeout(timeout); resolve(1); });
    child.on('exit', c => { clearTimeout(timeout); resolve(c); });
  });
  if (code !== 0) process.exitCode = 1;
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
