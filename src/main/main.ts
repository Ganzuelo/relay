import { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeTheme, Notification, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Coordinator } from './coordinator';
import { listGithubRepos } from './githubRepos';
import { cloneRepository, suggestRepository, trustRepository } from './projects';
import { DeploymentService } from './deployments';
import { getKey, saveState, setKey } from './store';
import { browseSshFolder, checkSshProject, createSshProject, listSshServers, removeProjectWithConnection, trustSshServer } from './projectSsh';
import { RelayMcp } from './mcp';
import { guardWidgetFrames, handleUiScheme, registerUiScheme } from './intelligentUi';
import { attachContextMenu } from './contextMenu';
import { closeCodexServers } from './adapters/codex';
import { importAttachments, attachmentPreview } from './attachments';
import { audioSchemePrivileges, handleAudioScheme } from './audio';
import { imageSchemePrivileges, handleImageScheme } from './image';
import { registerEnvironmentFileIpc } from './sandbox/fileIpc';
import { AgentEnvironments } from './sandbox/environments';
import { SandboxService } from './sandbox/service';
import { registerSandboxIpc, sandboxRuntimeConfig } from './sandbox/ipc';
import { LAUNCH_CHROME } from '../shared/launchTheme';
import { attachWindowControls, customWindowControls, registerWindowControls } from './windowControls';
import { fetchPluginMarketplace } from './pluginMarketplaces';
import { marketplaceIdentity } from '../shared/pluginMarketplaces';

// One process owns rotating OAuth credentials for each Electron profile.
if (!app.requestSingleInstanceLock()) app.exit(0);

let win: BrowserWindow | undefined;
let coordinator: Coordinator;
let sandbox: SandboxService | undefined;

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
registerUiScheme(audioSchemePrivileges(), imageSchemePrivileges()); // must happen before 'ready'
// Its own taskbar identity on Windows, so the taskbar shows Relay's icon instead of grouping it under electron.exe.
const APP_ID = 'dev.relay.desktop';
const ICON = path.join(__dirname, '../../assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

/**
 * Windows takes the taskbar icon from the Start Menu shortcut registered under our app ID, not from the window.
 * An unpackaged run has no installer to make one, and a stray shortcut to electron.exe (no icon of its own) shows
 * Electron's atom instead. Keep a Relay.lnk with Relay's icon and drop any other shortcut claiming our ID.
 */
function ensureStartMenuShortcut() {
  if (process.platform !== 'win32' || app.isPackaged) return;
  const dir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const own = path.join(dir, 'Relay.lnk');
  try {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      if (!name.toLowerCase().endsWith('.lnk') || file === own) continue;
      try { if (shell.readShortcutLink(file).appUserModelId === APP_ID) fs.rmSync(file); } catch { /* not ours or unreadable */ }
    }
    shell.writeShortcutLink(own, {
      target: process.execPath, args: `"${app.getAppPath()}"`, cwd: app.getAppPath(),
      icon: ICON, iconIndex: 0, appUserModelId: APP_ID, description: 'Relay',
    });
  } catch (e) {
    console.error('Could not update the Start Menu shortcut; the taskbar may show the Electron icon.', e);
  }
}

/**
 * The current Windows renderer draws hover-revealed controls; the legacy renderer keeps native overlay
 * controls. On macOS the traffic lights stay inset. Both renderers retain a draggable top strip.
 */
