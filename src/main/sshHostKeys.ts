import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import type { SshHostKey } from '../shared/types';
import { sshEnv, sshServerSchema, type SshServer } from './ssh';

// First-connection trust, like OpenSSH's interactive "Are you sure you want to continue connecting?" prompt:
// Relay scans the server's keys, shows the fingerprint, and writes only the key the user confirmed to known_hosts.

export { isUnknownHostKey } from '../shared/sshHostKey';

function capture(exe: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env: sshEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.once('error', e => { clearTimeout(timer); reject(new Error(e.message.includes('ENOENT') ? `${exe} was not found. Install the OpenSSH client on this computer.` : `Could not start ${exe}.`)); });
    child.once('close', code => { clearTimeout(timer); resolve({ stdout, stderr, code }); });
  });
}

interface ResolvedHost { hostname: string; port: number; alias?: string; knownHostsFile: string; hash: boolean }
/** Applies ~/.ssh/config (HostName, Port, HostKeyAlias, UserKnownHostsFile) the way ssh itself will. */
async function resolveHost(server: SshServer): Promise<ResolvedHost> {
  const clean = sshServerSchema.parse(server);
  const args = ['-G', ...(clean.port ? ['-p', String(clean.port)] : []), ...(clean.username ? ['-l', clean.username] : []), '--', clean.host];
  const { stdout, code } = await capture('ssh', args, 10000);
  const config = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) { const i = line.indexOf(' '); if (i > 0) config.set(line.slice(0, i).toLowerCase(), line.slice(i + 1).trim()); }
  if (code !== 0 || !config.get('hostname')) throw new Error('Could not read the SSH settings for this server.');
  const file = (config.get('userknownhostsfile') ?? '~/.ssh/known_hosts').split(/\s+/)[0];
  return {
    hostname: config.get('hostname')!, port: Number(config.get('port') ?? 22), alias: config.get('hostkeyalias'),
    knownHostsFile: file.startsWith('~/') ? path.join(homedir(), file.slice(2)) : file, hash: config.get('hashknownhosts') === 'yes',
  };
}

export const keyFingerprint = (blob: string) => 'SHA256:' + createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '');
const KEY_ORDER = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'];
const KEY_LABEL: Record<string, string> = { 'ssh-ed25519': 'ED25519', 'ssh-rsa': 'RSA' };

/** Parses ssh-keyscan output into keys, strongest type first. */
export function parseKeyscan(output: string): (SshHostKey & { blob: string })[] {
  const keys = output.split(/\r?\n/).flatMap(line => {
    const [, type, blob] = line.trim().split(/\s+/);
    return line.startsWith('#') || !/^(ssh-|ecdsa-|sk-)[a-z0-9@.-]+$/.test(type ?? '') || !/^[A-Za-z0-9+/]+=*$/.test(blob ?? '') ? [] : [{ type, label: KEY_LABEL[type] ?? (type.startsWith('ecdsa') ? 'ECDSA' : type), fingerprint: keyFingerprint(blob), blob }];
  });
  return keys.sort((a, b) => (KEY_ORDER.indexOf(a.type) + 1 || 99) - (KEY_ORDER.indexOf(b.type) + 1 || 99));
}

/** The known_hosts line ssh will look up: `host`, `[host]:port`, or the HostKeyAlias, hashed when HashKnownHosts is on. */
export function knownHostsLine(host: { hostname: string; port: number; alias?: string; hash: boolean }, key: { type: string; blob: string }, salt = randomBytes(20)) {
  const name = host.alias ?? (host.port === 22 ? host.hostname : `[${host.hostname}]:${host.port}`);
  const entry = host.hash ? `|1|${salt.toString('base64')}|${createHmac('sha1', salt).update(name).digest('base64')}` : name;
  return `${entry} ${key.type} ${key.blob}`;
}

async function scan(server: SshServer) {
  const host = await resolveHost(server);
  const { stdout } = await capture('ssh-keyscan', ['-T', '10', '-p', String(host.port), '-t', 'ed25519,ecdsa,rsa', '--', host.hostname], 20000);
  const keys = parseKeyscan(stdout);
  if (!keys.length) throw new Error(`Could not reach ${host.hostname} on port ${host.port} to read its host key.`);
  return { host, keys };
}

export async function scanHostKeys(server: SshServer): Promise<{ host: string; keys: SshHostKey[] }> {
  const { host, keys } = await scan(server);
  return { host: host.port === 22 ? host.hostname : `${host.hostname}:${host.port}`, keys: keys.map(({ type, label, fingerprint }) => ({ type, label, fingerprint })) };
}

/** Rescans and saves the key only if it still matches the fingerprint the user confirmed. */
export async function trustHostKey(server: SshServer, fingerprint: string) {
  const { host, keys } = await scan(server);
  const key = keys.find(k => k.fingerprint === fingerprint);
  if (!key) throw new Error('The server presented a different host key than the one you confirmed. Check the fingerprint again before trusting it.');
  await fs.mkdir(path.dirname(host.knownHostsFile), { recursive: true, mode: 0o700 });
  const existing = await fs.readFile(host.knownHostsFile, 'utf8').catch(() => '');
  await fs.appendFile(host.knownHostsFile, (existing && !existing.endsWith('\n') ? '\n' : '') + knownHostsLine(host, key) + '\n', { mode: 0o600 });
}
