import { execFile } from 'node:child_process';
import fs from 'node:fs';

export type CommandOutcome =
  | { kind: 'ok'; stdout: string; stderr: string }
  /** Ran but exited non-zero. Many probes still print useful output (e.g. `docker info` with the daemon down). */
  | { kind: 'failed'; code: number | null; stdout: string; stderr: string }
  | { kind: 'not-found' }
  | { kind: 'timeout' }
  | { kind: 'spawn-error'; message: string };

/** Read-only probes only. Detection never writes, starts services or asks for elevation. */
export interface ProbeHost {
  platform: NodeJS.Platform;
  arch: string;
  /** `os.release()`: kernel version on Linux/macOS, "10.0.<build>" on Windows. */
  release: string;
  run(command: string, args: string[], timeoutMs?: number): Promise<CommandOutcome>;
  exists(path: string): boolean;
  /** Readable and writable by this user (e.g. /dev/kvm group membership). */
  accessible(path: string): boolean;
  readFile(path: string): string | undefined;
}

export const PROBE_TIMEOUT_MS = 6000;

/** wsl.exe answers in UTF-16LE unless WSL_UTF8=1 (newer builds only), so sniff for NUL bytes. */
export function decodeOutput(buf: Buffer): string {
  if (!buf.length) return '';
  let start = 0;
  let utf16 = false;
  if (buf[0] === 0xff && buf[1] === 0xfe) { utf16 = true; start = 2; }
  else if (buf.length >= 4) {
    let nulAtOdd = 0;
    const sample = Math.min(buf.length, 200);
    for (let i = 1; i < sample; i += 2) if (buf[i] === 0) nulAtOdd++;
    utf16 = nulAtOdd >= Math.floor(sample / 2) * 0.6;
  }
  return (utf16 ? buf.subarray(start).toString('utf16le') : buf.toString('utf8')).replace(/\0/g, '').replace(/\r\n?/g, '\n');
}

export function runCommand(command: string, args: string[], timeoutMs = PROBE_TIMEOUT_MS): Promise<CommandOutcome> {
  return new Promise(resolve => {
    try {
      execFile(command, args, {
        timeout: timeoutMs, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 2 << 20, encoding: 'buffer', shell: false,
        env: { ...process.env, LC_ALL: 'C', LANG: 'C', WSL_UTF8: '1', DOCKER_CLI_HINTS: 'false' },
      }, (error, stdoutBuf, stderrBuf) => {
        const stdout = decodeOutput(stdoutBuf), stderr = decodeOutput(stderrBuf);
        if (!error) return resolve({ kind: 'ok', stdout, stderr });
        const e = error as NodeJS.ErrnoException & { killed?: boolean; code?: string | number };
        if (e.code === 'ENOENT') return resolve({ kind: 'not-found' });
        if (e.killed) return resolve({ kind: 'timeout' });
        if (typeof e.code === 'number') return resolve({ kind: 'failed', code: e.code, stdout, stderr });
        if (typeof e.code === 'string') return resolve({ kind: 'spawn-error', message: `${e.code}: ${e.message}` });
        resolve({ kind: 'failed', code: null, stdout, stderr });
      });
    } catch (e) {
      resolve({ kind: 'spawn-error', message: e instanceof Error ? e.message : String(e) });
    }
  });
}

export function systemProbeHost(platform: NodeJS.Platform, arch: string, release: string): ProbeHost {
  return {
    platform, arch, release,
    run: runCommand,
    exists: p => fs.existsSync(p),
    accessible: p => { try { fs.accessSync(p, fs.constants.R_OK | fs.constants.W_OK); return true; } catch { return false; } },
    readFile: p => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } },
  };
}
