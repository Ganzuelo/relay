import { ipcMain, screen, type BrowserWindow, type IpcMainInvokeEvent, type Rectangle } from 'electron';
import type { WindowControlsState } from '../shared/types';

import { isLegacyRenderer } from './renderer';

// The new renderer (the default) draws hover-revealed controls; the legacy one (RELAY_RENDERER=legacy) keeps native overlay controls.
export const customWindowControls = process.platform === 'win32' && !isLegacyRenderer();

/** Height of the renderer's window bar (h-10). The window grows upward by this much while the bar is open. */
export const WINDOW_BAR_HEIGHT = 40;

/** Windows currently grown upward for the bar: their bounds before and right after growing. */
const grown = new WeakMap<BrowserWindow, { before: Rectangle; after: Rectangle }>();

const same = (a: Rectangle, b: Rectangle) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

function state(win: BrowserWindow): WindowControlsState {
  return { enabled: customWindowControls, maximized: win.isMaximized(), fullscreen: win.isFullScreen() };
}

/** Grows the window upward to make room for the bar. False when it can't (maximized, fullscreen, or no room above). */
function grow(win: BrowserWindow): boolean {
  if (grown.has(win)) return true;
  if (win.isMaximized() || win.isFullScreen() || win.isMinimized()) return false;
  // Content bounds, not window bounds: on fractional display scaling (e.g. 110%) setBounds on this frameless
  // window widens it a few pixels per call, so repeated hovers would creep; setContentBounds round-trips exactly.
  const bounds = win.getContentBounds();
  if (bounds.y - WINDOW_BAR_HEIGHT < screen.getDisplayMatching(win.getBounds()).workArea.y) return false;
  win.setContentBounds({ ...bounds, y: bounds.y - WINDOW_BAR_HEIGHT, height: bounds.height + WINDOW_BAR_HEIGHT });
  grown.set(win, { before: bounds, after: win.getContentBounds() });
  return true;
}

/**
 * Gives back the space grow() took. Untouched since growing, the window returns to its exact earlier bounds;
 * moved or resized meanwhile, it gives back the bar's height from where it is now.
 */
function shrink(win: BrowserWindow) {
  const record = grown.get(win);
  if (!record) return;
  grown.delete(win);
  if (win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
  const now = win.getContentBounds();
  if (same(now, record.after)) { win.setContentBounds(record.before); return; }
  win.setContentBounds({ ...now, y: now.y + WINDOW_BAR_HEIGHT, height: Math.max(now.height - WINDOW_BAR_HEIGHT, 1) });
}

export function attachWindowControls(win: BrowserWindow) {
  const publish = () => { if (!win.isDestroyed()) win.webContents.send('window-controls:state', state(win)); };
  // Maximizing from the grown size (e.g. double-clicking the bar) would otherwise restore to the grown size.
  const forget = () => { grown.delete(win); publish(); };
  win.on('maximize', forget);
  win.on('unmaximize', publish);
  win.on('enter-full-screen', forget);
  win.on('leave-full-screen', publish);
}

export function registerWindowControls(getWindow: () => BrowserWindow | undefined) {
  const target = (event: IpcMainInvokeEvent) => {
    const win = getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('Window controls are unavailable');
    return win;
  };
  ipcMain.handle('window-controls:get-state', event => state(target(event)));
  ipcMain.handle('window-controls:set-bar-open', (event, open: unknown) => {
    const win = target(event);
    if (open === true) return grow(win);
    shrink(win);
    return false;
  });
  ipcMain.handle('window-controls:minimize', event => { const win = target(event); shrink(win); win.minimize(); });
  ipcMain.handle('window-controls:toggle-maximize', event => {
    const win = target(event);
    if (win.isMaximized()) win.unmaximize(); else { shrink(win); win.maximize(); }
  });
  ipcMain.handle('window-controls:close', event => { target(event).close(); });
}
