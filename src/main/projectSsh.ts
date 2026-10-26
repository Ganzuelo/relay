import fs from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import type { AppState, McpConnectionInput, ProjectInput, RemoteFolderListing, SshHostKey, SshServerChoice } from '../shared/types';
import { quote, runSsh, sshServerSchema, type SshServer } from './ssh';
import { isUnknownHostKey, scanHostKeys, trustHostKey } from './sshHostKeys';
import type { ProjectService } from './projects';
import type { ConnectionService } from './connections';

/** One user action owns both records. Saving never contacts the server. */
export async function createSshProject(projects: ProjectService, connections: ConnectionService, input: ProjectInput, server: NonNullable<McpConnectionInput['ssh']>) {
  const connection = await connections.save({ name: input.name, transport: 'ssh', ssh: server, enabled: true });
  try { return await projects.save({ ...input, location: { type: 'ssh', connectionId: connection.id } }); }
  catch (error) { await connections.remove(connection.id); throw error; }
}

export async function removeProjectWithConnection(projects: ProjectService, connections: ConnectionService, id: string) {
  projects.assertRemovable(id);
  const project = projects.get(id);
  if (project.location?.type === 'ssh') await connections.remove(project.location.connectionId);
  projects.remove(id);
}

type ConfigHost = { alias: string; hostname?: string; user?: string };

/** Concrete Host aliases from an ssh_config file, with each block's HostName and User; wildcard patterns are left out.
 *  Each Include records how many hosts came before it, since ssh reads included files in place. */
