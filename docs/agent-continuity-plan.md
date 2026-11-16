# Story: preserve agent conversations and work across configuration changes

Status: phase 1 is built (2026-11-15); the rest is still proposed.

Built: configuration changes go through `refreshTaskConfiguration` and keep the task, its messages and its queued items. That covers setup approval, agent edits, switching to a task with a stale configuration, queue review, drift found at send time, and a provider's default model. A model or runtime change keeps the task but records a boundary (`engineChangedAfterMessageId`); messages before it stay visible and are not sent to the new model. A provider's address, protocol or sign-in method still starts a new task, and ChatGPT registration guards are unchanged. Tests: `scripts/test-sessions.mjs`, `test-setup.mjs`, `test-session-adapters.mjs`, `test-queue.mjs`.

Decided (Josh, 2026-11-15): a model or runtime switch keeps earlier history private. It is not sent to the new model, which overrides the "Checkpoints and recovery" section below where it proposes carrying attributed history across model and provider changes.

Not built: edits while an agent is working, versioned checkpoints and older-history retrieval, pausing for review when a provider's destination changes, durable-save guarantees, and recovering tasks that were split before this change. The findings table below describes the code before phase 1.

Investigation: October 25, 2026, by Jim. Source references were checked against the working tree based on `6aac2a15b4fd737a11817e7cafd96d9a0f48ed12`, including existing uncommitted work. Line numbers may move; function names identify the relevant paths. Follow CONTRIBUTING.md, preserve concurrent changes, and use offline fixtures. This story does not authorize a shared restart or live provider requests.

## Problem and expected behavior

As a user, I need to edit an existing agent at any time without losing its conversation, task objective, decisions, progress, or queued follow-ups. Configuration changes should update the agent. Only an explicit reset/new-task action should start an empty task.

Keep agent identity, task identity, complete local transcript, structured checkpoint, project/workspace association, queue bindings, and handoff/report correlation durable. A vendor thread is a replaceable execution binding beneath that task. A model change must not make an existing conversation disappear or prevent the replacement runtime from recovering its work.

## Verified findings

| Source | Current behavior and consequence |
| --- | --- |
| [coordinator.ts](../src/main/coordinator.ts), `applySetup`, line 319 | Calls `startTask(botId, false, undefined, false)`. Approval creates a new task with an empty checkpoint and no carryover. |
| [ChatView.tsx](../src/renderer/components/ChatView.tsx), line 41 | Filters messages to `activeSessionId`. Messages in the earlier task become hidden from the current chat. |
| [coordinator.ts](../src/main/coordinator.ts), `refreshTaskConfiguration`, line 867 | Role/extension paths already preserve the current task and transcript, update its configuration, clear runtime references, and refresh matching queue configuration bindings. This is a partial starting point, not a complete solution. |
| Same file, lines 741, 920, 1171, 1951 | Agent edits, historical-task configuration mismatch, execution-time drift, and provider edits can still call `startTask(..., true)`. |
| Same file, `startTask`, line 884 | Creates a different task and pauses its queue. Engine changes deliberately omit transcript excerpts, carrying only the checkpoint. |
| [sessions.ts](../src/main/sessions.ts), `configuration`, line 19 | Fingerprint includes engine, instructions, role, permissions, connections, provider and project details, but not explicit agent skill IDs/content revisions. Audit skill changes separately. |
| Same file, `recentExcerpts`, line 79, and `contextPacket` | Recovery excerpts default to 6,000 characters; they are partial history, not a complete work summary. |
| [coordinator.ts](../src/main/coordinator.ts), lines 924 and 1180 | Checkpoint editing exists; execution constructs recovery context from the current task history. This does not prove that every adapter restores it correctly. |
| [store.ts](../src/main/store.ts), lines 95 and 113 | Startup marks interrupted activity idle and pauses queues. Saves use a resettable 400ms debounce, flushed temporary file, and rename. Repeated unrelated saves can defer a pending debounced write. |

Read-only local record inspection confirmed earlier transcripts still existed under the same agents. The observed failure is hidden history plus omitted runtime context; transcript deletion was not established. Some saved checkpoints contained an objective but empty decisions/completed/remaining fields. Preserving such a checkpoint alone cannot preserve all active work.

## Proposed design

### Durable task and replaceable execution binding

Retain Bot ID and TaskSession ID across configuration edits. Keep messages keyed to their original task and preserve attachment references. Model runtime bindings explicitly with configuration revision, generation, runtime/provider identity, account registration, and vendor reference. Invalidate or replace a binding without creating another task. Record transition reason and provenance for future diagnostics.

