// Builds the sandbox checklist from read-only probes. Never writes, starts services or VMs, or asks for elevation.
import type { SandboxChecklist, SandboxDockerFacts, SandboxPreferences, SandboxStep, SandboxStepId } from '../../../shared/sandbox';
import type { ProbeHost } from '../exec';
import { installPlan, MIN_FREE_GB_LINUX, MIN_FREE_GB_VM, type LinuxPackageManager, type LinuxPrereqs, type PlanContext } from '../install';
import { stepGraph } from '../order';
import { parseDockerInfo, parseOsRelease } from '../parse';
import { relayPaths, type SandboxPaths } from '../paths';
import { dockerDesktopStep, notApplicable, step } from './common';
import { facts, linuxDockerDesktop, linuxOs, linuxPrereqs, linuxRuntimes, linuxVirt } from './linux';
import { macDockerDesktop, macEngineSteps, macOs, macRosetta, macVirt } from './mac';
import { windowsDockerDesktop, windowsGuest, windowsOs, windowsVirt, windowsWsl } from './windows';

export * from './common';
export { WSL_GUEST_TIMEOUT_MS, REBOOT_PENDING_KEYS } from './windows';

export interface DetectOptions { now?: () => number }
export interface Detection { checklist: SandboxChecklist; context: PlanContext }

export const toPlatform = (p: NodeJS.Platform) => p === 'linux' || p === 'win32' || p === 'darwin' ? p : 'other' as const;

export function packageManager(osRelease: string): LinuxPackageManager | undefined {
  const { id, idLike } = parseOsRelease(osRelease);
  const ids = [id, ...idLike];
  if (ids.some(i => i === 'debian' || i === 'ubuntu')) return 'apt';
  if (ids.some(i => i === 'fedora' || i === 'rhel' || i === 'centos')) return 'dnf';
  if (ids.some(i => i === 'arch')) return 'pacman';
  if (ids.some(i => i === 'suse' || i === 'opensuse' || i?.startsWith('opensuse'))) return 'zypper';
  return undefined;
}

const NA: Record<'linux' | 'win32' | 'darwin', Partial<Record<SandboxStepId, string>>> = {
  linux: { wsl: 'WSL is only used on Windows.', 'relay-vm': 'Linux runs boxes directly; no VM needed.', lima: 'Lima is only used on macOS.', rosetta: 'Rosetta is only used on Macs.' },
  win32: { lima: 'Lima is only used on macOS.', rosetta: 'Rosetta is only used on Macs.' },
  darwin: {
    wsl: 'WSL is only used on Windows.',
    docker: 'Docker runs inside Relay\'s sandbox VM, not on your Mac.', 'docker-daemon': 'Docker runs inside Relay\'s sandbox VM, not on your Mac.',
    sysbox: 'Sysbox is Linux-only; it would run inside the sandbox VM.', gvisor: 'gVisor is Linux-only; it would run inside the sandbox VM.',
  },
};

