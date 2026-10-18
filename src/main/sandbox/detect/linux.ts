import type { SandboxDockerFacts, SandboxPreferences, SandboxStep } from '../../../shared/sandbox';
import type { ProbeHost } from '../exec';
import { which } from '../exec';
import type { LinuxPrereqs } from '../install/types';
import { compareVersions, groupMembers, kernelVersion, parseCpuVirtFlags, parseOsRelease, subIdRange, type DockerInfo } from '../parse';
import type { RelayPaths } from '../paths';
import { dockerSteps, gvisorStep, MIN_KERNEL_SYSBOX, notApplicable, step, sysboxStep } from './common';

export function linuxOs(host: ProbeHost): SandboxStep {
  const rel = parseOsRelease(host.readFile('/etc/os-release') ?? '');
  const inWsl = /microsoft/i.test(host.readFile('/proc/version') ?? host.release);
  return step('os', 'ok', true, `${rel.prettyName ?? 'Linux'}, kernel ${host.release}, ${host.arch}.${inWsl ? ' Running inside WSL 2.' : ''}`, host.release);
}

export function linuxVirt(host: ProbeHost): SandboxStep {
  // Docker, Sysbox and runc don't need KVM; only gVisor's optional KVM platform (and future microVMs) do.
  const why = 'Only needed for gVisor\'s KVM platform or microVM boxes; containers work without it.';
  if (host.exists('/dev/kvm')) {
    return host.accessible('/dev/kvm')
      ? step('virtualization', 'ok', false, 'KVM is available (/dev/kvm).')
      : step('virtualization', 'missing', false, `/dev/kvm exists but your user can't open it (not in the kvm group). ${why}`);
  }
  const flags = parseCpuVirtFlags(host.readFile('/proc/cpuinfo') ?? '');
  if (flags.vmx || flags.svm) return step('virtualization', 'missing', false, `The CPU supports ${flags.vmx ? 'Intel VT-x' : 'AMD-V'}, but the KVM module isn't loaded. ${why}`);
  return step('virtualization', 'unsupported', false, `No hardware virtualization available. ${why}`);
}

export async function linuxPrereqs(host: ProbeHost): Promise<LinuxPrereqs> {
  const read = (p: string) => host.readFile(p)?.trim();
  const systemd = await host.run('systemctl', ['--user', 'is-system-running']);
  const state = systemd.kind === 'ok' || systemd.kind === 'failed' ? systemd.stdout.trim() : '';
  return {
    uidmap: !!which(host, 'newuidmap') && !!which(host, 'newgidmap'),
    subuid: subIdRange(host.readFile('/etc/subuid') ?? '', host.user) >= 65536,
    subgid: subIdRange(host.readFile('/etc/subgid') ?? '', host.user) >= 65536,
    userns: read('/proc/sys/kernel/unprivileged_userns_clone') !== '0' && read('/proc/sys/user/max_user_namespaces') !== '0',
    apparmorRestricted: read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') === '1',
    systemdUser: ['running', 'degraded', 'starting'].includes(state),
    linger: host.exists(`/var/lib/systemd/linger/${host.user}`),
  };
}

export interface LinuxDetection { steps: SandboxStep[]; docker: SandboxDockerFacts; inDockerGroup: boolean }

export async function linuxRuntimes(host: ProbeHost, p: RelayPaths, prefs: SandboxPreferences, prereqs: LinuxPrereqs): Promise<LinuxDetection> {
  return prefs.linuxMode === 'rootless' ? rootless(host, p, prereqs) : rootful(host);
}

