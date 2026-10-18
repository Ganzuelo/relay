// Builds the sandbox runtime checklist from read-only probes. Never writes, starts services or asks for elevation.
// The only side effect is opt-in: `startVms` lets the Windows checks start the default WSL distro to look inside it.
import type { SandboxChecklist, SandboxDockerFacts, SandboxPlatform, SandboxStep, SandboxStepId, SandboxStepStatus } from '../../shared/sandbox';
import type { CommandOutcome, ProbeHost } from './exec';
import {
  appleChipGeneration, compareVersions, parseCpuVirtFlags, parseDockerCliVersion, parseDockerInfo, parseLimaVersion, parseOsRelease,
  parseRunscVersion, parseSysboxVersion, parseWindowsVirt, parseWslList, parseWslVersion, windowsBuild, type DockerInfo, type WslDistro,
} from './parse';

// ⚠️ Prototype floors; confirm against the Sysbox/gVisor support matrices before shipping.
export const MIN_DOCKER = '24.0.0';
/** v0.7.0 carries the runc CVE patches (see Chilli's report, Oct 2026). */
export const MIN_SYSBOX = '0.7.0';
/** Lima 1.0 brought the VZ driver's nested virtualization (M3+, macOS 15+). */
export const MIN_LIMA = '1.0.0';
export const MIN_WSL = '2.0.0';
/** WSL2 needs Windows 10 version 2004 (build 19041) or newer. */
export const MIN_WINDOWS_BUILD = 19041;
/** Lima's VZ driver needs macOS 13. */
export const MIN_MACOS = '13.0';

export const DOCKER_SOCKET_TIMEOUT_MS = 8000;
const WSL_GUEST_TIMEOUT_MS = 15000;
const WINDOWS_VIRT_PROBE = [
  '$p = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1;',
  '$c = Get-CimInstance -ClassName Win32_ComputerSystem;',
  '[pscustomobject]@{ VirtualizationFirmwareEnabled = $p.VirtualizationFirmwareEnabled; VMMonitorModeExtensions = $p.VMMonitorModeExtensions;',
  'SecondLevelAddressTranslationExtensions = $p.SecondLevelAddressTranslationExtensions; HypervisorPresent = $c.HypervisorPresent } | ConvertTo-Json -Compress',
].join(' ');

export interface DetectOptions {
  /** Windows: start the default WSL distro if it's stopped, so Docker/Sysbox/gVisor inside it can be checked. */
  startVms?: boolean;
  now?: () => number;
}

const LABELS: Record<SandboxStepId, string> = {
  os: 'Operating system',
  virtualization: 'Hardware virtualization',
  docker: 'Docker',
  'docker-daemon': 'Docker engine running',
  sysbox: 'Sysbox runtime',
  gvisor: 'gVisor runtime (runsc)',
  wsl: 'WSL 2',
  lima: 'Lima',
};

function step(id: SandboxStepId, status: SandboxStepStatus, required: boolean, details: string, version?: string): SandboxStep {
  return { id, label: LABELS[id], status, ...(version ? { version } : {}), details, required, installActionId: id };
}
const notApplicable = (id: SandboxStepId, details: string) => step(id, 'not-applicable', false, details);

const failure = (o: CommandOutcome) => o.kind === 'timeout' ? 'The check timed out.' : o.kind === 'spawn-error' ? `The check couldn't run (${o.message}).` : 'The check failed.';
const output = (o: CommandOutcome) => o.kind === 'ok' || o.kind === 'failed' ? o.stdout + '\n' + o.stderr : '';

export const toPlatform = (p: NodeJS.Platform): SandboxPlatform => p === 'linux' || p === 'win32' || p === 'darwin' ? p : 'other';

/** Where the Linux-side checks (Docker, Sysbox, gVisor) run: the host on Linux, the default WSL2 distro on Windows. */
type Guest = { run: ProbeHost['run']; where: string } | { unavailable: SandboxStepStatus; reason: string };

