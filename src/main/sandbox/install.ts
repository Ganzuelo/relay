// Install actions for the sandbox checklist: one plan per step, run with the OS's own elevation prompt (never a terminal)
// and streamed to the renderer line by line. Plans are prototype stubs: ⚠️ none of the commands below has been run
// end to end yet. The service runs them as a dry run unless Relay was started with RELAY_SANDBOX_INSTALL=live.
import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { SandboxActionId, SandboxElevation, SandboxInstallEvent, SandboxPlatform } from '../../shared/sandbox';

export type InstallCommand =
  | { kind: 'run'; label: string; argv: string[]; elevate: boolean }
  /** Something only the user can do (firmware settings, a restart); shown as log lines. */
  | { kind: 'manual'; label: string; lines: string[] };

export interface InstallPlan { actionId: SandboxActionId; title: string; commands: InstallCommand[] }

export type LinuxPackageManager = 'apt' | 'dnf' | 'pacman' | 'zypper';
export interface PlanContext {
  platform: SandboxPlatform;
  arch: string;
  /** This user's login name, for group membership (passed as an argument, never spliced into a shell string). */
  user: string;
  home: string;
  linuxPackageManager?: LinuxPackageManager;
  /** Windows: the default WSL distribution the Linux-side steps install into. */
  wslDistro?: string;
}

// ⚠️ Unverified URLs and package names; check them before filling in a live install.
export const SYSBOX_VERSION = '0.7.1';
export const RELAY_LIMA_INSTANCE = 'relay-docker';
export const WSL_DEFAULT_DISTRO = 'Ubuntu-24.04';
const GVISOR_INSTALL = [
  'set -e',
  'ARCH=$(uname -m)',
  'URL=https://storage.googleapis.com/gvisor/releases/release/latest/${ARCH}',
  'cd "$(mktemp -d)"',
  'curl -fsSLO "${URL}/runsc" -O "${URL}/runsc.sha512"',
  'sha512sum -c runsc.sha512',
  'install -m 755 runsc /usr/local/bin/runsc',
  '/usr/local/bin/runsc install',
  'systemctl reload docker 2>/dev/null || service docker restart',
].join('; ');
const sysboxDeb = (arch: string) => `sysbox-ce_${SYSBOX_VERSION}-0.linux_${arch === 'arm64' ? 'arm64' : 'amd64'}.deb`;
const sysboxUrl = (arch: string) => `https://downloads.nestybox.com/sysbox/releases/v${SYSBOX_VERSION}/${sysboxDeb(arch)}`;

const DOCKER_PACKAGES: Record<LinuxPackageManager, string> = {
  apt: 'apt-get update && apt-get install -y docker.io',
  dnf: 'dnf install -y moby-engine',
  pacman: 'pacman -S --noconfirm docker',
  zypper: 'zypper --non-interactive install docker',
};

const run = (label: string, argv: string[], elevate = false): InstallCommand => ({ kind: 'run', label, argv, elevate });
const manual = (label: string, ...lines: string[]): InstallCommand => ({ kind: 'manual', label, lines });
/** Root shell on Linux through pkexec; `args` become $1, $2… so user input never lands inside the script text. */
const rootSh = (label: string, script: string, ...args: string[]) => run(label, ['/bin/sh', '-c', script, 'sh', ...args], true);
/** Root inside WSL needs no UAC prompt: WSL maps --user root without Windows elevation. */
const wslRoot = (distro: string, label: string, script: string) => run(label, ['wsl.exe', '--distribution', distro, '--user', 'root', '--exec', '/bin/sh', '-c', script]);
const notOnThisOs = (what: string) => manual('Nothing to install', `${what} isn't used on this operating system.`);

