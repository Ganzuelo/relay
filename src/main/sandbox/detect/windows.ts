// Windows: WSL itself on the host; Docker, Sysbox and gVisor inside Relay's own `relay-sandbox` distro, and only when
// it's already running (the wizard starts it first, screen 01b). The user's default distro is never looked at or changed.
import type { SandboxDockerFacts, SandboxStep, SandboxStepStatus } from '../../../shared/sandbox';
import type { ProbeHost } from '../exec';
import { compareVersions, parseWindowsVirt, parseWslList, parseWslVersion, windowsBuild, type WslDistro } from '../parse';
import { RELAY_SANDBOX_IMAGE_VERSION, RELAY_VM_NAME } from '../paths';
import { dockerSteps, failure, gvisorStep, MIN_WINDOWS_BUILD, MIN_WSL, output, step, sysboxStep } from './common';
import { facts } from './linux';

/** Per probe inside a running relay-sandbox. Booting it has its own budget (service.startVm, 90 s). */
export const WSL_GUEST_TIMEOUT_MS = 15_000;
const WINDOWS_VIRT_PROBE = [
  '$p = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1;',
  '$c = Get-CimInstance -ClassName Win32_ComputerSystem;',
  '[pscustomobject]@{ VirtualizationFirmwareEnabled = $p.VirtualizationFirmwareEnabled; VMMonitorModeExtensions = $p.VMMonitorModeExtensions;',
  'SecondLevelAddressTranslationExtensions = $p.SecondLevelAddressTranslationExtensions; HypervisorPresent = $c.HypervisorPresent } | ConvertTo-Json -Compress',
].join(' ');
export const REBOOT_PENDING_KEYS = [
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired',
];

export function windowsOs(host: ProbeHost): SandboxStep {
  const build = windowsBuild(host.release);
  const name = build && build >= 22000 ? 'Windows 11' : 'Windows 10';
  if (!build) return step('os', 'error', true, `Couldn't read the Windows build from "${host.release}".`, host.release);
  if (build < MIN_WINDOWS_BUILD) return step('os', 'unsupported', true, `${name} build ${build}. WSL 2 needs build ${MIN_WINDOWS_BUILD} (version 2004) or newer. Update Windows.`, host.release);
  return step('os', 'ok', true, `${name} (build ${build}), ${host.arch}.`, host.release);
}

export async function windowsVirt(host: ProbeHost): Promise<SandboxStep> {
  const out = await host.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_VIRT_PROBE]);
  const v = out.kind === 'ok' ? parseWindowsVirt(out.stdout) : undefined;
  if (!v) return step('virtualization', 'error', true, `Couldn't read the virtualization settings. ${out.kind === 'ok' ? 'Unexpected output.' : failure(out)}`);
  // With the Windows hypervisor running, Win32_Processor reports firmware virtualization as off; HypervisorPresent is the real answer.
  if (v.hypervisorPresent) return step('virtualization', 'ok', true, 'The Windows hypervisor is running (WSL 2 can use it).');
  if (v.firmwareEnabled) return step('virtualization', 'ok', true, 'Virtualization is on in the firmware. The Windows hypervisor starts once WSL 2 is installed.');
  if (v.vmMonitorMode) return step('virtualization', 'unsupported', true, 'Virtualization is turned off. Turn on Intel VT-x / AMD-V (SVM) in your PC\'s settings (BIOS or UEFI), then choose Check again.');
  return step('virtualization', 'unsupported', true, 'This CPU doesn\'t report hardware virtualization, which WSL 2 needs.');
}

export interface WindowsWsl { wsl: SandboxStep; vm: SandboxStep; distro?: WslDistro; rebootPending: boolean }

