// The standard right-click menu (Electron shows none by default): links, images, spelling suggestions and
// editing commands, grouped like Grok Bot's. Relay's own menus (sidebar agents, chat messages) call
// preventDefault on the DOM event, so Chromium never asks for this one there.
import { clipboard, Menu, MenuItem, shell, type BrowserWindow, type ContextMenuParams, type WebContents } from 'electron';

const isWebUrl = (url: string) => /^https?:\/\//i.test(url);

export function buildContextMenu(contents: WebContents, p: ContextMenuParams): Menu {
  const groups: MenuItem[][] = [];
  if (p.linkURL && isWebUrl(p.linkURL)) {
    groups.push([
      new MenuItem({ label: 'Open link', click: () => shell.openExternal(p.linkURL) }),
      new MenuItem({ label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) }),
    ]);
  }
  if (p.mediaType === 'image' && p.srcURL) {
    const image = [new MenuItem({ label: 'Copy image', click: () => contents.copyImageAt(p.x, p.y) })];
    if (isWebUrl(p.srcURL)) image.push(new MenuItem({ label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) }));
    groups.push(image);
  }
  if (p.isEditable && p.misspelledWord) {
    groups.push([
      ...p.dictionarySuggestions.slice(0, 5).map(word => new MenuItem({ label: word, click: () => contents.replaceMisspelling(word) })),
      ...(p.dictionarySuggestions.length ? [] : [new MenuItem({ label: 'No suggestions', enabled: false })]),
      new MenuItem({ label: 'Add to dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }),
    ]);
  }
  const f = p.editFlags;
  if (p.isEditable) {
    groups.push([
      new MenuItem({ label: 'Undo', role: 'undo', accelerator: 'CmdOrCtrl+Z', enabled: f.canUndo }),
      new MenuItem({ label: 'Redo', role: 'redo', accelerator: 'Shift+CmdOrCtrl+Z', enabled: f.canRedo }),
    ], [
      new MenuItem({ label: 'Cut', role: 'cut', accelerator: 'CmdOrCtrl+X', enabled: f.canCut }),
      new MenuItem({ label: 'Copy', role: 'copy', accelerator: 'CmdOrCtrl+C', enabled: f.canCopy }),
      new MenuItem({ label: 'Paste', role: 'paste', accelerator: 'CmdOrCtrl+V', enabled: f.canPaste }),
      new MenuItem({ label: 'Select all', role: 'selectAll', accelerator: 'CmdOrCtrl+A', enabled: f.canSelectAll }),
    ]);
  } else if (p.selectionText.trim()) {
    groups.push([new MenuItem({ label: 'Copy', role: 'copy', accelerator: 'CmdOrCtrl+C' })]);
  }
  const menu = new Menu();
  groups.forEach((group, i) => {
    if (i) menu.append(new MenuItem({ type: 'separator' }));
    for (const item of group) menu.append(item);
  });
  return menu;
}

/** Shows the standard menu for right-clicks in the window (including its view frames). */
export function attachContextMenu(win: BrowserWindow) {
  win.webContents.on('context-menu', (_e, params) => {
    const menu = buildContextMenu(win.webContents, params);
    if (menu.items.length) menu.popup({ window: win, frame: params.frame ?? undefined });
  });
}