export async function detectSandbox(host: ProbeHost, options: DetectOptions = {}): Promise<SandboxChecklist> {
  const platform = toPlatform(host.platform);
  const steps: SandboxStep[] = [];
  let docker: SandboxDockerFacts = { daemonReachable: false, rootless: false, runtimes: [] };

  switch (platform) {
    case 'linux': {
      const [os, virt, linux] = await Promise.all([linuxOs(host), linuxVirt(host), linuxRuntimes({ run: host.run, where: 'this computer' }, true)]);
      steps.push(os, virt, ...linux.steps, notApplicable('wsl', 'WSL is only used on Windows.'), notApplicable('lima', 'Lima is only used on macOS.'));
      docker = linux.docker;
      break;
    }
    case 'win32': {
      const [virt, wsl] = await Promise.all([windowsVirt(host), windowsWsl(host)]);
      const guest = wslGuest(host, wsl.distro, wsl.step.status, !!options.startVms);
      const linux = await linuxRuntimes(guest, false);
      steps.push(windowsOs(host), virt, ...linux.steps, wsl.step, notApplicable('lima', 'Lima is only used on macOS.'));
      docker = linux.docker;
      break;
    }
    case 'darwin': {
      const [os, virt, lima, dockerResult] = await Promise.all([macOs(host), macVirt(host), macLima(host), macDocker(host)]);
      const guestNote = 'On a Mac it runs inside the Lima VM; Relay checks it there in a later version.';
      steps.push(os, virt, ...dockerResult.steps, notApplicable('sysbox', `Sysbox is Linux-only. ${guestNote}`), notApplicable('gvisor', `gVisor is Linux-only. ${guestNote}`),
        notApplicable('wsl', 'WSL is only used on Windows.'), lima);
      docker = dockerResult.docker;
      break;
    }
    case 'other': {
      steps.push(step('os', 'unsupported', true, `Agent boxes need Linux, Windows 10/11 or macOS; this is ${host.platform}.`, host.release));
      for (const id of ['virtualization', 'docker', 'docker-daemon', 'sysbox', 'gvisor', 'wsl', 'lima'] as const) steps.push(notApplicable(id, `Not checked on ${host.platform}.`));
      break;
    }
    default: { const never: never = platform; throw new Error(`Unknown platform ${never}`); }
  }

  if (!['x64', 'arm64'].includes(host.arch)) {
    const os = steps.find(s => s.id === 'os')!;
    os.status = 'unsupported';
    os.details = `Agent boxes need a 64-bit Intel/AMD or ARM processor; this is ${host.arch}. ` + os.details;
  }
  return {
    platform, arch: host.arch, checkedAt: (options.now ?? Date.now)(),
    ready: steps.every(s => !s.required || s.status === 'ok' || s.status === 'not-applicable'),
    steps, docker,
  };
}

// ---- Linux ----

function linuxOs(host: ProbeHost): SandboxStep {
  const rel = parseOsRelease(host.readFile('/etc/os-release') ?? '');
  const inWsl = /microsoft/i.test(host.readFile('/proc/version') ?? host.release);
  const name = rel.prettyName ?? 'Linux';
  return step('os', 'ok', true, `${name}, kernel ${host.release}, ${host.arch}.${inWsl ? ' Running inside WSL 2.' : ''}`, host.release);
}

function linuxVirt(host: ProbeHost): SandboxStep {
  // Containers (Docker + Sysbox/gVisor) don't need KVM; microVM backends (Firecracker, Kata) do. So it's optional here.
  const required = false;
  if (host.exists('/dev/kvm')) {
    return host.accessible('/dev/kvm')
      ? step('virtualization', 'ok', required, 'KVM is available (/dev/kvm), so microVM boxes are possible later.')
      : step('virtualization', 'error', required, '/dev/kvm exists but your user can\'t open it. Add yourself to the kvm group and sign in again.');
  }
  const flags = parseCpuVirtFlags(host.readFile('/proc/cpuinfo') ?? '');
  if (flags.vmx || flags.svm) {
    return step('virtualization', 'missing', required, `The CPU supports ${flags.vmx ? 'Intel VT-x' : 'AMD-V'}, but the KVM module isn't loaded (no /dev/kvm). Only needed for microVM boxes.`);
  }
  return step('virtualization', 'unsupported', required, host.arch === 'arm64'
    ? 'No /dev/kvm on this ARM system. Container boxes still work; microVM boxes need KVM.'
    : 'The CPU doesn\'t report VT-x/AMD-V. On a physical PC, turn it on in the firmware settings; in a VM, enable nested virtualization. Container boxes still work.');
}

