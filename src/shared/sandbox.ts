// Agent sandbox runtime checklist: what the setup wizard needs on this computer before agents get their own boxes.
// Shared by main (detection, installs) and the renderer (wizard). See docs/sandbox-runtime.md.

export const SANDBOX_STEP_IDS = ['os', 'virtualization', 'docker', 'docker-daemon', 'sysbox', 'gvisor', 'wsl', 'lima'] as const;
export type SandboxStepId = (typeof SANDBOX_STEP_IDS)[number];

/**
 * - `ok`: present and usable.
 * - `missing`: not installed (or not enabled); the install action can add it.
 * - `outdated`: installed, but older than Relay supports.
 * - `unsupported`: this computer can't have it (hardware, OS version or architecture).
 * - `error`: found but not working or misconfigured (daemon down, permission denied, runtime not registered, check timed out).
 * - `not-applicable`: not used on this OS.
 */
export const SANDBOX_STEP_STATUSES = ['ok', 'missing', 'outdated', 'unsupported', 'error', 'not-applicable'] as const;
export type SandboxStepStatus = (typeof SANDBOX_STEP_STATUSES)[number];

/** One install action per step. Same ids as the steps, so the wizard can pair them without a lookup table. */
export type SandboxActionId = SandboxStepId;
export const isSandboxActionId = (v: unknown): v is SandboxActionId => typeof v === 'string' && (SANDBOX_STEP_IDS as readonly string[]).includes(v);

export interface SandboxStep {
  id: SandboxStepId;
  label: string;
  status: SandboxStepStatus;
  /** Installed version when known (e.g. "27.3.1", "release-20241217.0"). */
  version?: string;
  /** One or two plain sentences for the user: what was found and what to do next. */
  details: string;
  /** Required steps must be `ok` (or `not-applicable`) before boxes can run. */
  required: boolean;
  installActionId: SandboxActionId;
}

export type SandboxPlatform = 'linux' | 'win32' | 'darwin' | 'other';

/** Raw Docker facts behind the docker steps, for the wizard's "details" disclosure. */
export interface SandboxDockerFacts {
  cliVersion?: string;
  serverVersion?: string;
  daemonReachable: boolean;
  rootless: boolean;
  /** Runtimes registered with the daemon (e.g. runc, runsc, sysbox-runc). */
  runtimes: string[];
  defaultRuntime?: string;
  /** Daemon's OS line, e.g. "Ubuntu 24.04.1 LTS" or "Docker Desktop". */
  operatingSystem?: string;
}

export interface SandboxChecklist {
  platform: SandboxPlatform;
  arch: string;
  checkedAt: number;
  /** Every required step is ok or not applicable. */
  ready: boolean;
  steps: SandboxStep[];
  docker: SandboxDockerFacts;
}

interface InstallEventBase { runId: string; actionId: SandboxActionId; at: number }
export type SandboxInstallEvent = InstallEventBase & (
  | { kind: 'start'; title: string; dryRun: boolean; /** How elevation is requested, if any command needs it. */ elevation: SandboxElevation | null }
  | { kind: 'log'; stream: 'stdout' | 'stderr' | 'info'; line: string }
  | { kind: 'progress'; /** 0..1 */ fraction: number; label: string }
  | { kind: 'done'; /** The wizard should re-run the checklist. */ recheck: boolean }
  | { kind: 'error'; message: string }
);
export type SandboxElevation = 'pkexec' | 'uac' | 'macos-admin';

export interface SandboxInstallStart { runId: string; dryRun: boolean }
