# Tickets

Phases 1 and 2 are built (2026-10-25); phases 3 and 4 are still plans. Local ticket tracking for stories, bugs and tasks, kept on this computer, that agents can file and be assigned to. The goal is one place that answers "what am I in the middle of?" across every project, for someone who keeps several pieces of work going at once.

## Starting point

Projects already have task lists (`Project.todos`, `ProjectTodo` in `src/shared/types.ts`; see [projects.md](projects.md#project-page-task-list-and-git-overview-2026-10-15)): title, notes, status `todo`/`doing`/`blocked`/`done`, an optional assignee, and who added and last changed it. Agents use the Relay MCP tools `list_project_tasks` and `manage_project_task`, the primary agent manages and assigns, and assigning a task on the project page queues it for the agent (Live tasks).

Tickets grow out of this instead of sitting beside it: every existing task becomes a ticket, and the existing tools and rules keep working.

## Decisions

- **Tickets replace project tasks.** One model, migrated automatically. No separate tracker.
- **Tickets without a project are allowed.** A captured thought may not belong anywhere yet. They show as "No project" and get the global prefix (`RLY`) until moved; moving a ticket gives it a new key in the target project and keeps the old key as an alias.
- **Storage is its own file**, `tickets.json` next to `state.json` in the Relay folder, written atomically (temp file then rename), with the same load-time defaults and migration approach as `store.ts`. Tickets leave `state.json` so comments and history don't bloat every state save. SQLite is not used: it adds a native module to rebuild for each Electron release, and a local ticket list stays small. Revisit if a profile passes roughly 5,000 tickets or loading gets slow.
- **Tickets agents file go to the Inbox** and need the user's OK before they enter the backlog. Tickets the user files skip the Inbox unless captured without a project. A per-project "trust agent tickets" switch can come later.
- **No sprints, story points, epics, custom fields or workflow editors.** These are what make heavier trackers a chore.

## As built (phases 1 and 2)

Where the build differs from the plan below, this section wins.

- **Code.** `src/main/tickets.ts` (`TicketService`: keys, prefixes, moves, merge, migration), `src/main/store.ts` (`loadTickets`, `saveTickets`, `backupState`), coordinator methods `addTicket`, `captureTicket`, `updateTicket`, `removeTicket`, `mergeTicket`, `sendTicket` and the MCP handlers, `src/renderer/components/Tickets.tsx` (rows, project Tickets section, Work view, quick capture, shortcut setting).
- **The managing agent's tickets in a project skip the Inbox**, as tasks did, so planning and `dispatch: true` keep working. Only tickets without a project, captured tickets and (phase 4) tickets other agents file wait there. Agents can't move a ticket out of the Inbox or back into it.
- **The primary agent can still remove tickets**, as it could remove tasks. The user deletes from the editor, and dismisses from the Inbox with a second click.
- **Prefixes** are picked the first time a project needs a key and can be changed on the project page (the chip beside "Tickets") until the project's first ticket. If Relay stops mid-migration, a project whose prefix wasn't saved takes it back from its tickets' keys on the next start.
- **Removing a project** keeps its tickets: they move to No project with `RLY` keys, and the old keys still resolve.
- **Merging** adds the merged ticket's title and notes to the target's notes and fails rather than truncating past 4,000 characters.
- **No sidebar section** (changed 2026-10-25 after trying it). The sidebar header has a **Tickets** button beside the bell, with the Needs you plus Inbox count as its badge; it opens the cross-project page (called Tickets, not Work). A **+** button after search offers New agent, New ticket and New project.
- **Quick capture** has a project picker (No project or any project), defaulting to the project on screen. It opens from + > New ticket, the page's New ticket button, Ctrl/Cmd+Shift+K inside the window and, through Electron's global shortcut, from other apps. Settings > Tickets records a new shortcut or turns the system-wide one off; if another app holds it, only the in-window shortcut works. Typing `/` at the start of a message lists commands ([slash-commands.md](slash-commands.md)). `/ticket <text>` files the ticket instead of messaging the agent, with the agent's current project as the default and a link to the chat.
- **Tickets page**: Now is `doing` tickets that don't need the user; Needs you is `blocked` tickets plus `doing` tickets whose agent is waiting on an approval; the Tickets button's badge counts Needs you plus the Inbox. Up next rows leave out the project chip because they're grouped by project.
- **Not built yet**: resume notes, history and the ticket page (phase 3), branch/commit links, key links in text and agents filing into the Inbox (phase 4). `Ticket.links` holds only session links so far.
- **Tests**: `npm run test:tickets` (keys, prefixes, moves, merge, limits, migration with a crash mid-way, saving), `npm run test:agents` (MCP rules, Inbox, dispatch), `npm run test:tickets-ui` (Tickets page, Inbox actions, capture and its project picker, prefix editor, shortcut recording; screenshots in `scratch/tickets-ui`).

## Model

```ts
type TicketType = 'story' | 'bug' | 'task';
type TicketStatus = 'inbox' | 'todo' | 'doing' | 'blocked' | 'done';
type TicketPriority = 'urgent' | 'high' | 'normal' | 'low';

interface Ticket {
  id: string;                 // stable uuid; keys can change when a ticket moves
  key: string;                // "REL-42"
  aliases: string[];          // earlier keys, still resolvable
  projectId?: string;         // absent = no project
  type: TicketType;
  title: string;
  notes: string;              // description, Markdown
  status: TicketStatus;
  priority: TicketPriority;
  labels: string[];
  assigneeId?: string;
  resume?: ResumeNote;        // "where I left off", see below
  links: TicketLink[];        // sessions, branches, commits, other tickets
  createdBy: string;          // 'user' or an agent id, as today
  createdAt: number;
  updatedAt: number;
  updatedBy: string;
}

interface ResumeNote { text: string; by: string; at: number }
type TicketLink =
  | { kind: 'session'; sessionId: string }
  | { kind: 'branch'; name: string }
  | { kind: 'commit'; hash: string; subject: string }
  | { kind: 'ticket'; ticketId: string; relation: 'blocks' | 'related' | 'duplicate' };

interface TicketEvent {       // activity history, append-only
  ticketId: string;
  at: number;
  by: string;
  change: 'created' | 'status' | 'assignee' | 'priority' | 'edited' | 'comment' | 'moved' | 'linked';
  from?: string;
  to?: string;
  text?: string;              // comment body or short summary
}
```

- **Keys.** Each project gets a prefix of 2–5 capital letters, suggested from its name (Relay → `REL`) and editable before the first ticket exists. Each prefix has its own counter in `tickets.json`. Numbers are never reused, including after deletes. Prefixes are unique case-insensitively.
- **Status.** `inbox` is the only addition. `todo`, `doing`, `blocked` and `done` keep today's meanings, so `TodoRef` delivery (todo → doing) carries over.
- **Deleting.** A ticket is deleted only by the user. Its key stays used.

## Phase 1: tickets and migration

- On first load, every `Project.todos` entry becomes a ticket: type `task`, priority `normal`, keys numbered in creation order, existing ids kept as `Ticket.id`. `Project.todos` is then emptied and its field is no longer saved. A copy of `state.json` is kept as `state.json.before-tickets` (same pattern as the ChatGPT isolation backup).
- `ProjectService` todo methods move to a `TicketService` (`src/main/tickets.ts`). The project page Tasks section shows tickets with key, type icon and priority, and keeps its current editing.
- MCP: `list_project_tasks` and `manage_project_task` stay as aliases. New `list_tickets` (filter by project, status, assignee, label, text) and `manage_ticket`. Every tool accepts a key (`REL-42`) or an alias in place of an id.
- Permissions are unchanged: the primary agent adds, edits, assigns and removes; other agents change status, notes and resume notes on tickets assigned to them; with no primary agent, any agent manages.
- The current per-project task cap (`MAX_TODOS`) becomes a per-project limit on open tickets; done tickets don't count.

## Phase 2: the "what am I doing?" view and quick capture

This phase does most of the work for the original goal, so ship it together with phase 1 if possible.

**Work view**, a top-level sidebar entry above Projects, across all projects:

- **Now**: `doing` tickets, each with its project, assignee and live state (working, queued, queued and paused, needs you), reusing the Live tasks pills.
- **Needs you**: `blocked` tickets and tickets whose agent is waiting on an approval.
- **Inbox**: tickets to triage. Each row has Accept (choose project, type and priority, which moves it to `todo`), Merge into another ticket, and Dismiss (deletes it).
- **Up next**: `todo` by priority then age, grouped by project, collapsed past ten.
- Done in the last seven days, folded away.

Filters: project, assignee, label, type. The sidebar entry shows a badge with the Needs you plus Inbox count.

**Quick capture**: a global shortcut (Ctrl/Cmd+Shift+K, rebindable) opens a one-line box over whatever is on screen. Enter files the line as an Inbox ticket without a project; if a project page or a project agent's chat is open, it defaults to that project and still goes to the Inbox. `/ticket <text>` in the composer does the same from chat and links the current session. Capture never takes focus away for longer than the box is open.

## Phase 3: resume notes and history

- **Resume notes.** When an agent's turn ends on a ticket it is assigned to and the ticket is still `doing` or `blocked`, the agent is asked to set `resume`: what's done, what's next, anything it noticed. The ticket page shows it at the top. When the user reopens a ticket untouched for more than a day, the resume note is what they read first. The user can write one too.
- **Activity history** (`TicketEvent`) is shown on the ticket page, newest first. Comments from the user and agents are events with `change: 'comment'`; agents add them with `manage_ticket`. History is capped at 500 events per ticket, dropping the oldest non-comment events first.
- **Ticket page**: opens from any key or row, as a panel beside the current view so it doesn't pull you out of what you're doing.

## Phase 4: links and agent workflows

- **Branches.** Agent task branches are named `relay/task/<key>-<slug>` (for example `relay/task/REL-42-fix-sidebar`) and linked to the ticket automatically. `ProjectService.gitOverview` labels branches whose name holds a key with that ticket.
- **Commits.** Commits on the project's branches that mention a key are linked when the project page refreshes its Git overview. Read-only, as today.
- **Sessions.** Delivering a ticket to an agent links that session. The ticket page lists linked sessions and opens them.
- **Keys in text.** `REL-42` in chat, notes and comments becomes a link to the ticket.
- **Agents filing tickets.** Any agent may file a ticket with `manage_ticket` (it lands in the Inbox, `createdBy` set, linked to the filing session). Agents are told to file bugs and follow-ups they find outside their current ticket instead of switching to them.
- **Picking the next ticket.** The primary agent can be asked "what's next?" and assigns from Up next, respecting priority. It never accepts its own Inbox tickets.

## Tests

- `npm run test:tickets`: key assignment and no reuse, prefix rules, aliases after a move, migration from `Project.todos` (including the backup), atomic save and recovery from a half-written temp file, history cap.
- `npm run test:agents`: permissions through the real MCP tools, Inbox routing for agent-filed tickets, key lookup.
- UI check in an isolated Electron profile: Work view sections, quick capture, Inbox actions.

## Not planned

Sync to Jira, Linear or GitHub Issues; sharing tickets between devices (see [multi-device-agent-sync-plan.md](multi-device-agent-sync-plan.md)); sprints, estimates, epics, custom fields and custom workflows.

## Private boards (2026-10-26)

A project's Tickets module can be made private from its ⋯ menu ([projects.md](projects.md#modules-2026-10-26)). Agents then can't see or change that project's tickets through `list_tickets`, `manage_ticket` or the older project task tools, the managing agent's overview leaves the project out, and its tickets have no assignee picker or send button. Making the board shared again restores all of this. Filing a ticket into a project without a Tickets module adds the module.