const TITLE_BAR_HEIGHT = 51;
function chromeColor(): string {
  return nativeTheme.shouldUseDarkColors ? LAUNCH_CHROME.dark : LAUNCH_CHROME.light;
}
function chromeOptions(): Electron.BrowserWindowConstructorOptions {
  if (customWindowControls) return { titleBarStyle: 'hidden', titleBarOverlay: false };
  if (process.platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 15 } };
  if (process.platform === 'win32') return { titleBarStyle: 'hidden', titleBarOverlay: { color: chromeColor(), symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#202024', height: TITLE_BAR_HEIGHT } };
  return {};
}

/** UI tests delete the revealWindow(win) call so a show:false window stays hidden. */
function revealWindow(target: BrowserWindow) {
  const reveal = () => { if (!target.isDestroyed()) target.show(); };
  target.once('ready-to-show', reveal);
  const backup = setTimeout(reveal, 4000);
  target.once('closed', () => clearTimeout(backup));
}

function createWindow() {
  nativeTheme.themeSource = coordinator.state.settings.theme ?? 'dark';
  win = new BrowserWindow({
    width: 1055, height: 770, useContentSize: true, minWidth: 720, minHeight: 520,
    show: false,
    backgroundColor: chromeColor(),
    title: 'Relay',
    icon: ICON,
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
  attachWindowControls(win);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (url !== win!.webContents.getURL()) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  guardWidgetFrames(win.webContents);
  attachContextMenu(win);
  // RELAY_RENDERER=next loads the new renderer (src/app) instead of the old one until cutover.
  if (process.env.VITE_DEV_URL) win.loadURL(process.env.VITE_DEV_URL);
  else win.loadFile(path.join(__dirname, process.env.RELAY_RENDERER === 'next' ? '../app/index.html' : '../renderer/index.html'));
  // The first paint is the launch mark. Showing earlier is an empty window.
  revealWindow(win);
}

function registerIpc() {
  registerWindowControls(() => win);
  const handle = (channel: string, fn: (...args: any[]) => unknown) =>
    ipcMain.handle(channel, async (_e, ...args) => fn(...args));
  registerEnvironmentFileIpc(handle, coordinator);
  handle('saveRoutine', (botId, input, id) => coordinator.routines.save(botId, input, id));
  handle('setRoutineEnabled', (id, enabled) => coordinator.routines.setEnabled(id, enabled));
  handle('deleteRoutine', id => coordinator.routines.remove(id));
  handle('runRoutine', id => coordinator.routines.run(id));
  handle('getRoutineWebhook', id => coordinator.routines.webhookCredentials(id));
  handle('listModels', runtime => coordinator.listModels(runtime));
  handle('savePluginMarketplace', async (input, id) => {
    const marketplace = await fetchPluginMarketplace(input);
    const sources = coordinator.state.settings.pluginMarketplaces ?? [];
    if (id && !sources.some(source => source.id === id)) throw new Error('This marketplace was removed. Add it again.');
    if (sources.some(source => source.id !== id && marketplaceIdentity(source) === marketplaceIdentity(marketplace))) throw new Error('This marketplace and Git ref are already added.');
    if (id) marketplace.id = id;
    coordinator.updateSettings({ pluginMarketplaces: [...sources.filter(source => source.id !== id), marketplace] });
    return marketplace;
  });
  handle('removePluginMarketplace', id => {
    coordinator.updateSettings({ pluginMarketplaces: (coordinator.state.settings.pluginMarketplaces ?? []).filter(source => source.id !== id) });
  });
  handle('saveMcpConnection', (input, id, credentials) => coordinator.connections.save(input, id, credentials));
  handle('testMcpConnection', id => coordinator.connections.test(id));
  handle('scanSshHostKey', id => coordinator.connections.scanHostKey(id));
  handle('trustSshHostKey', (id, fingerprint) => coordinator.connections.trustHostKey(id, fingerprint));
  handle('signInMcpConnection', id => coordinator.connections.signIn(id, url => shell.openExternal(url)));
  handle('cancelMcpSignIn', id => coordinator.connections.cancelSignIn(id));
  handle('signOutMcpConnection', id => coordinator.connections.signOut(id));
  handle('removeMcpConnection', id => coordinator.connections.remove(id));
  handle('setAgentMcpConnection', (botId, id, enabled) => coordinator.connections.setAccess(botId, id, enabled));
  handle('getState', () => coordinator.state);
  handle('deleteRole', id => coordinator.deleteRole(id));
  handle('saveRole', (input, id) => coordinator.saveRole(input, id));
  handle('assignRole', (botId, roleId) => coordinator.assignRole(botId, roleId));
  handle('suggestAgentRole', description => coordinator.suggestAgentRole(description));
  handle('createBot', init => coordinator.createBot(init));
  handle('updateBot', (id, patch) => coordinator.updateBot(id, patch));
  handle('deleteBot', id => coordinator.deleteBot(id));
  handle('setPrimaryAgent', id => coordinator.setPrimaryAgent(id));
  handle('createPrimaryAgent', () => coordinator.createPrimaryAgent());
  handle('markRead', id => coordinator.markRead(id));
  // Events stream while the promise is pending; validation errors reach the composer.
  handle('importAttachments', importAttachments);
  handle('attachmentPreview', attachmentPreview);
  handle('retryAudioTake', (botId, messageId, takeId) => coordinator.audio.retry(botId, messageId, takeId));
  handle('downloadAudioTake', async (botId, messageId, takeId) => {
    const file = coordinator.audio.file(botId, messageId, takeId);
    const picked = await dialog.showSaveDialog(win!, { title: 'Download audio', defaultPath: file.name });
    if (picked.canceled || !picked.filePath) return false;
    fs.copyFileSync(file.path, picked.filePath);
    return true;
  });
  handle('retryImage', (botId, messageId, imageId) => coordinator.images.retry(botId, messageId, imageId));
  handle('downloadImage', async (botId, messageId, imageId) => {
    const file = coordinator.images.file(botId, messageId, imageId);
    const picked = await dialog.showSaveDialog(win!, { title: 'Download image', defaultPath: file.name });
    if (picked.canceled || !picked.filePath) return false;
    fs.copyFileSync(file.path, picked.filePath);
    return true;
  });
  handle('downloadImageUrl', async (url: string) => {
    const file = await coordinator.images.remoteFile(url);
    const picked = await dialog.showSaveDialog(win!, { title: 'Download image', defaultPath: file.name });
    if (picked.canceled || !picked.filePath) return false;
    fs.writeFileSync(picked.filePath, file.bytes);
    return true;
  });
  handle('sendPrompt', (id, text, mentions, attachments) => coordinator.sendPrompt(id, text, mentions, attachments));
  handle('submitPrompt', (id, text, mentions, attachments) => coordinator.submitPrompt(id, text, mentions, undefined, attachments));
  handle('queueCommand', (id, command) => coordinator.queueCommand(id, command));
  handle('interrupt', id => coordinator.interrupt(id));
  handle('resetSession', id => coordinator.resetSession(id));
  handle('startTask', (...args) => coordinator.startTask(...args as Parameters<Coordinator['startTask']>));
  handle('startProjectTask', (projectId, botId) => coordinator.startProjectTask(projectId, botId));
  handle('listTaskCheckpoints', botId => coordinator.listTaskCheckpoints(botId));
  handle('restoreTaskCheckpoint', (botId, checkpointId) => coordinator.restoreTaskCheckpoint(botId, checkpointId));
  handle('setTaskProject', (botId, projectId, mode) => coordinator.setTaskProject(botId, projectId, mode));
  handle('taskWorkspaceChanges', botId => coordinator.taskWorkspaceChanges(botId));
  handle('mergeTaskWorkspace', botId => coordinator.mergeTaskWorkspace(botId));
  handle('discardTaskWorkspace', botId => coordinator.discardTaskWorkspace(botId));
  handle('switchTask', (...args) => coordinator.switchTask(...args as Parameters<Coordinator['switchTask']>));
  handle('saveTaskContext', (...args) => coordinator.saveTaskContext(...args as Parameters<Coordinator['saveTaskContext']>));
  handle('handoffTask', (fromBotId, toBotId, input) => coordinator.userHandoffTask(fromBotId, toBotId, input));
  handle('reviewWork', (ownerId, sessionId, accept, reason) => coordinator.reviewWork('user', ownerId, sessionId, accept, reason));
  handle('resolveWork', (ownerId, sessionId, input) => { coordinator.resolveWork('user', ownerId, sessionId, input); });
  handle('markNotificationRead', id => coordinator.markNotificationRead(id));
  handle('dismissNotification', id => coordinator.dismissNotification(id));
  handle('respondApproval', (id, requestId, approve, remember) => coordinator.respondApproval(id, requestId, approve, !!remember));
  handle('resetAppGrants', (botId, connectionId) => coordinator.connections.resetGrants(botId, connectionId));
  handle('updateProvider', (kind, patch) => coordinator.updateProvider(kind, patch));
  handle('setProviderKey', (kind, key) => coordinator.setProviderKey(kind, key));
  handle('testProvider', kind => coordinator.testProvider(kind));
  handle('detectRuntimes', () => coordinator.detectRuntimes());
  handle('refreshAccounts', () => coordinator.refreshAccounts());
  handle('signInOpenAI', add => coordinator.signInOpenAI(url => { void shell.openExternal(url); }, !!add));
  handle('signOutOpenAI', () => coordinator.signOutOpenAI());
  handle('selectOpenAIAccount', id => coordinator.selectOpenAIAccount(id));
  handle('cancelOpenAISignIn', () => coordinator.cancelOpenAISignIn());
  handle('updateSettings', patch => {
    if (patch?.captureShortcut !== undefined) setCaptureShortcut(patch.captureShortcut);
    coordinator.updateSettings(patch);
    if (patch?.theme !== undefined) nativeTheme.themeSource = coordinator.state.settings.theme ?? 'dark';
  });
  handle('setTitleBarColor', color => {
    if (customWindowControls) return;
    if (process.platform !== 'win32' || !win || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return;
    const brightness = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
    const light = brightness[0] * .299 + brightness[1] * .587 + brightness[2] * .114 > 140;
    win.setTitleBarOverlay({ color, symbolColor: light ? '#202024' : '#ffffff', height: TITLE_BAR_HEIGHT });
  });
  handle('chooseDirectory', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  const deployments = new DeploymentService({ get: id => coordinator.projects.get(id), changed: () => coordinator.projects.notifyChanged() }, { get: getKey, set: setKey });
  handle('discoverDeploymentResourcesWithToken', input => deployments.discoverWithToken(input));
  handle('discoverDeploymentResources', (projectId, id, cursor) => deployments.discover(projectId, id, cursor));
  handle('suggestRepository', (folder, remote) => suggestRepository(folder, remote));
  handle('listDeploymentConnections', id => deployments.list(id));
  handle('saveDeploymentConnection', (projectId, input, id, token) => deployments.save(projectId, input, id, token));
  handle('removeDeploymentConnection', (projectId, id) => deployments.remove(projectId, id));
  handle('deploymentStatus', (projectId, id) => deployments.status(projectId, id));
  // Projects
  const confirmSavedProject = async (project: import('../shared/types').Project, previousPath?: string) => {
    if (project.location) return project;
    try { return await coordinator.projectTrust.confirm(project.id, previousPath); }
    catch (error) {
      // The project is already saved. Do not make the user retry creation and hit a duplicate.
      await dialog.showMessageBox({ type: 'warning', title: 'Project saved without folder trust',
        message: `${project.name} was saved without trusting its folder.`, detail: (error as Error).message,
        buttons: ['OK'], defaultId: 0, cancelId: 0 });
      return coordinator.projects.get(project.id);
    }
  };
  handle('listProjects', () => coordinator.projects.list());
  handle('createProject', async input => {
    const project = await coordinator.projects.save(input);
    return confirmSavedProject(project);
  });
  handle('confirmProjectTrust', id => coordinator.projectTrust.confirm(id));
  handle('revokeProjectTrust', id => coordinator.projectTrust.revoke(id));
  handle('checkSshProject', (server, folder) => checkSshProject(server, folder));
  handle('trustSshServer', (server, fingerprint) => trustSshServer(server, fingerprint));
  handle('listSshServers', () => listSshServers(coordinator.state));
  handle('listSshConnections', () => coordinator.state.sshConnections ?? []);
  handle('saveSshConnection', (input, id) => coordinator.saveSshConnection(input, id));
  handle('removeSshConnection', id => coordinator.removeSshConnection(id));
  handle('browseSshFolder', (server, folder) => browseSshFolder(server, folder));
  handle('createSshProject', (input, server) => createSshProject(coordinator.projects, coordinator.connections, input, server));
  handle('updateProject', async (id, patch) => {
    const previous = coordinator.projects.get(id).path;
    const project = await coordinator.projects.update(id, patch);
    return !project.location && previous !== project.path ? confirmSavedProject(project, previous) : project;
  });
  handle('removeProject', id => { coordinator.projects.assertRemovable(id); deployments.clear(id); return removeProjectWithConnection(coordinator.projects, coordinator.connections, id); });
  // Tickets
  handle('addTicket', (input, session) => coordinator.addTicket(input, session));
  handle('captureTicket', (title, projectId, session) => coordinator.captureTicket(title, projectId, session));
  handle('updateTicket', (id, input) => coordinator.updateTicket(id, input));
  handle('removeTicket', id => coordinator.removeTicket(id));
  handle('mergeTicket', (id, into) => coordinator.mergeTicket(id, into));
  handle('sendTicket', id => coordinator.sendTicket(id));
  handle('setTicketPrefix', (projectId, prefix) => coordinator.tickets.setPrefix(projectId, prefix));
  handle('projectGit', id => coordinator.projects.gitOverview(id));
  handle('branchCommits', (id, branch) => coordinator.projects.branchCommits(id, branch));
  handle('uncommittedChanges', id => coordinator.projects.uncommittedChanges(id));
  handle('projectDocs', id => coordinator.projects.docs(id));
  handle('projectDocFolders', id => coordinator.projects.docFolders(id));
  handle('openProjectDoc', async (id, rel) => {
    const error = await shell.openPath(await coordinator.projects.openDoc(id, rel));
    if (error) throw new Error(error);
  });
  handle('trustRepository', folder => trustRepository(folder));
  handle('listGithubRepos', () => listGithubRepos());
  handle('cloneRepository', (source, parent) => cloneRepository(source, parent));
  handle('openProjectFolder', async id => {
    const error = await shell.openPath(coordinator.projects.localPath(id));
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
  // Agent sandbox backend: development builds only (no service or channels when packaged). Installs execute by default;
  // RELAY_SANDBOX_INSTALL=dry-run enables previews without changes.
  const sandboxConfig = sandboxRuntimeConfig(app.isPackaged, process.env);
  if (sandboxConfig.enabled) {
    sandbox = new SandboxService({
      mode: sandboxConfig.mode,
      appVersion: app.getVersion(),
      sessionId: process.env.XDG_SESSION_ID,
      paths: { userData: app.getPath('userData'), resources: path.join(app.getAppPath(), 'resources'), relaunch: [process.execPath, app.getAppPath()] },
    });
    coordinator.setEnvironments(new AgentEnvironments(() => sandbox!.agentEngine()));
    registerSandboxIpc(handle, sandbox, event => win?.webContents.send('event', event));
  }
  handle('sandboxAvailable', () => sandboxConfig.enabled);
  coordinator.onEvent(event => {
    win?.webContents.send('event', event);
    if (event.type === 'notify' && !win?.isFocused()) {
      if (event.notificationId) win?.webContents.send('event', { type: 'notification-alert', notificationId: event.notificationId });
      notify(event.botId, event.title, event.body, event.notificationId);
    }
  });
}

/** Held until closed or clicked; a garbage-collected Notification loses its click handler. */
const shown = new Set<Notification>();
/** The system-wide quick-capture shortcut: brings Relay forward with the capture box open. */
let captureShortcut = '';
function setCaptureShortcut(accelerator: unknown) {
  if (typeof accelerator !== 'string') throw new Error('Invalid shortcut.');
  if (accelerator === captureShortcut) return;
  const open = () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    win.webContents.send('event', { type: 'open-capture' });
  };
  let ok = true;
  try { ok = !accelerator || globalShortcut.register(accelerator, open); } catch { ok = false; }
  if (!ok) throw new Error(`Relay couldn't use ${accelerator}. It isn't a valid shortcut, or another app already uses it.`);
  if (captureShortcut) globalShortcut.unregister(captureShortcut);
  captureShortcut = accelerator;
}

/** Background approval/ping alert; clicking opens the matching inbox item. */
function notify(botId: string, title: string, body: string, notificationId?: string) {
  if (win && !win.isFocused()) win.flashFrame(true);
  if (!Notification.isSupported()) return;
  // Always silent: the window plays Relay's own chime (if it's on) instead of the system sound.
  const n = new Notification({ title, body, silent: true });
  shown.add(n);
  n.on('click', () => {
    shown.delete(n);
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    win.webContents.send('event', notificationId ? { type: 'open-notification', notificationId } : { type: 'open-bot', botId });
  });
  n.on('close', () => shown.delete(n));
  n.show();
}

app.whenReady().then(async () => {
  coordinator = new Coordinator(options => dialog.showMessageBox(options));
  handleUiScheme(id => coordinator.findUiView(id), botId => coordinator.uiAccent(botId));
  handleAudioScheme();
  handleImageScheme();
  const mcp = new RelayMcp(coordinator.skills, coordinator.connections, coordinator.ui, coordinator, coordinator.memoryTools, coordinator.setupTools);
  await mcp.start();
  coordinator.setMcp(mcp);
  await coordinator.routines.start();
  if (!coordinator.state.settings.userName) coordinator.updateSettings({ userName: os.userInfo().username.replace(/^\w/, c => c.toUpperCase()) });
  registerIpc();
  // A shortcut another app holds only disables the system-wide one; the in-window shortcut still works.
  try { setCaptureShortcut(coordinator.state.settings.captureShortcut); } catch (e) { console.warn((e as Error).message); }
  ensureStartMenuShortcut();
  createWindow();
  // Relay's ChatGPT status no longer depends on Codex/Claude runtime discovery.
  void Promise.allSettled([coordinator.detectRuntimes(), coordinator.refreshAccounts()]);
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => globalShortcut.unregisterAll());
let closing = false;
app.on('before-quit', e => {
  if (closing || !coordinator) return;
  e.preventDefault(); closing = true; void coordinator.routines.close(); saveState(coordinator.state, true);
  coordinator.cancelOpenAISignIn(); closeCodexServers(); sandbox?.dispose();
  coordinator.connections.close().finally(() => { coordinator.closeMemory(); app.quit(); });
});
