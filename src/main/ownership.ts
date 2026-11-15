// Work ownership (docs/ownership.md): who is responsible for a deliverable, who tracks it, and what done means.
// Pure helpers; the coordinator applies them to handoffs, tickets and task context.
import type { Ticket, WorkContract, WorkContractInput } from '../shared/types';
import { heldForUser } from '../shared/workLifecycle';

export const CONTRACT_FIELD_LIMIT = 2000;
const FIELDS = ['deliverable', 'scope', 'retained', 'interfaces', 'acceptance', 'exception'] as const;

/** Trimmed contract fields; empty strings are dropped. Throws on wrong types or oversize text. */
export function cleanContractInput(input: WorkContractInput): WorkContractInput {
  const out: WorkContractInput = {};
  for (const key of FIELDS) {
    const value = input[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') throw new Error(`${key} must be text.`);
    if (value.length > CONTRACT_FIELD_LIMIT) throw new Error(`${key} must be ${CONTRACT_FIELD_LIMIT.toLocaleString('en-US')} characters or fewer.`);
    if (value.trim()) out[key] = value.trim();
  }
  return out;
}

/** The contract as task-context lines, naming agents and the ticket. `selfId` is the reader. */
export function contractLines(c: WorkContract, nameOf: (id: string) => string, keyOf: (ticketId: string) => string | undefined, selfId?: string): string[] {
  const who = (id: string) => (id === selfId ? 'you' : nameOf(id));
  const key = c.ticketId ? keyOf(c.ticketId) : undefined;
  return [
    `Deliverable: ${c.deliverable}${key ? ` (${key})` : ''}`,
    `Responsible owner: ${who(c.ownerId)}`,
    c.coordinatorId ? `Coordinator (tracks the outcome; report to them): ${who(c.coordinatorId)}` : '',
    `In scope: ${c.scope}`,
    c.retained ? `Kept by the delegating agent (not yours): ${c.retained}` : '',
    c.interfaces ? `Files and interfaces: ${c.interfaces}` : '',
    c.acceptance ? `Acceptance criteria: ${c.acceptance}` : '',
    c.exception ? `Recorded exception to role fit: ${c.exception}` : '',
    c.progress ? `Assignment status: ${c.progress.state}${c.progress.reason ? ` (${c.progress.reason})` : ''}. Use report_work for explicit waits, blockers and submission for review; completion requires result, evidence, gaps and coordinator acceptance.` : '',
    c.progress && selfId === c.ownerId && heldForUser(c.progress) ? `This assignment is on hold until the user resumes it. A message from another agent does not release it: if what you were waiting for is now resolved, call report_work with state running before you continue; otherwise answer without redoing the held work.` : '',
  ].filter(Boolean);
}

/**
 * Why `fromId` may not move `ticket` to `toId`, or undefined when it may. Only the ticket's owner or the agent that
 * keeps tickets can transfer it; a ticket owned by a third agent is a conflict to resolve with the coordinator.
 */
export function ownershipConflict(ticket: Ticket, fromId: string, toId: string, manager: boolean, nameOf: (id: string) => string): string | undefined {
  const owner = ticket.assigneeId;
  if (manager || owner === fromId || owner === toId) return undefined;
  const coordinator = ticket.coordinatorId ? ` ${nameOf(ticket.coordinatorId)} coordinates it.` : '';
  return owner
    ? `${ticket.key} is owned by ${nameOf(owner)}, not you.${coordinator} Ask the coordinator to reassign or split it instead of handing it off.`
    : `${ticket.key} has no owner yet.${coordinator} Ask the agent who keeps the tickets to assign it.`;
}

/** The common role-fit step every agent on a team gets before substantial work. */
export function roleFitInstructions(user: string, coordinator?: string): string {
  return [
    'Role fit, before substantial work: compare the request with your role\'s responsibilities and the roster. Keep the parts your role covers; hand off parts another role covers with handoff_task, giving scope, interfaces (files, components, APIs) and acceptance criteria, and say what you kept (retained). Split mixed requests instead of absorbing them. Writing requirements, copy or a review is different work from implementing it: own your part and hand implementation to the role that builds it.',
    `Minor adjacent edits (a typo or a one-line fix next to your own work) and work ${user} explicitly asks you to do yourself are fine. For other substantial work outside your responsibilities, record why with set_task_contract (exception) before you start; Relay tells ${coordinator ?? user} about it.`,
    `If no agent fits, or the one that fits can't take the work, tell ${coordinator ? `${coordinator} (the coordinator) or ` : ''}${user} instead of quietly doing it yourself.`,
  ].join(' ');
}