Keep explicit reset/new task and intentional handoff as separate operations. Preserve intentional handoff ownership and report routing; do not collapse different agents' tasks into one identity.

### One configuration transition

Route setup approval, role, instructions, skill add/remove/content updates, permissions, model, runtime, provider/default-model, extensions, and project/workspace configuration changes through one validated transition. Use the same path for execution-time drift and switching back to an older task. Switching tasks must not fork a task merely because its saved configuration is old.

Include skill revisions in change detection; installation, removal, role-inherited skills, and changed skill contents must all reach the transition. Reuse vendor threads only where the adapter supports the changed settings. Otherwise clear the binding and rehydrate at the next execution. Keep current permission-only continuity where safe.

Validate the complete proposed transition before mutation. Durably commit before publishing success or interrupting work; restore the prior in-memory state on persistence failure. Multi-agent provider edits must not leave partially applied bindings.

### Edits during active work

Accept edits while the agent is working by persisting a pending configuration revision. Keep the current run's configuration/tools immutable until it closes; activate the pending revision before the next run. Expose the pending status clearly. Do not silently abort a run, overlap runs, or dispatch a follow-up with half-applied settings. An explicit Stop/Send now retains its existing semantics. Permission revocation or account invalidation must follow existing safety rules and prevent later unauthorized effects; define and test cancellation where deferral would be unsafe.

### Checkpoints and recovery

Version checkpoints containing objective, decisions, files, completed work, and remaining work. Add revision, update time, and source-message range/provenance. Provide a task-bound checkpoint update tool with revision checks that works during a run; reject stale writes and writes to another task. Preserve existing user-authored fields and the last good checkpoint on failure.

Seed the objective from the actual user assignment. Update progress at milestones, handoffs, and run completion, and before runtime replacement where possible. A bounded automatic fallback must keep recovery viable when the agent omits updates or a run crashes. Never substitute a generated summary for the preserved transcript, and do not overwrite useful fields with empty or unverified summaries.

Build replacement-runtime context from the checkpoint and budgeted, attributed history, including across model/provider changes where authorized. Historical assistant claims are prior conversation; current identity and instructions govern the new run. Preserve attachments and tool-result provenance without replaying side effects.

Add older-history retrieval scoped to authorized agent/task/message IDs with pagination, size limits, and attachment metadata. Include available ranges and omission notices in the recovery packet so the runtime can retrieve an earlier constraint instead of guessing. The entire transcript remains locally readable even when it exceeds the runtime budget. Do not treat a fixed 6,000-character tail as complete recovery.

### Queue and account safety

Preserve queued item IDs, task IDs, ordering, attachments, edit holds, and handoff/report correlation. Revalidate configuration revisions and referenced resources before dispatch. Safe configuration refreshes can update queue bindings without reassigning their task.

Changes to provider endpoint, account registration, billing identity, location, or access can change where context and commands go. Pause affected items for review rather than silently forwarding them. Preserve account isolation: never resume another registration's vendor thread or automatically send its history to a new identity. Local history remains readable while execution is blocked. Retain Send now priority, Stop override, shutdown-before-continuation, and exactly-once queue delivery semantics.

### Persistence and restart

Retain the flushed temporary-file/rename approach, add bounded maximum save latency, and make configuration/checkpoint/reset/queue transitions durable before acknowledging success. Preserve last-good recovery data and surface failures. Verify filesystem-specific crash guarantees; rename alone is not a claim of universal power-loss durability.

On restart, restore task identity, transcript, checkpoint, pending revision, and binding metadata. Mark interrupted output/tools as partial or failed, retain queue pause/review, and rehydrate unavailable bindings. Do not automatically replay external tool effects, expired approvals, or interrupted commands. Failed profile reads/migrations must never turn into an empty profile that overwrites saved chats.

### Explicit reset and reversible historical recovery

Explicit reset/new task creates a new empty checkpoint and fresh binding, while leaving earlier history accessible. Clearly distinguish task context from retained agent configuration and agent-level notes. Pause old-task queue items; never retarget them silently.

Offer a previewable Recover previous conversation action. Restore an existing task without a configuration-mismatch fork. For accidental historical splits, support explicit reversible linking/continuation with provenance, checkpoint-conflict review, and undo. Retain original sessions and message IDs. Do not infer that adjacent sessions should merge: legacy records lack reliable split-cause metadata. Recovery must preserve both the current task and the recovered task.

## Concrete recovered-session regression

