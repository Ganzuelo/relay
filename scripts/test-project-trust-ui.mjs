import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
const scratch = path.resolve('scratch'); fs.mkdirSync(scratch, { recursive: true });
const fixture = fs.mkdtempSync(path.join(scratch, 'project-trust-ui-'));
await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ProjectFolderAccess } from './src/renderer/components/ProjectFolderAccess';
let project = { id: 'fixture', name: 'Trust fixture', path: 'C:\\\\fixture', createdAt: 1 };
let valid = false, missing = false;
const root = createRoot(document.getElementById('root'));
const render = () => root.render(<ProjectFolderAccess project={project as any} folderMissing={missing} />);
(window as any).relay = {
  listProjects: async () => [{ ...project, folderTrustValid: valid }],
  confirmProjectTrust: async () => { valid = true; project = { ...project, folderTrust: { generation: 'fixture-generation', trustedAt: 1 } } as any; render(); return project; },
  revokeProjectTrust: async () => { valid = false; const { folderTrust, ...rest } = project as any; project = rest; render(); return project; },
};
(window as any).trustFixture = {
  attention() { valid = false; project = { ...project, folderTrust: { generation: 'changed', trustedAt: 1 } } as any; render(); },
  missing() { missing = true; render(); },
};
render();
` }, bundle: true, platform: 'browser', format: 'iife', outfile: path.join(fixture, 'ui.js') });
fs.writeFileSync(path.join(fixture, 'ui.html'), '<!doctype html><html><body><div id="root"></div><script src="ui.js"></script></body></html>');
fs.writeFileSync(path.join(fixture, 'boot.cjs'), `
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
app.setPath('userData', ${JSON.stringify(path.join(fixture, 'profile'))});
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false, nodeIntegration: false } });
  const evaluate = code => window.webContents.executeJavaScript(code);
  const wait = async expression => { for (let i=0;i<100;i++) { if (await evaluate(expression)) return; await new Promise(r=>setTimeout(r,20)); } throw Error('Timed out: '+expression); };
  try {
    await window.loadFile(${JSON.stringify(path.join(fixture, 'ui.html'))});
    await wait('document.body.textContent.includes("Not trusted")');
    assert.equal(await evaluate('document.querySelector("button").getAttribute("aria-label")'), 'Trust folder for Trust fixture');
    await evaluate('document.querySelector("button").click()');
    await wait('document.body.textContent.includes("Trusted by you") && document.querySelector("button").textContent.includes("Revoke")');
    await evaluate('document.querySelector("button").click()');
    await wait('document.querySelector("[role=status]")?.textContent.includes("Trust revoked for Trust fixture")');
    await evaluate('window.trustFixture.attention()');
    await wait('document.body.textContent.includes("Needs attention")');
    assert.equal(await evaluate('document.querySelectorAll("button").length'), 2);
    await evaluate('window.trustFixture.missing()');
    await wait('document.body.textContent.includes("folder not found")');
    assert.equal(await evaluate('document.querySelector("button").disabled'), true);
    console.log('PASS: hidden Electron renders trust status, accessible trust/revoke controls, confirmation result, revoke notice, invalid trust and missing-folder states. IPC mocked.');
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const electron = process.platform === 'win32' ? 'electron.exe' : 'electron';
const result = spawnSync(path.resolve('node_modules/electron/dist', electron), [path.join(fixture, 'boot.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 30000 });
process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
assert.equal(result.error, undefined); assert.equal(result.status, 0);