async function linuxRuntimes(guest: Guest, onHost: boolean): Promise<{ steps: SandboxStep[]; docker: SandboxDockerFacts }> {
  const facts: SandboxDockerFacts = { daemonReachable: false, rootless: false, runtimes: [] };
  if ('unavailable' in guest) {
    return {
      docker: facts,
      steps: [
        step('docker', guest.unavailable, true, guest.reason),
        step('docker-daemon', guest.unavailable, true, guest.reason),
        step('sysbox', guest.unavailable, false, guest.reason),
        step('gvisor', guest.unavailable, false, guest.reason),
      ],
    };
  }
  const { run, where } = guest;
  const timeout = onHost ? undefined : WSL_GUEST_TIMEOUT_MS;
  const [cliOut, sysboxOut, runscOut] = await Promise.all([run('docker', ['--version'], timeout), run('sysbox-runc', ['--version'], timeout), run('runsc', ['--version'], timeout)]);
  const infoOut = cliOut.kind === 'ok' ? await run('docker', ['info', '--format', '{{json .}}'], timeout ?? DOCKER_SOCKET_TIMEOUT_MS) : undefined;
  const { cli, daemon, info } = dockerSteps(cliOut, infoOut, where, onHost ? 'Install Docker Engine.' : 'Relay installs Docker Engine inside WSL.');
  Object.assign(facts, dockerFacts(cli.version, info));
  return {
    docker: facts,
    steps: [cli, daemon, sysboxStep(sysboxOut, info, where), gvisorStep(runscOut, info, where)],
  };
}

function dockerFacts(cliVersion: string | undefined, info: DockerInfo | undefined): SandboxDockerFacts {
  return {
    ...(cliVersion ? { cliVersion } : {}),
    ...(info?.serverVersion ? { serverVersion: info.serverVersion } : {}),
    daemonReachable: !!info?.reachable, rootless: !!info?.rootless, runtimes: info?.runtimes ?? [],
    ...(info?.defaultRuntime ? { defaultRuntime: info.defaultRuntime } : {}),
    ...(info?.operatingSystem ? { operatingSystem: info.operatingSystem } : {}),
  };
}

function dockerSteps(cliOut: CommandOutcome, infoOut: CommandOutcome | undefined, where: string, installHint: string) {
  let cli: SandboxStep;
  let version: string | undefined;
  if (cliOut.kind === 'not-found') cli = step('docker', 'missing', true, `Docker isn't installed on ${where}. ${installHint}`);
  else if (cliOut.kind !== 'ok') cli = step('docker', 'error', true, `Docker is on ${where} but didn't report a version. ${failure(cliOut)}`);
  else {
    const parsed = parseDockerCliVersion(cliOut.stdout);
    version = parsed.version;
    if (parsed.podman) cli = step('docker', 'unsupported', true, `"docker" on ${where} is Podman's compatibility command. Agent boxes need Docker Engine for Sysbox and gVisor.`, version);
    else if (!version) cli = step('docker', 'error', true, `Couldn't read Docker's version on ${where}.`);
    else if (compareVersions(version, MIN_DOCKER) < 0) cli = step('docker', 'outdated', true, `Docker ${version} is older than ${MIN_DOCKER}. Update Docker Engine.`, version);
    else cli = step('docker', 'ok', true, `Docker CLI ${version} on ${where}.`, version);
  }

  if (!infoOut) {
    const daemon = cliOut.kind === 'not-found' ? step('docker-daemon', 'missing', true, 'Install Docker first.')
      : step('docker-daemon', 'error', true, 'Not checked because the Docker CLI didn\'t answer.');
    return { cli, daemon, info: undefined, version };
  }
  if (infoOut.kind === 'timeout' || infoOut.kind === 'not-found' || infoOut.kind === 'spawn-error') {
    return { cli, daemon: step('docker-daemon', 'error', true, `Docker engine didn't answer. ${failure(infoOut)}`), info: undefined, version };
  }
  const info = parseDockerInfo(infoOut.stdout, infoOut.stderr);
  let daemon: SandboxStep;
  if (info.reachable) {
    const extras = [info.rootless ? 'Rootless mode.' : 'Rootful mode.', info.runtimes.length ? `Runtimes: ${info.runtimes.join(', ')}.` : ''].filter(Boolean).join(' ');
    daemon = compareVersions(info.serverVersion!, MIN_DOCKER) < 0
      ? step('docker-daemon', 'outdated', true, `Docker engine ${info.serverVersion} is older than ${MIN_DOCKER}. ${extras}`, info.serverVersion)
      : step('docker-daemon', 'ok', true, `Docker engine ${info.serverVersion} is running${info.operatingSystem ? ` (${info.operatingSystem})` : ''}. ${extras}`, info.serverVersion);
  } else if (info.problem === 'permission-denied') {
    daemon = step('docker-daemon', 'error', true, 'Docker is running, but your user can\'t reach it. Add yourself to the docker group, or set up rootless Docker.');
  } else if (info.problem === 'not-running') {
    daemon = step('docker-daemon', 'error', true, 'Docker is installed but its engine isn\'t running. Start Docker.');
  } else {
    daemon = step('docker-daemon', 'error', true, `Docker engine didn't answer: ${info.message}`);
  }
  return { cli, daemon, info, version };
}

