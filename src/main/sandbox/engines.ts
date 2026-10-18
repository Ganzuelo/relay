// Pluggable engines. macOS runs Lima or microsandbox (Q5, open pending Josh), both bundled and signed with Relay; never
// Homebrew, never the user's own Lima. `boxEngine` is the one place that says how the runtime service reaches the engine
// for boxes: always per call (--host, --context, LIMA_HOME), never `docker context use` or other global changes.
import type { SandboxMacEngine, SandboxPlatform, SandboxPreferences, SandboxStep, SandboxStepStatus } from '../../shared/sandbox';
import { failure, step } from './detect/common';
import type { ProbeHost } from './exec';
import { compareVersions, parseLimaVersion, parseLimaList } from './parse';
import { RELAY_VM_NAME, type RelayPaths } from './paths';
import { manual, run, type InstallCommand } from './install/types';

/** Lima 1.0 brought the VZ driver's nested virtualization (M3+, macOS 15+). ⚠️ Placeholder floor. */
export const MIN_LIMA = '1.0.0';

export interface MacEngine {
  id: SandboxMacEngine;
  label: string;
  /** The `lima` row (the bundled engine binary), or null when this engine has no separate row. */
  detectEngine(host: ProbeHost, p: RelayPaths): Promise<SandboxStep | null>;
  detectVm(host: ProbeHost, p: RelayPaths, engineStatus: SandboxStepStatus): Promise<SandboxStep>;
  enginePlan(p: RelayPaths): InstallCommand[];
  vmPlan(p: RelayPaths): InstallCommand[];
}

const limaEnv = (p: RelayPaths) => ({ LIMA_HOME: p.limaHome });
const bundledMissing = (what: string) => `This build of Relay doesn't include ${what} yet. Relay bundles its own copy and never uses Homebrew or one you installed yourself.`;

export const MAC_ENGINES: Record<SandboxMacEngine, MacEngine> = {
  lima: {
    id: 'lima', label: 'Lima',
    async detectEngine(host, p) {
      if (!host.exists(p.limactl)) return step('lima', 'missing', true, bundledMissing('its Lima engine'));
      const out = await host.run(p.limactl, ['--version'], { env: limaEnv(p) });
      if (out.kind !== 'ok') return step('lima', 'error', true, `Relay's Lima didn't report a version. ${failure(out)}`);
      const version = parseLimaVersion(out.stdout);
      if (!version) return step('lima', 'error', true, 'Couldn\'t read the Lima version.');
      if (compareVersions(version, MIN_LIMA) < 0) return step('lima', 'outdated', true, `Relay's Lima ${version} is older than ${MIN_LIMA}. Update Relay.`, version);
      return step('lima', 'ok', true, `Relay's own Lima ${version} (separate from any Lima you use).`, version);
    },
    async detectVm(host, p, engineStatus) {
      if (engineStatus !== 'ok') return step('relay-vm', 'missing', true, 'Waits for Relay\'s Lima engine.');
      const out = await host.run(p.limactl, ['list', '--json'], { env: limaEnv(p) });
      if (out.kind !== 'ok') return step('relay-vm', 'error', true, `Couldn't list Relay's VMs. ${failure(out)}`);
      const vm = parseLimaList(out.stdout).find(i => i.name === RELAY_VM_NAME);
      if (!vm) return step('relay-vm', 'missing', true, 'Relay\'s sandbox VM isn\'t set up yet. It uses macOS\'s built-in virtualization; no password needed.');
      if (/running/i.test(vm.status)) return step('relay-vm', 'ok', true, 'Relay\'s sandbox VM is running.');
      if (/stopped/i.test(vm.status)) return step('relay-vm', 'ok', true, 'Relay\'s sandbox VM is set up (stopped; it starts when agents need it).');
      return step('relay-vm', 'error', true, `Relay's sandbox VM is in state "${vm.status}". Repair it.`);
    },
    enginePlan: () => [manual('Included with Relay', bundledMissing('its Lima engine'), 'Install the latest Relay to get it.')],
    vmPlan: p => [
      // ⚠️ relay-sandbox.yaml isn't written yet: vmType vz, virtiofs, Rosetta on arm64, no host mounts.
      run('Create Relay\'s sandbox VM', [p.limactl, 'create', `--name=${RELAY_VM_NAME}`, '--tty=false', p.limaTemplate], { env: limaEnv(p) }),
      run('Start it', [p.limactl, 'start', '--tty=false', RELAY_VM_NAME], { env: limaEnv(p) }),
    ],
  },
  microsandbox: {
    id: 'microsandbox', label: 'microsandbox',
    detectEngine: async () => null,
    async detectVm(host, p) {
      // ⚠️ microsandbox's CLI is beta; these commands follow its README and haven't been run.
      if (!host.exists(p.msb)) return step('relay-vm', 'missing', true, bundledMissing('microsandbox'));
      const [version, server] = await Promise.all([host.run(p.msb, ['--version']), host.run(p.msb, ['server', 'status'])]);
      if (version.kind !== 'ok') return step('relay-vm', 'error', true, `Relay's microsandbox didn't report a version. ${failure(version)}`);
      const v = /(\d+\.\d+\.\d+\S*)/.exec(version.stdout)?.[1];
      return server.kind === 'ok'
        ? step('relay-vm', 'ok', true, `Relay's microsandbox${v ? ` ${v}` : ''} is running.`, v)
        : step('relay-vm', 'missing', true, 'Relay\'s microsandbox server isn\'t running yet.', v);
    },
    enginePlan: () => [],
    vmPlan: p => [run('Start Relay\'s microsandbox server', [p.msb, 'server', 'start', '--detach'])],
  },
};

export type BoxEngine = { kind: 'docker' | 'microsandbox'; argv: string[]; env: Record<string, string>; label: string; sysbox: boolean };

/** How Relay's runtime service runs engine commands for boxes. Only src/main/sandbox calls this. */
export function boxEngine(platform: SandboxPlatform, prefs: SandboxPreferences, p: RelayPaths): BoxEngine {
  if (prefs.engine === 'docker-desktop') return { kind: 'docker', argv: ['docker', '--context', 'desktop-linux'], env: {}, label: 'Docker Desktop', sysbox: false };
  switch (platform) {
    case 'linux':
      if (prefs.linuxMode === 'rootless') {
        if (!p.rootlessSocket) throw new Error('No per-user runtime folder (XDG_RUNTIME_DIR), so rootless Docker can\'t run.');
        return { kind: 'docker', argv: [`${p.linuxDockerDir}/bin/docker`, '--host', `unix://${p.rootlessSocket}`], env: {}, label: 'Docker (rootless)', sysbox: false };
      }
      return { kind: 'docker', argv: ['docker', '--host', 'unix:///var/run/docker.sock'], env: {}, label: 'Docker with Sysbox', sysbox: true };
    case 'win32':
      return { kind: 'docker', argv: ['wsl.exe', '--distribution', RELAY_VM_NAME, '--user', 'root', '--exec', 'docker'], env: {}, label: 'Relay sandbox VM on WSL 2', sysbox: true };
    case 'darwin':
      return prefs.macEngine === 'lima'
        ? { kind: 'docker', argv: [p.limactl, 'shell', RELAY_VM_NAME, '--', 'docker'], env: limaEnv(p), label: 'Relay sandbox VM (Lima)', sysbox: false }
        : { kind: 'microsandbox', argv: [p.msb], env: {}, label: 'Relay sandbox (microsandbox)', sysbox: false };
    case 'other':
      throw new Error('No sandbox engine on this operating system.');
    default: { const never: never = platform; throw new Error(`Unknown platform ${never}`); }
  }
}
