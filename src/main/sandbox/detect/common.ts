// Step builders shared by the per-OS detectors. Dependencies, elevation, restarts and consent are filled in afterwards
// from the step graph and the install plans (detect/index.ts), so they can't drift from what actually runs.
import type { SandboxStep, SandboxStepId, SandboxStepStatus } from '../../../shared/sandbox';
import type { CommandOutcome } from '../exec';
import { compareVersions, parseDockerCliVersion, parseDockerInfo, parseRunscVersion, parseSysboxVersion, type DockerInfo } from '../parse';

// ⚠️ PLACEHOLDER floors (spec §13 Q9): confirm before shipping. Copy that quotes them interpolates these constants.
export const MIN_DOCKER = '24.0.0';
/** v0.7.0 carries the runc CVE patches. */
export const MIN_SYSBOX = '0.7.0';
export const MIN_WSL = '2.0.0';
/** WSL 2 needs Windows 10 version 2004 (build 19041) or newer. */
export const MIN_WINDOWS_BUILD = 19041;
/** Lima's VZ driver needs macOS 13. */
export const MIN_MACOS = '13.0';
/** Sysbox without shiftfs needs Linux 5.12+ (ID-mapped mounts). */
export const MIN_KERNEL_SYSBOX = '5.12';

export const LABELS: Record<SandboxStepId, string> = {
  os: 'Operating system',
  virtualization: 'Hardware virtualization',
  docker: 'Docker',
  'docker-daemon': 'Docker engine running',
  sysbox: 'Sysbox runtime',
  gvisor: 'gVisor runtime (runsc)',
  wsl: 'WSL 2',
  'relay-vm': 'Relay sandbox VM',
  lima: 'Relay\'s Lima engine',
  rosetta: 'Rosetta',
  'docker-desktop': 'Docker Desktop',
};

export function step(id: SandboxStepId, status: SandboxStepStatus, required: boolean, details: string, version?: string): SandboxStep {
  return { id, label: LABELS[id], status, ...(version ? { version } : {}), details, required, installActionId: id, dependsOn: [], needsElevation: false, restart: 'none' };
}
export const notApplicable = (id: SandboxStepId, details: string) => step(id, 'not-applicable', false, details);

export const failure = (o: CommandOutcome) => o.kind === 'timeout' ? 'The check timed out.' : o.kind === 'spawn-error' ? `The check couldn't run (${o.message}).` : 'The check failed.';
export const output = (o: CommandOutcome) => o.kind === 'ok' || o.kind === 'failed' ? o.stdout + '\n' + o.stderr : '';

export interface DockerProbe { cli: SandboxStep; daemon: SandboxStep; info?: DockerInfo; version?: string }

/** Docker CLI + daemon steps from `docker --version` and `docker info` against one specific daemon. */
export function dockerSteps(cliOut: CommandOutcome, infoOut: CommandOutcome | undefined, where: string, hints: { install: string; expectRootless?: boolean; label?: string }): DockerProbe {
  let cli: SandboxStep;
  let version: string | undefined;
  if (cliOut.kind === 'not-found') cli = step('docker', 'missing', true, `Docker isn't installed on ${where}. ${hints.install}`);
  else if (cliOut.kind !== 'ok') cli = step('docker', 'error', true, `Docker is on ${where} but didn't report a version. ${failure(cliOut)}`);
  else {
    const parsed = parseDockerCliVersion(cliOut.stdout);
    version = parsed.version;
    if (parsed.podman) cli = step('docker', 'unsupported', true, `"docker" on ${where} is Podman's compatibility command. Agent boxes need Docker Engine for Sysbox and gVisor.`, version);
    else if (!version) cli = step('docker', 'error', true, `Couldn't read Docker's version on ${where}.`);
    else if (compareVersions(version, MIN_DOCKER) < 0) cli = step('docker', 'outdated', true, `Docker ${version} is older than ${MIN_DOCKER}. Update Docker Engine.`, version);
    else cli = step('docker', 'ok', true, `Docker ${version} on ${where}.`, version);
  }
  if (hints.label) cli.label = hints.label;

  if (!infoOut) {
    const daemon = cliOut.kind === 'not-found' ? step('docker-daemon', 'missing', true, 'Install Docker first.')
      : step('docker-daemon', 'error', true, 'Not checked because the Docker CLI didn\'t answer.');
    return { cli, daemon, version };
  }
  if (infoOut.kind === 'timeout' || infoOut.kind === 'not-found' || infoOut.kind === 'spawn-error') {
    return { cli, daemon: step('docker-daemon', 'error', true, `Docker engine didn't answer. ${failure(infoOut)}`), version };
  }
  const info = parseDockerInfo(infoOut.stdout, infoOut.stderr);
  let daemon: SandboxStep;
  if (info.reachable && info.operatingSystem === 'Docker Desktop') {
    daemon = step('docker-daemon', 'unsupported', true, 'This is Docker Desktop\'s engine. Relay doesn\'t use it for boxes unless you choose Docker Desktop instead.', info.serverVersion);
  } else if (info.reachable && hints.expectRootless && !info.rootless) {
    daemon = step('docker-daemon', 'error', true, 'The Docker engine on your user socket isn\'t running rootless. Repair rootless Docker.', info.serverVersion);
  } else if (info.reachable) {
    const extras = [info.rootless ? 'Rootless mode.' : 'Rootful mode.', info.runtimes.length ? `Runtimes: ${info.runtimes.join(', ')}.` : ''].filter(Boolean).join(' ');
    daemon = compareVersions(info.serverVersion!, MIN_DOCKER) < 0
      ? step('docker-daemon', 'outdated', true, `Docker engine ${info.serverVersion} is older than ${MIN_DOCKER}. ${extras}`, info.serverVersion)
      : step('docker-daemon', 'ok', true, `Docker engine ${info.serverVersion} is running${info.operatingSystem ? ` (${info.operatingSystem})` : ''}. ${extras}`, info.serverVersion);
  } else if (info.problem === 'permission-denied') {
    daemon = step('docker-daemon', 'error', true, 'Docker is running, but your user can\'t reach it.');
  } else if (info.problem === 'not-running') {
    daemon = step('docker-daemon', 'error', true, 'Docker is installed but its engine isn\'t running. Start Docker.');
  } else {
    daemon = step('docker-daemon', 'error', true, `Docker engine didn't answer: ${info.message}`);
  }
  return { cli, daemon, info, version };
}

