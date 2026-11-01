// Real ChatView composer in a hidden Electron test window: the task worktree chip, the + menu choices and the
// review dialog's merge and two-step discard. IPC is mocked; no production app or profile is launched.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
const scratch = path.resolve('scratch');
fs.mkdirSync(scratch, { recursive: true });
const fixture = fs.mkdtempSync(path.join(scratch, 'worktree-ui-'));
const now = Date.now();
const trust = { version: 1, generation: '00000000-0000-4000-8000-000000000000', projectId: 'p1', selectedPath: 'C:\\repo', root: 'C:\\repo', device: '1', inode: '2', createdNs: '3', trustedAt: now };
const workspace = { id: 'a'.repeat(32), projectId: 'p1', mode: 'git-worktree', projectPath: 'C:\\repo', executionPath: 'C:\\store\\' + 'a'.repeat(32),
  worktreePath: 'C:\\store\\' + 'a'.repeat(32), resourceKey: 'k', repositoryRoot: 'C:\\repo', branch: 'relay/task/' + 'a'.repeat(32), baseCommit: 'abcdef1234567', createdAt: now };
const session = { id: 's1', title: 'Fix it', createdAt: now, configuration: '[]', checkpoint: { objective: '', decisions: '', files: '', completed: '', remaining: '' }, carryover: '',
  trustedProjectId: 'p1', workspaceMode: 'worktree', workspace };
const bot = { id: 'b1', name: 'Builder', runtime: 'claude-code', permissions: 'auto', status: 'idle', avatar: { shape: 'circle', color: 'blue' }, createdAt: now, lastActivityAt: now,
  unread: false, sessions: [session], activeSessionId: 's1' };
const projects = [
  { id: 'p1', name: 'Repo', path: 'C:\\repo', createdAt: now, folderTrust: trust, isolateAgentTasks: true, integrationBranch: 'main' },
  { id: 'p2', name: 'Other', path: 'C:\\other', createdAt: now, folderTrust: { ...trust, projectId: 'p2', root: 'C:\\other', selectedPath: 'C:\\other' }, isolateAgentTasks: false },
];
await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatView } from './src/renderer/components/ChatView';
let bot: any = ${JSON.stringify(bot)};
const state: any = { bots: [bot], messages: { b1: [] }, projects: ${JSON.stringify(projects)}, skills: [], providers: {}, settings: {}, mcpConnections: [], tickets: [], routines: [], accounts: { openai: {} } };
const calls: any[] = [];
(window as any).calls = calls;
let mergeResult: any = Promise.resolve('Merged');
let checkpoints: any[] = [{ id: '2'.repeat(40), folder: 'repo', label: "Before Builder's turn", createdAt: Date.now() }, { id: '1'.repeat(40), folder: 'repo', label: "Before Builder's turn", createdAt: Date.now() - 60000 }];
const changes = { branch: ${JSON.stringify(workspace.branch)}, baseCommit: 'abcdef1234567', worktreePath: 'C:\\\\store\\\\x', commits: 1,
  files: [{ status: 'M', path: 'a.txt' }], untracked: ['b.txt'], dirty: false, integrationBranch: 'main', diff: 'diff --git a/a.txt b/a.txt\\n-one\\n+two', diffTruncated: false };
(window as any).relay = { listSkills: async () => [], listModels: async () => [], listMcpConnections: async () => [], listProjects: async () => [], listTickets: async () => [], listCommands: async () => [], onEvent: () => () => {},
  taskWorkspaceChanges: async (id: string) => { calls.push(['changes', id]); return changes; },
  mergeTaskWorkspace: (id: string) => { calls.push(['merge', id]); return mergeResult; },
  discardTaskWorkspace: async (id: string) => { calls.push(['discard', id]); return 'Discarded'; },
  listTaskCheckpoints: async (id: string) => { calls.push(['checkpoints', id]); return checkpoints; },
  restoreTaskCheckpoint: async (id: string, checkpointId: string) => { calls.push(['rollback', id, checkpointId]); checkpoints = [{ id: 'c'.repeat(40), folder: 'repo', label: 'Restored checkpoint 1111111', createdAt: Date.now() }, ...checkpoints]; },
  setTaskProject: async (...args: any[]) => { calls.push(['bind', ...args]); },
  submitPrompt: async (...args: any[]) => { calls.push(['submit', ...args]); } };
