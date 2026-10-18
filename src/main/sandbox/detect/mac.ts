// macOS: Docker, Sysbox and gVisor live inside Relay's sandbox VM, so the host only checks the OS, virtualization, the
// bundled engine (Lima or microsandbox, Q5) and Rosetta.
import type { SandboxPreferences, SandboxStep } from '../../../shared/sandbox';
import { MAC_ENGINES } from '../engines';
import type { ProbeHost } from '../exec';
import { appleChipGeneration, compareVersions } from '../parse';
import type { RelayPaths } from '../paths';
import { failure, MIN_MACOS, notApplicable, step } from './common';

export const ROSETTA_RUNTIME = '/Library/Apple/usr/libexec/oah/libRosettaRuntime';

export async function macOs(host: ProbeHost): Promise<SandboxStep> {
  const out = await host.run('sw_vers', ['-productVersion']);
  const version = out.kind === 'ok' ? out.stdout.trim() : undefined;
  if (!version) return step('os', 'error', true, `Couldn't read the macOS version. ${failure(out)}`);
  if (compareVersions(version, MIN_MACOS) < 0) return step('os', 'unsupported', true, `macOS ${version}. Agent boxes need macOS ${MIN_MACOS} or newer.`, version);
  const intel = host.arch === 'x64' ? ' Intel Macs can use Lima, but not microsandbox.' : '';
  return step('os', 'ok', true, `macOS ${version}, ${host.arch === 'arm64' ? 'Apple silicon' : 'Intel'}.${intel}`, version);
}

export async function macVirt(host: ProbeHost): Promise<SandboxStep> {
  const [hv, brand, ver] = await Promise.all([host.run('sysctl', ['-n', 'kern.hv_support']), host.run('sysctl', ['-n', 'machdep.cpu.brand_string']), host.run('sw_vers', ['-productVersion'])]);
  if (hv.kind !== 'ok') return step('virtualization', 'error', true, `Couldn't read kern.hv_support. ${failure(hv)}`);
  if (hv.stdout.trim() !== '1') return step('virtualization', 'unsupported', true, 'This Mac doesn\'t support Apple\'s Hypervisor framework.');
  const chip = brand.kind === 'ok' ? appleChipGeneration(brand.stdout) : undefined;
  const nested = chip !== undefined && chip >= 3 && compareVersions(ver.kind === 'ok' ? ver.stdout.trim() : '0', '15.0') >= 0;
  return step('virtualization', 'ok', true, `Apple Virtualization is available.${nested ? ' Nested virtualization works inside the VM (M3 or newer, macOS 15+), so microVM boxes are possible later.' : ''}`);
}

export async function macEngineSteps(host: ProbeHost, p: RelayPaths, prefs: SandboxPreferences): Promise<SandboxStep[]> {
  const engine = MAC_ENGINES[prefs.macEngine];
  if (prefs.macEngine === 'microsandbox' && host.arch !== 'arm64') {
    return [notApplicable('lima', 'Not used with microsandbox.'), step('relay-vm', 'unsupported', true, 'microsandbox needs an Apple silicon Mac. Intel Macs use Lima.')];
  }
  const engineStep = await engine.detectEngine(host, p);
  const vm = await engine.detectVm(host, p, engineStep?.status ?? 'ok');
  return [engineStep ?? notApplicable('lima', 'Not used with microsandbox.'), vm];
}

export function macRosetta(host: ProbeHost, prefs: SandboxPreferences): SandboxStep {
  if (host.arch !== 'arm64') return notApplicable('rosetta', 'Only for Apple silicon Macs.');
  if (prefs.macEngine !== 'lima') return notApplicable('rosetta', 'Only used with the Lima VM.');
  return host.exists(ROSETTA_RUNTIME)
    ? step('rosetta', 'ok', false, 'Rosetta is installed, so the sandbox can run tools made for Intel Macs.')
    : step('rosetta', 'missing', false, 'Optional: lets the sandbox run tools that were made for Intel Macs. From Apple.');
}

export function macDockerDesktop(host: ProbeHost): { installed: boolean; running: boolean } {
  const installed = host.exists('/Applications/Docker.app');
  return { installed, running: installed && host.exists(`${host.home}/.docker/run/docker.sock`) };
}