export function installPlan(actionId: SandboxActionId, ctx: PlanContext): InstallPlan {
  const { platform } = ctx;
  const plan = (title: string, ...commands: InstallCommand[]): InstallPlan => ({ actionId, title, commands });
  const wsl = ctx.wslDistro;
  const needsWsl = manual('Install WSL first', 'This step installs into your default WSL 2 distribution. Finish the WSL 2 step, then try again.');
  switch (actionId) {
    case 'os':
      return plan('Operating system', manual('Check your operating system',
        'Relay can\'t change your operating system.',
        'Agent boxes need 64-bit Linux, Windows 10 version 2004 (build 19041) or newer, or macOS 13 or newer.'));
    case 'virtualization':
      if (platform === 'linux') return plan('Turn on KVM',
        rootSh('Load the KVM module and add you to the kvm group', 'modprobe kvm && (modprobe kvm_intel || modprobe kvm_amd) && usermod -aG kvm "$1"', ctx.user),
        manual('Sign in again', 'Sign out and back in so the new kvm group membership applies.'));
      if (platform === 'win32') return plan('Turn on Windows virtualization',
        manual('Firmware', 'If your PC has virtualization turned off in its UEFI/BIOS settings, turn on Intel VT-x or AMD SVM there first.'),
        run('Turn on Virtual Machine Platform', ['dism.exe', '/online', '/enable-feature', '/featurename:VirtualMachinePlatform', '/all', '/norestart'], true),
        manual('Restart', 'Restart Windows to finish turning on virtualization.'));
      return plan('Hardware virtualization', manual('Nothing to install', platform === 'darwin' ? 'Apple Virtualization is built into macOS.' : 'Not supported on this OS.'));
    case 'docker':
      if (platform === 'linux') {
        const pm = ctx.linuxPackageManager;
        if (!pm) return plan('Install Docker Engine', manual('Install Docker Engine', 'Relay doesn\'t know this distribution\'s package manager. Install Docker Engine from https://docs.docker.com/engine/install/.'));
        // The runtime service (Relay's main process, as you) is the only client of the daemon, so it needs the docker group.
        return plan('Install Docker Engine', rootSh('Install Docker Engine and let Relay\'s runtime service use it', `${DOCKER_PACKAGES[pm]} && usermod -aG docker "$1"`, ctx.user),
          manual('Sign in again', 'Sign out and back in so the new docker group membership applies.'));
      }
      if (platform === 'win32') return wsl
        ? plan('Install Docker Engine in WSL', wslRoot(wsl, `Install Docker Engine in ${wsl}`, `${DOCKER_PACKAGES.apt} && usermod -aG docker "$(id -nu 1000)"`))
        : plan('Install Docker Engine in WSL', needsWsl);
      if (platform === 'darwin') return plan('Install the Docker CLI', run('Install the Docker CLI with Homebrew', ['brew', 'install', 'docker']));
      return plan('Docker', notOnThisOs('Docker'));
    case 'docker-daemon':
      if (platform === 'linux') return plan('Start Docker', rootSh('Start Docker now and at boot', 'systemctl enable --now docker'));
      if (platform === 'win32') return wsl
        ? plan('Start Docker in WSL', wslRoot(wsl, `Start Docker in ${wsl}`, 'systemctl enable --now docker 2>/dev/null || service docker start'))
        : plan('Start Docker in WSL', needsWsl);
      if (platform === 'darwin') {
        const socket = path.posix.join(ctx.home, '.lima', RELAY_LIMA_INSTANCE, 'sock', 'docker.sock');
        return plan('Start Docker in a Lima VM',
          run('Create and start the Lima Docker VM', ['limactl', 'start', `--name=${RELAY_LIMA_INSTANCE}`, '--tty=false', 'template://docker']),
          run('Point the Docker CLI at it', ['docker', 'context', 'create', RELAY_LIMA_INSTANCE, '--docker', `host=unix://${socket}`]),
          run('Use that Docker context', ['docker', 'context', 'use', RELAY_LIMA_INSTANCE]));
      }
      return plan('Docker engine', notOnThisOs('Docker'));
    case 'sysbox': {
      const warn = manual('Docker restarts', 'Installing Sysbox restarts Docker, so running containers stop.');
      const script = `set -e; cd "$(mktemp -d)"; curl -fsSLO ${sysboxUrl(ctx.arch)}; apt-get install -y ./${sysboxDeb(ctx.arch)}`;
      if (platform === 'linux') {
        return ctx.linuxPackageManager === 'apt'
          ? plan('Install Sysbox', warn, rootSh(`Install Sysbox ${SYSBOX_VERSION}`, script))
          : plan('Install Sysbox', manual('Install Sysbox', 'Sysbox ships packages for Debian and Ubuntu only. See https://github.com/nestybox/sysbox for other distributions.'));
      }
      if (platform === 'win32') return wsl ? plan('Install Sysbox in WSL', warn, wslRoot(wsl, `Install Sysbox ${SYSBOX_VERSION} in ${wsl}`, script)) : plan('Install Sysbox in WSL', needsWsl);
      return plan('Sysbox', notOnThisOs('Sysbox'));
    }
    case 'gvisor':
      if (platform === 'linux') return plan('Install gVisor', rootSh('Install runsc and register it with Docker', GVISOR_INSTALL));
      if (platform === 'win32') return wsl ? plan('Install gVisor in WSL', wslRoot(wsl, `Install runsc in ${wsl} and register it with Docker`, GVISOR_INSTALL)) : plan('Install gVisor in WSL', needsWsl);
      return plan('gVisor', notOnThisOs('gVisor'));
    case 'wsl':
      if (platform !== 'win32') return plan('WSL 2', notOnThisOs('WSL'));
      return plan('Install WSL 2',
        run('Install or update WSL', ['wsl.exe', '--install', '--no-distribution'], true),
        run('Update WSL', ['wsl.exe', '--update'], true),
        ...(wsl ? [] : [run(`Install ${WSL_DEFAULT_DISTRO}`, ['wsl.exe', '--install', '--distribution', WSL_DEFAULT_DISTRO, '--no-launch'])]),
        manual('Restart', 'If Windows asks, restart to finish installing WSL 2.'));
    case 'lima':
      if (platform !== 'darwin') return plan('Lima', notOnThisOs('Lima'));
      return plan('Install Lima', run('Install Lima with Homebrew', ['brew', 'install', 'lima']));
    default: { const never: never = actionId; throw new Error(`Unknown sandbox action ${never}`); }
  }
}

