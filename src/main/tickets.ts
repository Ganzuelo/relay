// Tickets (docs/tickets.md): stories, bugs and tasks with keys like REL-42, saved in tickets.json.
// Planning and assignment only; nothing here starts work (the coordinator messages assignees).
import { randomUUID } from 'node:crypto';
import type { AppState, Project, Ticket, TicketInput, TicketLink, TicketStatus } from '../shared/types';
import { GLOBAL_TICKET_PREFIX, TICKET_PRIORITIES, TICKET_STATUSES, TICKET_TYPES, ticketClosed } from '../shared/types';
import { resolveAttachments } from './attachments';
import type { TicketFile } from './store';

/** Open tickets per project (and without one); done tickets don't count. */
const MAX_OPEN = 300;
const MAX_LABELS = 10;
/** Scope, interfaces and acceptance criteria, each. */
const MAX_CONTRACT = 2000;
const PREFIX = /^[A-Z]{2,5}$/;

/** A free prefix from the project name: initials of several words, else the first three letters (Relay → REL). */
export function suggestPrefix(name: string, taken: Set<string>): string {
  const words = name.normalize('NFD').toUpperCase().split(/[^A-Z]+/).filter(Boolean);
  let base = words.length > 1 ? words.map(w => w[0]).join('').slice(0, 4) : (words[0] ?? '').slice(0, 3);
  if (base.length < 2) base = (words.join('') + 'PRJ').slice(0, 3);
  if (!taken.has(base)) return base;
  const stem = base.slice(0, 4);
  for (const extra of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') if (!taken.has(stem + extra)) return stem + extra;
  for (const a of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') for (const b of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') if (!taken.has(`P${a}${b}`)) return `P${a}${b}`;
  throw new Error('No ticket prefix is free.');
}

/** Fills fields that tickets saved before them don't have. */
function withTicketDefaults(t: Ticket): Ticket {
  if (!Array.isArray(t.aliases)) t.aliases = [];
  if (!Array.isArray(t.labels)) t.labels = [];
  if (!Array.isArray(t.links)) t.links = [];
  t.attachments = Array.isArray(t.attachments) ? t.attachments.filter(a => !!a && typeof a.id === 'string' && typeof a.name === 'string') : [];
  if (!TICKET_TYPES.includes(t.type)) t.type = 'task';
  if (!TICKET_PRIORITIES.includes(t.priority)) t.priority = 'normal';
  if (!TICKET_STATUSES.includes(t.status)) t.status = 'todo';
  return t;
}

/** The task-list entries projects held before tickets (Project.todos). */
interface LegacyTodo { id: string; title: string; notes: string; status: TicketStatus; assigneeId?: string; createdBy: string; createdAt: number; updatedAt: number; updatedBy: string }

export interface TicketHost {
  state: AppState;
  load(): TicketFile;
  save(file: TicketFile): void;
  /** Copies state.json aside before the one-way move of project task lists. */
  backup(): void;
  /** Tickets changed: tell the window. */
  changed(): void;
  /** A project's prefix or activity time changed: tell the window and save state.json. */
  projectsChanged(): void;
}

export class TicketService {
  private counters: Record<string, number>;

  constructor(private host: TicketHost) {
    const file = host.load();
    this.counters = file.counters;
    host.state.tickets = file.tickets.map(withTicketDefaults);
    this.restorePrefixes();
    this.migrate();
  }

  /** A project whose prefix wasn't saved (Relay stopped mid-migration) takes it back from its tickets' keys. */
  private restorePrefixes() {
    let restored = false;
    for (const project of this.host.state.projects) if (!project.ticketPrefix) {
      const key = this.host.state.tickets.find(t => t.projectId === project.id)?.key;
      if (key) { project.ticketPrefix = key.slice(0, key.lastIndexOf('-')); restored = true; }
    }
    if (restored) this.host.projectsChanged();
  }

  /** Project task lists become tickets, numbered in the order they were added. Safe to repeat after a crash. */
  private migrate() {
    const legacy = this.host.state.projects.filter(p => Array.isArray((p as Project & { todos?: LegacyTodo[] }).todos));
    if (!legacy.length) return;
    if (legacy.some(p => (p as Project & { todos: LegacyTodo[] }).todos.length)) this.host.backup();
    const have = new Set(this.host.state.tickets.map(t => t.id));
    for (const project of legacy) {
      const todos = [...(project as Project & { todos: LegacyTodo[] }).todos].sort((a, b) => a.createdAt - b.createdAt);
      for (const todo of todos) if (!have.has(todo.id)) {
        this.host.state.tickets.push(withTicketDefaults({ ...todo, key: this.nextKey(this.prefixOf(project)), projectId: project.id, type: 'task', priority: 'normal' } as Ticket));
      }
    }
    // tickets.json first: if Relay stops before state.json is saved, the next start skips what was moved.
    this.save();
    for (const project of legacy) delete (project as Project & { todos?: unknown }).todos;
    this.host.projectsChanged();
  }

  list(): Ticket[] { return this.host.state.tickets; }

  /** By id, key or earlier key (any case). */
  find(ref: string): Ticket | undefined {
    const r = ref.trim(), key = r.toUpperCase();
    return this.host.state.tickets.find(t => t.id === r) ?? this.host.state.tickets.find(t => t.key === key || t.aliases.includes(key));
  }

  get(ref: string): Ticket {
    const ticket = this.find(ref);
    if (!ticket) throw new Error(`There's no ticket ${ref}.`);
    return ticket;
  }

  private project(id: string): Project {
    const project = this.host.state.projects.find(p => p.id === id);
    if (!project) throw new Error('That project no longer exists.');
    return project;
  }

  private taken(except?: Project): Set<string> {
    return new Set([GLOBAL_TICKET_PREFIX, ...Object.keys(this.counters),
      ...this.host.state.projects.filter(p => p !== except && p.ticketPrefix).map(p => p.ticketPrefix!)]);
  }

  /** The project's prefix, picked from its name the first time it's needed. */
  prefixOf(project?: Project): string {
    if (!project) return GLOBAL_TICKET_PREFIX;
    if (!project.ticketPrefix) {
      project.ticketPrefix = suggestPrefix(project.name, this.taken(project));
      this.host.projectsChanged();
    }
    return project.ticketPrefix;
  }

  /** Changes a project's prefix; only before its first ticket, so keys never change under the user. */
  setPrefix(projectId: string, input: string) {
    const project = this.project(projectId);
    const prefix = typeof input === 'string' ? input.trim().toUpperCase() : '';
    if (!PREFIX.test(prefix)) throw new Error('Use 2–5 letters for the ticket prefix.');
    if (prefix === project.ticketPrefix) return;
    if (project.ticketPrefix && this.counters[project.ticketPrefix]) throw new Error(`${project.name} already has tickets, so its prefix stays ${project.ticketPrefix}.`);
    if (this.taken(project).has(prefix)) throw new Error(`${prefix} is already used.`);
    project.ticketPrefix = prefix;
    this.host.projectsChanged();
  }

  private nextKey(prefix: string): string {
    this.counters[prefix] = (this.counters[prefix] ?? 0) + 1;
    return `${prefix}-${this.counters[prefix]}`;
  }

  /** `by` is 'user' or an agent id. Without a status, the user's tickets in a project start in To do; everything else waits in the Inbox. */
  add(input: TicketInput, by: string, links: TicketLink[] = []): Ticket {
    const projectId = input.projectId || undefined;
    const project = projectId ? this.project(projectId) : undefined;
    const open = this.host.state.tickets.filter(t => t.projectId === projectId && !ticketClosed(t.status)).length;
    if (!(input.status && ticketClosed(input.status)) && open >= MAX_OPEN) throw new Error(project
      ? `${project.name} can hold up to ${MAX_OPEN} open tickets. Finish or remove some first.`
      : `You can have up to ${MAX_OPEN} open tickets without a project. Triage some first.`);
    const now = Date.now();
    const ticket: Ticket = { id: randomUUID().slice(0, 8), key: '', aliases: [], ...(projectId ? { projectId } : {}), type: 'task', title: '', notes: '',
      status: by === 'user' && project ? 'todo' : 'inbox', priority: 'normal', labels: [], attachments: [], links, createdBy: by, createdAt: now, updatedAt: now, updatedBy: by };
    this.apply(ticket, { ...input, title: input.title ?? '', projectId: undefined });
    ticket.key = this.nextKey(this.prefixOf(project));
    this.host.state.tickets.push(ticket);
    this.save(project);
    return ticket;
  }

  update(ref: string, input: TicketInput, by: string): Ticket {
    const ticket = this.get(ref);
    const before = JSON.stringify(ticket);
    const from = ticket.projectId;
    this.apply(ticket, input);
    if (JSON.stringify(ticket) !== before) {
      Object.assign(ticket, { updatedAt: Date.now(), updatedBy: by });
      this.save(...[from, ticket.projectId].filter(Boolean).map(id => this.host.state.projects.find(p => p.id === id)));
    }
    return ticket;
  }

  remove(ref: string) {
    const ticket = this.get(ref);
    this.host.state.tickets = this.host.state.tickets.filter(t => t !== ticket);
    // Its parts become standalone deliverables rather than pointing at a missing ticket.
    for (const t of this.host.state.tickets) if (t.parentId === ticket.id) delete t.parentId;
    this.save();
  }

  /** Folds `ref` into `into`: its title and notes are added to the target's notes and its keys become the target's aliases. */
  merge(ref: string, into: string, by: string): Ticket {
    const source = this.get(ref), target = this.get(into);
    if (source === target) throw new Error('Choose a different ticket to merge into.');
    const notes = [target.notes, `From ${source.key}: ${source.title}${source.notes ? `\n${source.notes}` : ''}`].filter(Boolean).join('\n\n');
    if (notes.length > 4000) throw new Error(`${target.key}'s notes would pass 4,000 characters. Shorten them first.`);
    Object.assign(target, { notes, aliases: [...target.aliases, source.key, ...source.aliases], links: [...target.links, ...source.links],
      labels: [...new Set([...target.labels, ...source.labels])].slice(0, MAX_LABELS), updatedAt: Date.now(), updatedBy: by });
    this.host.state.tickets = this.host.state.tickets.filter(t => t !== source);
    for (const t of this.host.state.tickets) if (t.parentId === source.id) { if (t === target) delete t.parentId; else t.parentId = target.id; }
    if (target.parentId === source.id) delete target.parentId;
    this.save();
    return target;
  }

  /** Tickets of a removed project stay, without a project (and with RLY keys). */
  detachRemovedProjects() {
    const ids = new Set(this.host.state.projects.map(p => p.id));
    const orphans = this.host.state.tickets.filter(t => t.projectId && !ids.has(t.projectId));
    if (!orphans.length) return;
    for (const ticket of orphans) this.move(ticket, undefined);
    this.save();
  }

  private move(ticket: Ticket, project: Project | undefined) {
    if (ticket.projectId === project?.id) return;
    ticket.aliases.push(ticket.key);
    ticket.key = this.nextKey(this.prefixOf(project));
    if (project) ticket.projectId = project.id; else delete ticket.projectId;
  }

  private apply(ticket: Ticket, input: TicketInput) {
    if (input.title !== undefined) {
      const title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
      if (!title || title.length > 200) throw new Error('Ticket titles must be 1–200 characters.');
      ticket.title = title;
    }
    if (input.notes !== undefined) {
      if (typeof input.notes !== 'string' || input.notes.length > 4000) throw new Error('Ticket notes must be 4,000 characters or fewer.');
      ticket.notes = input.notes.trim();
    }
    if (input.status !== undefined) {
      if (!TICKET_STATUSES.includes(input.status)) throw new Error(`Status must be one of: ${TICKET_STATUSES.join(', ')}.`);
      ticket.status = input.status;
    }
    if (input.type !== undefined) {
      if (!TICKET_TYPES.includes(input.type)) throw new Error(`Type must be one of: ${TICKET_TYPES.join(', ')}.`);
      ticket.type = input.type;
    }
    if (input.priority !== undefined) {
      if (!TICKET_PRIORITIES.includes(input.priority)) throw new Error(`Priority must be one of: ${TICKET_PRIORITIES.join(', ')}.`);
      ticket.priority = input.priority;
    }
    if (input.labels !== undefined) {
      if (!Array.isArray(input.labels) || input.labels.some(l => typeof l !== 'string')) throw new Error('Labels must be a list of words.');
      const labels = [...new Set(input.labels.map(l => l.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean))];
      if (labels.length > MAX_LABELS || labels.some(l => l.length > 30)) throw new Error(`Use up to ${MAX_LABELS} labels of 30 characters or fewer.`);
      ticket.labels = labels;
    }
    if (input.attachments !== undefined) {
      if (!Array.isArray(input.attachments)) throw new Error('Attachments must be a list of files.');
      ticket.attachments = resolveAttachments(input.attachments.map(a => (a && typeof a.id === 'string' ? a.id : '')));
    }
    if (input.assigneeId === null || input.assigneeId === '') delete ticket.assigneeId;
    else if (input.assigneeId !== undefined) {
      if (input.assigneeId !== 'user' && !this.host.state.bots.some(b => b.id === input.assigneeId)) throw new Error('That agent no longer exists.');
      ticket.assigneeId = input.assigneeId;
    }
    if (input.coordinatorId === null || input.coordinatorId === '') delete ticket.coordinatorId;
    else if (input.coordinatorId !== undefined) {
      if (input.coordinatorId !== 'user' && !this.host.state.bots.some(b => b.id === input.coordinatorId)) throw new Error('That coordinator no longer exists.');
      ticket.coordinatorId = input.coordinatorId;
    }
    for (const field of ['scope', 'interfaces', 'acceptance'] as const) if (input[field] !== undefined) {
      const value = input[field];
      if (typeof value !== 'string' || value.length > MAX_CONTRACT) throw new Error(`Ticket ${field} must be ${MAX_CONTRACT.toLocaleString('en-US')} characters or fewer.`);
      if (value.trim()) ticket[field] = value.trim(); else delete ticket[field];
    }
    if (input.parentId === null || input.parentId === '') delete ticket.parentId;
    else if (input.parentId !== undefined) {
      const parent = this.get(input.parentId);
      // Each deliverable has one parent; walking up must never come back to this ticket.
      for (let t: Ticket | undefined = parent, depth = 0; t; t = t.parentId ? this.find(t.parentId) : undefined, depth++) {
        if (t.id === ticket.id || depth > 20) throw new Error(`${parent.key} is part of ${ticket.key || 'this ticket'}, so it can't also be its parent.`);
      }
      ticket.parentId = parent.id;
    }
    if (input.projectId !== undefined) this.move(ticket, input.projectId ? this.project(input.projectId) : undefined);
  }

  /** Writes tickets.json; projects whose tickets changed move up the sidebar. */
  private save(...touched: (Project | undefined)[]) {
    this.host.save({ version: 1, counters: this.counters, tickets: this.host.state.tickets });
    this.host.changed();
    const now = Date.now();
    const projects = touched.filter((p): p is Project => !!p);
    for (const project of projects) project.lastActivityAt = now;
    if (projects.length) this.host.projectsChanged();
  }
}
