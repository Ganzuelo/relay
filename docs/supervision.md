# Delegated work supervision

REL-16 builds on the work contract introduced by REL-14. Handoffs and dispatched tickets keep lifecycle data on the owner's task contract. When a ticket has no named coordinator, the user supervises it. Agent runtime status is separate: an idle agent can still own unfinished work.

Assignments move through queued, running, waiting, blocked, error, idle-unfinished, review and complete. A continuation carries the assignment forward without creating another copy of its lifecycle. State changes create durable, deduplicated events in the owner and coordinator conversations.

Agents use `report_work` to record a wait or blocker with a reason, or submit a result for review. Review requires a result, verification evidence and remaining gaps (`none` is valid). The coordinator uses `list_work` and `review_work` to inspect and accept the result or request changes. The user can do the same in **Tickets → Delegated work**. Sending a message, finishing a turn, or setting a ticket to Done does not bypass acceptance.

An unfinished or failed turn queues a normal follow-up for its coordinator. Follow-ups respect queue pauses, configuration and task bindings, approvals and ticket visibility. They do not replay the worker's commands. An explicit wait, declined approval or user stop does not trigger an automatic retry. Follow-ups are limited to three per assignment; after that, or if the coordinator is unavailable or has moved to another task, Relay escalates to the user once.

Startup and one-minute reconciliation inspect up to 100 assignments per pass, rotating through larger sets. Interrupted running work and handoffs lost on restart become unfinished for review; persisted follow-ups are not duplicated. A shared work view shows lifecycle, ownership, acceptance criteria, evidence and remaining gaps, with a link to the owner's chat for pending approvals.

Older contracts without lifecycle data remain readable. Newly dispatched tickets and new handoffs receive lifecycle records. A plain consultation message does not create a new assignment.

Verification: `npm run test:agents`, `npm run test:queue`, `npm run test:sessions`, `npm run test:tickets`, `npm run test:tickets-ui`, and `npm run typecheck`. The UI test uses a hidden Electron window and writes its review screenshot to `scratch/tickets-ui/supervision-review.png`; it does not contact a vendor runtime.