const root = createRoot(document.getElementById('root')!);
const render = () => root.render(<ChatView bot={bot} state={{ ...state, bots: [bot] }} messages={[]} accentMode="bot" spellcheck={false} detailsOpen={false}
  onToggleDetails={() => {}} onViewSkill={() => {}} onOpenBot={() => {}} onReviewMemory={() => {}} />);
(window as any).fixture = {
  failMerge() { mergeResult = Promise.reject(new Error('Merging conflicts, so nothing was merged.')); },
  noWorktree() { bot = { ...bot, sessions: [{ ...bot.sessions[0], workspace: undefined }] }; render(); },
  shared() { bot = { ...bot, sessions: [{ ...bot.sessions[0], workspace: undefined, workspaceMode: undefined }] }; render(); },
  typePrompt(value: string) { const el = document.querySelector('[aria-label=Prompt]') as HTMLTextAreaElement; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!; set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); el.setSelectionRange(value.length, value.length); el.dispatchEvent(new Event('select', { bubbles: true })); },
  clickSend() { (Array.from(document.querySelectorAll('button')).find(b => b.getAttribute('aria-label') === 'Send message') as HTMLButtonElement)?.click(); },
};
render();
` }, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', outfile: path.join(fixture, 'ui.js'), logLevel: 'error' });
fs.writeFileSync(path.join(fixture, 'ui.html'), '<!doctype html><html><body><div id="root"></div><script src="ui.js"></script></body></html>');
fs.writeFileSync(path.join(fixture, 'boot.cjs'), `
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
app.setPath('userData', ${JSON.stringify(path.join(fixture, 'profile'))});
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false, nodeIntegration: false } });
  const evaluate = code => window.webContents.executeJavaScript(code);
  const wait = async expression => { for (let i = 0; i < 150; i++) { if (await evaluate('!!(' + expression + ')')) return; await new Promise(r => setTimeout(r, 20)); } throw Error('Timed out: ' + expression + '\\n' + await evaluate('document.body.innerText')); };
  const menuLabels = 'Array.from(document.querySelectorAll(".menu [role=menuitem], .menu button")).map(b => b.textContent.trim())';
  const clickMenu = label => evaluate('Array.from(document.querySelectorAll(".menu [role=menuitem], .menu button")).find(b => b.textContent.trim() === ' + JSON.stringify(label) + ').click()');
  const button = text => 'Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === ' + JSON.stringify(text) + ')';
  try {
    await window.loadFile(${JSON.stringify(path.join(fixture, 'ui.html'))});
    await wait('document.querySelector(".task-project .chip")');
    assert.match(await evaluate('document.querySelector(".task-project .chip").textContent'), /Repo · trusted · worktree aaaaaaa/);

    // The + menu offers the other project in both modes; while a worktree exists, switching is disabled.
    await evaluate('document.querySelector(".composer__plus").click()');
    await wait('document.querySelector(".menu")');
    const labels = await evaluate(menuLabels);
    for (const label of ['Work in the shared Repo folder', 'Work in Other', 'Work in a Other worktree']) assert.ok(labels.includes(label), label + ' in ' + labels);
    assert.ok(!labels.includes('Work in a Repo worktree'), 'current mode is not offered again');
    assert.equal(await evaluate('Array.from(document.querySelectorAll(".menu [role=menuitem], .menu button")).find(b => b.textContent.trim() === "Work in Other").disabled || Array.from(document.querySelectorAll(".menu [role=menuitem], .menu button")).find(b => b.textContent.trim() === "Work in Other").getAttribute("aria-disabled") === "true"'), true);
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    await wait('!document.querySelector(".menu")');

    // Review shows files and the diff; a failed merge keeps the dialog open with the error.
    await evaluate('document.querySelector(".task-project__review").click()');
    await wait('document.querySelector(".worktree-diff")');
    assert.match(await evaluate('document.querySelector(".worktree-files").textContent'), /a\\.txt[\\s\\S]*b\\.txt/);
    assert.match(await evaluate('document.querySelector(".worktree-diff").textContent'), /\\+two/);
    assert.match(await evaluate('document.querySelector(".worktree-dialog").textContent'), /Merges into main/);
    await evaluate('window.fixture.failMerge()');
    await evaluate(button('Merge into main') + '.click()');
    await wait('document.querySelector(".worktree-dialog [role=alert]")');
    assert.match(await evaluate('document.querySelector(".worktree-dialog [role=alert]").textContent'), /conflicts/);

    // Discard takes two clicks.
    await evaluate(button('Discard') + '.click()');
    assert.ok(await evaluate('!!' + button('Discard changes for good')), 'first click only asks for confirmation');
    assert.equal(await evaluate('window.calls.filter(c => c[0] === "discard").length'), 0);
    await evaluate(button('Discard changes for good') + '.click()');
    await wait('!document.querySelector(".worktree-dialog")');
    assert.deepEqual(await evaluate('window.calls.map(c => c[0])'), ['changes', 'merge', 'discard']);

    // Checkpoints: newest first, and rolling back takes two clicks.
    await evaluate('document.querySelector(".task-project__checkpoints").click()');
    await wait('document.querySelectorAll(".checkpoint-list li").length === 2');
    assert.match(await evaluate('document.querySelector(".checkpoint-list li").textContent'), /latest/);
    await evaluate('document.querySelectorAll(".checkpoint-list li")[1].querySelector("button").click()');
    assert.equal(await evaluate('window.calls.filter(c => c[0] === "rollback").length'), 0, 'first click only asks for confirmation');
    await evaluate(button('Roll back folder') + '.click()');
    await wait('document.querySelectorAll(".checkpoint-list li").length === 3');
    assert.deepEqual(await evaluate('window.calls.find(c => c[0] === "rollback")'), ['rollback', 'b1', '1'.repeat(40)]);
    assert.match(await evaluate('document.body.textContent'), /saved as a checkpoint/);
    await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === "Close checkpoints").click()');
    await wait('!document.querySelector(".checkpoint-list")');

    // Before the first run, the chip says when the worktree will appear and there is nothing to review.
    await evaluate('window.fixture.noWorktree()');
    await wait('document.querySelector(".task-project .chip").textContent.includes("worktree on next run")');
    assert.equal(await evaluate('!!document.querySelector(".task-project__review")'), false);
    await evaluate('window.fixture.shared()');
    await evaluate('document.querySelector(".composer__plus").click()');
    await wait('document.querySelector(".menu")');
    await clickMenu('Work in Repo');
    await wait('window.calls.some(c => c[0] === "bind")');
    assert.deepEqual(await evaluate('window.calls.find(c => c[0] === "bind")'), ['bind', 'b1', 'p1', 'worktree']);
    // One @ menu lists Agents and Projects; picking a project inserts @Name, and sending binds the task to it first.
    await evaluate('window.fixture.shared()');
    await evaluate('window.fixture.typePrompt("@Oth")');
    await wait('document.querySelector(".mention-menu")');
    assert.match(await evaluate('document.querySelector(".mention-menu").textContent'), /Other[\s\S]*Project/);
    await evaluate('Array.from(document.querySelectorAll(".mention-menu__row")).find(b => b.textContent.includes("Other")).click()');
    assert.match(await evaluate('document.querySelector("[aria-label=Prompt]").value'), /^@Other /);
    await evaluate('window.fixture.typePrompt("@Other fix the thing")');
    await evaluate('window.fixture.clickSend()');
    await wait('window.calls.some(c => c[0] === "submit")');
    assert.deepEqual(await evaluate('window.calls.filter(c => c[0] === "bind").at(-1)'), ['bind', 'b1', 'p2'], 'sending a @project mention binds the task to that project');
    assert.deepEqual(await evaluate('window.calls.find(c => c[0] === "submit")'), ['submit', 'b1', '@Other fix the thing', [], []]);
    console.log('PASS: real ChatView shows the worktree chip, offers shared and worktree binding per trusted project, reviews files and diff, keeps merge errors in the dialog, needs two clicks to discard, lists checkpoints and needs two clicks to roll back, and binds a task to a @project mention on send.');
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const electron = process.platform === 'win32' ? 'electron.exe' : 'electron';
const result = spawnSync(path.resolve('node_modules/electron/dist', electron), [path.join(fixture, 'boot.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 60000 });
process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
fs.rmSync(fixture, { recursive: true, force: true });
assert.equal(result.error, undefined); assert.equal(result.status, 0);