const registration = (name: string, runtime: string, info: DockerInfo | undefined) =>
  info?.reachable && !info.runtimes.includes(runtime) ? `${name} is installed but not registered as a Docker runtime (${runtime}).` : undefined;

export function sysboxStep(out: CommandOutcome, info: DockerInfo | undefined, where: string): SandboxStep {
  const why = 'Lets agents use their own tools, like Docker, safely inside their box (no --privileged, no host Docker socket).';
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

export function gvisorStep(out: CommandOutcome, info: DockerInfo | undefined, where: string, rootless = false): SandboxStep {
  const why = 'Optional: an extra wall between agents and your computer. A little slower.';
  if (out.kind === 'not-found') return step('gvisor', 'missing', false, `gVisor (runsc) isn't installed on ${where}. ${why}`);
  if (out.kind !== 'ok') return step('gvisor', 'error', false, `runsc is on ${where} but didn't report a version. ${failure(out)}`);
  const version = parseRunscVersion(out.stdout);
  if (!version) return step('gvisor', 'error', false, 'Couldn\'t read the runsc version.');
  const unregistered = registration('gVisor', 'runsc', info);
  if (unregistered) return step('gvisor', 'error', false, `${unregistered} ${rootless ? 'Add it to your user daemon.json and restart your Docker.' : 'Run "runsc install" and restart Docker.'}`, version);
  return step('gvisor', 'ok', false, `gVisor ${version}${info?.reachable ? ', registered with Docker as runsc' : ''}${rootless ? ' (rootless, experimental)' : ''}.`, version);
}

/** Docker Desktop is an alternative engine: detected read-only, never started, used only if the user picks it (spec §13 Q6). */
export function dockerDesktopStep(desktop: { installed: boolean; running: boolean }, chosen: boolean): SandboxStep {
  if (!desktop.installed) {
    return chosen ? step('docker-desktop', 'missing', true, 'You chose Docker Desktop, but it isn\'t installed. Install it, or switch back to Relay\'s sandbox.')
      : notApplicable('docker-desktop', 'Docker Desktop isn\'t installed.');
  }
  if (chosen) {
    return desktop.running
      ? step('docker-desktop', 'ok', true, 'Agents run in Docker Desktop (your choice). No Sysbox or gVisor, and it\'s shared with your other containers.')
      : step('docker-desktop', 'error', true, 'Agents run in Docker Desktop (your choice), but it isn\'t running. Start Docker Desktop.');
  }
  return step('docker-desktop', 'ok', false, `Already installed${desktop.running ? ' and running' : ''}. Relay doesn't use it: agents would share it with your other containers, with no Sysbox or gVisor. You can choose it instead (check its licence terms).`);
}
