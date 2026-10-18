// Pure parsers for detection probes. No I/O here, so every OS's output can be tested from fixtures on any OS.

/** Numeric dotted-version compare ("27.3.1" vs "24.0"); non-numeric suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => (v.match(/\d+(?:\.\d+)*/)?.[0] ?? '0').split('.').map(Number);
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

export interface DockerCli { version?: string; podman: boolean }
/** `docker --version`: "Docker version 27.3.1, build ce12230". Podman's shim answers "podman version 5.2.2". */
export function parseDockerCliVersion(out: string): DockerCli {
  const podman = /^\s*podman version\s+(\S+)/im.exec(out);
  if (podman) return { version: podman[1], podman: true };
  return { version: /Docker version\s+v?([0-9][^\s,]*)/i.exec(out)?.[1], podman: false };
}

export type DockerDaemonProblem = 'not-running' | 'permission-denied' | 'other';
export interface DockerInfo {
  reachable: boolean;
  serverVersion?: string;
  rootless: boolean;
  runtimes: string[];
  defaultRuntime?: string;
  operatingSystem?: string;
  problem?: DockerDaemonProblem;
  message?: string;
}

function classifyDaemonError(text: string): { problem: DockerDaemonProblem; message: string } {
  const message = text.split('\n').map(l => l.trim()).find(Boolean)?.replace(/^ERROR:\s*/i, '') ?? 'Docker did not answer.';
  if (/permission denied/i.test(text)) return { problem: 'permission-denied', message };
  if (/cannot connect|is the docker daemon running|error during connect|cannot find the file specified|no such file or directory|connection refused|failed to connect/i.test(text)) {
    return { problem: 'not-running', message };
  }
  return { problem: 'other', message };
}

/** `docker info --format '{{json .}}'`. With the daemon down, newer CLIs still print JSON with ServerErrors and exit 1. */
export function parseDockerInfo(stdout: string, stderr: string): DockerInfo {
  const jsonLine = stdout.split('\n').find(l => l.trim().startsWith('{'));
  let info: Record<string, unknown> | undefined;
  try { info = jsonLine ? JSON.parse(jsonLine) : undefined; } catch { info = undefined; }
  const serverErrors = Array.isArray(info?.ServerErrors) ? (info!.ServerErrors as unknown[]).map(String) : [];
  const serverVersion = typeof info?.ServerVersion === 'string' && info.ServerVersion ? info.ServerVersion : undefined;
  if (!info || !serverVersion || serverErrors.length) {
    return { reachable: false, rootless: false, runtimes: [], ...classifyDaemonError([...serverErrors, stderr, info ? '' : stdout].join('\n')) };
  }
  const security = Array.isArray(info.SecurityOptions) ? (info.SecurityOptions as unknown[]).map(String) : [];
  const runtimes = info.Runtimes && typeof info.Runtimes === 'object' ? Object.keys(info.Runtimes as object).sort() : [];
  return {
    reachable: true,
    serverVersion,
    rootless: security.some(s => /(^|,)name=rootless(,|$)/.test(s)),
    runtimes,
    defaultRuntime: typeof info.DefaultRuntime === 'string' ? info.DefaultRuntime : undefined,
    operatingSystem: typeof info.OperatingSystem === 'string' ? info.OperatingSystem : undefined,
  };
}

/** `sysbox-runc --version`: a block with "edition: Community Edition (CE)" and "version: 0.7.1". */
export function parseSysboxVersion(out: string): string | undefined {
  return /^\s*version:\s*v?([0-9][^\s]*)/im.exec(out)?.[1];
}

/** `runsc --version`: "runsc version release-20241217.0". */
export function parseRunscVersion(out: string): string | undefined {
  return /runsc version\s+(\S+)/i.exec(out)?.[1];
}

/** `limactl --version`: "limactl version 1.0.3". */
export function parseLimaVersion(out: string): string | undefined {
  return /limactl version\s+v?([0-9]\S*)/i.exec(out)?.[1];
}

/**
 * `wsl --version` (Store WSL only; labels are localized, so match by position): first line has the WSL version,
 * the second the kernel. Inbox WSL doesn't know `--version` and prints usage text instead.
 */
export function parseWslVersion(out: string): { wsl: string; kernel?: string } | undefined {
  const lines = out.split('\n').map(l => l.trim()).filter(Boolean);
  const num = (l?: string) => l ? /(\d+\.\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?)/.exec(l)?.[1] : undefined;
  const wsl = num(lines[0]);
  if (!wsl || /usage|--install/i.test(lines[0])) return undefined;
  return { wsl, kernel: num(lines[1]) };
}

