import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Coordinator } from './coordinator';
import { trustRepository } from './projects';
import { saveState } from './store';
import { RelayMcp } from './mcp';
import { guardWidgetFrames, handleUiScheme, registerUiScheme } from './intelligentUi';
import { attachContextMenu } from './contextMenu';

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
// Its own taskbar identity on Windows, so the taskbar shows Relay's icon instead of grouping it under electron.exe.
if (process.platform === 'win32') app.setAppUserModelId('dev.relay.desktop');

/**
 * No title bar, like Grok Bot: on Windows the native minimize/maximize/close buttons float over the top-right
 * corner (title bar overlay, 52px tall area, window background color); on macOS the traffic lights stay inset.
 * The renderer marks its top strip as draggable and keeps clear of the buttons (env(titlebar-area-*)).
 */
const TITLE_BAR_HEIGHT = 51;
function chromeOptions(): Electron.BrowserWindowConstructorOptions {
  if (process.platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 15 } };
  if (process.platform === 'win32') return { titleBarStyle: 'hidden', titleBarOverlay: { color: '#121212', symbolColor: '#ffffff', height: TITLE_BAR_HEIGHT } };
  return {};
}

function createWindow() {
  nativeTheme.themeSource = 'dark';
  win = new BrowserWindow({
    width: 1055, height: 770, useContentSize: true, minWidth: 720, minHeight: 520,
    backgroundColor: '#121212',
    title: 'Relay',
    icon: path.join(__dirname, '../../assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    ...chromeOptions(),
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
  attachContextMenu(win);
  if (process.env.VITE_DEV_URL) win.loadURL(process.env.VITE_DEV_URL);
  else win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

function registerIpc() {
  const handle = (channel: string, fn: (...args: any[]) => unknown) =>
    ipcMain.handle(channel, async (_e, ...args) => fn(...args));
  handle('saveRoutine', (botId, input, id) => coordinator.routines.save(botId, input, id));
  handle('setRoutineEnabled', (id, enabled) => coordinator.routines.setEnabled(id, enabled));
  handle('deleteRoutine', id => coordinator.routines.remove(id));
  handle('runRoutine', id => coordinator.routines.run(id));
  handle('getRoutineWebhook', id => coordinator.routines.webhookCredentials(id));
  handle('listModels', runtime => coordinator.listModels(runtime));
  handle('saveMcpConnection', (input, id, credentials) => coordinator.connections.save(input, id, credentials));
  handle('testMcpConnection', id => coordinator.connections.test(id));
  handle('signInMcpConnection', id => coordinator.connections.signIn(id, url => shell.openExternal(url)));
  handle('cancelMcpSignIn', id => coordinator.connections.cancelSignIn(id));
  handle('signOutMcpConnection', id => coordinator.connections.signOut(id));
  handle('removeMcpConnection', id => coordinator.connections.remove(id));
  handle('setAgentMcpConnection', (botId, id, enabled) => coordinator.connections.setAccess(botId, id, enabled));
  handle('getState', () => coordinator.state);
  handle('deleteRole', id => coordinator.deleteRole(id));
  handle('saveRole', (input, id) => coordinator.saveRole(input, id));
  handle('assignRole', (botId, roleId) => coordinator.assignRole(botId, roleId));
  handle('createBot', init => coordinator.createBot(init));
  handle('updateBot', (id, patch) => coordinator.updateBot(id, patch));
  handle('deleteBot', id => coordinator.deleteBot(id));
  handle('setPrimaryAgent', id => coordinator.setPrimaryAgent(id));
  handle('createPrimaryAgent', () => coordinator.createPrimaryAgent());
  handle('markRead', id => coordinator.markRead(id));
  // Events stream while the promise is pending; validation errors reach the composer.
  handle('sendPrompt', (id, text, mentions) => coordinator.sendPrompt(id, text, mentions));
  handle('interrupt', id => coordinator.interrupt(id));
  handle('resetSession', id => coordinator.resetSession(id));
  handle('startTask', (...args) => coordinator.startTask(...args as Parameters<Coordinator['startTask']>));
  handle('switchTask', (...args) => coordinator.switchTask(...args as Parameters<Coordinator['switchTask']>));
  handle('saveTaskContext', (...args) => coordinator.saveTaskContext(...args as Parameters<Coordinator['saveTaskContext']>));
  handle('respondApproval', (id, requestId, approve, remember) => coordinator.respondApproval(id, requestId, approve, !!remember));
  handle('resetAppGrants', (botId, connectionId) => coordinator.connections.resetGrants(botId, connectionId));
  handle('updateProvider', (kind, patch) => coordinator.updateProvider(kind, patch));
  handle('setProviderKey', (kind, key) => coordinator.setProviderKey(kind, key));
  handle('testProvider', kind => coordinator.testProvider(kind));
  handle('detectRuntimes', () => coordinator.detectRuntimes());
  handle('refreshAccounts', () => coordinator.refreshAccounts());
  handle('signInOpenAI', () => coordinator.signInOpenAI(url => shell.openExternal(url)));
  handle('signOutOpenAI', () => coordinator.signOutOpenAI());
  handle('updateSettings', patch => coordinator.updateSettings(patch));
  handle('setTitleBarColor', color => {
    if (process.platform !== 'win32' || !win || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return;
    win.setTitleBarOverlay({ color, symbolColor: '#ffffff', height: TITLE_BAR_HEIGHT });
  });
  handle('chooseDirectory', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  // Projects
  handle('listProjects', () => coordinator.projects.list());
  handle('createProject', input => coordinator.projects.save(input));
  handle('updateProject', (id, patch) => coordinator.projects.update(id, patch));
  handle('removeProject', id => coordinator.projects.remove(id));
  handle('trustRepository', folder => trustRepository(folder));
  handle('openProjectFolder', async id => {
    const error = await shell.openPath(coordinator.projects.get(id).path);
    if (error) throw new Error(error);
  });
  // Skills
  const skills = coordinator.skills;
  handle('getSkillCatalog', refresh => skills.getCatalog(!!refresh));
  handle('readSkill', id => skills.read(id));
  handle('readCatalogSkill', key => skills.readCatalog(key));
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
  handle('applySetup', (botId, messageId, approval) => coordinator.applySetup(botId, messageId, approval));
  handle('dismissSetup', (botId, messageId) => coordinator.dismissSetup(botId, messageId));
  handle('discardSkillDraft', id => skills.discardDraft(id));
  handle('addSkillSource', (repo, sub) => skills.addSource(repo, sub));
  handle('removeSkillSource', id => skills.removeSource(id));
  // Memory
  handle('listMemories', query => coordinator.listMemories(query));
  handle('saveMemory', (input, id) => coordinator.saveMemory(input, id));
  handle('deleteMemory', id => coordinator.deleteMemory(id));
  handle('clearMemories', () => coordinator.clearMemories());
  handle('undoMemory', (botId, messageId) => coordinator.undoMemory(botId, messageId));
  coordinator.onEvent(event => {
    win?.webContents.send('event', event);
    if (event.type === 'notify') notify(event.botId, event.title, event.body);
  });
}

/** Held until closed or clicked; a garbage-collected Notification loses its click handler. */
const shown = new Set<Notification>();
/** An agent's ping (notify_user): a desktop notification that opens its chat, plus a taskbar flash. */
function notify(botId: string, title: string, body: string) {
  if (win && !win.isFocused()) win.flashFrame(true);
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: false });
  shown.add(n);
  n.on('click', () => {
    shown.delete(n);
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    win.webContents.send('event', { type: 'open-bot', botId });
  });
  n.on('close', () => shown.delete(n));
  n.show();
}

app.whenReady().then(async () => {
  coordinator = new Coordinator();
  handleUiScheme(id => coordinator.findUiView(id));
  const mcp = new RelayMcp(coordinator.skills, coordinator.connections, coordinator.ui, coordinator, coordinator.memoryTools, coordinator.setupTools);
  await mcp.start();
  coordinator.setMcp(mcp);
  await coordinator.routines.start();
  if (!coordinator.state.settings.userName) coordinator.updateSettings({ userName: os.userInfo().username.replace(/^\w/, c => c.toUpperCase()) });
  registerIpc();
  createWindow();
  coordinator.detectRuntimes().then(() => coordinator.refreshAccounts());
});

app.on('window-all-closed', () => app.quit());
let closing = false;
app.on('before-quit', e => {
  if (closing || !coordinator) return;
  e.preventDefault(); closing = true; void coordinator.routines.close(); saveState(coordinator.state, true);
  coordinator.connections.close().finally(() => { coordinator.closeMemory(); app.quit(); });
});