/** Runtime binaries are only useful once dockerd knows about them (`/etc/docker/daemon.json` "runtimes"). */
function registration(name: string, runtime: string, info: DockerInfo | undefined): string | undefined {
  if (!info?.reachable) return undefined;
  return info.runtimes.includes(runtime) ? undefined : `${name} is installed but not registered as a Docker runtime (${runtime}).`;
}

function sysboxStep(out: CommandOutcome, info: DockerInfo | undefined, where: string): SandboxStep {
  const why = 'Recommended: each agent box can run its own Docker without --privileged or the host Docker socket.';
  if (out.kind === 'not-found') return step('sysbox', 'missing', false, `Sysbox isn't installed on ${where}. ${why}`);
  if (out.kind !== 'ok') return step('sysbox', 'error', false, `Sysbox is on ${where} but didn't report a version. ${failure(out)}`);
  const version = parseSysboxVersion(out.stdout);
  if (!version) return step('sysbox', 'error', false, 'Couldn\'t read the Sysbox version.');
  if (info?.reachable && info.rootless) return step('sysbox', 'error', false, 'Sysbox needs rootful Docker; this Docker engine runs rootless.', version);
  const unregistered = registration('Sysbox', 'sysbox-runc', info);
  if (unregistered) return step('sysbox', 'error', false, unregistered, version);
  if (compareVersions(version, MIN_SYSBOX) < 0) return step('sysbox', 'outdated', false, `Sysbox ${version} is older than ${MIN_SYSBOX}, which has the runc security fixes.`, version);
  return step('sysbox', 'ok', false, `Sysbox ${version}${info?.reachable ? ', registered with Docker' : ''}.`, version);
}

function gvisorStep(out: CommandOutcome, info: DockerInfo | undefined, where: string): SandboxStep {
  const why = 'Optional: stronger isolation for boxes that don\'t need Docker inside.';
  if (out.kind === 'not-found') return step('gvisor', 'missing', false, `gVisor (runsc) isn't installed on ${where}. ${why}`);
  if (out.kind !== 'ok') return step('gvisor', 'error', false, `runsc is on ${where} but didn't report a version. ${failure(out)}`);
  const version = parseRunscVersion(out.stdout);
  if (!version) return step('gvisor', 'error', false, 'Couldn\'t read the runsc version.');
  const unregistered = registration('gVisor', 'runsc', info);
  if (unregistered) return step('gvisor', 'error', false, `${unregistered} Run "runsc install" and restart Docker.`, version);
  return step('gvisor', 'ok', false, `gVisor ${version}${info?.reachable ? ', registered with Docker as runsc' : ''}.`, version);
}

// ---- Windows ----

