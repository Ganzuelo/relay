# Delegated work supervision

## Current renderer (2026-11-15)

Open **Tasks → Delegated work** in `src/app` to inspect assignments independently of runtime status. The page shows the owner, coordinator, ticket, acceptance criteria, result, verification, gaps, and plain lifecycle labels. Search matches the owner, deliverable or ticket key; **Show closed** includes accepted, canceled and superseded work.

Review submissions offer **Accept as complete** and **Request changes** (with a reason). **Close without accepting** requires a reason and can cancel the assignment or supersede it with an eligible replacement. A linked ticket follows the replacement; cancellation leaves the ticket unchanged. Existing coordinator checks remain the authority, and errors stay in the form. No permission policy changed. **Open agent** goes to the owner's current chat, including pending approvals.

The historical **Tickets → Delegated work** references below describe the legacy renderer.

## Turn preparation (2026-11-15)

A turn reserves its agent before project preparation can yield. Busy checks cover both preparation and active execution, including task/configuration changes, review/closure on the same assignment, queue dispatch, handoffs and reconciliation. Stop and Send now cancel preparation; cancellation keeps the original prompt undelivered and releases any acquired writer lease. A prepared worktree remains reusable. Ordinary projectless turns avoid the unnecessary checkpoint await.

`test-project-execution` gates a real checkpoint path to verify queue order and Send now, and holds a writer lease to verify immediate busy guards, Stop, stopped presentation, retry and lease cleanup. Existing sessions, roles, setup, queue, routines and agent regressions also pass with offline transports. `test:delegated-work-ui` covers the current renderer's review, cancel/supersede, keyboard replacement selection, errors, search and closed evidence; screenshots are saved under `scratch/delegated-work-ui`.

REL-16 builds on the work contract introduced by REL-14. Handoffs and dispatched tickets keep lifecycle data on the owner's task contract. When a ticket has no named coordinator, the user supervises it. Agent runtime status is separate: an idle agent can still own unfinished work.

Assignments move through queued, running, waiting, blocked, error, idle-unfinished, review and complete. A continuation carries the assignment forward without creating another copy of its lifecycle. State changes create durable, deduplicated diagnostics for the owner and captured coordinator task. Automatic queued/running/waiting/review/completion changes project into one updating assignment indicator; explicit waits, meaningful blockers/errors and authored results remain conversational.

Agents use `report_work` to record a wait or blocker with a reason, or submit a result for review. Review requires a result, verification evidence and remaining gaps (`none` is valid). The coordinator uses `list_work` and `review_work` to inspect and accept the result or request changes. The user can do the same in **Tickets → Delegated work**. Sending a message, finishing a turn, or setting a ticket to Done does not bypass acceptance.

An unfinished or failed turn queues a normal follow-up for its coordinator. Follow-ups respect queue pauses, configuration and task bindings, approvals and ticket visibility. They do not replay the worker's commands. An explicit wait, declined approval or user stop does not trigger an automatic retry. Follow-ups are limited to three delivered attempts per assignment; invalidated queued reminders spend no attempt; after that, or if the coordinator is unavailable or has moved to another task, Relay escalates to the user once.

Startup and one-minute reconciliation inspect up to 100 assignments per pass, rotating through larger sets. Interrupted running work and handoffs lost on restart become unfinished for review; persisted follow-ups are not duplicated. A shared work view shows lifecycle, ownership, acceptance criteria, evidence and remaining gaps, with a link to the owner's chat for pending approvals.

Older contracts without lifecycle data remain readable. Newly dispatched tickets and new handoffs receive lifecycle records. A plain consultation message does not create a new assignment.

Supervision prompts carry typed internal provenance (`Message.internal`, kind `supervision`, assignment ID and revision). The current prompt still reaches the intended adapter; the persisted diagnostic row is excluded from chat projection, subsequent model history, and recovery excerpts. Queue previews show a safe follow-up label, including accessibility text and tooltips. Internal items cannot be edited, steered or rebound into user messages. Internal prompts cannot seed task titles or checkpoint objectives. Authored lookalikes, approvals, errors, results and explicit waits/blockers remain visible. Untyped historical supervision prompts remain visible: Relay does not guess their provenance from a text prefix. Existing vendor threads may already contain earlier delivered prompts; filtering does not erase vendor-side history.

The coordinator uses `acknowledge_review` with the exact owner ID, session ID and revision from `list_work`, `waiting=true`, and a reason to acknowledge a submitted review and explicitly wait on the user. This persists a wait on that assignment revision, without accepting it or pausing unrelated work. Reconciliation and queued dispatch both respect it, including after restart. The wait is exposed in `list_work` and the coordinator task context. After a relevant user answer the coordinator calls the same tool with `waiting=false`; interpreting relevance belongs to the model, rather than a broad “any user message” reset. Unrelated replies leave waits intact. New review evidence/lifecycle revisions invalidate the old wait. A stale revision, wrong coordinator/task, expired authority or closed/reassigned ticket cannot acknowledge or resume it. No approval policy or acceptance receipt behavior changes.

Activation requires loading the rebuilt application through the normal release/restart process; these source changes do not alter a running instance. No automatic relaunch is required or performed by the verification scripts. The hidden renderer test uses an isolated Electron profile.

