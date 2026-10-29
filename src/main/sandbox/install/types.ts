import type { SandboxActionId, SandboxConsent, SandboxPlatform, SandboxPreferences, SandboxRestart } from '../../../shared/sandbox';
import type { RelayPaths } from '../paths';
import type { PinnedFile } from './pins';

export type InstallCommand =
  | { kind: 'run'; label: string; argv: string[]; elevate: boolean; env?: Record<string, string> }
  /** Something only the user can do (firmware settings, a restart); shown as log lines. */
  | { kind: 'manual'; label: string; lines: string[] }
  /** Merges keys into a JSON file the user owns (e.g. the rootless Docker daemon.json), keeping what's already there. */
  | { kind: 'json-merge'; label: string; file: string; merge: Record<string, unknown> }
  /** Relay downloads `pin` to `file` itself and checks its SHA-256 before any later command can use it. */
  | { kind: 'download'; label: string; pin: PinnedFile; file: string }
  | { kind: 'mkdir'; label: string; dir: string };

export interface InstallPlan {
  actionId: SandboxActionId;
  title: string;
  commands: InstallCommand[];
  restart: SandboxRestart;
  consent?: SandboxConsent;
  /** Free space the plan needs before it starts (GB). */
  minFreeGb?: number;
}

export type LinuxPackageManager = 'apt' | 'dnf' | 'pacman' | 'zypper';

/** What rootless Docker needs that only an administrator can add. */
export interface LinuxPrereqs {
  uidmap: boolean;
  subuid: boolean;
  subgid: boolean;
  /** Unprivileged user namespaces allowed by sysctl. */
  userns: boolean;
  /** Ubuntu 23.10+: AppArmor restricts unprivileged userns, so rootlesskit needs a profile. */
  apparmorRestricted: boolean;
  /** `systemctl --user` works (rootless dockerd runs as a user unit). */
  systemdUser: boolean;
  /** Lingering on, so the user's Docker keeps running after logout. */
  linger: boolean;
}
export const missingElevatedPrereqs = (p: LinuxPrereqs): string[] => [
  !p.uidmap && 'uidmap', !p.subuid && 'subuid', !p.subgid && 'subgid', !p.userns && 'userns', p.apparmorRestricted && 'apparmor', !p.linger && 'linger',
].filter((x): x is string => !!x);

export interface PlanContext {
  platform: SandboxPlatform;
  arch: string;
  /** This user's login name, passed as an argument (never spliced into a shell string). */
  user: string;
  home: string;
  prefs: SandboxPreferences;
  paths: RelayPaths;
  linuxPackageManager?: LinuxPackageManager;
  linuxPrereqs?: LinuxPrereqs;
  /** Linux rootful: already in the docker group (no group change, no sign-out). */
  inDockerGroup?: boolean;
  /** Windows: import only when Relay's dedicated distribution does not exist. */
  wslDistroExists?: boolean;
}

export const run = (label: string, argv: string[], opts: { elevate?: boolean; env?: Record<string, string> } = {}): InstallCommand =>
  ({ kind: 'run', label, argv, elevate: !!opts.elevate, ...(opts.env ? { env: opts.env } : {}) });
export const manual = (label: string, ...lines: string[]): InstallCommand => ({ kind: 'manual', label, lines });
/** Root shell on Linux through pkexec; `args` become $1, $2… so user input never lands inside the script text. */
export const rootSh = (label: string, script: string, ...args: string[]) => run(label, ['/bin/sh', '-c', script, 'sh', ...args], { elevate: true });
/** A shell as the user (no elevation), with the same argument passing. */
export const userSh = (label: string, script: string, args: string[] = [], env?: Record<string, string>) => run(label, ['/bin/sh', '-c', script, 'sh', ...args], { env });
export const notOnThisOs = (what: string) => manual('Nothing to install', `${what} isn't used on this operating system.`);