function windowsOs(host: ProbeHost): SandboxStep {
  const build = windowsBuild(host.release);
  const name = build && build >= 22000 ? 'Windows 11' : 'Windows 10';
  if (!build) return step('os', 'error', true, `Couldn't read the Windows build from "${host.release}".`, host.release);
  if (build < MIN_WINDOWS_BUILD) return step('os', 'outdated', true, `${name} build ${build}. WSL 2 needs build ${MIN_WINDOWS_BUILD} (version 2004) or newer. Update Windows.`, host.release);
  return step('os', 'ok', true, `${name} (build ${build}), ${host.arch}.`, host.release);
}

async function windowsVirt(host: ProbeHost): Promise<SandboxStep> {
  const out = await host.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_VIRT_PROBE], 10000);
  const v = out.kind === 'ok' ? parseWindowsVirt(out.stdout) : undefined;
  if (!v) return step('virtualization', 'error', true, `Couldn't read the virtualization settings. ${out.kind === 'ok' ? 'Unexpected output.' : failure(out)}`);
  // With the Windows hypervisor running, Win32_Processor reports firmware virtualization as off; HypervisorPresent is the real answer.
  if (v.hypervisorPresent) return step('virtualization', 'ok', true, 'The Windows hypervisor is running (WSL 2 can use it).');
  if (v.firmwareEnabled) return step('virtualization', 'ok', true, 'Virtualization is on in the firmware. The Windows hypervisor starts once WSL 2 is installed.');
  if (v.vmMonitorMode) return step('virtualization', 'missing', true, 'The CPU supports virtualization but it\'s turned off. Turn on Intel VT-x / AMD-V (SVM) in the UEFI/BIOS settings.');
  return step('virtualization', 'unsupported', true, 'This CPU doesn\'t report hardware virtualization, which WSL 2 needs.');
}

async function windowsWsl(host: ProbeHost): Promise<{ step: SandboxStep; distro?: WslDistro }> {
  const [versionOut, listOut] = await Promise.all([host.run('wsl.exe', ['--version']), host.run('wsl.exe', ['--list', '--verbose'])]);
  if (versionOut.kind === 'not-found') return { step: step('wsl', 'missing', true, 'WSL isn\'t installed. Relay runs agent boxes inside WSL 2.') };
  if (versionOut.kind === 'timeout' || versionOut.kind === 'spawn-error') return { step: step('wsl', 'error', true, `WSL didn't answer. ${failure(versionOut)}`) };
  const parsed = parseWslVersion(output(versionOut));
  if (!parsed) {
    return /not installed/i.test(output(versionOut))
      ? { step: step('wsl', 'missing', true, 'WSL isn\'t installed. Relay runs agent boxes inside WSL 2.') }
      : { step: step('wsl', 'outdated', true, 'This is the older built-in WSL. Update to the Microsoft Store version ("wsl --update").') };
  }
  const kernel = parsed.kernel ? ` Kernel ${parsed.kernel}.` : '';
  if (compareVersions(parsed.wsl, MIN_WSL) < 0) return { step: step('wsl', 'outdated', true, `WSL ${parsed.wsl} is older than ${MIN_WSL}. Run "wsl --update".${kernel}`, parsed.wsl) };
  const distros = listOut.kind === 'ok' || listOut.kind === 'failed' ? parseWslList(listOut.stdout) : [];
  const distro = distros.find(d => d.isDefault);
  if (!distro) return { step: step('wsl', 'missing', true, `WSL ${parsed.wsl} is installed but has no default Linux distribution.${kernel}`, parsed.wsl) };
  if (distro.version !== 2) return { step: step('wsl', 'outdated', true, `The default distribution ${distro.name} uses WSL 1. Convert it with "wsl --set-version ${distro.name} 2".`, parsed.wsl), distro };
  return { step: step('wsl', 'ok', true, `WSL ${parsed.wsl}. Default distribution: ${distro.name} (WSL 2, ${distro.state.toLowerCase()}).${kernel}`, parsed.wsl), distro };
}

