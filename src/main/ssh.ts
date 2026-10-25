import { spawn } from 'node:child_process';
import path from 'node:path';
import { homedir } from 'node:os';
import { z } from 'zod';
import type { McpToolInfo } from '../shared/types';

export const sshServerSchema = z.object({
  host: z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/, 'Enter a hostname, IP address, or SSH config alias.'),
  username: z.string().trim().max(128).regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/, 'Enter a valid SSH username.').optional(),
  port: z.number().int().min(1).max(65535).optional(),
  identityFile: z.string().trim().min(1).max(2048).refine(s => !/[\x00-\x1f]/.test(s) && (path.isAbsolute(s) || s.startsWith('~/')), 'Use an absolute local key path or ~/…').optional(),
});
export type SshServer = z.infer<typeof sshServerSchema>;
export const sshCommandSchema = z.object({
  command: z.string().min(1).max(24000).refine(s => s.trim().length > 0, 'Enter a command.').refine(s => !s.includes('\0'), 'Command contains a null byte.'),
  cwd: z.string().max(2048).refine(s => !s.includes('\0'), 'Folder contains a null byte.').optional(),
  timeoutMs: z.number().int().min(1000).max(300000).default(60000),
}).strict();
export const SSH_TOOLS: McpToolInfo[] = [{
  name: 'ssh_exec', readOnlyHint: false,
  description: 'Run a shell command on this saved SSH server. Requires approval for every command. Commands run in independent shells; use cwd to select a remote folder. Cancellation stops the local SSH connection; remote processes may continue. Never retry a write without checking its result.',
  inputSchema: { type: 'object', properties: {
    command: { type: 'string', minLength: 1, maxLength: 24000, description: 'Remote POSIX shell command.' },
    cwd: { type: 'string', description: 'Optional remote working directory (literal path).' },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: 300000, default: 60000 },
  }, required: ['command'], additionalProperties: false },
}];
export const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
export function sshArguments(server: SshServer, command: string, cwd?: string): string[] {
  const clean = sshServerSchema.parse(server);
  const args = ['-T', '-n', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ConnectTimeout=15', '-o', 'ConnectionAttempts=1', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2',
    '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no',
    '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'RemoteCommand=none'];
  if (clean.port) args.push('-p', String(clean.port));
  if (clean.username) args.push('-l', clean.username);
  if (clean.identityFile) args.push('-o', 'IdentitiesOnly=yes', '-i', clean.identityFile.startsWith('~/') ? path.join(homedir(), clean.identityFile.slice(2)) : clean.identityFile);
  const script = cwd ? `cd -- ${quote(cwd)} &&\n${command}` : command;
  return [...args, '--', clean.host, `sh -c ${quote(script)}`];
}
// Keep app/provider tokens out of the SSH process, including user-configured SendEnv rules.
const ALLOWED_ENV = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SSH_AUTH_SOCK', 'SYSTEMROOT', 'WINDIR', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE']);
export const sshEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key, value]) => ALLOWED_ENV.has(key.toUpperCase()) && value !== undefined));
export interface SshResult { stdout: string; stderr: string; exitCode: number | null; truncated: boolean }
/** Native OpenSSH owns authentication. Key contents and passwords never enter Relay. */
export function runSsh(server: SshServer, input: unknown, signal: AbortSignal): Promise<SshResult> {
  const { command, cwd, timeoutMs } = sshCommandSchema.parse(input);
  signal.throwIfAborted();
  const args = sshArguments(server, command, cwd);
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', args, { env: sshEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
    const limit = 256 * 1024;
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let size = 0, truncated = false, failure: Error | undefined, killTimer: NodeJS.Timeout | undefined;
    const stop = (error: Error) => {
      failure ??= error;
      child.kill('SIGTERM');
      killTimer ??= setTimeout(() => child.kill('SIGKILL'), 1000);
    };
    const abort = () => stop(new Error('SSH command cancelled. Remote processes may still be running; check before retrying.'));
    const timer = setTimeout(() => stop(new Error('SSH command timed out. Remote processes may still be running; check before retrying.')), timeoutMs);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    const collect = (chunks: Buffer[], data: Buffer) => {
      const keep = Math.min(data.length, limit - size);
      if (keep > 0) { chunks.push(data.subarray(0, keep)); size += keep; }
      if (keep < data.length) truncated = true;
    };
    child.stdout.on('data', data => collect(stdout, data));
    child.stderr.on('data', data => collect(stderr, data));
    const cleanup = () => { clearTimeout(timer); clearTimeout(killTimer); signal.removeEventListener('abort', abort); };
    child.once('error', error => { cleanup(); reject(new Error(error.message.includes('ENOENT') ? 'OpenSSH was not found. Install the SSH client on this computer.' : 'Could not start the SSH client.')); });
    child.once('close', code => {
      cleanup();
      if (failure) reject(failure);
      else resolve({ stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), exitCode: code, truncated });
    });
  });
}
