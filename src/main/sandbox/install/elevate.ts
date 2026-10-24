import path from 'node:path';
import type { SandboxElevation, SandboxErrorCode, SandboxPlatform } from '../../../shared/sandbox';
import type { CommandOutcome } from '../exec';

export const elevationFor = (platform: SandboxPlatform): SandboxElevation | null =>
  platform === 'linux' ? 'pkexec' : platform === 'win32' ? 'uac' : platform === 'darwin' ? 'macos-admin' : null;

export interface ElevatedCommand {
  argv: string[];
  /** Elevated Windows processes can't share our pipes, so their output goes to a file Relay tails. */
  logFile?: string;
}

export const shQuote = (s: string) => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
export const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const appleScriptString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** CreateProcess limit (32,767 UTF-16 units), with room for the quoting Windows adds around arguments. */
export const MAX_WINDOWS_COMMAND_LINE = 32_000;
/** The command-line length Windows sees for `argv` (each argument quoted, inner quotes escaped). */
export const windowsCommandLineLength = (argv: string[]) => argv.reduce((n, a) => n + a.length + 3 + (a.match(/"/g)?.length ?? 0), 0);
/** PowerShell's -EncodedCommand takes base64 of the UTF-16LE script. */
export const encodePowerShell = (script: string) => Buffer.from(script, 'utf16le').toString('base64');

/**
 * Wraps `argv` so the OS asks for permission with its own dialog:
 * - Linux: pkexec (polkit's graphical agent). Exit 126 = dismissed, 127 = no agent or not authorized.
 * - Windows: UAC via Start-Process -Verb RunAs (ShellExecute "runas"). The elevated PowerShell gets its command with
 *   -EncodedCommand, so there's no script file anyone could swap and no execution-policy bypass. Its output goes to a
 *   log in `privateDir`, which the caller has created with a random name and locked to this user and SYSTEM.
 * - macOS: the standard administrator prompt via `do shell script … with administrator privileges`.
 */
export function elevate(platform: SandboxPlatform, argv: string[], privateDir: string): ElevatedCommand {
  switch (platform) {
    case 'linux':
      return { argv: ['pkexec', ...argv] };
    case 'win32': {
      const logFile = path.join(privateDir, 'output.log');
      const [exe, ...args] = argv;
      const inner = `& ${psQuote(exe)} ${args.map(psQuote).join(' ')} *>&1 | ForEach-Object { "$_" } | Out-File -LiteralPath ${psQuote(logFile)} -Append -Encoding utf8; exit $LASTEXITCODE`;
      const launcher = `$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encodePowerShell(inner)}'; exit $p.ExitCode`;
      const wrapped = ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', launcher];
      if (windowsCommandLineLength(wrapped) > MAX_WINDOWS_COMMAND_LINE) {
        throw new Error(`The elevated command is too long for Windows (${windowsCommandLineLength(wrapped)} characters; the limit is ${MAX_WINDOWS_COMMAND_LINE}).`);
      }
      return { argv: wrapped, logFile };
    }
    case 'darwin':
      return { argv: ['osascript', '-e', `do shell script ${appleScriptString(argv.map(shQuote).join(' ') + ' 2>&1')} with administrator privileges`] };
    case 'other':
      throw new Error('Relay can\'t ask for administrator rights on this operating system.');
    default: { const never: never = platform; throw new Error(`Unknown platform ${never}`); }
  }
}

type Run = (command: string, args: string[]) => Promise<CommandOutcome>;

/** `whoami /user /fo csv /nh` → `"pc\josh","S-1-5-21-…"`. */
export function parseWhoamiSid(out: string): string | undefined {
  return /"(S-1-[\d-]+)"\s*$/m.exec(out.trim())?.[1];
}

/** Windows: limits `dir` to the current user and SYSTEM (no inherited entries), so nobody else can plant or read files. */
export async function lockDownWindowsDir(dir: string, run: Run): Promise<void> {
  const who = await run('whoami', ['/user', '/fo', 'csv', '/nh']);
  const sid = who.kind === 'ok' ? parseWhoamiSid(who.stdout) : undefined;
  if (!sid) throw new Error('Couldn\'t read your Windows account\'s security ID.');
  const acl = await run('icacls', [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F']);
  if (acl.kind !== 'ok') throw new Error(`Couldn't restrict access to Relay's temporary folder (icacls ${acl.kind === 'failed' ? `exited with code ${acl.code}` : acl.kind}).`);
}

/** Turns an elevated command's exit into an error code and sentence (the user declining is the common case). */
export function elevationFailure(platform: SandboxPlatform, code: number | null, stderr: string): { code: SandboxErrorCode; message: string } | undefined {
  if (platform === 'linux' && code === 126) return { code: 'ELEVATION_DENIED', message: 'You dismissed the permission prompt. Nothing was changed.' };
  if (platform === 'linux' && code === 127) return { code: 'ELEVATION_UNAVAILABLE', message: 'Linux didn\'t grant administrator rights (no polkit authentication agent, or not authorized).' };
  if (platform === 'win32' && (code === 1223 || /canceled by the user|cancelled by the user/i.test(stderr))) return { code: 'ELEVATION_DENIED', message: 'You declined the Windows permission prompt. Nothing was changed.' };
  if (platform === 'darwin' && /User cancell?ed|\(-128\)/i.test(stderr)) return { code: 'ELEVATION_DENIED', message: 'You cancelled the administrator prompt. Nothing was changed.' };
  return undefined;
}