Use a sanitized offline fixture derived from the verified Dwight setup session; do not commit local profile data or real session IDs. The actual original task was an assessment of Relay's intelligent UI against `https://github.com/thesysdev/open-intelligent-ui`, focused on useful ideas and adoption effort, with a constraint to ask before commands or edits. The recovered SSH work belonged to Jim and is unrelated.

Fixture: a Research Analyst agent has a setup task with that assessment objective, user preferences, transcript, and a pending setup proposal. Applying the role/skills must keep the original bot/task/message IDs, visible conversation, objective, and command/edit constraint. A replacement binding must recover the assessment rather than an empty task or Jim's SSH work. A legacy fixture with a post-approval empty task must allow preview/recovery of the original assessment without losing the newer continuity discussion. No completed research should be invented from the setup exchange.

## Implementation order

1. Add transition fixtures and centralize configuration transitions; remove implicit task creation from setup/config/drift paths and add skill revision coverage.
2. Add versioned checkpoint updates, attributed recovery packets, and authorized older-history retrieval; verify each adapter's binding replacement behavior.
3. Complete in-flight revision activation, queue/account validation, durable commits, rollback, and restart recovery.
4. Add explicit historical recovery/linking UI and migration provenance, preserving originals and undo.
5. Run focused offline tests, isolated renderer checks, typecheck and production build. Coordinate any later shared restart with Michael and wait for acknowledgment. Live vendor/Electron verification remains separate.

## Acceptance tests

| Scenario | Required evidence |
| --- | --- |
| Setup approval | Same bot/task/message IDs and visible transcript; role/skills apply; checkpoint/preferences and recovered assessment reach the next runtime. |
| Config matrix | Role/instructions/skill add/remove/content/inheritance/permissions/model/runtime/provider/default model/extensions/project changes preserve task identity and history; only supported bindings are reused. No implicit reset. |
| In-flight edits | Current run retains its snapshot; pending revision survives restart and activates once before the next run; no concurrent dispatch or half-applied configuration. Unsafe access changes stop unauthorized work. |
| Cross-engine recovery | Attributed older turns and durable decisions survive; current identity wins; attachment and tool references are usable; unavailable vendor threads recover without duplicate effects. |
| Large history | Early constraints outside the recent budget can be retrieved by authorized task/message range; omission is visible; unrelated agents/accounts cannot retrieve history. |
| Checkpoint races | Concurrent/stale updates reject safely; milestone/completion and crash fallback retain last-good fields and provenance; failed writes never acknowledge saved progress. |
| Queue | Order/IDs/attachments/edit holds persist; safe edits keep task bindings; account/destination changes pause; Send now, Stop override and exactly-once transcript delivery remain correct. |
| Restart/crash | Reload after each committed transition and during streaming; context and pending revisions survive; interrupted work is marked; queue remains recoverable without automatic side-effect replay. |
| Persistence failure | Inject write/rename errors and corrupt temporary files; sustained unrelated saves cannot starve durability; memory rolls back on failed transitions; original readable profile is preserved. |
| Explicit reset | Only intentional reset/new task starts empty; prior history remains accessible; stale queue items cannot execute in the new task. |
| Historical recovery | Recover the sanitized Dwight assessment without a fork; current task survives; linking is reversible, conflicts visible, migration idempotent, ambiguous history never auto-merged. |
| Account isolation | Different registrations, including equal display emails, never share bindings or receive unauthorized historical context; no silent billing fallback. |

Extend `scripts/test-setup.mjs`, `test-sessions.mjs`, `test-session-adapters.mjs`, `test-queue.mjs`, relevant skill/role/model tests, and account-isolation fixtures. Add isolated renderer coverage for pending edits, explicit reset, and historical recovery. Use offline adapters and temporary profiles; never exercise recovery tests against the live profile. Documentation review does not establish passing behavior tests.

## Remaining uncertainties

- Adapter-specific thread continuation, recovery injection, attachment support, and context budgets need focused tests; constructing recoveryContext is not sufficient evidence.
- Legacy splits lack reliable reason metadata, so recovery requires explicit selection rather than automatic merging.
- Automatic checkpoint generation needs a bounded cost, conflict, and failure policy; it must not block saving raw history or invent completed work.
- Define exact approval boundaries for changed destinations/account identities and cancellation semantics for in-flight access revocation.
- Confirm platform crash durability and last-good retention strategy before promising power-loss recovery.
- Existing tests may encode intentional excerpt loss or task forking on model changes; update them to the new requirement without weakening account isolation.

This deliverable is documentation only. Implementation, migration, behavior tests, live verification, and shared restart remain future work.
