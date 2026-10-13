import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Coordinator } from './coordinator';
import { saveState } from './store';
import { RelayMcp } from './mcp';
import { guardWidgetFrames, handleUiScheme, registerUiScheme } from './intelligentUi';

let win: BrowserWindow | undefined;
let coordinator: Coordinator;

// One-time migration from the app's previous name. Moves the whole profile (including the
// encryption key safeStorage needs) so Bots, chats and saved keys carry over.
function migrateFromGrokClone() {
  const oldDir = path.join(app.getPath('appData'), 'Grok Clone');
  const newDir = app.getPath('userData');
  // Only the default profile inherits old data; an explicit --user-data-dir (e.g. a test profile) starts clean.
  if (path.resolve(newDir) !== path.resolve(app.getPath('appData'), 'Relay')) return;
  try {
    if (fs.existsSync(oldDir) && !fs.existsSync(path.join(newDir, 'relay'))) {
      if (!fs.existsSync(newDir)) fs.renameSync(oldDir, newDir);
      else fs.cpSync(oldDir, newDir, { recursive: true, force: false, errorOnExist: false });
    }
    const legacy = path.join(newDir, 'grok-clone');
    if (fs.existsSync(legacy) && !fs.existsSync(path.join(newDir, 'relay'))) fs.renameSync(legacy, path.join(newDir, 'relay'));
  } catch (e) {
    console.error('Profile migration failed; starting with the existing Relay profile.', e);
  }
}
migrateFromGrokClone();
registerUiScheme(); // must happen before 'ready'

function createWindow() {
  nativeTheme.themeSource = 'dark';
  win = new BrowserWindow({
    width: 1055, height: 770, useContentSize: true, minWidth: 720, minHeight: 520,
    backgroundColor: '#121212',
    title: 'Relay',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: coordinator.state.settings.spellcheck,
    },
  });
  // Links in messages open in the system browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (url !== win!.webContents.getURL()) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  guardWidgetFrames(win.webContents);
  if (process.env.VITE_DEV_URL) win.loadURL(process.env.VITE_DEV_URL);
  else win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

function registerIpc() {
  const handle = (channel: string, fn: (...args: any[]) => unknown) =>
    ipcMain.handle(channel, async (_e, ...args) => fn(...args));
  handle('saveMcpConnection', (input, id, credentials) => coordinator.connections.save(input, id, credentials));
  handle('testMcpConnection', id => coordinator.connections.test(id));
  handle('removeMcpConnection', id => coordinator.connections.remove(id));
  handle('setAgentMcpConnection', (botId, id, enabled) => coordinator.connections.setAccess(botId, id, enabled));
  handle('getState', () => coordinator.state);
  handle('deleteRole', id => coordinator.deleteRole(id));
  handle('saveRole', (input, id) => coordinator.saveRole(input, id));
  handle('assignRole', (botId, roleId) => coordinator.assignRole(botId, roleId));
  handle('createBot', init => coordinator.createBot(init));
  handle('updateBot', (id, patch) => coordinator.updateBot(id, patch));
  handle('deleteBot', id => coordinator.deleteBot(id));
  handle('markRead', id => coordinator.markRead(id));
  // Events stream while the promise is pending; validation errors reach the composer.
  handle('sendPrompt', (id, text) => coordinator.sendPrompt(id, text));
  handle('interrupt', id => coordinator.interrupt(id));
  handle('resetSession', id => coordinator.resetSession(id));
  handle('startTask', (...args) => coordinator.startTask(...args as Parameters<Coordinator['startTask']>));
  handle('switchTask', (...args) => coordinator.switchTask(...args as Parameters<Coordinator['switchTask']>));
  handle('saveTaskContext', (...args) => coordinator.saveTaskContext(...args as Parameters<Coordinator['saveTaskContext']>));
  handle('respondApproval', (id, requestId, approve) => coordinator.respondApproval(id, requestId, approve));
  handle('updateProvider', (kind, patch) => coordinator.updateProvider(kind, patch));
  handle('setProviderKey', (kind, key) => coordinator.setProviderKey(kind, key));
  handle('testProvider', kind => coordinator.testProvider(kind));
  handle('detectRuntimes', () => coordinator.detectRuntimes());
  handle('refreshAccounts', () => coordinator.refreshAccounts());
  handle('signInOpenAI', () => coordinator.signInOpenAI(url => shell.openExternal(url)));
  handle('signOutOpenAI', () => coordinator.signOutOpenAI());
  handle('updateSettings', patch => coordinator.updateSettings(patch));
  handle('chooseDirectory', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  // Skills
  const skills = coordinator.skills;
  handle('getSkillCatalog', refresh => skills.getCatalog(!!refresh));
  handle('readSkill', id => skills.read(id));
  handle('installSkill', (key, botId) => skills.installCatalog(key, botId));
  handle('installSkillFromFolder', async botId => {
    const r = await dialog.showOpenDialog(win!, { title: 'Choose a skill folder (it contains SKILL.md)', properties: ['openDirectory'] });
    return r.canceled ? null : skills.installFolder(r.filePaths[0], botId);
  });
  handle('importLocalSkills', () => skills.importLocal());
  handle('uninstallSkill', id => skills.uninstall(id));
  handle('setAgentSkill', (botId, id, enabled) => skills.setAgentSkill(botId, id, enabled));
  handle('scoutSkills', botId => skills.scout(botId));
  handle('acceptSkillSuggestion', (botId, key) => skills.acceptSuggestion(botId, key));
  handle('dismissSkillSuggestion', (botId, key) => skills.dismissSuggestion(botId, key));
  handle('approveSkillDraft', id => skills.approveDraft(id));
  handle('discardSkillDraft', id => skills.discardDraft(id));
  handle('addSkillSource', (repo, sub) => skills.addSource(repo, sub));
  handle('removeSkillSource', id => skills.removeSource(id));
  coordinator.onEvent(event => win?.webContents.send('event', event));
}

app.whenReady().then(async () => {
  coordinator = new Coordinator();
  handleUiScheme(id => coordinator.findUiView(id));
  const mcp = new RelayMcp(coordinator.skills, coordinator.connections, coordinator.ui);
  await mcp.start();
  coordinator.setMcp(mcp);
  if (!coordinator.state.settings.userName) coordinator.updateSettings({ userName: os.userInfo().username.replace(/^\w/, c => c.toUpperCase()) });
  registerIpc();
  createWindow();
  coordinator.detectRuntimes().then(() => coordinator.refreshAccounts());
});

app.on('window-all-closed', () => app.quit());
let closing = false;
app.on('before-quit', e => {
  if (closing || !coordinator) return;
  e.preventDefault(); closing = true; saveState(coordinator.state, true);
  coordinator.connections.close().finally(() => app.quit());
});
