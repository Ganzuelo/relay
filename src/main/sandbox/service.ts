// Relay's box runtime service, as far as the setup wizard needs it: the checklist, install actions, the saved run and the
// final test. This folder is the only code that talks to Docker, WSL, Lima or the VM tools (see policy.ts).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SANDBOX_ENGINES, SANDBOX_LINUX_MODES, SANDBOX_MAC_ENGINES, sandboxInstallBlockers,
  type SandboxActionId, type SandboxChecklist, type SandboxCommandPreview, type SandboxEngine, type SandboxInstallEvent, type SandboxInstallOptions,
  type SandboxInstallStart, type SandboxPreferences, type SandboxResumeResult, type SandboxSetupSaved, type SandboxStartVmResult, type SandboxStepStatus,
  type SandboxTestResult,
  type SandboxSetupProgress,
} from '../../shared/sandbox';
import { detectSandbox, failure, toPlatform, type Detection } from './detect';
import { boxEngine } from './engines';
import { systemProbeHost, type ProbeHost } from './exec';
import { displayCommand, elevate, elevationFor, executePlan, installPlan, PRIVATE_DIR_PLACEHOLDER, type ChildLike, type InstallOutcome, type SpawnFn } from './install';
import { RELAY_VM_NAME, relayPaths, type RelayPaths, type SandboxPaths } from './paths';
import { relaunchHook, RunStore } from './state';
import { probeTarball, runSandboxTest, sandboxTestPlan } from './test';

export type InstallMode = 'dry-run' | 'live';

/** Q4 and Q5 are open pending Josh; these defaults are one-line changes, and each can be switched with setPreferences. */
export const DEFAULT_PREFERENCES: SandboxPreferences = { engine: 'relay', linuxMode: 'rootless', macEngine: 'lima' };
/** Cold first boot of relay-sandbox (spec §13 Q1), separate from the per-probe timeout once it's up. */
export const VM_BOOT_TIMEOUT_MS = 90_000;
/** A boot this much newer than the one saved counts as "the computer restarted". */
const BOOT_TOLERANCE_MS = 60_000;
/** Detection results that contradict a saved "done". `not-checked` doesn't: it means Relay couldn't look. */
const STILL_NEEDED = new Set<SandboxStepStatus>(['missing', 'outdated', 'error', 'unsupported']);

export interface SandboxServiceOptions {
  paths: SandboxPaths;
  host?: ProbeHost;
  /** Defaults to a dry run for direct callers. Main explicitly selects live by default for development installs. */
  mode?: InstallMode;
  spawn?: SpawnFn;
  scratchDir?: string;
  dryRunDelayMs?: number;
  appVersion?: string;
  now?: () => number;
  /** When this boot started (ms since epoch). */
  bootTime?: () => number;
  /** Linux login session (XDG_SESSION_ID), to notice a sign-out and sign-in. */
  sessionId?: string;
  vmBootTimeoutMs?: number;
  /** For tests: the fetch used by verified downloads, and the Windows folder lock-down. */
  fetch?: typeof fetch;
  lockDown?(dir: string): Promise<void>;
}

const realSpawn: SpawnFn = ([cmd, ...args], env) => spawn(cmd, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });

export class SandboxService {
  readonly mode: InstallMode;
  private host: ProbeHost;
  private rp: RelayPaths;
  private store?: RunStore;
  private listeners = new Set<(e: SandboxInstallEvent) => void>();
  private active?: { runId: string; controller: AbortController };
  private installCompletion?: Promise<InstallOutcome>;
  private setup?: { runId: string; controller: AbortController };
  private setupProgress: SandboxSetupProgress | null = null;
  private keepalive?: ChildLike;
  private now: () => number;
  private bootTime: () => number;

  constructor(private opts: SandboxServiceOptions) {
    this.host = opts.host ?? systemProbeHost();
    this.mode = opts.mode ?? 'dry-run';
    this.rp = relayPaths(this.host, opts.paths);
    this.now = opts.now ?? Date.now;
    this.bootTime = opts.bootTime ?? (() => Date.now() - os.uptime() * 1000);
    const platform = toPlatform(this.host.platform);
    if (platform !== 'other') this.store = new RunStore(this.rp.stateFile, platform);
  }