// ---- Elevation ----

export const elevationFor = (platform: SandboxPlatform): SandboxElevation | null =>
  platform === 'linux' ? 'pkexec' : platform === 'win32' ? 'uac' : platform === 'darwin' ? 'macos-admin' : null;

export interface ElevatedCommand {
  argv: string[];
  /** Files to write before running (the elevated PowerShell script). */
  files: { path: string; contents: string }[];
  /** Elevated Windows processes can't share our pipes, so their output goes to a file Relay tails. */
  logFile?: string;
}

export const shQuote = (s: string) => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
export const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const appleScriptString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * Wraps `argv` so the OS asks for permission with its own dialog:
 * - Linux: pkexec (polkit's graphical agent). Exit 126 = dismissed, 127 = no agent or not authorized.
 * - Windows: UAC via Start-Process -Verb RunAs (ShellExecute "runas"); the elevated script writes to `logFile`.
 * - macOS: the standard administrator prompt via `do shell script … with administrator privileges`.
 */
export function elevate(platform: SandboxPlatform, argv: string[], scratch: { dir: string; id: string }): ElevatedCommand {
  switch (platform) {
    case 'linux':
      return { argv: ['pkexec', ...argv], files: [] };
    case 'win32': {
      const script = path.join(scratch.dir, `relay-elevated-${scratch.id}.ps1`);
      const logFile = path.join(scratch.dir, `relay-elevated-${scratch.id}.log`);
      const [exe, ...args] = argv;
      const contents = [
        '$ErrorActionPreference = \'Continue\'',
        `& ${psQuote(exe)} ${args.map(psQuote).join(' ')} *>&1 | ForEach-Object { "$_" } | Out-File -FilePath ${psQuote(logFile)} -Append -Encoding utf8`,
        'exit $LASTEXITCODE',
      ].join('\r\n');
      const launcher = `$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',${psQuote(`"${script}"`)}; exit $p.ExitCode`;
      return { argv: ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', launcher], files: [{ path: script, contents }], logFile };
    }
    case 'darwin':
      return { argv: ['osascript', '-e', `do shell script ${appleScriptString(argv.map(shQuote).join(' ') + ' 2>&1')} with administrator privileges`], files: [] };
    case 'other':
      throw new Error('Relay can\'t ask for administrator rights on this operating system.');
    default: { const never: never = platform; throw new Error(`Unknown platform ${never}`); }
  }
}

/** Turns an elevated command's exit into a sentence for the wizard (the user declining is the common case). */
export function elevationFailure(platform: SandboxPlatform, code: number | null, stderr: string): string | undefined {
  if (platform === 'linux' && code === 126) return 'You dismissed the permission prompt.';
  if (platform === 'linux' && code === 127) return 'Linux didn\'t grant administrator rights (no polkit authentication agent, or not authorized).';
  if (platform === 'win32' && /canceled by the user|cancelled by the user/i.test(stderr)) return 'You declined the Windows permission prompt.';
  if (platform === 'darwin' && /User cancell?ed|\(-128\)/i.test(stderr)) return 'You cancelled the administrator prompt.';
  return undefined;
}

// ---- Execution ----

/** Splits a byte stream into lines; `flush` emits a trailing partial line. */
export function lineSplitter(onLine: (line: string) => void) {
  let rest = '';
  return {
    push(chunk: Buffer | string) {
      const parts = (rest + chunk.toString()).replace(/\r\n?/g, '\n').split('\n');
      rest = parts.pop()!;
      for (const p of parts) if (p.trim()) onLine(p);
    },
    flush() { if (rest.trim()) onLine(rest); rest = ''; },
  };
}

export type ChildLike = Pick<ChildProcess, 'stdout' | 'stderr' | 'on' | 'kill'>;
export type SpawnFn = (argv: string[]) => ChildLike;

type EventBody = SandboxInstallEvent extends infer E ? E extends unknown ? Omit<E, 'runId' | 'actionId' | 'at'> : never : never;

export interface ExecuteOptions {
  runId: string;
  platform: SandboxPlatform;
  dryRun: boolean;
  spawn: SpawnFn;
  emit(event: SandboxInstallEvent): void;
  scratchDir: string;
  /** Pause between dry-run steps so the wizard's streaming can be seen. */
  dryRunDelayMs?: number;
  now?: () => number;
  signal?: AbortSignal;
}

const display = (argv: string[]) => argv.map(shQuote).join(' ');
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true });
  function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
});

