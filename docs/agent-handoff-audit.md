# Agent handoffs and worktrees audit

Audit date: 2026-11-15. Scope: requirements §3, handoff/delegation behavior, and worktree isolation. Skills are out of scope.

## Implemented behavior

- `handoff_task` transfers ownership of the current task. The receiver gets a new task session with a bounded checkpoint (objective, decisions, files, completed, remaining), recent transcript excerpts, contract metadata, and a handoff card. The sender's existing worktree moves with the task when available; the sender can then create a fresh worktree for subsequent work.
- `delegate_task` splits a project task into a structured subtask. It preserves the delegator's task and worktree, creates a recipient task in the same project, attaches a work contract and optional normalized area claims, and lets the recipient create its own worktree on first execution. Remote projects and non-project tasks are rejected. The delegator supervises through work reporting/review. Independent worktrees allow concurrent execution when adapter boundaries are verified; adapters with unverified boundaries use serialized shared workspaces (`shared-serialized`). Area claims are logical ownership signals, not filesystem locks.
- Agent-initiated handoffs/delegations classified as ordinary `agent` initiation require Relay approval. Primary-agent, role-authorized, task-authorized and user-mentioned routing use their configured authorization paths. Sharing additional folders is separately approved. User-initiated handoff uses the handoff UI path.
- Concurrent recipient runs queue delivery; handoffs carry ownership/checkpoint metadata and are delivered into a dedicated task context. Parallel subtask isolation is Git worktree based, with area claims as logical ownership signals, not filesystem locks.

The implementation is in `src/main/coordinator.ts` (`handoffTask`, `delegateTask`, `buildHandoffPayload`, `stageHandoffSession`) and `src/main/projects.ts` (worktree creation, validation, merge/discard lifecycle).

## Coverage and verification

- `scripts/test-worktree.mjs` exercises worktree creation and execution paths, merge/conflict/discard behavior, continuation, user handoff transferring a worktree, and a sender receiving a fresh worktree afterward.
- `scripts/test-project-execution.mjs` exercises structured delegation, recipient task contract/project/claims, independent worktree creation, sender worktree preservation, invalid self/non-project delegation, remote delegation refusal, and boundary checks.
- `npm run test:project-execution` passed on 2026-11-15 (`project-execution: all checks passed`). Root also reports all 62 offline checks in `scripts/test-agents.mjs` passed, including handoff approval and queue coverage.
- `node scripts/test-worktree.mjs` passed (`worktree: all checks passed`). The first sandboxed `npm run test:worktree` run reached the UI assertion but Electron exited with `2147483651`; rerunning `node scripts/test-worktree-ui.mjs` outside the sandbox passed. The UI verifies the real ChatView worktree controls and project mention binding.

## Gaps / requirement wording

- Requirements §3 still describes a generic MCP `handoff(to, goal, context)` with selected messages and artifacts. The shipped tools are `handoff_task` for ownership transfer and `delegate_task` for parallel project subtasks; their context packet is a checkpoint plus recent excerpts and inferred/declared files. There is no explicit arbitrary selected-message/artifact attachment packet. Update §3 when the product contract is next revised; this is a documentation mismatch, not a blocker for worktree isolation.
- Worktree tests prove user handoff moves a worktree and project delegation keeps the sender's worktree while making the recipient one. The ordinary agent-initiated approval path and exact approval classification matrix are covered by the broader offline agent harness, per the root test run; add focused coverage if that authorization policy changes.
- Requirements §3 also calls for per-project `read_shared_context` / `write_shared_context` tools. No such tools or implementation were found under `src/`; shared context is therefore an additional explicit §3 gap, separate from worktree completion.

## Related follow-up observations

- Proactive primary-agent check-ins remain outstanding as recorded in `docs/todo.md`; this audit found no proactive check-in implementation in the handoff/worktree path. Scope it as a routine/trigger scheduling and notification behavior task, separate from handoff completion.
- `review_work` and `resolve_work` are in `RELAY_TOOLS_ASK` for Claude Code, while Codex does not add its own prompt for Relay MCP calls. Relay's own checks and approval flow remain authoritative. The todo's question is a runtime UX consistency decision; audit adapters and add paired offline permission tests before making any policy change.

## Assessment

The core worktree isolation requirement for parallel handoffs is implemented and offline integration-verified, with concurrency dependent on a verified adapter boundary. The todo item can be checked as completed if it is scoped to worktree-backed project handoffs/delegations. Track the §3 generic-packet wording and absent shared-context tools separately; neither blocks the scoped worktree item.