function wslGuest(host: ProbeHost, distro: WslDistro | undefined, wslStatus: SandboxStepStatus, startVms: boolean): Guest {
  if (wslStatus !== 'ok' || !distro) return { unavailable: 'missing', reason: 'Needs WSL 2 with a default Linux distribution first.' };
  if (!/^running$/i.test(distro.state) && !startVms) {
    return { unavailable: 'error', reason: `Not checked: ${distro.name} is stopped and Relay doesn't start it during a normal check. Use "Check inside WSL".` };
  }
  const where = `WSL (${distro.name})`;
  return { where, run: (command, args, timeoutMs) => host.run('wsl.exe', ['--distribution', distro.name, '--exec', command, ...args], timeoutMs ?? WSL_GUEST_TIMEOUT_MS) };
}

// ---- macOS ----

async function macOs(host: ProbeHost): Promise<SandboxStep> {
  const out = await host.run('sw_vers', ['-productVersion']);
  const version = out.kind === 'ok' ? out.stdout.trim() : undefined;
  if (!version) return step('os', 'error', true, `Couldn't read the macOS version. ${failure(out)}`);
  if (compareVersions(version, MIN_MACOS) < 0) return step('os', 'outdated', true, `macOS ${version}. Agent boxes need macOS ${MIN_MACOS} or newer for Lima's Apple Virtualization driver.`, version);
  const intel = host.arch === 'x64' ? ' Intel Macs can use Lima, but not microsandbox or Apple\'s container tool.' : '';
  return step('os', 'ok', true, `macOS ${version}, ${host.arch === 'arm64' ? 'Apple silicon' : 'Intel'}.${intel}`, version);
}

async function macVirt(host: ProbeHost): Promise<SandboxStep> {
  const [hv, brand, ver] = await Promise.all([host.run('sysctl', ['-n', 'kern.hv_support']), host.run('sysctl', ['-n', 'machdep.cpu.brand_string']), host.run('sw_vers', ['-productVersion'])]);
  if (hv.kind !== 'ok') return step('virtualization', 'error', true, `Couldn't read kern.hv_support. ${failure(hv)}`);
  if (hv.stdout.trim() !== '1') return step('virtualization', 'unsupported', true, 'This Mac doesn\'t support Apple\'s Hypervisor framework, which Lima needs.');
  const chip = brand.kind === 'ok' ? appleChipGeneration(brand.stdout) : undefined;
  const macVersion = ver.kind === 'ok' ? ver.stdout.trim() : '0';
  const nested = chip !== undefined && chip >= 3 && compareVersions(macVersion, '15.0') >= 0;
  return step('virtualization', 'ok', true, `Apple Virtualization is available.${nested ? ' Nested virtualization works inside Lima (M3 or newer, macOS 15+), so microVM boxes are possible later.' : ''}`);
}

async function macLima(host: ProbeHost): Promise<SandboxStep> {
  const out = await host.run('limactl', ['--version']);
  if (out.kind === 'not-found') return step('lima', 'missing', true, 'Lima isn\'t installed. Relay runs agent boxes in a Lima Linux VM on a Mac.');
  if (out.kind !== 'ok') return step('lima', 'error', true, `Lima is installed but didn't report a version. ${failure(out)}`);
  const version = parseLimaVersion(out.stdout);
  if (!version) return step('lima', 'error', true, 'Couldn\'t read the Lima version.');
  if (compareVersions(version, MIN_LIMA) < 0) return step('lima', 'outdated', true, `Lima ${version} is older than ${MIN_LIMA}.`, version);
  return step('lima', 'ok', true, `Lima ${version}.`, version);
}

async function macDocker(host: ProbeHost): Promise<{ steps: SandboxStep[]; docker: SandboxDockerFacts }> {
  const cliOut = await host.run('docker', ['--version']);
  const infoOut = cliOut.kind === 'ok' ? await host.run('docker', ['info', '--format', '{{json .}}'], DOCKER_SOCKET_TIMEOUT_MS) : undefined;
  const { cli, daemon, info, version } = dockerSteps(cliOut, infoOut, 'this Mac', 'Relay installs the Docker CLI and runs the engine in a Lima VM.');
  return { steps: [cli, daemon], docker: dockerFacts(version, info) };
}