export async function executePlan(plan: InstallPlan, o: ExecuteOptions): Promise<void> {
  const now = o.now ?? Date.now;
  const send = (body: EventBody) => o.emit({ runId: o.runId, actionId: plan.actionId, at: now(), ...body } as SandboxInstallEvent);
  const needsElevation = plan.commands.some(c => c.kind === 'run' && c.elevate);
  const elevation = needsElevation ? elevationFor(o.platform) : null;
  send({ kind: 'start', title: plan.title, dryRun: o.dryRun, elevation });
  try {
    const total = plan.commands.length;
    for (const [i, cmd] of plan.commands.entries()) {
      if (o.signal?.aborted) throw new Error('Cancelled.');
      send({ kind: 'progress', fraction: i / total, label: cmd.label });
      if (cmd.kind === 'manual') { for (const line of cmd.lines) send({ kind: 'log', stream: 'info', line }); continue; }
      const wrapped = cmd.elevate ? elevate(o.platform, cmd.argv, { dir: o.scratchDir, id: `${o.runId}-${i}` }) : { argv: cmd.argv, files: [] };
      if (o.dryRun) {
        send({ kind: 'log', stream: 'info', line: `[dry run] ${cmd.label}${cmd.elevate ? ` (asks for permission via ${elevation})` : ''}` });
        send({ kind: 'log', stream: 'info', line: `[dry run] would run: ${display(cmd.argv)}` });
        if (cmd.elevate) send({ kind: 'log', stream: 'info', line: `[dry run] as: ${display(wrapped.argv)}` });
        if (o.dryRunDelayMs) await sleep(o.dryRunDelayMs, o.signal);
      } else {
        await runStreaming(wrapped, cmd.elevate, o, line => send({ kind: 'log', stream: 'stdout', line }), line => send({ kind: 'log', stream: 'stderr', line }));
      }
      if (o.signal?.aborted) throw new Error('Cancelled.');
    }
    send({ kind: 'progress', fraction: 1, label: 'Finished' });
    send({ kind: 'done', recheck: true });
  } catch (e) {
    send({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
  }
}

async function runStreaming(cmd: ElevatedCommand, elevated: boolean, o: ExecuteOptions, out: (l: string) => void, err: (l: string) => void): Promise<void> {
  for (const f of cmd.files) { fs.mkdirSync(path.dirname(f.path), { recursive: true }); fs.writeFileSync(f.path, f.contents, 'utf8'); }
  let stderrText = '';
  const outLines = lineSplitter(out);
  const errLines = lineSplitter(l => { stderrText += l + '\n'; err(l); });
  const tail = cmd.logFile ? tailFile(cmd.logFile, out) : undefined;
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = o.spawn(cmd.argv);
      const abort = () => child.kill();
      o.signal?.addEventListener('abort', abort, { once: true });
      child.stdout?.on('data', d => outLines.push(d));
      child.stderr?.on('data', d => errLines.push(d));
      child.on('error', e => reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(`${cmd.argv[0]} isn't installed on this computer.`) : e));
      child.on('close', c => { o.signal?.removeEventListener('abort', abort); resolve(c); });
    });
    outLines.flush(); errLines.flush();
    if (o.signal?.aborted) throw new Error('Cancelled.');
    if (code !== 0) throw new Error((elevated && elevationFailure(o.platform, code, stderrText)) || `${cmd.argv[0]} exited with code ${code}.`);
  } finally {
    tail?.stop();
    for (const f of [...cmd.files.map(f => f.path), ...(cmd.logFile ? [cmd.logFile] : [])]) fs.rmSync(f, { force: true });
  }
}

/** Polls a log file that another (elevated) process appends to and emits its new lines. */
export function tailFile(file: string, onLine: (line: string) => void, intervalMs = 250) {
  let offset = 0;
  const lines = lineSplitter(onLine);
  const read = () => {
    try {
      const size = fs.statSync(file).size;
      if (size <= offset) return;
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(size - offset);
        fs.readSync(fd, buf, 0, buf.length, offset);
        offset = size;
        lines.push(buf.toString('utf8').replace(/^\uFEFF/, ''));
      } finally { fs.closeSync(fd); }
    } catch { /* Not created yet. */ }
  };
  const timer = setInterval(read, intervalMs);
  return { stop() { clearInterval(timer); read(); lines.flush(); } };
}
