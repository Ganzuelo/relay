// Skills library in the new renderer: catalog install, preview, installed viewer + uninstall, sources,
// and agent assignment in bot mode — over the preview bridge. Electron fixture, no network.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/skills-ui-'));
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
const { SkillsLibrary, SkillProposalCard } = await import('../../src/app/features/skills/library');
const { AgentDetails } = await import('../../src/app/features/agents/AgentDetails');
const { Sheet } = await import('../../src/app/components/ui/sheet');
const { TooltipProvider } = await import('../../src/app/components/ui/tooltip');
startAppState();
function DetailsStage() {
  const bots = useApp(s => s.bots);
  const bot = bots.find(b => b.id === 'a3');
  return h(Sheet, { open: true }, h(AgentDetails, { agent: bot }));
}
function Root() {
  const ready = useReady();
  const [stage, setStage] = useState('library');
  useEffect(() => { window.__setStage = setStage; }, []);
  if (!ready) return h('p', null, 'loading');
  const proposal = { id: 'sp1', botId: 'a1', sessionId: 's1', role: 'skill', createdAt: Date.now(), text: 'Sort new issues by severity and owner.', skill: { skillId: 'draft-triage', name: 'Triage incoming issues', kind: 'new', status: 'pending' } };
  return h(TooltipProvider, null, h('main', { className: 'bg-background text-foreground mx-auto max-w-3xl p-6' },
    stage === 'bot' ? h(SkillsLibrary, { key: 'bot', botId: 'a3' })
    : stage === 'details' ? h(DetailsStage)
    : stage === 'proposal' ? h(SkillProposalCard, { message: proposal })
    : h(SkillsLibrary, { key: 'library' })));
}
createRoot(document.getElementById('root')).render(h(Root));
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true } });
  const check = async function () {
    const wait = async fn => { for (let i = 0; i < 140; i++) { const r = fn(); if (r) return r; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const text = () => document.body.textContent;
    const pollState = async fn => { let last; for (let i = 0; i < 140; i++) { const s = await window.relay.getState(); last = s; if (fn(s)) return s; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out waiting for state: ' + JSON.stringify({ skills: last.skills.map(s => s.id), sources: last.skillSources.map(s => s.repo), a3: last.bots.find(b => b.id === 'a3').skills })); };
    const setValue = (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const buttonByText = (t, scope) => [...(scope ?? document).querySelectorAll('button')].find(el => el.textContent.trim() === t);
    const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // Catalog: an installed skill reads Installed; installing Code review adds it to the library.
    await wait(() => text().includes('Code review'));
    assert(text().includes('Installed'), 'installed catalog entry not marked');
    const card = document.querySelector('[aria-label="Preview Code review"]').closest('div');
    buttonByText('Install', card).click();
    await pollState(s => s.skills.some(x => x.id === 'code-review'));

    // Preview a catalog skill, then close with Escape.
    document.querySelector('[aria-label="Preview Web research"]').click();
    await wait(() => text().includes('Follow these steps'));
    escape();
    await wait(() => !text().includes('Preview') || !document.querySelector('[role="dialog"]'));

    // Installed: open the viewer for Code review and uninstall it (two-step confirm).
    buttonByText('Installed').click();
    await wait(() => text().includes('used by 0 agent(s)') || text().includes('Code review'));
    [...document.querySelectorAll('button')].find(el => el.textContent.includes('Code review')).click();
    await wait(() => text().includes('Follow these steps'));
    buttonByText('Uninstall').click();
    await wait(() => text().includes('Remove Code review from Relay'));
    [...document.querySelectorAll('button')].filter(el => el.textContent.trim() === 'Uninstall').at(-1).click();
    await pollState(s => !s.skills.some(x => x.id === 'code-review'));

    // Sources: add a source; it lists untrusted.
    buttonByText('Sources').click();
    await wait(() => text().includes('Catalog sources'));
    setValue(document.querySelector('[aria-label="GitHub owner/repo or Git URL"]'), 'example/skills-repo');
    buttonByText('Add source').click();
    await pollState(s => s.skillSources.some(x => x.repo === 'example/skills-repo'));

    // Bot mode: Add installs the skill and enables it for Ares in one step.
    window.__setStage('bot');
    await wait(() => text().includes('on Ares'));
    const botCard = document.querySelector('[aria-label="Preview Web research"]').closest('div');
    buttonByText('Add', botCard).click();
    await pollState(s => s.bots.find(b => b.id === 'a3').skills?.includes('web-research') && s.skills.some(x => x.id === 'web-research'));

    // Agent details: Find skills scouts suggestions; Add installs+enables, Write it creates a draft, Dismiss drops one.
    window.__setStage('details');
    await wait(() => text().includes('Find skills'));
    buttonByText('Find skills').click();
    await wait(() => text().includes('Daily standup notes'));
    const suggestionRow = name => [...document.querySelectorAll('li')].find(el => el.textContent.includes(name) && el.querySelector('button'));
    buttonByText('Add', suggestionRow('Code review')).click();
    await pollState(s => s.bots.find(b => b.id === 'a3').skills?.includes('code-review'));
    buttonByText('Write it', suggestionRow('Daily standup notes')).click();
    await pollState(s => s.skills.some(x => x.id === 'daily-standup-notes' && x.status === 'draft' && x.ownerAgentId === 'a3'));
    buttonByText('Find skills').click();
    await wait(() => document.querySelector('[aria-label="Dismiss Daily standup notes"]'));
    document.querySelector('[aria-label="Dismiss Daily standup notes"]').click();
    await pollState(s => !(s.bots.find(b => b.id === 'a3').skillSuggestions ?? []).some(x => x.name === 'Daily standup notes'));

    // In-chat proposal card: Approve activates the draft and puts it on its author (Luna).
    window.__setStage('proposal');
    await wait(() => text().includes('wants to save a new skill'));
    buttonByText('Approve').click();
    await pollState(s => s.skills.find(x => x.id === 'draft-triage')?.status === 'active' && s.bots.find(b => b.id === 'a1').skills?.includes('draft-triage'));
    return 'PASS: catalog install, preview, viewer uninstall, source add, agent assignment, scouting/suggestions, and the proposal card.';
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
