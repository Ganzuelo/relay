// Plugins in the new renderer: list → detail (tools, agent access), Add → suggested OAuth preset,
// and Add → custom HTTP server with credentials, all over the preview bridge. Electron fixture, no network.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/plugins-ui-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app"; @source "./fixture.tsx";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import './fixture.css';
const { mockBridge } = await import('../../src/app/dev/mockBridge');
window.relay = mockBridge;
// Marketplace fixture: native Git fetch is covered separately; this exercises the modal and saved-state events.
const marketplaceApi = {
  async saveMcpConnection(input, id, credentials) {
    window.__lastMcpSave = { input, credentials };
    return mockBridge.saveMcpConnection(input, id, credentials);
  },
  async savePluginMarketplace(input, id) {
    if (input.repository === 'fixture/fails') throw Error('Repository unavailable. Check your Git access.');
    const current = (await mockBridge.getState()).settings.pluginMarketplaces ?? [];
    if (current.some(source => source.id !== id && source.repository === input.repository && source.ref === input.ref)) throw Error('This marketplace and Git ref are already added.');
    const saved = { ...input, id: id ?? 'marketplace-fixture', name: 'Fixture marketplace', description: 'Team plugins', commit: 'abc123', syncedAt: Date.now(), plugins: [{ name: 'notes', description: 'Search team notes' }] };
    await mockBridge.updateSettings({ pluginMarketplaces: [...current.filter(source => source.id !== id), saved] });
    return saved;
  },
  async removePluginMarketplace(id) {
    const current = (await mockBridge.getState()).settings.pluginMarketplaces ?? [];
    await mockBridge.updateSettings({ pluginMarketplaces: current.filter(source => source.id !== id) });
  },
};
window.relay = new Proxy(mockBridge, { get(target, name) { return name in marketplaceApi ? marketplaceApi[name] : target[name]; } });
const { createElement: h } = React;
const { startAppState, useReady } = await import('../../src/app/state/store');
const { navigate, useRoute } = await import('../../src/app/state/ui');
const { plugins } = await import('../../src/app/features/plugins');
const { MCP_PRESETS } = await import('../../src/shared/mcpPresets');
window.__presets = MCP_PRESETS;
const { TooltipProvider } = await import('../../src/app/components/ui/tooltip');
window.__nav = navigate;
startAppState();
navigate({ feature: 'plugins' });
function Root() {
  const ready = useReady();
  const route = useRoute();
  window.__route = route;
  if (!ready) return h('p', null, 'loading');
  return h(TooltipProvider, null, h('div', { style: { height: '100vh', display: 'flex', flexDirection: 'column' } },
    h('aside', { 'data-plugin-filters': true, style: { display: 'none' } }, h(plugins.Panel)),
    h('div', { style: { flex: 1, minHeight: 0 } }, h(plugins.Page, { route }))));
}
createRoot(document.getElementById('root')).render(h(Root));
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out, emptyOutDir: true } });
  const check = async function () {
    const wait = async fn => { for (let i = 0; i < 140; i++) { const r = fn(); if (r) return r; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out: ' + fn); };
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const text = () => document.body.textContent;
    const pollState = async fn => { let last; for (let i = 0; i < 140; i++) { const s = await window.relay.getState(); last = s; if (fn(s)) return s; await new Promise(r => setTimeout(r, 30)); } throw Error('Timed out waiting for state: ' + JSON.stringify({ bots: last.bots.map(b => [b.id, b.mcpConnectionIds]), connections: last.mcpConnections.map(c => [c.name, c.status, c.signedIn]) })); };
    const setValue = (el, value) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const clickLabel = label => { const el = document.querySelector(`[aria-label="${label}"]`); assert(el, 'Missing control: ' + label); el.click(); };
    const assertInformation = (hasSkills = false) => {
      const information = document.querySelector('[data-plugin-information]');
      assert(information?.querySelector('[aria-label="Plugin summary"]')?.textContent.length > 40, 'usage summary missing');
      const sections = [...information.querySelectorAll('section')].map(el => el.getAttribute('aria-label'));
      assert(JSON.stringify(sections) === JSON.stringify(hasSkills ? ['Capabilities', 'Skills', 'Developer information', 'Third-party service'] : ['Capabilities', 'Developer information', 'Third-party service']), 'plugin information sections missing or out of order');
      assert(information.querySelector('[aria-label="Capabilities"] li'), 'capabilities missing');
      assert(information.querySelector('[aria-label="Developer information"] a'), 'developer links missing');
    };
    const openActions = async name => {
      const el = document.querySelector(`[aria-label="Actions for ${name}"]`);
      assert(el, 'Missing actions for ' + name);
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse', ctrlKey: false }));
      await wait(() => document.querySelector('[role="menu"]'));
    };
    const menuAction = label => {
      const el = [...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.trim() === label);
      assert(el, 'Missing menu action: ' + label); el.click();
    };

    // List → detail: tools and agent access for the signed-in Linear sample.
    await wait(() => text().includes('Linear'));
    for (const preset of window.__presets) {
      window.__nav({ feature: 'plugins', id: 'new', sub: preset.id });
      await wait(() => document.querySelector('h1')?.textContent === preset.name);
      assertInformation();
      assert(document.querySelector('[data-plugin-information]').textContent.includes(preset.details.developer.name), 'wrong developer for ' + preset.name);
      const notice = document.querySelector('[data-plugin-information] [aria-label="Third-party service"]')?.textContent ?? '';
      assert(notice.includes(preset.name) && notice.includes(preset.details.developer.name) && (preset.transport === 'stdio' ? notice.includes('runs on this computer') && !notice.includes('is run by') : notice.includes('not by Relay')), 'third-party notice wrong for ' + preset.name);
      const devInfo = document.querySelector('[data-plugin-information] [aria-label="Developer information"]');
      const privacyLink = [...devInfo.querySelectorAll('a')].find(a => a.textContent.trim() === 'Privacy policy');
      if (preset.details.developer.privacyUrl) {
        assert(privacyLink, 'privacy policy link missing for ' + preset.name);
        assert(privacyLink.getAttribute('href') === preset.details.developer.privacyUrl, 'privacy policy href wrong for ' + preset.name);
        assert(privacyLink.getAttribute('target') === '_blank' && privacyLink.getAttribute('rel') === 'noreferrer', 'privacy policy link target wrong for ' + preset.name);
      } else {
        assert(!privacyLink && !devInfo.textContent.includes('Privacy policy'), 'privacy policy row shown without privacyUrl for ' + preset.name);
      }
    }
    // Fixture-only bundled skill proves the conditional section without inventing skills for the MCP catalog.
    const notionPreset = window.__presets.find(p => p.id === 'notion');
    notionPreset.details.skills = [{ name: 'Fixture research', description: 'A bundled research procedure supplied by this test integration.' }];
    window.__nav({ feature: 'plugins', id: 'new', sub: 'notion' });
    await wait(() => text().includes('Fixture research'));
    assertInformation(true);
    delete notionPreset.details.skills;
    window.__nav({ feature: 'plugins' });
    await wait(() => document.querySelector('[aria-label="Actions for Linear"]'));
    const addMarketplace = () => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Add marketplace' && !el.closest('[role="dialog"]')).click();
    addMarketplace();
    await wait(() => document.querySelector('[role="dialog"]'));
    const field = label => {
      const el = [...document.querySelectorAll('[role="dialog"] label')].find(el => el.textContent.startsWith(label));
      assert(el, 'Missing marketplace field: ' + label); return document.getElementById(el.htmlFor);
    };
    assert(field('Git ref').value === 'main', 'marketplace ref does not default to main');
    setValue(field('Repository'), 'fixture/fails');
    setValue(field('Sparse paths'), 'plugins\n../outside');
    const submitMarketplace = () => document.querySelector('[role="dialog"] button[type="submit"]').click();
    submitMarketplace();
    await wait(() => document.querySelector('[role="dialog"] [role="alert"]')?.textContent.includes('relative directory'));
    setValue(field('Sparse paths'), 'plugins\nskills');
    submitMarketplace();
    await wait(() => document.querySelector('[role="dialog"] [role="alert"]')?.textContent.includes('Repository unavailable'));
    setValue(field('Repository'), 'fixture/plugins');
    submitMarketplace();
    await wait(() => !document.querySelector('[role="dialog"]'));
    await pollState(s => s.settings.pluginMarketplaces?.[0]?.sparsePaths.join(',') === 'plugins,skills');
    assert(text().includes('Fixture marketplace'), 'saved marketplace missing');
    [...document.querySelectorAll('button')].find(el => el.textContent.includes('Fixture marketplace')).click();
    await wait(() => document.querySelector('[role="dialog"]'));
    assert(field('Repository').value === 'fixture/plugins', 'edit loses repository');
    setValue(field('Git ref'), 'release');
    submitMarketplace();
    await pollState(s => s.settings.pluginMarketplaces?.[0]?.ref === 'release');
    await wait(() => !document.querySelector('[role="dialog"]'));
    clickLabel('Remove marketplace Fixture marketplace');
    await pollState(s => s.settings.pluginMarketplaces?.length === 0);
    const search = document.querySelector('[aria-label="Search plugins"]');
    assert(search, 'plugin search missing');
    setValue(search, '  LINEAR  ');
    await wait(() => document.querySelector('[aria-label="Open Linear"]') && !document.querySelector('[aria-label="Open GitHub"]'));
    setValue(search, 'issues');
    await wait(() => document.querySelector('[aria-label="Open Linear"]'));
    setValue(search, 'no-such-plugin');
    await wait(() => text().includes('No plugin matches.'));
    setValue(search, '');
    await wait(() => document.querySelector('[aria-label="Open GitHub"]'));
    const catalogItems = () => [...document.querySelectorAll('button[aria-label]')].map(el => el.getAttribute('aria-label')).filter(label => /^(Open |Set up |Add |Actions for )/.test(label)).sort();
    const allItems = catalogItems();
    const allCount = () => [...document.querySelectorAll('[data-plugin-filters] button')].find(el => el.textContent.startsWith('All plugins')).textContent.match(/\d+$/)?.[0];
    const visiblePluginCount = document.querySelectorAll('button[aria-label^="Open "], button[aria-label^="Set up "]').length;
    assert(Number(allCount()) === visiblePluginCount, 'All plugins count does not match the catalog');
    for (const name of ['Cloudflare', 'Neon', 'Snyk', 'Google Maps', 'Google Developer Docs', 'Firebase', 'MongoDB', 'Brave Search', 'Firecrawl', 'Tavily', 'Todoist']) {
      assert(document.querySelector(`[aria-label="Set up ${name}"] img`), name + ' app icon missing');
    }
    await wait(() => [...document.querySelectorAll('img')].every(img => img.complete && img.naturalWidth > 0));
    window.__nav({ feature: 'plugins', id: 'new' });
    await wait(() => document.querySelector('h1')?.textContent === 'Add a plugin');
    assert(JSON.stringify(catalogItems()) === JSON.stringify(allItems), 'All plugins and Add plugin catalogs differ');
    window.__nav({ feature: 'plugins' });
    await wait(() => document.querySelector('h1')?.textContent === 'Plugins');
    assert(!document.querySelector('[role="switch"]'), 'list still has plugin toggles');
    const trigger = document.querySelector('[aria-label="Actions for Linear"]');
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await wait(() => document.querySelector('[role="menu"]'));
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await wait(() => !document.querySelector('[role="menu"]'));
    await wait(() => document.activeElement === trigger);
    await openActions('Linear');
    assert(['Try Now', 'Manage', 'Uninstall'].every(label => text().includes(label)), 'installed actions missing');
    menuAction('Try Now');
    await wait(() => text().includes('Try Linear') && text().includes('Open conversation'));
    [...document.querySelectorAll('button')].find(el => el.textContent === 'Open conversation' && !el.disabled).click();
    await wait(() => window.__route.feature === 'agents' && window.__route.id);
    const selectedAgent = window.__route.id;
    await pollState(s => s.bots.find(b => b.id === selectedAgent)?.mcpConnectionIds.includes('m1'));
    window.__nav({ feature: 'plugins' });
    await wait(() => document.querySelector('[aria-label="Actions for Linear"]'));
    await openActions('Linear'); menuAction('Manage');
    await wait(() => text().includes('Tools (2)') && text().includes('get_issue'));
    assertInformation();
    assert(text().includes('Agent access'), 'agent access missing on detail');
    // Ares already has Linear in the sample data; toggling off and back on proves the switch both ways.
    clickLabel('Allow Ares');
    await pollState(s => !s.bots.find(b => b.id === 'a3').mcpConnectionIds.includes('m1'));
    await wait(() => document.querySelector('[aria-label="Allow Ares"]')?.getAttribute('aria-checked') === 'false');
    await new Promise(r => setTimeout(r, 150));
    clickLabel('Allow Ares');
    await pollState(s => s.bots.find(b => b.id === 'a3').mcpConnectionIds.includes('m1'));
    const breadcrumb = document.querySelector('header nav[aria-label="Breadcrumb"]');
    assert(breadcrumb?.querySelector('[aria-current="page"]')?.textContent === 'Linear', 'current plugin breadcrumb missing');
    assert(![...document.querySelectorAll('header button')].some(el => el.textContent.includes('All plugins')), 'old All plugins button remains');
    breadcrumb.querySelector('button').click();
    await wait(() => text().includes('GitHub'));

    // Add → suggested OAuth preset (Notion): Connect signs in and lands on its detail page.
    window.__nav({ feature: 'plugins', id: 'new' });
    await wait(() => text().includes('Plugin catalog') && text().includes('Notion'));
    const catalogSearch = document.querySelector('[aria-label="Search plugins"]');
    setValue(catalogSearch, 'databases');
    await wait(() => document.querySelector('[aria-label="Add Notion"]') && !document.querySelector('[aria-label="Add Canva"]'));
    setValue(catalogSearch, 'no-such-plugin');
    await wait(() => text().includes('No plugin matches.'));
    assert(!text().includes('Custom connection'), 'custom entry ignores search');
    setValue(catalogSearch, '');
    await wait(() => document.querySelector('[aria-label="Add Canva"]'));
    assert(!text().includes('Set up Linear') && ![...document.querySelectorAll('[aria-label="Set up Linear"]')].length, 'an added preset is still suggested');
    clickLabel('Add Notion');
    await wait(() => text().includes('Sign in with Notion'));
    [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Sign in with Notion').click();
    await pollState(s => s.mcpConnections.some(c => c.presetId === 'notion' && c.signedIn));
    await wait(() => text().includes('Signed in'));
    window.__nav({ feature: 'plugins', id: 'new' });
    await wait(() => document.querySelector('[aria-label="Actions for Notion"]'));
    assert(!document.querySelector('[aria-label="Add Notion"]'), 'installed plugin still has plus');
    await openActions('Notion'); menuAction('Uninstall');
    await pollState(s => !s.mcpConnections.some(c => c.presetId === 'notion'));
    await wait(() => document.querySelector('[aria-label="Add Notion"]'));

    // Add → custom HTTP server with a headers credential: Save and test connects and discovers tools.
    window.__nav({ feature: 'plugins', id: 'custom' });
    await wait(() => text().includes('Custom plugin'));
    setValue(document.querySelector('#cs-name'), 'Fixture Notes');
    setValue(document.querySelector('#cs-url'), 'https://example.test/mcp');
    setValue(document.querySelector('#cs-credentials'), JSON.stringify({ Authorization: 'Bearer [REDACTED]' }));
    [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Save and test').click();
    await pollState(s => s.mcpConnections.some(c => c.name === 'Fixture Notes' && c.status === 'connected' && c.hasCredentials));
    await wait(() => text().includes('list_items'));
    assert(document.querySelector('[data-plugin-information] [aria-label="Capabilities"]').textContent.includes('List items'), 'custom capabilities did not use discovered tool descriptions');
    assert(document.querySelector('[aria-label="Developer information"]').textContent.includes('has not been supplied'), 'custom developer identity was invented');
    assert(!document.querySelector('[data-plugin-information] [aria-label="Skills"]'), 'custom connection invents bundled skills');
    const customSections = [...document.querySelectorAll('[data-plugin-information] section')].map(el => el.getAttribute('aria-label'));
    assert(JSON.stringify(customSections) === JSON.stringify(['Capabilities', 'Developer information', 'Third-party service']), 'custom plugin information sections missing or out of order');
    const customNotice = document.querySelector('[data-plugin-information] [aria-label="Third-party service"]')?.textContent ?? '';
    assert(customNotice.includes('This connection goes to a server you added. Relay does not run it or review it. What your agents send to it is handled by whoever operates that server.'), 'custom third-party notice wrong');
    assert(!customNotice.includes('is run by') && !customNotice.includes('not by Relay'), 'custom third-party notice names a developer');
    assert(!document.querySelector('[aria-label="Developer information"]').textContent.includes('Privacy policy'), 'custom connection shows privacy policy row');
    assert(Number(allCount()) === visiblePluginCount + 1, 'custom installation did not increase All plugins count');

    // Remove takes it off the list and revokes nothing else.
    clickLabel('Remove MCP connection');
    await pollState(s => !s.mcpConnections.some(c => c.name === 'Fixture Notes'));
    await wait(() => text().includes('Linear'));
    assert(!text().includes('Fixture Notes'), 'removed plugin still listed');
    assert(Number(allCount()) === visiblePluginCount, 'removing custom connection did not update All plugins count');
    // New presets: required HTTP API keys, local env credentials, and optional keyless access.
    window.__nav({ feature: 'plugins', id: 'new', sub: 'google-maps' });
    await wait(() => document.querySelector('#preset-token'));
    [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Connect').click();
    await wait(() => text().includes('Paste your google maps api key first.'));
    setValue(document.querySelector('#preset-token'), 'fixture-google-key');
    [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Connect').click();
    await pollState(s => s.mcpConnections.some(c => c.presetId === 'google-maps' && c.hasCredentials));
    assert(window.__lastMcpSave.credentials.headers['X-Goog-Api-Key'] === 'fixture-google-key', 'Google API key sent through wrong header');
    assert(Object.keys(window.__lastMcpSave.credentials.env).length === 0, 'HTTP key leaked into environment');
    window.__nav({ feature: 'plugins', id: 'new', sub: 'snyk' });
    await wait(() => document.querySelector('#preset-token') && text().includes('snyk_auth'));
    setValue(document.querySelector('#preset-token'), 'fixture-snyk-token');
    [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Connect').click();
    await pollState(s => s.mcpConnections.some(c => c.presetId === 'snyk' && c.hasCredentials));
    assert(window.__lastMcpSave.input.transport === 'stdio' && window.__lastMcpSave.credentials.env.SNYK_TOKEN === 'fixture-snyk-token', 'Snyk token not passed through local server environment');
    assert(!window.__lastMcpSave.input.args.includes('fixture-snyk-token'), 'Snyk token leaked into arguments');
    window.__nav({ feature: 'plugins', id: 'new', sub: 'firecrawl' });
    await wait(() => document.querySelector('#preset-token') && text().includes('keyless'));
    [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Connect').click();
    await pollState(s => s.mcpConnections.some(c => c.presetId === 'firecrawl' && !c.hasCredentials));
    window.__nav({ feature: 'plugins', id: 'new', sub: 'firebase' });
    await wait(() => text().includes('Firebase CLI credentials'));
    assert(!text().includes('No account needed'), 'Firebase incorrectly claims no account needed');
    window.__nav({ feature: 'plugins' });
    await wait(() => document.querySelector('[aria-label="Open Snyk"]'));
    assert(document.querySelector('[aria-label="Open Snyk"] img'), 'installed service lost its app icon');
    return 'PASS: all 28 plugin detail pages, conditional bundled skills, custom capabilities/developer fallback, identical catalogs, dynamic counts, app icons, credential flows, marketplace modal, search, menu keyboard/focus, and install/uninstall.';
  };
  const runner = path.join(dir, 'runner.cjs');
  fs.writeFileSync(runner, `
const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(dir, 'profile'))}); app.disableHardwareAcceleration();
app.whenReady().then(async () => { const win = new BrowserWindow({ show: false, width: 1000, height: 900, webPreferences: { offscreen: true } });
win.webContents.on('console-message', e => { if (e.level === 'error') console.log('renderer:', e.message); });
try { await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))});
console.log(await win.webContents.executeJavaScript(${JSON.stringify('(' + check.toString() + ')()')}));
await win.webContents.executeJavaScript("window.__nav({ feature: 'plugins', id: 'new' })");
await new Promise(r => setTimeout(r, 250));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugins-catalog-light.png'))}, (await win.webContents.capturePage()).toPNG());
await win.webContents.executeJavaScript("const scrollArea = document.querySelector('header').nextElementSibling; scrollArea.scrollTop = scrollArea.scrollHeight");
await new Promise(r => setTimeout(r, 100));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugins-new-apps-light.png'))}, (await win.webContents.capturePage()).toPNG());
await win.webContents.executeJavaScript("document.querySelector('header').nextElementSibling.scrollTop = 0");
await win.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Add marketplace').click()");
await new Promise(r => setTimeout(r, 150));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugin-marketplace-modal-light.png'))}, (await win.webContents.capturePage()).toPNG());
await win.webContents.executeJavaScript("document.querySelector('[role=dialog] button[aria-label=Close]').click()");
await win.webContents.executeJavaScript("document.documentElement.dataset.theme = 'dark'");
await new Promise(r => setTimeout(r, 100));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugins-catalog-dark.png'))}, (await win.webContents.capturePage()).toPNG());
await win.webContents.executeJavaScript("document.querySelector('header').nextElementSibling.scrollTop = document.querySelector('header').nextElementSibling.scrollHeight");
await new Promise(r => setTimeout(r, 100));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugins-new-apps-dark.png'))}, (await win.webContents.capturePage()).toPNG());
await win.webContents.executeJavaScript("document.querySelector('header').nextElementSibling.scrollTop = 0");
await win.webContents.executeJavaScript(${JSON.stringify(`document.querySelector('[aria-label="Actions for Linear"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))`)});
await new Promise(r => setTimeout(r, 100));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugins-menu-dark.png'))}, (await win.webContents.capturePage()).toPNG());
await win.webContents.executeJavaScript("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
win.setContentSize(380, 850);
await new Promise(r => setTimeout(r, 150));
console.log(await win.webContents.executeJavaScript("document.documentElement.scrollWidth <= window.innerWidth ? 'PASS: narrow catalog fits viewport' : (() => { throw Error('Catalog overflows') })()"));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugins-catalog-narrow.png'))}, (await win.webContents.capturePage()).toPNG());
await win.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Add marketplace').click()");
await new Promise(r => setTimeout(r, 150));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugin-marketplace-modal-narrow.png'))}, (await win.webContents.capturePage()).toPNG());
await win.webContents.executeJavaScript("document.querySelector('[role=dialog] button[aria-label=Close]').click(); window.__nav({ feature: 'plugins', id: 'new', sub: 'supabase' })");
await new Promise(r => setTimeout(r, 150));
console.log(await win.webContents.executeJavaScript("document.documentElement.scrollWidth <= window.innerWidth ? 'PASS: narrow plugin detail fits viewport' : (() => { throw Error('Plugin detail overflows') })()"));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugin-detail-narrow.png'))}, (await win.webContents.capturePage()).toPNG());
win.setContentSize(1000, 1000);
await win.webContents.executeJavaScript("document.documentElement.dataset.theme = 'light'");
await new Promise(r => setTimeout(r, 150));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugin-detail-light.png'))}, (await win.webContents.capturePage()).toPNG());
await win.webContents.executeJavaScript("document.documentElement.dataset.theme = 'dark'");
await new Promise(r => setTimeout(r, 100));
require('node:fs').writeFileSync(${JSON.stringify(path.resolve('scratch/plugin-detail-dark.png'))}, (await win.webContents.capturePage()).toPNG());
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
