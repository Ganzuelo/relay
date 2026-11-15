// Offline Electron fixture for delegated work in the Tasks renderer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const screenshots = path.resolve('scratch/delegated-work-ui');
fs.mkdirSync(screenshots, { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/delegated-work-fixture-'));
try {
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'fixture.css'), '@import "../../src/app/styles.css"; @source "../../src/app"; @source "./fixture.tsx";');
  fs.writeFileSync(path.join(dir, 'fixture.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { AppEvent, TaskSession, WorkProgress, WorkResolution } from '../../src/shared/types';
import './fixture.css';

const { mockBridge } = await import('../../src/app/dev/mockBridge');
const initial = await mockBridge.getState();
const date = 1700000000000;
function assignment(id: string, ownerId: string, deliverable: string, progress: Pick<WorkProgress, 'state'> & Partial<WorkProgress>, ticketId?: string): TaskSession {
  return {
    id, title: deliverable, configuration: '', createdAt: date, carryover: '',
    checkpoint: { objective: '', decisions: '', files: '', completed: '', remaining: '' },
    contract: {
      ownerId, coordinatorId: ownerId === 'reviewer' ? 'user' : 'reviewer', ticketId,
      deliverable, scope: 'Review the staging deployment.', acceptance: 'Verify the recovery steps.', updatedAt: date,
      progress: { id: 'work-' + id, followups: 0, nextCheckAt: 0, updatedAt: date, revision: 1, ...progress },
    },
  };
}
const result = { result: 'Prepared the rollout instructions.', evidence: 'The staging smoke test passed.', gaps: 'Production is awaiting approval.' };
let state = {
  ...initial,
  bots: [
    {
      ...initial.bots[0], id: 'reviewer', name: 'Orion', status: 'idle' as const,
      sessions: [
        assignment('accept', 'reviewer', 'Confirm rollback procedure', { state: 'review', ...result, updatedAt: date + 1 }),
        assignment('changes', 'reviewer', 'Check accessibility report', { state: 'review', ...result }),
        assignment('supersede', 'reviewer', 'Draft the original rollout plan', { state: 'idle-unfinished', detail: 'interrupted', ...result }, 'ticket-1'),
        assignment('cancel', 'reviewer', 'Audit obsolete dependencies', { state: 'blocked', detail: 'stopped', ...result }),
        assignment('replacement', 'reviewer', 'Prepare an unlinked fallback', { state: 'queued' }),
        assignment('unrelated', 'reviewer', 'Verify the billing dashboard', { state: 'queued' }, 'ticket-2'),
      ],
    },
    {
      ...initial.bots[1], id: 'worker', name: 'Luna', status: 'waiting' as const,
      sessions: [
        assignment('replacement', 'worker', 'Draft the recovery rollout plan', { state: 'waiting', detail: 'approval', escalated: true }, 'ticket-1'),
        assignment('closed', 'worker', 'Old staging checklist', { state: 'canceled', closure: { by: 'user', at: date, reason: 'Checklist retired.' } }, 'ticket-1'),
      ],
    },
  ],
  tickets: [{ id: 'ticket-1', key: 'REL-381' }, { id: 'ticket-2', key: 'REL-382' }],
};
const listeners = new Set<(e: AppEvent) => void>();
const calls: unknown[][] = [];
let failClose = true;
function update(ownerId: string, sessionId: string, patch: Partial<WorkProgress>) {
  const owner = state.bots.find(bot => bot.id === ownerId)!;
  const bot = { ...owner, sessions: owner.sessions.map(session => {
    if (session.id !== sessionId) return session;
    const contract = session.contract!;
    const progress = contract.progress!;
    return { ...session, contract: { ...contract, progress: { ...progress, revision: progress.revision + 1, ...patch } } };
  }) };
  state = { ...state, bots: state.bots.map(candidate => candidate === owner ? bot : candidate) };
  for (const listener of listeners) listener({ type: 'bot', bot });
}
Object.assign(window, {
  calls,
  setReplacementState: (state: WorkProgress['state']) => update('worker', 'replacement', { state }),
  relay: {
  getState: async () => state,
  onEvent: (listener: (event: AppEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  reviewWork: async (ownerId: string, sessionId: string, accept: boolean, reason: string) => {
    calls.push(['review', ownerId, sessionId, accept, reason]);
    update(ownerId, sessionId, accept ? { state: 'complete' } : { state: 'blocked', detail: 'changes-requested', reason });
  },
  resolveWork: async (ownerId: string, sessionId: string, input: WorkResolution) => {
    calls.push(['resolve', ownerId, sessionId, input]);
    if (sessionId === 'supersede' && failClose) {
      failClose = false;
      throw new Error('Could not save the closure. Try again.');
    }
    update(ownerId, sessionId, { state: input.resolution, closure: { by: 'user', at: date, reason: input.reason } });
  },
  },
});

const { startAppState, useReady } = await import('../../src/app/state/store');
const { navigate, setQuery, useRawQuery, useRoute } = await import('../../src/app/state/ui');
const { tasks } = await import('../../src/app/features/tasks');
const { TooltipProvider } = await import('../../src/app/components/ui/tooltip');
startAppState();
navigate({ feature: 'tasks' });
function Root() {
  const ready = useReady();
  const route = useRoute();
  const query = useRawQuery();
  if (!ready) return null;
  return <TooltipProvider><div className="flex h-screen bg-background text-foreground">
    <aside className="flex w-56 shrink-0 flex-col gap-1 border-r p-2 max-sm:hidden">
      <input aria-label="Search tasks" className="rounded border p-2 text-sm" value={query} onChange={e => setQuery(e.target.value)} />
      <tasks.Panel />
    </aside>
    <main className="min-w-0 flex-1">
      {route.feature === 'tasks' ? <tasks.Page route={route} /> : <p>{route.feature}/{route.id}</p>}
    </main>
  </div></TooltipProvider>;
}
createRoot(document.getElementById('root')!).render(<Root />);
`);
  const out = path.join(dir, 'dist');
  await build({ configFile: false, root: dir, base: './', plugins: [react(), tailwindcss()], logLevel: 'error', build: { outDir: out } });

  const setup = function () {
    const check = (ok, message) => { if (!ok) throw Error(message); };
    const wait = async (description, predicate) => {
      for (let attempt = 0; attempt < 150; attempt++) {
        const result = predicate();
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw Error('Timed out waiting for ' + description + '\n' + document.body.innerText);
    };
    const main = document.querySelector('main');
    const button = (label, scope = main) => [...scope.querySelectorAll('button')].find(el => el.innerText.trim() === label);
    const row = label => button(label)?.closest('[data-slot="collapsible"]');
    const title = () => main.querySelector('h1')?.innerText;
    const open = async label => {
      const toggle = button(label);
      check(toggle, 'Missing assignment ' + label);
      if (toggle.getAttribute('aria-expanded') === 'false') toggle.click();
      await wait('details for ' + label, () => toggle.getAttribute('aria-expanded') === 'true');
      return row(label);
    };
    const setValue = (el, value) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    Object.assign(window, { test: { check, wait, main, button, row, title, open, setValue } });
  };
  const checkStart = async function () {
    const { check, wait, main, button, row, title, open, setValue } = window.test;
    const link = [...document.querySelectorAll('aside button')].find(el => el.innerText.startsWith('Delegated work'));
    check(title() === 'All tasks' && link, 'Tasks must expose a Delegated work destination');
    link.click();
    await wait('delegated work route', () => title() === 'Delegated work');
    check(!row('Old staging checklist'), 'Closed work must be hidden by default');
    const statuses = [...main.querySelectorAll('[data-slot="badge"]')].map(el => el.innerText);
    check(statuses.join('|') === 'Waiting for your approval|Ready for review|Ready for review|Stopped|Interrupted|Queued|Queued', 'Unexpected status labels or ordering: ' + statuses);

    const approval = await open('Draft the recovery rollout plan');
    check(approval.innerText.includes('Luna · Overseen by Orion · REL-381'), 'Assignment identity or ticket missing');
    check(approval.querySelector('[role="status"]')?.innerText.includes('Automatic follow-up has stopped'), 'Missing escalation status');
    button('Review approval in chat', approval).click();
    await wait('approval navigation to owner', () => main.innerText === 'agents/worker');
    link.click();
    await wait('return to delegated work', () => title() === 'Delegated work');

    const input = document.querySelector('[aria-label="Search tasks"]');
    setValue(input, '  REL-381  ');
    await wait('ticket search', () => !row('Check accessibility report') && row('Draft the original rollout plan'));
    setValue(input, 'no-work-has-this-name');
    await wait('no matching assignments', () => main.innerText.includes('No assignments match your search.'));
    setValue(input, '');
    await wait('all assignments after clearing search', () => row('Confirm rollback procedure'));
    const review = row('Confirm rollback procedure');
    for (const expected of ['Review the staging deployment.', 'Verify the recovery steps.', 'Prepared the rollout instructions.', 'The staging smoke test passed.', 'Production is awaiting approval.']) {
      check(review.innerText.includes(expected), 'Missing review detail: ' + expected);
    }
  };
  const checkReview = async function () {
    const { check, wait, row, button, open, setValue } = window.test;
    const accepted = 'Confirm rollback procedure';
    button('Accept as complete', row(accepted)).click();
    await wait('accepted assignment leaves the open list', () => !row(accepted));
    const changed = await open('Check accessibility report');
    const reason = changed.querySelector('[aria-label="Changes required"]');
    const request = button('Request changes', changed);
    check(request.disabled, 'Request changes must start disabled');
    setValue(reason, '   ');
    check(request.disabled, 'Whitespace must not enable Request changes');
    setValue(reason, 'Include a screen reader transcript.');
    await wait('request enabled after a reason', () => !request.disabled);
    request.click();
    await wait('changes requested status', () => row('Check accessibility report').innerText.includes('Changes requested'));
    check(window.calls.length === 2, 'Expected exactly two review submissions');
    check(JSON.stringify(window.calls[0]) === JSON.stringify(['review', 'reviewer', 'accept', true, '']), 'Accept IPC arguments mismatch');
    check(JSON.stringify(window.calls[1]) === JSON.stringify(['review', 'reviewer', 'changes', false, 'Include a screen reader transcript.']), 'Request changes IPC arguments mismatch');
  };
  const prepareClose = async function () {
    const { check, wait, row, button, open, setValue } = window.test;
    const canceled = 'Audit obsolete dependencies';
    const obsolete = await open(canceled);
    button('Close without accepting', obsolete).click();
    const reason = await wait('cancel form', () => obsolete.querySelector('[aria-label="Reason for closing"]'));
    const close = button('Close as canceled', obsolete);
    check(close.disabled, 'Closing without acceptance needs a reason');
    setValue(reason, 'The audit is no longer needed.');
    await wait('cancel enabled', () => !close.disabled);
    close.click();
    await wait('canceled assignment leaves the open list', () => !row(canceled));

    const original = await open('Draft the original rollout plan');
    button('Close without accepting', original).click();
    const options = () => [...document.querySelectorAll('[role="option"]')];
    const chooseReplacement = async () => {
      const select = await wait('replacement selector', () => original.querySelector('[role="combobox"][aria-label="Replaced by"]'));
      select.focus();
      select.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      const option = await wait('keyboard-opened replacement list', () => options().find(el => el.innerText.includes('Luna: Draft the recovery rollout plan')));
      check(options().some(el => el.innerText.includes('Orion: Prepare an unlinked fallback')), 'An unlinked assignment must be selectable as a replacement');
      check(!options().some(el => el.innerText.includes('Old staging checklist')), 'Canceled assignments must be excluded as replacements');
      check(!options().some(el => el.innerText.includes('Verify the billing dashboard')), 'An assignment on a different ticket must be excluded as a replacement');
      option.focus();
      option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await wait('keyboard-selected replacement', () => button('Close as superseded', original));
      await wait('replacement list exit animation', () => !document.querySelector('[role="listbox"]'));
    };
    await chooseReplacement();
    setValue(original.querySelector('[aria-label="Reason for closing"]'), 'Discard this draft.');
    button('Keep open', original).click();
    const reopen = await wait('close form dismissed', () => button('Close without accepting', original));
    reopen.click();
    await wait('close form reset to cancel', () => button('Close as canceled', original)?.disabled);
    check(original.querySelector('textarea').value === '', 'Reopening a dismissed form must clear the draft reason');
    await chooseReplacement();
    check(original.innerText.includes('REL-381 will follow the replacement assignment.'), 'Missing explanation of how replacement affects the ticket');
    setValue(original.querySelector('[aria-label="Reason for closing"]'), 'Recovery now follows the replacement plan.');
  };
  const prepareNarrow = async function () {
    const { row } = window.test;
    document.documentElement.dataset.theme = 'dark';
    row('Draft the original rollout plan').scrollIntoView({ block: 'start' });
  };
  const checkClose = async function () {
    const { check, wait, row, button, open } = window.test;
    const deliverable = 'Draft the original rollout plan';
    const original = row(deliverable);
    const close = button('Close as superseded', original);
    window.setReplacementState('canceled');
    await wait('replacement closes elsewhere', () => !row('Draft the recovery rollout plan'));
    close.click();
    await wait('stale replacement error', () => original.querySelector('[role="alert"]')?.innerText.includes('The replacement is no longer available.'));
    check(window.calls.length === 3, 'A stale replacement must not reach the bridge');
    check(original.querySelector('textarea').value === 'Recovery now follows the replacement plan.', 'Reason lost after the selected replacement closed');
    window.setReplacementState('waiting');
    await wait('replacement restored', () => row('Draft the recovery rollout plan'));
    close.click();
    await wait('bridge error', () => original.querySelector('[role="alert"]')?.innerText.includes('Could not save the closure.'));
    check(original.querySelector('textarea').value === 'Recovery now follows the replacement plan.', 'Reason lost after failed close');
    check(original.querySelector('[role="combobox"]').innerText.includes('Luna: Draft the recovery rollout plan'), 'Replacement lost after failed close');
    check(!close.disabled, 'Retry must be available after a failed save');
    close.click();
    await wait('superseded assignment leaves the open list', () => !row(deliverable));
    const expectedCancel = ['resolve', 'reviewer', 'cancel', { resolution: 'canceled', reason: 'The audit is no longer needed.' }];
    const expectedSupersede = ['resolve', 'reviewer', 'supersede', { resolution: 'superseded', reason: 'Recovery now follows the replacement plan.', replacement: { ownerId: 'worker', sessionId: 'replacement' } }];
    check(JSON.stringify(window.calls.slice(2)) === JSON.stringify([expectedCancel, expectedSupersede, expectedSupersede]), 'Close IPC arguments mismatch: ' + JSON.stringify(window.calls.slice(2)));

    const toggle = document.querySelector('[role="switch"][aria-label="Show closed"]');
    toggle.click();
    await wait('closed assignments visible', () => row(deliverable) && row('Old staging checklist'));
    check(toggle.getAttribute('aria-checked') === 'true', 'Show closed switch state not exposed');
    for (const [name, status] of [['Confirm rollback procedure', 'Complete'], ['Audit obsolete dependencies', 'Canceled'], [deliverable, 'Superseded']]) {
      check(row(name)?.querySelector('[data-slot="badge"]')?.innerText === status, 'Wrong closed status for ' + name);
    }
    const details = await open(deliverable);
    for (const text of ['Prepared the rollout instructions.', 'The staging smoke test passed.', 'Closed by', 'You', 'Recovery now follows the replacement plan.']) {
      check(details.innerText.includes(text), 'Missing superseded detail: ' + text);
    }
    check(!button('Close without accepting', details), 'Closed assignments cannot be closed again');
  };

  const runner = path.join(dir, 'runner.cjs');
  const rendererCall = fn => JSON.stringify('(async () => { try { await (' + fn.toString() + ')(); } catch (error) { return error.stack; } })()');
  fs.writeFileSync(runner, `
const fs = require('node:fs');
const { app, BrowserWindow, session } = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(dir, 'profile'))});
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, callback) => callback({ cancel: true }));
  const win = new BrowserWindow({ show: false, width: 1110, height: 860, useContentSize: true, webPreferences: { offscreen: true } });
  win.webContents.on('console-message', details => { if (details.level === 'error') console.error('Renderer:', details.message); });
  const run = source => win.webContents.executeJavaScript(source);
  const evaluate = async source => {
    const error = await run(source);
    if (error) throw Error(error);
  };
  const capture = async name => {
    await run('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
    const image = await win.webContents.capturePage();
    if (image.isEmpty()) throw Error('Renderer capture is empty');
    fs.writeFileSync(name, image.toPNG());
  };
  try {
    await win.loadFile(${JSON.stringify(path.join(out, 'index.html'))});
    await run('new Promise(resolve => { const wait = () => document.querySelector("aside button") ? resolve(true) : setTimeout(wait, 20); wait(); })');
    await evaluate(${rendererCall(setup)});
    await evaluate(${rendererCall(checkStart)});
    await capture(${JSON.stringify(path.join(screenshots, 'light-desktop.png'))});
    await evaluate(${rendererCall(checkReview)});
    await evaluate(${rendererCall(prepareClose)});
    win.setContentSize(390, 860);
    await evaluate(${rendererCall(prepareNarrow)});
    await capture(${JSON.stringify(path.join(screenshots, 'dark-narrow.png'))});
    await evaluate(${rendererCall(checkClose)});
    console.log('PASS: delegated work route, search, review, keyboard replacement selection, failed save retry, and closed history.');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
`);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((resolve, reject) => {
    const child = spawn(electron, [runner, '--no-sandbox'], { stdio: 'inherit', env, windowsHide: true });
    const timeout = setTimeout(() => child.kill(), 90000);
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('exit', status => { clearTimeout(timeout); resolve(status); });
  });
  assert.equal(code, 0, 'Delegated work Electron fixture failed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
