import { randomUUID } from 'node:crypto';
import type { Bot, PermissionMode, TaskSession } from '../shared/types';
import { workClosed } from '../shared/workLifecycle';

/** Process-local authority. Serialized messages/agent-supplied ids can never mint grants. */
export interface CollaborationGrant {
  id: string;
  botId: string;
  sessionId: string;
  projectId?: string;
  parent?: CollaborationGrant;
  revoked: boolean;
  fingerprint: string;
  /** Immutable origin ticket scopes survive a legitimate ownership transfer. */
  tickets: { id: string; stamp: string }[];
  permissions: PermissionMode;
  folders: string[];
  connections: string[];
}
export const lesserPermission = (a: PermissionMode = 'standard', b: PermissionMode = 'standard'): PermissionMode => {
  const order: PermissionMode[] = ['read-only', 'standard', 'auto'];
  return order[Math.min(order.indexOf(a), order.indexOf(b))];
};
export function collaborationPolicy(saved: { taskCollaboration?: unknown; primaryDelegation?: boolean }): 'authorized-task' | 'new-contact' {
  if (saved.taskCollaboration === 'authorized-task' || saved.taskCollaboration === 'new-contact') return saved.taskCollaboration;
  if (saved.taskCollaboration !== undefined || saved.primaryDelegation === false) return 'new-contact';
  return 'authorized-task';
}
export class CollaborationAuthority {
  private grants = new Map<string, CollaborationGrant>();
  private deliveries = new Map<string, { source: CollaborationGrant; target: CollaborationGrant }>();
  constructor(private bots: () => Bot[], private taskValid: (bot: Bot, task: TaskSession) => boolean = () => true, private taskStamp: (task: TaskSession) => unknown = () => undefined, private ticketStamp: (id: string) => string | undefined = () => undefined) {}
  private key(botId: string, sessionId: string) { return `${botId}:${sessionId}`; }
  private fingerprint(task: TaskSession) { return JSON.stringify([task.projectId, task.trustedProjectId, task.configuration, task.checkpoint.objective, task.contract?.deliverable, task.contract?.scope, task.contract?.ticketId, this.taskStamp(task)]); }
  refresh(bot: Bot, task: TaskSession) {
    const grant = this.grants.get(this.key(bot.id, task.id));
    if (!grant) return;
    const id = task.contract?.ticketId;
    if (id && !grant.tickets.some(t => t.id === id)) {
      const stamp = this.ticketStamp(id);
      if (stamp === undefined) { grant.revoked = true; return; }
      grant.tickets.push({ id, stamp });
    }
    grant.fingerprint = this.fingerprint(task);
  }
  valid(grant: CollaborationGrant | undefined, requireActive = true): grant is CollaborationGrant {
    if (!grant || grant.revoked || grant.tickets.some(t => this.ticketStamp(t.id) !== t.stamp) || this.grants.get(this.key(grant.botId, grant.sessionId)) !== grant) return false;
    const bot = this.bots().find(b => b.id === grant.botId);
    const task = bot?.sessions?.find(s => s.id === grant.sessionId);
    return !!task && this.taskValid(bot!, task) && (!requireActive || bot!.activeSessionId === task.id) && task.projectId === grant.projectId && this.fingerprint(task) === grant.fingerprint
      && !workClosed(task.contract?.progress?.state) && (!grant.parent || this.valid(grant.parent));
  }
  get(bot: Bot, task: TaskSession, allowInactive = false) {
    const grant = this.grants.get(this.key(bot.id, task.id));
    return this.valid(grant, !allowInactive) ? grant : undefined;
  }
  root(bot: Bot, task: TaskSession, folders: string[]) {
    if (bot.activeSessionId !== task.id || !this.taskValid(bot, task) || workClosed(task.contract?.progress?.state)) throw new Error('This task cannot receive collaboration authority.');
    const existing = this.get(bot, task);
    if (existing) return existing;
    return this.create(bot, task, folders);
  }
  private create(bot: Bot, task: TaskSession, folders: string[], parent?: CollaborationGrant) {
    const tickets = [...(parent?.tickets ?? [])];
    const ticketId = task.contract?.ticketId;
    if (ticketId && !tickets.some(t => t.id === ticketId)) {
      const stamp = this.ticketStamp(ticketId);
      if (stamp === undefined) throw new Error('The originating ticket is unavailable.');
      tickets.push({ id: ticketId, stamp });
    }
    const grant: CollaborationGrant = { id: randomUUID(), botId: bot.id, sessionId: task.id, projectId: task.projectId,
      permissions: lesserPermission(bot.permissions, parent?.permissions ?? bot.permissions), folders: parent ? [...parent.folders] : [...folders],
      connections: (bot.mcpConnectionIds ?? []).filter(id => !parent || parent.connections.includes(id)), parent, tickets, revoked: false, fingerprint: this.fingerprint(task) };
    this.grants.set(this.key(bot.id, task.id), grant);
    return grant;
  }
  delegate(parent: CollaborationGrant, bot: Bot, task: TaskSession) {
    if (!this.valid(parent) || task.projectId !== parent.projectId) throw new Error('The collaboration task changed or was revoked.');
    const existing = this.grants.get(this.key(bot.id, task.id));
    if (existing && !existing.revoked && existing.parent === parent) return existing;
    return this.create(bot, task, [], parent);
  }
  stamp(messageId: string, source: CollaborationGrant, target: CollaborationGrant) {
    if (this.deliveries.size >= 4096) this.deliveries.delete(this.deliveries.keys().next().value!);
    this.deliveries.set(messageId, { source, target });
  }
  delivery(messageId: string, botId: string, sessionId: string) {
    const proof = this.deliveries.get(messageId);
    if (!proof || proof.target.botId !== botId || proof.target.sessionId !== sessionId
      || !this.valid(proof.source) || !this.valid(proof.target, false)) return undefined;
    return proof;
  }
  revokeUnavailableTickets() {
    for (const grant of this.grants.values()) if (grant.tickets.some(t => this.ticketStamp(t.id) !== t.stamp)) grant.revoked = true;
  }
  revoke(botId: string, sessionId?: string) {
    for (const grant of this.grants.values()) if (grant.botId === botId && (!sessionId || grant.sessionId === sessionId)) grant.revoked = true;
  }
  clear() { for (const grant of this.grants.values()) grant.revoked = true; this.deliveries.clear(); }
}
