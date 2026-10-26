import { randomUUID } from 'node:crypto';
import { z, ZodError } from 'zod';
import type { SshConnection } from '../shared/types';
import { parseSshHostname } from '../shared/sshConnection';
import { sshServerSchema } from './ssh';

const inputSchema = z.object({
  displayName: z.string(),
  hostname: z.string(),
  port: z.number().int().min(1).max(65535).optional(),
  identityFile: z.string().optional(),
});

function message(error: unknown): never {
  if (error instanceof ZodError) throw new Error(error.issues[0]?.message || 'Check the SSH connection details.');
  throw error;
}

/** Keeps saved connections that still match the SSH server rules. Older profiles without the list stay empty. */
export function normalizeSshConnections(value: unknown): SshConnection[] {
  if (!Array.isArray(value)) return [];
  const out: SshConnection[] = [];
  for (const item of value) {
    const record = z.object({
      id: z.string().trim().min(1).max(80),
      displayName: z.string().trim().min(1).max(80),
      host: z.string(),
      username: z.string().optional(),
      port: z.number().optional(),
      identityFile: z.string().optional(),
    }).safeParse(item);
    if (!record.success || /[\x00-\x1f]/.test(record.data.displayName)) continue;
    const server = sshServerSchema.safeParse({
      host: record.data.host,
      username: record.data.username,
      port: record.data.port,
      identityFile: record.data.identityFile,
    });
    if (!server.success) continue;
    const saved: SshConnection = { id: record.data.id, displayName: record.data.displayName, host: server.data.host };
    if (server.data.username) saved.username = server.data.username;
    if (server.data.port) saved.port = server.data.port;
    if (server.data.identityFile) saved.identityFile = server.data.identityFile;
    out.push(saved);
  }
  return out;
}

/** Inserts or replaces one Settings SSH connection. Does not contact the server. */
export function applySshConnection(list: SshConnection[], input: unknown, id?: string): { connections: SshConnection[]; saved: SshConnection } {
  const raw = inputSchema.safeParse(input);
  if (!raw.success) message(raw.error);
  const displayName = raw.data!.displayName.trim();
  if (!displayName || displayName.length > 80 || /[\x00-\x1f]/.test(displayName)) throw new Error('Enter a display name.');
  const target = parseSshHostname(raw.data!.hostname);
  if ('error' in target) throw new Error(target.error);
  let server;
  try {
    server = sshServerSchema.parse({
      host: target.host,
      username: target.username,
      port: raw.data!.port,
      identityFile: raw.data!.identityFile?.trim() || undefined,
    });
  } catch (error) { message(error); }
  if (id && !list.some(c => c.id === id)) throw new Error('SSH connection not found.');
  const saved: SshConnection = { id: id ?? randomUUID(), displayName, host: server.host };
  if (server.username) saved.username = server.username;
  if (server.port) saved.port = server.port;
  if (server.identityFile) saved.identityFile = server.identityFile;
  return { saved, connections: id ? list.map(c => c.id === id ? saved : c) : [...list, saved] };
}