export async function detectSandbox(host: ProbeHost, sandboxPaths: SandboxPaths, prefs: SandboxPreferences, options: DetectOptions = {}): Promise<Detection> {
  const platform = toPlatform(host.platform);
  const p = relayPaths(host, sandboxPaths);
  const found = new Map<SandboxStepId, SandboxStep>();
  const put = (...steps: SandboxStep[]) => { for (const s of steps) found.set(s.id, s); };
  let docker: SandboxDockerFacts = { daemonReachable: false, rootless: false, runtimes: [] };
  let desktop = { installed: false, running: false };
  let rebootPending: boolean | undefined;
  let prereqs: LinuxPrereqs | undefined;
  let inDockerGroup: boolean | undefined;
  let wslDistroExists: boolean | undefined;

  switch (platform) {
    case 'linux': {
      prereqs = await linuxPrereqs(host);
      const [runtimes, dd] = await Promise.all([linuxRuntimes(host, p, prefs, prereqs), linuxDockerDesktop(host)]);
      put(linuxOs(host), linuxVirt(host), ...runtimes.steps);
      docker = runtimes.docker; desktop = dd; inDockerGroup = runtimes.inDockerGroup;
      break;
    }
    case 'win32': {
      const [virt, wsl, dd] = await Promise.all([windowsVirt(host), windowsWsl(host), windowsDockerDesktop(host)]);
      const guest = await windowsGuest(host, wsl.vm.status);
      put(windowsOs(host), virt, wsl.wsl, wsl.vm, ...guest.steps);
      wslDistroExists = wsl.distro ? true : wsl.vm.status === 'missing' ? false : undefined;
      docker = guest.docker; desktop = dd; rebootPending = wsl.rebootPending;
      break;
    }
    case 'darwin': {
      const [os, virt, engine] = await Promise.all([macOs(host), macVirt(host), macEngineSteps(host, p, prefs)]);
      put(os, virt, ...engine, macRosetta(host, prefs));
      desktop = macDockerDesktop(host);
      break;
    }
    case 'other':
      put(step('os', 'unsupported', true, `Agent boxes need Linux, Windows 10/11 or macOS; this is ${host.platform}.`, host.release));
      break;
    default: { const never: never = platform; throw new Error(`Unknown platform ${never}`); }
  }
  if (platform !== 'other') for (const [id, why] of Object.entries(NA[platform])) if (!found.has(id as SandboxStepId)) put(notApplicable(id as SandboxStepId, why!));

  const chosenDesktop = prefs.engine === 'docker-desktop';
  put(platform === 'other' ? notApplicable('docker-desktop', 'Not checked.') : dockerDesktopStep(desktop, chosenDesktop));
  if (chosenDesktop) {
    for (const s of found.values()) {
      if (s.id === 'os' || s.id === 'docker-desktop' || s.status === 'not-applicable') continue;
      put(s.id === 'sysbox' || s.id === 'gvisor'
        ? step(s.id, 'unsupported', false, `Not available with Docker Desktop (its Sysbox-based isolation is a paid Business feature).`)
        : notApplicable(s.id, 'Not used: agents run in Docker Desktop.'));
    }
    docker = { endpoint: 'docker context desktop-linux', daemonReachable: false, rootless: false, runtimes: [] };
    if (desktop.running) {
      const info = await host.run('docker', ['--context', 'desktop-linux', 'info', '--format', '{{json .}}']);
      if (info.kind === 'ok' || info.kind === 'failed') docker = { endpoint: 'docker context desktop-linux', ...facts({ info: parseDockerInfo(info.stdout, info.stderr) }) };
    }
  }

  const steps: SandboxStep[] = (['os', 'virtualization', 'docker', 'docker-daemon', 'sysbox', 'gvisor', 'wsl', 'relay-vm', 'lima', 'rosetta', 'docker-desktop'] as const)
    .map(id => found.get(id) ?? notApplicable(id, `Not checked on ${host.platform}.`));
  if (!['x64', 'arm64'].includes(host.arch)) {
    const os = steps[0];
    os.status = 'unsupported';
    os.details = `Agent boxes need a 64-bit Intel/AMD or ARM processor; this is ${host.arch}. ` + os.details;
  }

  const context: PlanContext = {
    platform, arch: host.arch, user: host.user, home: host.home, prefs, paths: p,
    ...(platform === 'win32' ? { wslDistroExists } : {}),
    ...(platform === 'linux' ? { linuxPackageManager: packageManager(host.readFile('/etc/os-release') ?? ''), linuxPrereqs: prereqs, inDockerGroup } : {}),
  };
  const graph = stepGraph(platform, prefs);
  for (const s of steps) {
    const plan = installPlan(s.id, context);
    s.dependsOn = graph.deps[s.id] ?? [];
    s.needsElevation = plan.commands.some(c => c.kind === 'run' && c.elevate);
    s.restart = plan.restart;
    if (plan.consent) s.consent = plan.consent;
  }
  const byId = new Map(steps.map(s => [s.id, s]));
  const freeBytes = host.freeBytes(sandboxPaths.userData);
  const checklist: SandboxChecklist = {
    platform, arch: host.arch, checkedAt: (options.now ?? Date.now)(),
    ready: steps.every(s => !s.required || s.status === 'ok' || s.status === 'not-applicable'),
    steps,
    installOrder: graph.order.filter(id => byId.get(id)?.status !== 'not-applicable'),
    preferences: prefs,
    system: {
      cpus: host.cpus, memGb: Math.round(host.memBytes / 2 ** 30),
      ...(freeBytes !== undefined ? { freeGb: Math.round(freeBytes / 2 ** 30 * 10) / 10 } : {}),
      minFreeGb: platform === 'linux' ? MIN_FREE_GB_LINUX : MIN_FREE_GB_VM,
    },
    docker,
    dockerDesktop: desktop,
    engineExclusive: !chosenDesktop,
    ...(rebootPending !== undefined ? { rebootPending } : {}),
  };
  return { checklist, context };
}