export function parseSshConfigHosts(text: string): { hosts: ConfigHost[]; includes: { at: number; pattern: string }[] } {
  const hosts: ConfigHost[] = [], includes: { at: number; pattern: string }[] = [];
  let block: ConfigHost[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const match = raw.trim().match(/^([A-Za-z]+)\s*(?:=\s*|\s+)(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase(), value = match[2].replace(/\s+#.*$/, '').trim();
    if (key === 'host') {
      block = value.split(/\s+/).map(a => a.replace(/^"|"$/g, '')).filter(a => !/[*?!]/.test(a) && sshServerSchema.shape.host.safeParse(a).success).map(alias => ({ alias }));
      hosts.push(...block);
    } else if (key === 'match') block = [];
    else if (key === 'include') includes.push(...value.split(/\s+/).map(pattern => ({ at: hosts.length, pattern })));
    else if (key === 'hostname') block.forEach(h => { h.hostname ??= value; });
    else if (key === 'user') block.forEach(h => { h.user ??= value; });
  }
  return { hosts, includes };
}

/** Reads ~/.ssh/config and the files it Includes (a `*` is allowed in the last path segment). */
async function configHosts(file = path.join(homedir(), '.ssh', 'config'), depth = 0): Promise<ConfigHost[]> {
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  const { hosts, includes } = parseSshConfigHosts(text);
  if (depth >= 4) return hosts;
  for (const { at, pattern } of includes.reverse()) {
    const full = pattern.startsWith('~/') ? path.join(homedir(), pattern.slice(2)) : path.isAbsolute(pattern) ? pattern : path.join(homedir(), '.ssh', pattern);
    const dir = path.dirname(full), name = path.basename(full);
    const files = name.includes('*')
      ? (await fs.readdir(dir).catch(() => [])).filter(f => new RegExp('^' + name.split('*').map(p => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(f)).sort().map(f => path.join(dir, f))
      : [full];
    const included: ConfigHost[] = [];
    for (const f of files) included.push(...await configHosts(f, depth + 1));
    hosts.splice(at, 0, ...included);
  }
  return hosts;
}

const serverKey = (s: SshServer) => JSON.stringify([s.host.toLowerCase(), s.username ?? '', s.port ?? '', s.identityFile ?? '']);
export const serverLabel = (s: SshServer) => (s.username ? s.username + '@' : '') + s.host + (s.port ? ':' + s.port : '');

/** Servers to offer when adding a remote project. Each project keeps its own connection; this only saves retyping. */
export async function listSshServers(state: AppState): Promise<SshServerChoice[]> {
  const choices = new Map<string, SshServerChoice & { projects: string[] }>();
  const remote = (state.projects ?? []).filter(p => p.location?.type === 'ssh').sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  for (const project of remote) {
    const parsed = sshServerSchema.safeParse(state.mcpConnections.find(c => c.id === project.location!.connectionId)?.ssh);
    if (!parsed.success) continue;
    const key = serverKey(parsed.data);
    const choice = choices.get(key) ?? { server: parsed.data, source: 'project' as const, label: serverLabel(parsed.data), detail: '', projects: [] };
    choice.projects.push(project.name);
    choices.set(key, choice);
  }
  for (const host of await configHosts()) {
    const server = { host: host.alias };
    if (choices.has(serverKey(server))) continue;
    const target = host.hostname && host.hostname !== host.alias ? (host.user ? host.user + '@' : '') + host.hostname : host.user ? host.user + '@' + host.alias : '';
    choices.set(serverKey(server), { server, source: 'config', label: host.alias, detail: target ? target + ' · SSH config' : 'SSH config', projects: [] });
  }
  return [...choices.values()].map(({ projects, ...choice }) => choice.source === 'config' ? choice : {
    ...choice, detail: projects.length > 2 ? `Used by ${projects.slice(0, 2).join(', ')} and ${projects.length - 2} more` : `Used by ${projects.join(' and ')}`,
  });
}

const folderError = 'Enter a remote folder, such as ~/projects/app or /srv/app.';
const failure = (stderr: string) => new Error(stderr.trim().slice(0, 400) || 'Could not connect to the SSH server.');

/** Connects once before a remote project is saved: a new server comes back for the user to confirm, and the
 *  folder (absolute or ~/…) comes back as the absolute path the server resolved it to. */
export async function checkSshProject(serverInput: unknown, folderInput: unknown, signal = AbortSignal.timeout(30000)): Promise<{ path: string } | { hostKey: { host: string; keys: SshHostKey[] } }> {
  const server = sshServerSchema.parse(serverInput);
  const folder = typeof folderInput === 'string' ? folderInput.trim().replace(/(.)\/+$/, '$1') : '';
  if (!/^(\/|~\/|~$)/.test(folder) || /[\x00-\x1f]/.test(folder) || folder.length > 2048) throw new Error(folderError);
  const target = folder === '~' ? '"$HOME"' : folder.startsWith('~/') ? `"$HOME"/${quote(folder.slice(2))}` : quote(folder);
  // A missing folder usually exists under another case or in the home folder (/Projects/app for ~/projects/app):
  // look for the same path ignoring case, shallowly, under ~ and, for absolute paths, under /.
  const rel = folder.replace(/^~\/?|^\//, ''), depth = rel.split('/').length;
  const find = (base: string, pattern: string) => `find ${base} -mindepth ${depth} -maxdepth ${depth} -type d -ipath ${pattern} -print -quit 2>/dev/null`;
  const suggest = !rel || /[*?[\]\\]/.test(rel) ? '' : [
    depth <= 4 ? `${find('"$HOME"', `"$HOME"/${quote(rel)}`)} | sed "s|^$HOME|~|"` : '',
    folder.startsWith('/') && depth <= 3 ? find('/', quote('/' + rel)) : '',
  ].filter(Boolean).map(cmd => `${cmd} | sed 's/^/RELAY_SUGGEST /'; `).join('');
  const command = `if cd -- ${target} 2>/dev/null; then pwd -P; else ${suggest}exit 3; fi`;
  const result = await runSsh(server, { command, timeoutMs: 20000 }, signal);
  if (result.exitCode === 3) {
    const match = result.stdout.split(/\r?\n/).find(line => line.startsWith('RELAY_SUGGEST '))?.slice(14).trim();
    throw new Error(`The folder ${folder} doesn't exist on the server.` + (match && match !== folder ? ` Did you mean ${match}?` : ''));
  }
  if (result.exitCode !== 0) {
    if (isUnknownHostKey(result.stderr)) return { hostKey: await scanHostKeys(server) };
    throw failure(result.stderr);
  }
  const resolved = result.stdout.trim().split(/\r?\n/).pop() ?? '';
  if (!resolved.startsWith('/')) throw new Error('The server did not report the folder location.');
  return { path: resolved };
}

const FOLDER_LIMIT = 500;
/** One level of folders for the remote folder browser. Hidden folders are left out; symlinks to folders are listed. */
export async function browseSshFolder(serverInput: unknown, folderInput: unknown, signal = AbortSignal.timeout(30000)): Promise<RemoteFolderListing | { hostKey: { host: string; keys: SshHostKey[] } }> {
  const server = sshServerSchema.parse(serverInput);
  const folder = typeof folderInput === 'string' && folderInput.trim() ? folderInput.trim() : '~';
  if (!/^(\/|~\/|~$)/.test(folder) || /[\x00-\x1f]/.test(folder) || folder.length > 2048) throw new Error(folderError);
  const target = folder === '~' ? '"$HOME"' : folder.startsWith('~/') ? `"$HOME"/${quote(folder.slice(2))}` : quote(folder);
  // Prints the resolved folder and resolved $HOME, then one line per subfolder: G for a Git repository, D otherwise.
  const command = `cd -- ${target} 2>/dev/null || exit 3; pwd -P; (cd -- "$HOME" 2>/dev/null && pwd -P) || printf '%s\\n' "$HOME"; ` +
    `for d in *; do [ -d "$d" ] || continue; if [ -e "$d/.git" ]; then printf 'G %s\\n' "$d"; else printf 'D %s\\n' "$d"; fi; done | head -n ${FOLDER_LIMIT + 1}`;
  const result = await runSsh(server, { command, timeoutMs: 20000 }, signal);
  if (result.exitCode === 3) throw new Error(`The folder ${folder} doesn't exist on the server, or you can't open it.`);
  if (result.exitCode !== 0) {
    if (isUnknownHostKey(result.stderr)) return { hostKey: await scanHostKeys(server) };
    throw failure(result.stderr);
  }
  const [resolved = '', home = '', ...lines] = result.stdout.split('\n');
  if (!resolved.startsWith('/')) throw new Error('The server did not report the folder location.');
  const folders = lines.filter(line => /^[GD] ./.test(line)).map(line => ({ name: line.slice(2), git: line[0] === 'G' }));
  return { path: resolved, home: home.startsWith('/') ? home : '', folders: folders.slice(0, FOLDER_LIMIT).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })), truncated: folders.length > FOLDER_LIMIT };
}

/** Saves a new server's confirmed host key; refuses once the server is known, so a changed key is never replaced. */
export async function trustSshServer(serverInput: unknown, fingerprint: unknown) {
  const server = sshServerSchema.parse(serverInput);
  if (typeof fingerprint !== 'string' || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)) throw new Error('Invalid host key fingerprint.');
  const probe = await runSsh(server, { command: 'true', timeoutMs: 20000 }, AbortSignal.timeout(30000));
  if (probe.exitCode === 0) return;
  if (!isUnknownHostKey(probe.stderr)) throw failure(probe.stderr);
  await trustHostKey(server, fingerprint);
}
