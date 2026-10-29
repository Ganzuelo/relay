// Agent sandbox runtime checklist: what the setup wizard needs on this computer before agents get their own boxes.
// Shared by main (detection, installs, saved runs) and the renderer (wizard). See docs/sandbox-runtime.md.

/** Display order. `relay-vm` is Relay's own Linux system (WSL distro or macOS VM); `docker-desktop` is an alternative engine. */
export const SANDBOX_STEP_IDS = ['os', 'virtualization', 'docker', 'docker-daemon', 'sysbox', 'gvisor', 'wsl', 'relay-vm', 'lima', 'rosetta', 'docker-desktop'] as const;
export type SandboxStepId = (typeof SANDBOX_STEP_IDS)[number];

/**
 * - `ok`: present and usable.
 * - `missing`: not installed (or not enabled); the install action can add it.
 * - `outdated`: installed, but older than Relay supports.
 * - `unsupported`: this computer (or the chosen engine) can't have it.
 * - `error`: found but not working or misconfigured (daemon down, permission denied, runtime not registered, check timed out).
 * - `not-checked`: Relay didn't look, because that needs Relay's Linux VM running (Windows: start it with sandboxStartVm).
 * - `not-applicable`: not used on this OS or in this mode.
 */
export const SANDBOX_STEP_STATUSES = ['ok', 'missing', 'outdated', 'unsupported', 'error', 'not-checked', 'not-applicable'] as const;
export type SandboxStepStatus = (typeof SANDBOX_STEP_STATUSES)[number];

/** One install action per step. Same ids as the steps, so the wizard can pair them without a lookup table. */
export type SandboxActionId = SandboxStepId;
export const isSandboxActionId = (v: unknown): v is SandboxActionId => typeof v === 'string' && (SANDBOX_STEP_IDS as readonly string[]).includes(v);

/** What has to happen after a step before the next one: nothing, a restart (Windows WSL) or a new login session (Linux groups). */
export type SandboxRestart = 'none' | 'reboot' | 'relogin';
/** Consent the user must give explicitly (a ticked checkbox) before the step may run. */
export const SANDBOX_CONSENTS = ['docker-group'] as const;
export type SandboxConsent = (typeof SANDBOX_CONSENTS)[number];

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
  /** Steps that must be `ok` first (the wizard shows "Waits for …"). */
  dependsOn: SandboxStepId[];
  /** Installing it shows the OS admin prompt (pkexec, UAC, macOS administrator). */
  needsElevation: boolean;
  restart: SandboxRestart;
  consent?: SandboxConsent;
}

/** Missing or unverified prerequisites must be resolved before an install can run. */
export function sandboxInstallBlockers(steps: SandboxStep[], actionId: SandboxActionId): SandboxStep[] {
  const step = steps.find(s => s.id === actionId);
  return steps.filter(s => step?.dependsOn.includes(s.id) && s.status !== 'ok' && s.status !== 'not-applicable');
}

export type SandboxPlatform = 'linux' | 'win32' | 'darwin' | 'other';

// Product decisions, switchable until they're made. Q4 and Q5 in the wizard spec are open pending Josh.
/** Linux host: rootless Docker (+ optional gVisor), or rootful Docker + Sysbox (docker group, sign-out). */
export const SANDBOX_LINUX_MODES = ['rootless', 'rootful-sysbox'] as const;
export type SandboxLinuxMode = (typeof SANDBOX_LINUX_MODES)[number];
/** macOS: one Lima VM with Docker inside, or microsandbox microVMs. Both bundled with Relay. */
export const SANDBOX_MAC_ENGINES = ['lima', 'microsandbox'] as const;
export type SandboxMacEngine = (typeof SANDBOX_MAC_ENGINES)[number];
/** Relay's own runtime (default), or the user's Docker Desktop (opt-in, no Sysbox/gVisor, shared with other tools). */
export const SANDBOX_ENGINES = ['relay', 'docker-desktop'] as const;
export type SandboxEngine = (typeof SANDBOX_ENGINES)[number];
export interface SandboxPreferences { engine: SandboxEngine; linuxMode: SandboxLinuxMode; macEngine: SandboxMacEngine }

/** Raw facts about the Docker daemon Relay would use for boxes (never the user's own daemon or context). */
export interface SandboxDockerFacts {
  /** The daemon that was asked: the per-user rootless socket, the system socket, "relay-sandbox (WSL)" or Docker Desktop's context. */
  endpoint?: string;
  cliVersion?: string;
  serverVersion?: string;
  daemonReachable: boolean;
  rootless: boolean;
  runtimes: string[];
  defaultRuntime?: string;
  operatingSystem?: string;
}

export interface SandboxSystem { cpus: number; memGb: number; freeGb?: number; /** Free space the next install needs (spec §4: 6 GB for a VM, 2 GB on Linux). */ minFreeGb: number }

export interface SandboxChecklist {
  platform: SandboxPlatform;
  arch: string;
  checkedAt: number;
  /** Every required step is ok or not applicable. */
  ready: boolean;
  steps: SandboxStep[];
  /** The order "Install everything" runs applicable steps in (spec §13 Q8). */
  installOrder: SandboxStepId[];
  preferences: SandboxPreferences;
  system: SandboxSystem;
  docker: SandboxDockerFacts;
  dockerDesktop: { installed: boolean; running: boolean };
  /** False when the engine is shared with other programs (Docker Desktop), so "only Relay talks to the engine" can't hold. */
  engineExclusive: boolean;
  /** Windows: a restart is already pending (registry). */
  rebootPending?: boolean;
}