export interface WslDistro { name: string; state: string; version: 1 | 2; isDefault: boolean }
/**
 * `wsl --list --verbose`:
 *     NAME            STATE           VERSION
 *   * Ubuntu-24.04    Stopped         2
 *     docker-desktop  Running         2
 * Listing doesn't start the WSL VM. With no distributions it prints a message (and exits non-zero) instead.
 */
export function parseWslList(out: string): WslDistro[] {
  const distros: WslDistro[] = [];
  const lines = out.split('\n');
  const header = lines.findIndex(l => /\bNAME\b/.test(l) && /\bVERSION\b/.test(l));
  if (header < 0) return distros;
  for (const line of lines.slice(header + 1)) {
    const m = /^\s*(\*)?\s*(\S(?:.*?\S)?)\s+(\S+)\s+([12])\s*$/.exec(line);
    if (m) distros.push({ name: m[2], state: m[3], version: Number(m[4]) as 1 | 2, isDefault: !!m[1] });
  }
  return distros;
}

/** /proc/cpuinfo: Intel VT-x is "vmx", AMD-V is "svm". Hypervisors may hide both from guests. */
export function parseCpuVirtFlags(cpuinfo: string): { vmx: boolean; svm: boolean } {
  const flags = new Set(cpuinfo.split('\n').filter(l => /^(flags|Features)\s*:/.test(l)).flatMap(l => l.split(':')[1].trim().split(/\s+/)));
  return { vmx: flags.has('vmx'), svm: flags.has('svm') };
}

export interface WindowsVirt { firmwareEnabled?: boolean; hypervisorPresent?: boolean; vmMonitorMode?: boolean; slat?: boolean }
/** JSON from the PowerShell probe in detect.ts (Win32_Processor + Win32_ComputerSystem). */
export function parseWindowsVirt(out: string): WindowsVirt | undefined {
  const start = out.indexOf('{');
  if (start < 0) return undefined;
  try {
    const j = JSON.parse(out.slice(start)) as Record<string, unknown>;
    const b = (v: unknown) => typeof v === 'boolean' ? v : undefined;
    return { firmwareEnabled: b(j.VirtualizationFirmwareEnabled), hypervisorPresent: b(j.HypervisorPresent), vmMonitorMode: b(j.VMMonitorModeExtensions), slat: b(j.SecondLevelAddressTranslationExtensions) };
  } catch { return undefined; }
}

export function parseOsRelease(text: string): { id?: string; idLike: string[]; prettyName?: string } {
  const get = (key: string) => new RegExp(`^${key}=("?)(.*)\\1\\s*$`, 'm').exec(text)?.[2];
  return { id: get('ID'), idLike: (get('ID_LIKE') ?? '').split(/\s+/).filter(Boolean), prettyName: get('PRETTY_NAME') };
}

/** `os.release()` on Windows is "10.0.<build>"; Windows 11 is build 22000+. */
export function windowsBuild(release: string): number | undefined {
  const m = /^\d+\.\d+\.(\d+)/.exec(release);
  return m ? Number(m[1]) : undefined;
}

/** Largest subordinate ID range for `user` in /etc/subuid or /etc/subgid ("josh:100000:65536"). */
export function subIdRange(text: string, user: string): number {
  let best = 0;
  for (const line of text.split('\n')) {
    const [name, , count] = line.trim().split(':');
    if (name === user && Number(count) > best) best = Number(count);
  }
  return best;
}

/** Members of `group` in /etc/group ("docker:x:998:josh,ana"). */
export function groupMembers(text: string, group: string): string[] {
  const line = text.split('\n').find(l => l.startsWith(`${group}:`));
  return line?.split(':')[3]?.split(',').map(s => s.trim()).filter(Boolean) ?? [];
}

/** `limactl list --json`: one JSON object per line (older Lima: one array). */
export function parseLimaList(out: string): { name: string; status: string }[] {
  const items: unknown[] = [];
  const text = out.trim();
  if (text.startsWith('[')) { try { items.push(...JSON.parse(text)); } catch { /* fall through */ } }
  else for (const line of text.split('\n')) { try { items.push(JSON.parse(line)); } catch { /* skip noise */ } }
  return items.flatMap(i => i && typeof i === 'object' && typeof (i as { name?: unknown }).name === 'string'
    ? [{ name: (i as { name: string }).name, status: String((i as { status?: unknown }).status ?? '') }] : []);
}

/** "6.8.0-45-generic" → "6.8.0". */
export function kernelVersion(release: string): string {
  return /^(\d+\.\d+(?:\.\d+)?)/.exec(release)?.[1] ?? '0';
}

/** macOS chip from `sysctl -n machdep.cpu.brand_string` ("Apple M3 Pro"); undefined on Intel. */
export function appleChipGeneration(brand: string): number | undefined {
  const m = /Apple M(\d+)/i.exec(brand);
  return m ? Number(m[1]) : undefined;
}