async function rootless(host: ProbeHost, p: RelayPaths, prereqs: LinuxPrereqs): Promise<LinuxDetection> {
  const relayCli = `${p.linuxDockerDir}/bin/docker`;
  const cli = host.exists(relayCli) ? relayCli : 'docker';
  const rootlessInstalled = host.exists(`${p.linuxDockerDir}/bin/dockerd-rootless.sh`) || !!which(host, 'dockerd-rootless.sh');
  const socket = p.rootlessSocket;
  const [cliOut, runscOut] = await Promise.all([
    host.run(cli, ['--version']),
    host.run(host.exists(`${p.linuxGvisorDir}/runsc`) ? `${p.linuxGvisorDir}/runsc` : 'runsc', ['--version']),
  ]);
  const infoOut = cliOut.kind === 'ok' && socket && host.exists(socket) ? await host.run(cli, ['--host', `unix://${socket}`, 'info', '--format', '{{json .}}']) : undefined;
  const probe = dockerSteps(cliOut, infoOut, 'your account', { install: 'Relay sets up Docker for your account only.', expectRootless: true, label: 'Docker (rootless)' });

  const missing = [!prereqs.uidmap && 'uidmap tools', !(prereqs.subuid && prereqs.subgid) && 'user ID ranges', !prereqs.userns && 'user namespaces',
    prereqs.apparmorRestricted && 'an AppArmor profile', !prereqs.linger && 'lingering'].filter(Boolean);
  const systemDocker = host.exists('/var/run/docker.sock') ? ' A system-wide Docker is also installed; Relay leaves it alone and never uses it in rootless mode.' : '';
  let docker: SandboxStep;
  if (!prereqs.systemdUser) docker = step('docker', 'unsupported', true, 'Rootless Docker needs a systemd user session, and this session doesn\'t have one.');
  else if (!rootlessInstalled) docker = step('docker', 'missing', true, `Rootless Docker isn't set up. It runs for your account only, so agents never get admin rights.${missing.length ? ` Your password is needed once to add ${missing.join(', ')}.` : ''}${systemDocker}`);
  else docker = { ...probe.cli, details: probe.cli.status === 'ok' ? `Rootless Docker ${probe.version} for your account.${systemDocker}` : probe.cli.details };
  docker.label = 'Docker (rootless)';

  let daemon: SandboxStep;
  if (!socket) daemon = step('docker-daemon', 'error', true, 'No per-user runtime folder (XDG_RUNTIME_DIR), so rootless Docker can\'t run. Sign in through a normal desktop session.');
  else if (!infoOut) daemon = step('docker-daemon', rootlessInstalled ? 'error' : 'missing', true, rootlessInstalled ? 'Rootless Docker is set up but not running.' : 'Set up rootless Docker first.');
  else daemon = probe.daemon;

  return {
    inDockerGroup: false,
    docker: { ...(socket ? { endpoint: `unix://${socket}` } : {}), ...facts(probe) },
    steps: [docker, daemon, notApplicable('sysbox', 'Sysbox needs a root-run Docker, so it isn\'t used with rootless Docker (rootful-sysbox mode uses it).'), gvisorStep(runscOut, probe.info, 'your account', true)],
  };
}

async function rootful(host: ProbeHost): Promise<LinuxDetection> {
  const rel = parseOsRelease(host.readFile('/etc/os-release') ?? '');
  const debianLike = [rel.id, ...rel.idLike].some(i => i === 'debian' || i === 'ubuntu');
  const [cliOut, sysboxOut, runscOut, groupsOut] = await Promise.all([
    host.run('docker', ['--version']), host.run('sysbox-runc', ['--version']), host.run('runsc', ['--version']), host.run('id', ['-nG']),
  ]);
  // Always the system daemon's socket, never whatever context the user's CLI points at (e.g. Docker Desktop).
  const infoOut = cliOut.kind === 'ok' ? await host.run('docker', ['--host', 'unix:///var/run/docker.sock', 'info', '--format', '{{json .}}']) : undefined;
  const probe = dockerSteps(cliOut, infoOut, 'this computer', { install: 'Install Docker Engine.' });
  const inGroupFile = groupMembers(host.readFile('/etc/group') ?? '', 'docker').includes(host.user);
  const inSession = groupsOut.kind === 'ok' && groupsOut.stdout.split(/\s+/).includes('docker');
  if (probe.info?.problem === 'permission-denied') {
    probe.daemon.details = inGroupFile && !inSession
      ? 'You\'re in the docker group, but this session started before that. Sign out and back in.'
      : 'Docker is running, but your user isn\'t in the docker group.';
  }
  let sysbox = sysboxStep(sysboxOut, probe.info, 'this computer');
  if (sysbox.status !== 'ok' && !debianLike) sysbox = step('sysbox', 'unsupported', false, 'Sysbox ships packages for Debian and Ubuntu only. Agents can still run, with a little less isolation.');
  else if (sysbox.status !== 'ok' && compareVersions(kernelVersion(host.release), MIN_KERNEL_SYSBOX) < 0) {
    sysbox = step('sysbox', 'unsupported', false, `Sysbox needs Linux ${MIN_KERNEL_SYSBOX} or newer. You have ${kernelVersion(host.release)}. Agents can still run, with a little less isolation.`);
  }
  return {
    inDockerGroup: inGroupFile,
    docker: { endpoint: 'unix:///var/run/docker.sock', ...facts(probe) },
    steps: [probe.cli, probe.daemon, sysbox, gvisorStep(runscOut, probe.info, 'this computer')],
  };
}

export function facts(probe: { version?: string; info?: DockerInfo }): Omit<SandboxDockerFacts, 'endpoint'> {
  const info = probe.info;
  return {
    ...(probe.version ? { cliVersion: probe.version } : {}),
    ...(info?.serverVersion ? { serverVersion: info.serverVersion } : {}),
    daemonReachable: !!info?.reachable, rootless: !!info?.rootless, runtimes: info?.runtimes ?? [],
    ...(info?.defaultRuntime ? { defaultRuntime: info.defaultRuntime } : {}),
    ...(info?.operatingSystem ? { operatingSystem: info.operatingSystem } : {}),
  };
}

export async function linuxDockerDesktop(host: ProbeHost): Promise<{ installed: boolean; running: boolean }> {
  if (!host.exists(`${host.home}/.docker/desktop`)) return { installed: false, running: false };
  const active = await host.run('systemctl', ['--user', 'is-active', 'docker-desktop']);
  return { installed: true, running: active.kind === 'ok' && active.stdout.trim() === 'active' };
}
