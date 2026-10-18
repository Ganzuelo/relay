// Relay's box runtime service, as far as the setup wizard needs it: the dependency checklist and install actions.
// This folder is the only code that talks to Docker, WSL, Lima or the VM tools (see policy.ts for the security rules).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import type { SandboxActionId, SandboxChecklist, SandboxInstallEvent, SandboxInstallStart } from '../../shared/sandbox';
import { detectSandbox, toPlatform, type DetectOptions } from './detect';
import { systemProbeHost, type ProbeHost } from './exec';
import { executePlan, installPlan, type LinuxPackageManager, type PlanContext, type SpawnFn } from './install';
import { parseOsRelease, parseWslList } from './parse';

export type InstallMode = 'dry-run' | 'live';

export interface SandboxServiceOptions {
  host?: ProbeHost;
  /** Defaults to a dry run. Live runs real (elevated) commands; main only enables it with RELAY_SANDBOX_INSTALL=live. */
  mode?: InstallMode;
  spawn?: SpawnFn;
  scratchDir?: string;
  dryRunDelayMs?: number;
  user?: string;
  home?: string;
}

const realSpawn: SpawnFn = ([cmd, ...args]) => spawn(cmd, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

export class SandboxService {
  readonly mode: InstallMode;
  private host: ProbeHost;
  private listeners = new Set<(e: SandboxInstallEvent) => void>();
  private last?: SandboxChecklist;
  private active?: { runId: string; controller: AbortController };

  constructor(private opts: SandboxServiceOptions = {}) {
    this.host = opts.host ?? systemProbeHost(process.platform, process.arch, os.release());
    this.mode = opts.mode ?? 'dry-run';
  }

  onEvent(listener: (e: SandboxInstallEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async checklist(options: Pick<DetectOptions, 'startVms'> = {}): Promise<SandboxChecklist> {
    this.last = await detectSandbox(this.host, options);
    return this.last;
  }

  /** Starts an install action and returns at once; progress arrives as events. One at a time, since each may prompt. */
  async install(actionId: SandboxActionId): Promise<SandboxInstallStart> {
    if (this.active) throw new Error('Another install is still running.');
    const runId = randomUUID();
    const controller = new AbortController();
    this.active = { runId, controller };
    try {
      const plan = installPlan(actionId, await this.planContext());
      const dryRun = this.mode !== 'live';
      void executePlan(plan, {
        runId, dryRun, platform: toPlatform(this.host.platform), spawn: this.opts.spawn ?? realSpawn,
        emit: e => this.emit(e), scratchDir: this.opts.scratchDir ?? os.tmpdir(), dryRunDelayMs: this.opts.dryRunDelayMs ?? 250, signal: controller.signal,
      }).finally(() => { if (this.active?.runId === runId) this.active = undefined; });
      return { runId, dryRun };
    } catch (e) {
      this.active = undefined;
      throw e;
    }
  }

  cancel(runId: string): void {
    if (this.active?.runId === runId) this.active.controller.abort();
  }

  private emit(e: SandboxInstallEvent) { for (const l of this.listeners) l(e); }

  private async planContext(): Promise<PlanContext> {
    const platform = toPlatform(this.host.platform);
    const ctx: PlanContext = {
      platform, arch: this.host.arch, checklist: this.last,
      user: this.opts.user ?? os.userInfo().username,
      home: this.opts.home ?? os.homedir(),
    };
    if (platform === 'linux') ctx.linuxPackageManager = packageManager(this.host.readFile('/etc/os-release') ?? '');
    if (platform === 'win32') {
      const list = await this.host.run('wsl.exe', ['--list', '--verbose']);
      const distro = list.kind === 'ok' ? parseWslList(list.stdout).find(d => d.isDefault && d.version === 2) : undefined;
      if (distro) ctx.wslDistro = distro.name;
    }
    return ctx;
  }
}

export function packageManager(osRelease: string): LinuxPackageManager | undefined {
  const { id, idLike } = parseOsRelease(osRelease);
  const ids = [id, ...idLike];
  if (ids.some(i => i === 'debian' || i === 'ubuntu')) return 'apt';
  if (ids.some(i => i === 'fedora' || i === 'rhel' || i === 'centos')) return 'dnf';
  if (ids.some(i => i === 'arch')) return 'pacman';
  if (ids.some(i => i === 'suse' || i === 'opensuse' || i?.startsWith('opensuse'))) return 'zypper';
  return undefined;
}
