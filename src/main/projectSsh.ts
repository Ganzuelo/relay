import type { McpConnectionInput, ProjectInput, SshHostKey } from '../shared/types';
import { quote, runSsh, sshServerSchema } from './ssh';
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

/** Saves a new server's confirmed host key; refuses once the server is known, so a changed key is never replaced. */
export async function trustSshServer(serverInput: unknown, fingerprint: unknown) {
  const server = sshServerSchema.parse(serverInput);
  if (typeof fingerprint !== 'string' || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)) throw new Error('Invalid host key fingerprint.');
  const probe = await runSsh(server, { command: 'true', timeoutMs: 20000 }, AbortSignal.timeout(30000));
  if (probe.exitCode === 0) return;
  if (!isUnknownHostKey(probe.stderr)) throw failure(probe.stderr);
  await trustHostKey(server, fingerprint);
}