  /** Initial environment integration supports the verified Linux rootless engine only. */
  async agentEngine() {
    if (this.mode !== 'live' || this.host.platform !== 'linux' || this.preferences().linuxMode !== 'rootless' || this.preferences().engine !== 'relay') throw new Error('Agent environments require live Linux rootless Docker.');
    const { checklist } = await this.detect();
    if (!checklist.ready || !checklist.docker?.rootless) throw new Error('Finish rootless Docker setup in Settings > Computer first.');
    return boxEngine('linux', this.preferences(), this.rp);
  }

  onEvent(listener: (e: SandboxInstallEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---- Preferences (Q4, Q5, Docker Desktop) ----

  preferences(): SandboxPreferences {
    let saved: Partial<SandboxPreferences> = {};
    try { saved = JSON.parse(fs.readFileSync(this.rp.preferencesFile, 'utf8')); } catch { /* defaults */ }
    return {
      engine: SANDBOX_ENGINES.includes(saved.engine as SandboxEngine) ? saved.engine! : DEFAULT_PREFERENCES.engine,
      linuxMode: SANDBOX_LINUX_MODES.includes(saved.linuxMode!) ? saved.linuxMode! : DEFAULT_PREFERENCES.linuxMode,
      macEngine: SANDBOX_MAC_ENGINES.includes(saved.macEngine!) ? saved.macEngine! : DEFAULT_PREFERENCES.macEngine,
    };
  }

  setPreferences(patch: Partial<Pick<SandboxPreferences, 'linuxMode' | 'macEngine'>>): SandboxPreferences {
    const next = { ...this.preferences() };
    if (patch.linuxMode !== undefined) {
      if (!SANDBOX_LINUX_MODES.includes(patch.linuxMode)) throw new Error(`Unknown Linux mode: ${String(patch.linuxMode)}`);
      next.linuxMode = patch.linuxMode;
    }
    if (patch.macEngine !== undefined) {
      if (!SANDBOX_MAC_ENGINES.includes(patch.macEngine)) throw new Error(`Unknown macOS engine: ${String(patch.macEngine)}`);
      next.macEngine = patch.macEngine;
    }
    this.writePreferences(next);
    return next;
  }

  /** Docker Desktop is opt-in (the wizard confirms its licence terms first) and only if it's installed. */
  async chooseEngine(engine: SandboxEngine): Promise<SandboxChecklist> {
    if (!SANDBOX_ENGINES.includes(engine)) throw new Error(`Unknown engine: ${String(engine)}`);
    if (engine === 'docker-desktop') {
      const { checklist } = await this.detect();
      if (!checklist.dockerDesktop.installed) throw new Error('Docker Desktop isn\'t installed on this computer.');
    }
    this.writePreferences({ ...this.preferences(), engine });
    return (await this.detect()).checklist;
  }

  private writePreferences(prefs: SandboxPreferences) {
    fs.mkdirSync(path.dirname(this.rp.preferencesFile), { recursive: true });
    fs.writeFileSync(this.rp.preferencesFile, JSON.stringify(prefs, null, 2), { mode: 0o600 });
  }

  // ---- Checklist and Relay's Linux VM ----

  private detect(): Promise<Detection> {
    return detectSandbox(this.host, this.opts.paths, this.preferences(), { now: this.now });
  }

  async checklist(options: { startVms?: boolean } = {}): Promise<SandboxChecklist> {
    if (!options.startVms) return (await this.detect()).checklist;
    const started = await this.startVm();
    if (!started.ok) throw new Error(`${started.code}: ${started.message}`);
    return started.checklist;
  }

  /** Windows: boot relay-sandbox (90 s budget, one retry after `wsl --terminate`), keep it alive while Relay runs, then check inside. */
  async startVm(): Promise<SandboxStartVmResult> {
    if (toPlatform(this.host.platform) !== 'win32') return { ok: false, code: 'UNSUPPORTED', message: 'Only Windows starts Relay\'s Linux before checking.' };
    if (this.mode !== 'live') {
      // Starting a VM is a real side effect, so a dry run only describes it and checks without starting anything.
      return { ok: true, dryRun: true, bootMs: 0, wouldRun: [displayCommand(this.bootArgv()), displayCommand(this.keepaliveArgv())], checklist: (await this.detect()).checklist };
    }
    const began = this.now();
    const [bootCmd, ...bootArgs] = this.bootArgv();
    const boot = () => this.host.run(bootCmd, bootArgs, { timeoutMs: this.opts.vmBootTimeoutMs ?? VM_BOOT_TIMEOUT_MS });
    let out = await boot();
    if (out.kind === 'timeout') {
      await this.host.run('wsl.exe', ['--terminate', RELAY_VM_NAME]);
      out = await boot();
    }
    if (out.kind === 'timeout') return { ok: false, code: 'VM_START_TIMEOUT', message: 'Relay\'s Linux system didn\'t answer within a minute and a half.' };
    if (out.kind !== 'ok') {
      const message = out.kind === 'not-found' ? 'WSL isn\'t installed.'
        : out.kind === 'failed' ? ((out.stderr || out.stdout).trim().split('\n').at(-1) || `wsl.exe exited with code ${out.code}.`) : failure(out);
      return { ok: false, code: 'UNKNOWN', message };
    }
    this.holdKeepalive();
    return { ok: true, dryRun: false, bootMs: this.now() - began, checklist: (await this.detect()).checklist };
  }

  private bootArgv() { return ['wsl.exe', '--distribution', RELAY_VM_NAME, '--user', 'root', '--exec', '/bin/true']; }
  private keepaliveArgv() { return ['wsl.exe', '--distribution', RELAY_VM_NAME, '--user', 'root', '--exec', 'sleep', 'infinity']; }

  /** WSL stops a distro a few seconds after its last process exits, which would take Docker inside down between agent runs. */
  private holdKeepalive() {
    if (this.keepalive) return;
    const child = (this.opts.spawn ?? realSpawn)(this.keepaliveArgv());
    this.keepalive = child;
    const clear = () => { if (this.keepalive === child) this.keepalive = undefined; };
    child.on('close', clear);
    child.on('error', clear);
  }

  dispose(): void {
    this.keepalive?.kill();
    this.keepalive = undefined;
    this.active?.controller.abort();
    this.setup?.controller.abort();
  }

  // ---- Installs ----

  /** Starts an install action and returns at once; progress arrives as events. One at a time, since each may prompt. */
  async install(actionId: SandboxActionId, options: SandboxInstallOptions = {}, setupRunId?: string): Promise<SandboxInstallStart> {
    if (this.setup && setupRunId !== this.setup.runId) throw new Error('Sandbox setup is already running.');
    if (this.active) throw new Error('Another install is still running.');
    const runId = randomUUID();
    const controller = new AbortController();
    this.active = { runId, controller };
    try {
      const { checklist, context } = await this.detect();
      const plan = installPlan(actionId, context);
      const current = checklist.steps.find(s => s.id === actionId);
      if (current?.status === 'unsupported') throw new Error(`UNSUPPORTED: ${current.details}`);
      if (this.mode === 'live') {
        const blockers = sandboxInstallBlockers(checklist.steps, actionId);
        if (blockers.length) throw new Error(`Finish these prerequisites first: ${blockers.map(s => `${s.label} (${s.status})`).join(', ')}. Check the sandbox runtime again after setup or a restart.`);
        const saved = await this.getState();
        if (saved?.phase === 'awaiting-reboot' || saved?.phase === 'awaiting-relogin') {
          throw new Error(saved.phase === 'awaiting-reboot' ? 'Restart your computer before continuing sandbox setup.' : 'Sign out and back in before continuing sandbox setup.');
        }
        if (context.platform === 'win32' && actionId === 'relay-vm' && context.wslDistroExists === undefined) throw new Error(current?.details ?? 'Could not check WSL distributions.');
        if (context.platform === 'win32' && actionId === 'relay-vm' && context.wslDistroExists && !current?.version && !saved?.steps['relay-vm']) {
          throw new Error('A distribution named relay-sandbox already exists, but it has no Relay version marker. Relay will not change it. Rename or back up that distribution before retrying.');
        }
      }
      if (plan.consent && !options.consent?.includes(plan.consent)) {
        throw new Error(`This step needs your explicit consent first (${plan.consent}).`);
      }
      const dryRun = this.mode !== 'live';
      // A dry run changes nothing, including the saved run: otherwise a simulated step would count as done on resume.
      if (!dryRun) {
        const saved = this.loadOrNewRun();
        const st = saved.steps[actionId] ?? { status: 'pending', attempts: 0 };
        saved.steps[actionId] = { ...st, status: 'running', attempts: st.attempts + 1 };
        const stepInfo = checklist.steps.find(s => s.id === actionId);
        if (stepInfo && !stepInfo.required && !saved.optionalChosen.includes(actionId)) saved.optionalChosen.push(actionId);
        saved.optionalSkipped = saved.optionalSkipped.filter(id => id !== actionId);
        saved.phase = 'installing';
        this.saveRun(saved);
      }
      const log = (line: string) => this.emit({ runId, actionId, at: this.now(), kind: 'log', stream: 'info', line });
      this.installCompletion = executePlan(plan, {
        runId, dryRun, platform: context.platform, spawn: this.opts.spawn ?? realSpawn, freeGb: checklist.system.freeGb,
        emit: e => this.emit(e), scratchDir: this.opts.scratchDir ?? path.join(this.rp.stateDir, 'tmp'), dryRunDelayMs: this.opts.dryRunDelayMs ?? 250,
        signal: controller.signal, now: this.now, fetch: this.opts.fetch, lockDown: this.opts.lockDown,
        finish: dryRun ? undefined : outcome => this.finishStep(actionId, outcome, checklist, log),
      }).finally(() => { if (this.active?.runId === runId) this.active = undefined; });
      return { runId, dryRun };
    } catch (e) {
      this.active = undefined;
      throw e;
    }
  }

  cancel(runId: string): void {
    if (this.setup?.runId === runId) { this.setup.controller.abort(); this.active?.controller.abort(); }
    if (this.active?.runId === runId) this.active.controller.abort();
  }

  getSetupProgress(): SandboxSetupProgress | null { return this.setupProgress; }

  /** One user action drives the required steps; optional runtimes remain opt-in. */
  async startSetup(options: SandboxInstallOptions = {}): Promise<SandboxSetupProgress> {
    if (this.setup || this.active) throw new Error('Sandbox setup is already running.');
    const job = { runId: randomUUID(), controller: new AbortController() };
    this.setup = job;
    const update = (patch: Partial<SandboxSetupProgress>) => {
      this.setupProgress = { runId: job.runId, phase: 'running', title: 'Checking your computer', completed: 0, total: 1, ...this.setupProgress, ...patch };
      this.setupProgress.runId = job.runId;
      this.emit({ kind: 'setup', runId: job.runId, actionId: 'relay-vm', at: this.now(), progress: this.setupProgress });
    };
    update({ phase: 'running', title: 'Checking your computer', completed: 0, total: 1, fraction: undefined, bytesReceived: undefined, totalBytes: undefined });
    const initial = this.setupProgress!;
    void (async () => {
      try {
        let { checklist } = await this.detect();
        if (this.store?.load()) {
          const resumed = await this.resume();
          checklist = resumed.checklist;
          if (resumed.state.phase === 'awaiting-reboot' || resumed.state.phase === 'awaiting-relogin') {
            update({ phase: 'paused', title: resumed.state.phase === 'awaiting-reboot' ? 'Restart your computer, then resume setup' : 'Sign out and back in, then resume setup' });
            return;
          }
        }
        const required = checklist.installOrder.filter(id => checklist.steps.find(s => s.id === id)?.required);
        update({ total: required.length });
        for (const [index, id] of required.entries()) {
          if (job.controller.signal.aborted) throw new Error('Setup cancelled.');
          // Windows detection only inspects a running guest. Boot an existing stopped guest before deciding what to install.
          if (checklist.platform === 'win32' && id === 'relay-vm' && ['ok', 'not-checked'].includes(checklist.steps.find(s => s.id === id)?.status ?? '')) {
            update({ title: 'Starting Relay\'s Linux' });
            const started = await this.startVm();
            if (!started.ok) throw new Error(started.message);
            checklist = started.checklist;
          }
          const step = checklist.steps.find(s => s.id === id)!;
          update({ completed: index, title: step.label, fraction: undefined, bytesReceived: undefined, totalBytes: undefined });
          if (step.status === 'ok' || step.status === 'not-applicable') { update({ completed: index + 1 }); continue; }
          if (step.status === 'unsupported' || id === 'os') throw new Error(step.details);
          const unsubscribe = this.onEvent(e => {
            if (e.kind === 'start') update({ title: e.title });
            if (e.kind === 'progress') update({ title: e.label, fraction: e.fraction, bytesReceived: e.bytesReceived, totalBytes: e.totalBytes });
          });
          let outcome: InstallOutcome;
          try {
            if (job.controller.signal.aborted) throw new Error('Setup cancelled.');
            await this.install(id, options, job.runId);
            outcome = await this.installCompletion!;
          } finally { unsubscribe(); }
          if (!outcome.ok) throw new Error(outcome.message);
          update({ completed: index + 1, fraction: undefined, bytesReceived: undefined, totalBytes: undefined });
          if (outcome.restart !== 'none' && this.mode === 'live') {
            update({ phase: 'paused', title: outcome.restart === 'reboot' ? 'Restart your computer, then resume setup' : 'Sign out and back in, then resume setup' });
            return;
          }
          if (this.mode === 'live') {
            if (checklist.platform === 'win32' && id === 'relay-vm') {
              const started = await this.startVm();
              if (!started.ok) throw new Error(started.message);
              checklist = started.checklist;
            } else checklist = (await this.detect()).checklist;
            if (checklist.steps.find(s => s.id === id)?.status !== 'ok') throw new Error(`${step.label} finished, but its check did not pass. ${checklist.steps.find(s => s.id === id)?.details}`);
          }
        }
        if (this.mode === 'live' && !checklist.ready) throw new Error('Setup finished, but a required runtime check did not pass. Open Details to review it.');
        update({ phase: this.mode === 'live' ? 'ready' : 'preview', title: this.mode === 'live' ? 'Sandbox runtime installed and checked' : 'Preview finished; nothing was installed', completed: required.length, fraction: undefined });
      } catch (e) {
        update({ phase: job.controller.signal.aborted ? 'cancelled' : 'error', title: e instanceof Error ? e.message : String(e), fraction: undefined });
      } finally { if (this.setup === job) this.setup = undefined; }
    })();
    return initial;
  }

  /** The exact commands for the consent card, after elevation wrapping, with the user's name filled in. */
  async getCommands(actionId: SandboxActionId): Promise<SandboxCommandPreview> {
    const { context } = await this.detect();
    const plan = installPlan(actionId, context);
    const elevation = plan.commands.some(c => c.kind === 'run' && c.elevate) ? elevationFor(context.platform) : null;
    const preview: SandboxCommandPreview = { actionId, title: plan.title, elevation, restart: plan.restart, lines: [], manual: [] };
    if (plan.consent) preview.consent = plan.consent;
    for (const c of plan.commands) {
      if (c.kind === 'manual') preview.manual.push(...c.lines);
      else if (c.kind === 'mkdir') preview.lines.push({ label: c.label, elevated: false, command: `# create directory ${c.dir}` });
      else if (c.kind === 'json-merge') preview.lines.push({ label: c.label, elevated: false, command: `# merge into ${c.file}: ${JSON.stringify(c.merge)}` });
      else if (c.kind === 'download') preview.lines.push({ label: c.label, elevated: false, command: `# download ${c.pin.url} to ${c.file} (SHA-256 ${c.pin.sha256})` });
      else preview.lines.push({
        label: c.label, elevated: c.elevate,
        command: c.elevate ? displayCommand(elevate(context.platform, c.argv, PRIVATE_DIR_PLACEHOLDER).argv) : displayCommand(c.argv, c.env),
      });
    }
    return preview;
  }

  private emit(e: SandboxInstallEvent) { for (const l of this.listeners) l(e); }

  // ---- Saved run (resume after a restart, a sign-out or a failure) ----

  private loadOrNewRun(): SandboxSetupSaved {
    const existing = this.store?.load();
    if (existing) return existing;
    const prefs = this.preferences();
    const platform = toPlatform(this.host.platform);
    return {
      schema: 1, runId: randomUUID(), createdAt: this.now(), updatedAt: this.now(), appVersion: this.opts.appVersion ?? '0.0.0',
      platform: platform === 'other' ? 'linux' : platform, engine: prefs.engine,
      ...(platform === 'linux' ? { linuxMode: prefs.linuxMode } : {}), ...(platform === 'darwin' ? { macEngine: prefs.macEngine } : {}),
      phase: 'installing', queue: [], optionalChosen: [], optionalSkipped: [], steps: {},
    };
  }

  private saveRun(saved: SandboxSetupSaved) {
    saved.updatedAt = this.now();
    this.store?.save(saved);
  }

  private queueFor(checklist: SandboxChecklist, saved: SandboxSetupSaved): SandboxActionId[] {
    return checklist.installOrder.filter(id => {
      const s = checklist.steps.find(x => x.id === id)!;
      const st = saved.steps[id]?.status;
      if (s.status === 'ok' || st === 'done' || st === 'skipped' || saved.optionalSkipped.includes(id)) return false;
      return s.required || saved.optionalChosen.includes(id);
    });
  }

  /** Live runs only: dry runs never touch the saved run. */
  private async finishStep(actionId: SandboxActionId, outcome: InstallOutcome, checklist: SandboxChecklist, log: (l: string) => void) {
    const saved = this.loadOrNewRun();
    const st = saved.steps[actionId] ?? { status: 'pending', attempts: 1 };
    const at = this.now();
    if (outcome.ok) {
      saved.steps[actionId] = { status: 'done', attempts: st.attempts, finishedAt: at };
      if (outcome.restart === 'reboot') {
        saved.phase = 'awaiting-reboot';
        saved.reboot = { requestedAt: at, bootTimeAtRequest: this.bootTime(), runOnceRegistered: await this.registerHook(log) };
      } else if (outcome.restart === 'relogin') {
        saved.phase = 'awaiting-relogin';
        const registered = await this.registerHook(log);
        saved.relogin = { requestedAt: at, bootTimeAtRequest: this.bootTime(), ...(this.opts.sessionId ? { sessionId: this.opts.sessionId } : {}), ...(registered ? { autostartFile: this.rp.autostartFile } : {}) };
      } else saved.phase = 'installing';
    } else {
      saved.steps[actionId] = { status: 'failed', attempts: st.attempts, lastError: { code: outcome.code, message: outcome.message, at } };
      saved.phase = 'error';
    }
    saved.queue = this.queueFor(checklist, saved).filter(id => saved.steps[id]?.status !== 'done');
    this.saveRun(saved);
  }

  private async registerHook(log: (l: string) => void): Promise<boolean> {
    const platform = toPlatform(this.host.platform);
    const hook = platform === 'other' ? undefined : relaunchHook(platform, this.rp, this.opts.paths.relaunch);
    if (!hook) return false;
    log(hook.kind === 'run-once' ? 'Relay will reopen after the restart to finish setup.' : 'Relay will reopen after you sign in again to finish setup.');
    if (hook.kind === 'run-once') return (await this.host.run(hook.add[0], hook.add.slice(1))).kind === 'ok';
    fs.mkdirSync(path.dirname(hook.file), { recursive: true });
    fs.writeFileSync(hook.file, hook.contents, { mode: 0o644 });
    return true;
  }

  private async unregisterHook(saved: SandboxSetupSaved) {
    const platform = toPlatform(this.host.platform);
    const hook = platform === 'other' ? undefined : relaunchHook(platform, this.rp, this.opts.paths.relaunch);
    if (hook?.kind === 'run-once' && saved.reboot?.runOnceRegistered) {
      await this.host.run(hook.remove[0], hook.remove.slice(1));
      saved.reboot.runOnceRegistered = false;
    }
    if (hook?.kind === 'autostart' && saved.relogin?.autostartFile) {
      fs.rmSync(saved.relogin.autostartFile, { force: true });
      delete saved.relogin.autostartFile;
    }
  }

  /** The saved run, reconciled with what happened since: a restart or new sign-in → resumed; a step still "running" → interrupted. */
  async getState(): Promise<SandboxSetupSaved | null> {
    const saved = this.store?.load();
    if (!saved) return null;
    let changed = false;
    for (const [id, st] of Object.entries(saved.steps)) {
      if (st?.status === 'running' && !this.active) {
        saved.steps[id as SandboxActionId] = { ...st, status: 'failed', lastError: { code: 'INTERRUPTED', message: 'Setup stopped before this step finished.', at: this.now() } };
        saved.phase = 'error';
        changed = true;
      }
    }
    const rebooted = (since?: number) => since !== undefined && this.bootTime() > since + BOOT_TOLERANCE_MS;
    if (saved.phase === 'awaiting-reboot' && rebooted(saved.reboot?.bootTimeAtRequest)) { saved.phase = 'resumed'; changed = true; }
    if (saved.phase === 'awaiting-relogin' && saved.relogin) {
      const newSession = !!this.opts.sessionId && !!saved.relogin.sessionId && this.opts.sessionId !== saved.relogin.sessionId;
      if (newSession || rebooted(saved.relogin.bootTimeAtRequest)) { saved.phase = 'resumed'; changed = true; }
    }
    if (changed) this.saveRun(saved);
    return saved;
  }

  /**
   * Detection wins over the saved run in both directions: a step it now sees as ok becomes done, and a step saved as done
   * that it sees as missing, outdated, broken or unsupported goes back to pending (it was undone, or never really
   * happened, e.g. saved by an older dry run). While a restart or sign-in is pending, "done" steps can't show yet, so
   * they're left alone. Relaunch hooks are removed once the restart or sign-in happened.
   */
  async resume(): Promise<SandboxResumeResult> {
    const saved = await this.getState();
    if (!saved) throw new Error('There\'s no saved sandbox setup to resume.');
    const { checklist } = await this.detect();
    const waiting = saved.phase === 'awaiting-reboot' || saved.phase === 'awaiting-relogin';
    let reopened = false;
    for (const s of checklist.steps) {
      const st = saved.steps[s.id];
      if (!st) continue;
      if (st.status !== 'done' && st.status !== 'skipped' && s.status === 'ok') saved.steps[s.id] = { status: 'done', attempts: st.attempts, finishedAt: this.now() };
      else if (st.status === 'done' && !waiting && STILL_NEEDED.has(s.status)) {
        saved.steps[s.id] = { status: 'pending', attempts: st.attempts };
        reopened = true;
      }
    }
    if (reopened && saved.phase === 'ready') saved.phase = 'installing';
    if (!waiting) {
      await this.unregisterHook(saved);
      if (saved.phase !== 'ready') saved.phase = Object.values(saved.steps).some(st => st?.status === 'failed') ? 'error' : 'installing';
    }
    saved.queue = this.queueFor(checklist, saved);
    this.saveRun(saved);
    // Always repair prerequisites first, even if a later step failed in an older build.
    const next = waiting ? undefined : saved.queue[0];
    return { state: saved, checklist, ...(next ? { next } : {}) };
  }

  async discardRun(): Promise<void> {
    const saved = this.store?.load();
    if (saved) await this.unregisterHook(saved);
    this.store?.discard();
  }

  // ---- Final test ----

  async runTest(): Promise<SandboxTestResult> {
    const dryRun = this.mode !== 'live';
    let engine;
    try { engine = boxEngine(toPlatform(this.host.platform), this.preferences(), this.rp); } catch (e) {
      return { dryRun, passed: false, engine: 'none', checks: [{ id: 'start', title: 'Start a test sandbox', status: 'failed', detail: e instanceof Error ? e.message : String(e) }] };
    }
    const result = await runSandboxTest(this.host, engine, sandboxTestPlan(engine, randomUUID().slice(0, 8), probeTarball(this.opts.paths.resources)), dryRun);
    if (!dryRun && this.store) {
      const saved = this.loadOrNewRun();
      const failedCheck = result.checks.find(c => c.status === 'failed')?.id;
      saved.test = { lastRunAt: this.now(), passed: result.passed, ...(failedCheck ? { failedCheck } : {}) };
      saved.phase = result.passed ? 'ready' : 'test-failed';
      this.saveRun(saved);
    }
    return result;
  }
}
