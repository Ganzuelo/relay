/** `host` or `user@host`, as typed in the SSH connection form. */
export function parseSshHostname(value: string): { host: string; username?: string } | { error: string } {
  const text = value.trim();
  if (!text) return { error: 'Enter a hostname.' };
  const at = text.indexOf('@');
  if (at === -1) return { host: text };
  if (at === 0 || at !== text.lastIndexOf('@') || at === text.length - 1) return { error: 'Use host.com or user@host.com.' };
  return { username: text.slice(0, at), host: text.slice(at + 1) };
}

/** The hostname field for a saved connection: `user@host` when a username was stored. */
export function sshHostname(server: { host: string; username?: string }): string {
  return server.username ? `${server.username}@${server.host}` : server.host;
}

/** `user@host:port`, for lists. */
export function sshConnectionLabel(server: { host: string; username?: string; port?: number }): string {
  return `${server.username ? server.username + '@' : ''}${server.host}${server.port ? ':' + server.port : ''}`;
}

/** Drops empty optional fields so a saved connection matches the SSH server schema. */
export function sshServerFromConnection(server: { host: string; username?: string; port?: number; identityFile?: string }): { host: string; username?: string; port?: number; identityFile?: string } {
  return {
    host: server.host,
    ...(server.username ? { username: server.username } : {}),
    ...(server.port ? { port: server.port } : {}),
    ...(server.identityFile ? { identityFile: server.identityFile } : {}),
  };
}