Supervision-noise verification: `test:agents` exercises the real coordinator, adapter boundary and MCP acknowledgement tool, including a fresh coordinator loaded from persisted state, queued waits, revision mismatch, unrelated assignments, relevant resume and new evidence. `test:work-lifecycle` verifies storage reload, direct API/excerpt filters and the real hidden ChatView, retaining authored lookalikes, approvals, errors and substantive results. `test:queue`, `test:sessions`, `test:tickets`, `test:handoff-ui`, typecheck and production build cover the adjacent dispatch/context/renderer boundaries. All model/vendor transports in these regressions are offline fixtures; live model relevance decisions remain for coordinator/user acceptance.

Verification: `npm run test:agents`, `npm run test:queue`, `npm run test:sessions`, `npm run test:tickets`, `npm run test:tickets-ui`, and `npm run typecheck`. The UI test uses a hidden Electron window and writes its review screenshot to `scratch/tickets-ui/supervision-review.png`; it does not contact a vendor runtime.


## Delivery validity and review integrity (2026-10-30)

Every new reminder binds the assignment/revision, owner task, captured coordinator task, exact current authority grant, and a snapshot of instruction-bearing contract/evidence fields. The same validator runs before queueing, at arbitration, after asynchronous preparation and immediately before durable queue consumption. Reconciliation also prunes paused/busy queues. Completion, cancellation/reassignment, supersession, evidence drift, review waits, session changes and revoked/replaced authority silently invalidate reminders. Old queued references without the new binding are dropped conservatively; they cannot mint authority on restart. After renewed user authority, reconciliation may create a fresh valid reminder for unfinished work. Raw delivered diagnostic rows remain stored.

Runtime activity no longer withdraws a review submission or clears its exact-revision wait. Status queries, peer turns and approval callbacks preserve state/result/evidence/gaps/revision. The owner may explicitly withdraw review using report_work with reopenReview=true and a reason in a user-initiated implementation turn. The model must establish that the user requested changes; this flag is never inferred from message prefixes. Peer/internal turns cannot use it. Coordinators request changes through review_work; it retains active-owner exclusion, evidence requirements, ticket checks, captured coordinator session and current authority checks. Updated review evidence is a new revision and clears the old wait.

See [investigation, regression evidence and activation checklist](supervision-fix.md). No permission policy changed.

## Harness audit: holds, closing work and plan resumes (2026-11-14)

**Assignment status is separate from runtime activity.** `WorkProgress.detail` records what a wait or blocker is held on (`approval`, `user`, `agent`, `stopped`, `declined`, `revoked`, `changes-requested`, `interrupted`). Relay sets it at the transition; it is never read from message text. `workStatus()` in `src/shared/workLifecycle.ts` turns state and detail into one label (Working, Waiting for an agent, Waiting for you, Waiting for your approval, Stopped, Approval declined, Blocked, Ready for review, Complete, Superseded, Canceled, Interrupted). `list_work` returns that label as `status`, plus `ownerBusy` for whether a turn is running on the assignment right now. Records saved before `detail` existed are mapped from the exact reasons Relay used to write.

**Holds.** A turn moves an assignment to running unless it is held on the user: an explicit `report_work` wait or blocker, a stop, a declined approval or revoked authority. Only the user's own turn, a dispatch of the work, or the owner reporting `running` releases a hold. A message from another agent does not. `report_work` takes `waitingOn: 'user' | 'agent'`; `user` also puts the wait in the user's notifications, `agent` lets the other agent's answer release it.

**Closed work.** `superseded` and `canceled` close an assignment without accepting it. Result, evidence and gaps are kept, and `closure` records who closed it, when, why and what replaced it. Closed and complete assignments are never reopened: a new user message on that task starts a new task, and a late `report_work` is refused.

- Accepting a replacement with `review_work` supersedes earlier attempts on the same ticket that were interrupted or abandoned. An attempt with its own submission still waits for its own review.
- `resolve_work` (coordinator of the assignment, or the user from **Tickets → Delegated work → Close without accepting**) closes one assignment. `superseded` needs the replacement; the ticket follows the replacement and is marked done only when that is accepted. `canceled` leaves the ticket as it is. It refuses while the owner is running a turn on that assignment, and it never accepts work.
- Marking a ticket done still requires every open assignment on it to be accepted. The error now names the open assignments.
- Review is refused only while the owner is running a turn on the same assignment. Being busy on another task no longer blocks acceptance.

**Plan resumes.** A plan's goal is the request the delegating turn was answering, not the task's starting objective. A reply joins the plan whose ask it answers, so an older plan on another task cannot swallow it. At each check the plan resumes only if nobody it waits on is still working (running, or with the ask in their inbox). Replies already in are shown after ten minutes even if another agent is still working. If an agent's turn ends without a reply, the primary is told once; if the primary then says nothing, the user gets one line and automatic resume stops until a reply or a user message. After a restart an open plan cannot resume on its own, so the primary's chat says so once.

Regressions: `npm run test:harness` (12 checks: stale goal, resume while working, quiet agent and late reply, concurrent plans, tool list coverage, review while busy, holds, status labels, supersede, resolve_work authority, restart, unavailable ticket).

### Runtime differences

| | Claude Code | Codex |
|---|---|---|
| Relay tools in `RELAY_TOOLS` | Pre-approved, no prompt | No prompt |
| `review_work`, `resolve_work`, `set_task_contract`, `claim_areas` (`RELAY_TOOLS_ASK`) | Prompt in Standard, refused in Read only | No runtime prompt; Relay's own checks are the only gate |
| Tool list | Whatever Relay's MCP server registers for that agent; memory and setup tools appear only when enabled | Same |

A model's name does not say which tools exist. Agents should rely on the tools their run lists; `test:harness` fails when a registered tool is in neither list.