export async function windowsWsl(host: ProbeHost): Promise<WindowsWsl> {
  const [versionOut, listOut, ...reboot] = await Promise.all([
    host.run('wsl.exe', ['--version']), host.run('wsl.exe', ['--list', '--verbose']),
    ...REBOOT_PENDING_KEYS.map(k => host.run('reg.exe', ['query', k])),
  ]);
  const rebootPending = reboot.some(r => r.kind === 'ok');
  const restartNote = rebootPending ? ' A restart is pending; restart to finish turning WSL on.' : '';
  const waits = (why: string) => step('relay-vm', 'missing', true, why);
  if (versionOut.kind === 'not-found') return { wsl: step('wsl', 'missing', true, `WSL isn't installed. Relay runs agent boxes inside WSL 2.${restartNote}`), vm: waits('Waits for WSL 2.'), rebootPending };
  if (versionOut.kind === 'timeout' || versionOut.kind === 'spawn-error') return { wsl: step('wsl', 'error', true, `WSL didn't answer. ${failure(versionOut)}`), vm: waits('Waits for WSL 2.'), rebootPending };
  const parsed = parseWslVersion(output(versionOut));
  if (!parsed) {
    const wsl = /not installed/i.test(output(versionOut))
      ? step('wsl', 'missing', true, `WSL isn't installed. Relay runs agent boxes inside WSL 2.${restartNote}`)
      : step('wsl', 'outdated', true, 'This is the older built-in WSL. Relay updates it to the Microsoft Store version.');
    return { wsl, vm: waits('Waits for WSL 2.'), rebootPending };
  }
  const kernel = parsed.kernel ? ` Kernel ${parsed.kernel}.` : '';
  if (compareVersions(parsed.wsl, MIN_WSL) < 0) return { wsl: step('wsl', 'outdated', true, `WSL ${parsed.wsl} is older than ${MIN_WSL}.${kernel}`, parsed.wsl), vm: waits('Waits for WSL 2.'), rebootPending };
  const wsl = step('wsl', 'ok', true, `WSL ${parsed.wsl} (Store edition).${kernel} Relay uses its own Linux system and never changes your default distribution.`, parsed.wsl);
  if (listOut.kind !== 'ok' && !(listOut.kind === 'failed' && /no installed distributions/i.test(output(listOut)))) {
    return { wsl, vm: step('relay-vm', 'error', true, `Couldn't list WSL distributions. ${failure(listOut)}`), rebootPending };
  }
  const distro = parseWslList(listOut.stdout).find(d => d.name === RELAY_VM_NAME);
  if (!distro) return { wsl, vm: step('relay-vm', 'missing', true, 'Relay\'s Linux system (relay-sandbox) isn\'t set up yet. Setup downloads Ubuntu from Canonical and configures it for Relay; no admin rights needed for the import.'), rebootPending };
  if (distro.version !== 2) return { wsl, vm: step('relay-vm', 'error', true, `${RELAY_VM_NAME} runs on WSL 1. Repair it.`), distro, rebootPending };
  if (!/^running$/i.test(distro.state)) {
    return { wsl, vm: step('relay-vm', 'not-checked', true, `${RELAY_VM_NAME} is set up but stopped. Relay checks inside it after starting it.`), distro, rebootPending };
  }
  const versionFile = await host.run('wsl.exe', ['--distribution', RELAY_VM_NAME, '--user', 'root', '--exec', 'cat', '/etc/relay-sandbox-version'], { timeoutMs: WSL_GUEST_TIMEOUT_MS });
  let vm: SandboxStep;
  if (versionFile.kind !== 'ok') vm = step('relay-vm', 'error', true, `${RELAY_VM_NAME} exists but isn't a Relay sandbox image (or didn't answer). Repair it. ${versionFile.kind === 'failed' ? '' : failure(versionFile)}`.trim());
  else {
    const v = versionFile.stdout.trim();
    vm = compareVersions(v, RELAY_SANDBOX_IMAGE_VERSION) < 0
      ? step('relay-vm', 'outdated', true, `Relay's Linux configuration ${v} is older than ${RELAY_SANDBOX_IMAGE_VERSION}. Resume setup to update it.`, v)
      : step('relay-vm', 'ok', true, `Relay's Linux ${v} is running.`, v);
  }
  return { wsl, vm, distro, rebootPending };
}

/** Docker, Sysbox and gVisor inside relay-sandbox, as root inside that VM (read-only probes). */
export async function windowsGuest(host: ProbeHost, vmStatus: SandboxStepStatus): Promise<{ steps: SandboxStep[]; docker: SandboxDockerFacts }> {
  const endpoint = `${RELAY_VM_NAME} (WSL)`;
  if (vmStatus !== 'ok' && vmStatus !== 'outdated') {
    const [status, reason]: [SandboxStepStatus, string] = vmStatus === 'not-checked'
      ? ['not-checked', `Not checked yet: ${RELAY_VM_NAME} is stopped. Relay starts it before looking inside.`]
      : ['missing', 'Waits for Relay\'s Linux system.'];
    return {
      docker: { endpoint, daemonReachable: false, rootless: false, runtimes: [] },
      steps: [step('docker', status, true, reason), step('docker-daemon', status, true, reason), step('sysbox', status, false, reason), step('gvisor', status, false, reason)],
    };
  }
  const run = (cmd: string, args: string[]) => host.run('wsl.exe', ['--distribution', RELAY_VM_NAME, '--user', 'root', '--exec', cmd, ...args], { timeoutMs: WSL_GUEST_TIMEOUT_MS });
  const [cliOut, sysboxOut, runscOut] = await Promise.all([run('docker', ['--version']), run('sysbox-runc', ['--version']), run('runsc', ['--version'])]);
  const infoOut = cliOut.kind === 'ok' ? await run('docker', ['info', '--format', '{{json .}}']) : undefined;
  const where = `Relay's Linux (${RELAY_VM_NAME})`;
  const probe = dockerSteps(cliOut, infoOut, where, { install: 'Relay installs it there.' });
  return { docker: { endpoint, ...facts(probe) }, steps: [probe.cli, probe.daemon, sysboxStep(sysboxOut, probe.info, where), gvisorStep(runscOut, probe.info, where)] };
}

export async function windowsDockerDesktop(host: ProbeHost): Promise<{ installed: boolean; running: boolean }> {
  const reg = await host.run('reg.exe', ['query', 'HKLM\\SOFTWARE\\Docker Inc.\\Docker Desktop']);
  const exe = `${host.env.ProgramFiles ?? 'C:\\Program Files'}\\Docker\\Docker\\Docker Desktop.exe`;
  const installed = reg.kind === 'ok' || host.exists(exe);
  return { installed, running: installed && host.exists('\\\\.\\pipe\\dockerDesktopLinuxEngine') };
}