export const SANDBOX_ERROR_CODES = [
  'NETWORK', 'CHECKSUM', 'DISK_SPACE', 'ELEVATION_DENIED', 'ELEVATION_UNAVAILABLE', 'UNSUPPORTED', 'VIRTUALIZATION_OFF', 'CONFLICT',
  'PKG_MANAGER_BUSY', 'REBOOT_REQUIRED', 'TIMEOUT', 'INTERRUPTED', 'VM_START_TIMEOUT', 'RELOGIN_REQUIRED', 'UNKNOWN',
] as const;
export type SandboxErrorCode = (typeof SANDBOX_ERROR_CODES)[number];

interface InstallEventBase { runId: string; actionId: SandboxActionId; at: number }
export interface SandboxSetupProgress {
  runId: string;
  phase: 'running' | 'paused' | 'error' | 'ready' | 'cancelled' | 'preview';
  title: string;
  completed: number;
  total: number;
  fraction?: number;
  bytesReceived?: number;
  totalBytes?: number;
}
export type SandboxInstallEvent = InstallEventBase & (
  | { kind: 'setup'; progress: SandboxSetupProgress }
  | { kind: 'start'; title: string; dryRun: boolean; /** How elevation is requested, if any command needs it. */ elevation: SandboxElevation | null }
  | { kind: 'log'; stream: 'stdout' | 'stderr' | 'info'; line: string }
  | { kind: 'progress'; /** 0..1 */ fraction: number; label: string; bytesReceived?: number; totalBytes?: number }
  | { kind: 'done'; /** The wizard should re-run the checklist. */ recheck: boolean; restart: SandboxRestart }
  | { kind: 'error'; code: SandboxErrorCode; message: string }
);
export type SandboxElevation = 'pkexec' | 'uac' | 'macos-admin';

export interface SandboxInstallOptions { /** Consents the user ticked (e.g. the docker-group checkbox on screen 04c). */ consent?: SandboxConsent[] }
export interface SandboxInstallStart { runId: string; dryRun: boolean }

/** The exact commands behind an action, for the consent card's "Exact commands" panel (generated, never hand-written). */
export interface SandboxCommandPreview {
  actionId: SandboxActionId;
  title: string;
  elevation: SandboxElevation | null;
  restart: SandboxRestart;
  consent?: SandboxConsent;
  lines: { label: string; elevated: boolean; /** Shell-quoted command as it will run (after elevation wrapping). */ command: string }[];
  manual: string[];
}

export type SandboxTestCheckId = 'start' | 'exec' | 'sealed' | 'cleanup';
export interface SandboxTestResult {
  dryRun: boolean;
  passed: boolean;
  engine: string;
  checks: { id: SandboxTestCheckId; title: string; status: 'passed' | 'failed' | 'not-run'; detail: string }[];
}

// ---- Saved wizard run (spec §13 Q3): <userData>/sandbox/setup-state.json ----

export type SandboxRunPhase = 'installing' | 'error' | 'awaiting-reboot' | 'awaiting-relogin' | 'resumed' | 'testing' | 'test-failed' | 'ready';
export interface SandboxSavedStep {
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  attempts: number;
  lastError?: { code: SandboxErrorCode; message: string; at: number };
  finishedAt?: number;
}
export interface SandboxSetupSaved {
  schema: 1;
  runId: string;
  createdAt: number;
  updatedAt: number;
  appVersion: string;
  platform: 'linux' | 'win32' | 'darwin';
  engine: SandboxEngine;
  linuxMode?: SandboxLinuxMode;
  macEngine?: SandboxMacEngine;
  phase: SandboxRunPhase;
  /** Remaining action ids, in install order. */
  queue: SandboxActionId[];
  optionalChosen: SandboxActionId[];
  optionalSkipped: SandboxActionId[];
  steps: Partial<Record<SandboxActionId, SandboxSavedStep>>;
  reboot?: { requestedAt: number; bootTimeAtRequest: number; runOnceRegistered: boolean };
  relogin?: { requestedAt: number; sessionId?: string; bootTimeAtRequest: number; autostartFile?: string };
  test?: { lastRunAt: number; passed: boolean; failedCheck?: SandboxTestCheckId };
}

/** Windows "Starting Linux…" (screen 01b): boots relay-sandbox within 90 s, then checks inside it. */
export type SandboxStartVmResult =
  /** In a dry run nothing is started: `wouldRun` lists the boot and keepalive commands, and the checklist is a normal check. */
  | { ok: true; dryRun: boolean; bootMs: number; checklist: SandboxChecklist; wouldRun?: string[] }
  | { ok: false; code: 'VM_START_TIMEOUT' | 'UNSUPPORTED' | 'UNKNOWN'; message: string };

/** What `sandboxResume` hands the wizard: the reconciled run, a fresh checklist and where to continue. */
export interface SandboxResumeResult { state: SandboxSetupSaved; checklist: SandboxChecklist; next?: SandboxActionId }
