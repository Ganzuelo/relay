// Relay-owned locations. Relay never uses the user's own Lima (~/.lima), default WSL distro or global Docker context.
import path from 'node:path';
import type { ProbeHost } from './exec';

export interface SandboxPaths {
  /** Electron's userData (e.g. ~/.config/Relay). */
  userData: string;
  /** Bundled resources (process.resourcesPath when packaged; the repo's resources/ in development). */
  resources: string;
  /** How to start Relay again after a restart or sign-in: [executable, ...args]. */
  relaunch: string[];
}

/** The WSL distribution and macOS VM Relay imports and owns. */
export const RELAY_VM_NAME = 'relay-sandbox';
/** Relay's configuration version, written after initializing its downloaded Linux distribution. */
export const RELAY_SANDBOX_IMAGE_VERSION = '0.1.0';
export const RESUME_FLAG = '--resume-sandbox-setup';

export function relayPaths(host: Pick<ProbeHost, 'platform' | 'home' | 'env' | 'uid'>, p: SandboxPaths) {
  const j = host.platform === 'win32' ? path.win32.join : path.posix.join;
  const exe = host.platform === 'win32' ? '.exe' : '';
  const config = host.env.XDG_CONFIG_HOME || j(host.home, '.config');
  // systemd-logind's per-user folder; unset outside a login session (e.g. over plain SSH or in a container).
  const runtimeDir = host.env.XDG_RUNTIME_DIR || (host.platform === 'linux' && host.uid !== undefined ? `/run/user/${host.uid}` : undefined);
  const share = j(host.home, '.local', 'share', 'relay');
  return {
    // Files Relay itself reads and writes on this machine: native path rules.
    stateDir: path.join(p.userData, 'sandbox'),
    stateFile: path.join(p.userData, 'sandbox', 'setup-state.json'),
    preferencesFile: path.join(p.userData, 'sandbox', 'preferences.json'),
    cacheDir: path.join(p.userData, 'sandbox', 'cache'),
    // macOS: bundled engines, with their state under Relay's own userData.
    limaHome: j(p.userData, 'lima'),
    limactl: j(p.resources, 'lima', 'bin', `limactl${exe}`),
    limaTemplate: j(p.resources, 'lima', 'relay-sandbox.yaml'),
    msb: j(p.resources, 'microsandbox', 'bin', `msb${exe}`),
    // Windows: Relay's own WSL distro.
    wslDir: j(host.env.LOCALAPPDATA || host.home, 'Relay', 'wsl', RELAY_VM_NAME),
    wslRootfs: j(p.userData, 'sandbox', 'cache', 'ubuntu-24.04.4.wsl'),
    // Linux rootless: everything per user, no system files.
    linuxDockerDir: j(share, 'docker'),
    linuxGvisorDir: j(share, 'gvisor'),
    rootlessDaemonJson: j(config, 'docker', 'daemon.json'),
    rootlessSocket: runtimeDir ? j(runtimeDir, 'docker.sock') : undefined,
    autostartFile: j(config, 'autostart', 'relay-sandbox-resume.desktop'),
  };
}
export type RelayPaths = ReturnType<typeof relayPaths>;
