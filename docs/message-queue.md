# Message queue

Status: implemented queue-first v1, 2026-10-14. Original design by Bingo; recovered and implemented by Muffin. Verification commands and current limits are below.

The behavioral reference is OpenAI's prompting guide (https://learn.chatgpt.com/docs/prompting): queued messages above the composer can be edited, reordered, sent or deleted. The live ChatGPT UI was unavailable. No visual parity is claimed.

## User behavior

- While working or waiting for approval, the composer shows separate Stop and Queue controls. Enter queues; Shift+Enter inserts a newline; IME composition Enter does not submit. Queueing never answers an approval card.
- At idle the button says Send, unless items are already queued or paused. All composer submissions enter the same main-process dispatcher, so stale renderer status cannot create overlapping runs or bypass FIFO. Acceptance is saved immediately and returns without waiting for a model reply.
- The list above the composer shows text and stored mention identities, with Edit, Delete, Move up/down and Run next. Run next only moves an item to the front; it never interrupts or resumes work.
- Resume explicitly re-enables the user queue. Clear all asks for confirmation at three or more items. Controls are normal tab stops; on a focused row Up/Down move focus, Enter edits, Delete removes, and Alt+Up/Down reorder. Status changes use a polite live region.
- At most 10 pending items per agent, 16,000 characters per item and 5 distinct mentions. Text and mentions only. Invalid submissions retain the draft. Empty edits are rejected; use Delete explicitly.
- No mid-run steering and no Stop and send control in v1. A safe manual sequence is Stop, wait for termination, choose Run next, then Resume. Resume while a stop is still terminating does not override that stop's eventual pause.

## Exact bindings and dispatch

Each item stores its own id, agent id, task/session id, configuration fingerprint, timestamp, text and mention `{id,name}` snapshots on `Bot.queue`. Main revalidates the task, active task configuration, current configuration and every mention before delivery. Renames keep the stored agent id; deleting an agent never silently retargets a mention.

A task or configuration change pauses delivery. The item shows its earlier task and an explicit Send to this task action. This action rebinds only the selected item to the current task/configuration, creating the usual configuration continuation when necessary, and leaves the queue paused for review. Resume never silently rebinds another item.

A successful run can drain one pending message per turn. Approval waits do not drain. Stop, runtime error and start/preflight failure pause remaining user messages. A preflight failure keeps the original queued item and records its error. All persisted nonempty queues load paused after restart. No startup replay occurs.

## Edits and drafts

The inline editor is separate from the composer. A tokenized, persisted main-process hold is established before opening it; a late Edit click on an already dispatched item fails visibly. Save validates the entire replacement before applying it. Cancel retains the original. Both leave the queue paused until Resume. Other queue mutations are blocked while an edit is held.

Navigating away releases the hold and pauses the queue. Window close/restart clears the stale hold on load and pauses pending items; the original remains intact. Composer drafts are stored in renderer local storage by agent/task, and inline edit buffers by queued-item id. Navigation preserves both; reopening Edit restores its buffer. Explicit Save/Cancel clears the edit buffer. A failed submission restores the submitted text together with any newer draft rather than overwriting it.

## Persistence and guarantee

Before vendor execution, the dispatcher removes the selected queue item and inserts its user transcript message in the same state snapshot, then calls `saveState(state, true)`. The save synchronously writes and flushes a temporary file and renames it over state.json. It must succeed before the runtime starts. A failed handoff save restores the item in memory and removes the uncommitted transcript insertion.

This provides **at-most-once automatic dispatch with durable intent recorded across restart**, not exactly-once model/tool execution. A process crash after recording intent can leave a user transcript message without a reply, even if the model never began. Relay never automatically replays that message. A crash before the durable handoff leaves it queued and restart-paused. OS/filesystem hardware failures remain outside this guarantee; there is no distributed vendor transaction.

## Reports and other work

User queue pause/edit state never blocks agent reports. Reports and user messages share per-agent dispatch arbitration and cannot overlap. The first report wins when both lanes initially wait, then ready lanes alternate to avoid starvation. A report retains the existing peer sender, depth and reply permissions. Reports remain in memory only; this feature does not make them durable.

Peer message_agent still refuses busy agents and retains existing approval, depth and caller cancellation rules. Agents cannot add composer queue items through Relay tools. Routines retain busy-skip behavior and do not enqueue work. Project execution remains gated.

## IPC and stored fields

`submitPrompt` accepts composer submissions; `sendPrompt` retains its existing awaited immediate-send and busy-guard semantics for other flows; only the composer uses `submitPrompt` to enqueue. `queueCommand` supports resume, clear, delete, move, rebind, hold, edit and cancel. Bot fields are `queue`, `queuePaused` and `queueEditing`; queued items carry the exact bindings described above. `dispatching` and lane fairness are process-local, never treated as durable execution evidence.

## Verification

- `npm run test:queue`: offline fake runtimes, FIFO/idle-busy races, one transcript insertion, holds/Save/Cancel/reorder/delete, limits, approval waits, Stop/error/preflight failure, task/config drift, stale/renamed mentions, reports during pause/holds and fair arbitration, immediate persistence boundary, restart and injected acceptance/hold/handoff-save failures.
- `npm run test:motion`: original Relay procedural motion, rapid state continuity at compact/large sizes, deterministic identity, 30/60fps damping and reduced-motion stillness.
- `npm run test:queue-ui`: isolated Electron profile and dedicated loopback debug port; composer controls, Enter/Shift+Enter/IME, Save/Cancel draft preservation, navigation/hold release/edit buffer, Run next, reader restore/disclosure anchor, minimum-size reduced-motion controls, resumed FIFO drain and draft restart. Three loopback model requests, zero vendor prompts. Captures and reports go to gitignored scratch/captures.
- Also run typecheck/build and agent/session/memory/routine/project regressions.

## Deferred details and limits

- Stop and send, actual mid-run steering, Delete/Clear Undo, a row overflow menu and a single-tab-stop composite queue are deferred. All existing row actions remain keyboard accessible through ordinary controls.
- Report inbox durability is separate work. Reports queued only in memory are lost on quit, as before.
- Draft storage is local to this Electron profile. Orphaned inline buffers for deleted items are not currently pruned. Local storage failures/quota exhaustion are not specially recovered.
- No vendor prompts, Josh's running app, deployment or push are needed for these tests.
