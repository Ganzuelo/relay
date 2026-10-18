import path from 'node:path';
import type { SandboxElevation, SandboxErrorCode, SandboxPlatform } from '../../../shared/sandbox';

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

/** Turns an elevated command's exit into an error code and sentence (the user declining is the common case). */
export function elevationFailure(platform: SandboxPlatform, code: number | null, stderr: string): { code: SandboxErrorCode; message: string } | undefined {
  if (platform === 'linux' && code === 126) return { code: 'ELEVATION_DENIED', message: 'You dismissed the permission prompt. Nothing was changed.' };
  if (platform === 'linux' && code === 127) return { code: 'ELEVATION_UNAVAILABLE', message: 'Linux didn\'t grant administrator rights (no polkit authentication agent, or not authorized).' };
  if (platform === 'win32' && (code === 1223 || /canceled by the user|cancelled by the user/i.test(stderr))) return { code: 'ELEVATION_DENIED', message: 'You declined the Windows permission prompt. Nothing was changed.' };
  if (platform === 'darwin' && /User cancell?ed|\(-128\)/i.test(stderr)) return { code: 'ELEVATION_DENIED', message: 'You cancelled the administrator prompt. Nothing was changed.' };
  return undefined;
}
