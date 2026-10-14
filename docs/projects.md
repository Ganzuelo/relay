# Projects

Projects associate a folder and instructions with a task. Agents retain their own identity and default folder. The approved implementation sequence begins with metadata, task context and isolated workspace preparation.

## Implemented foundation

- Persisted project metadata and task-bound workspace descriptors, with migration for older profiles.
- Case-insensitive agent/project name collision checks and canonical folder validation.
- Task configuration fingerprints include attached project instructions, policy and execution path.
- `ProjectService` prepares a separate branch and worktree for a Git writing task, reuses a verified recorded workspace, and records the base commit and whether the source checkout has uncommitted content.
- Original dirty/untracked files are preserved. Workspace preparation disables checkout hooks and never commits, stashes, resets, merges or deletes source work.
- Non-Git writing assignments require serialized mode. Read-only assignments do not create branches/worktrees.
- Canonical repository identity is shared across its worktrees and subfolder projects. Concurrent preparation of the same task is deduplicated. Invalid paths, branch changes, unrecorded leftover worktrees, unborn repositories and missing committed subfolders fail closed.

The service prepares workspaces only. It does **not** implement a writer scheduler, an OS write sandbox, merge ownership or an agent inbox. Project execution is gated in the coordinator until those safeguards are integrated and verified.

The sidebar part of stage 3 is built (see `docs/projects-sidebar.md`): a Projects section with create, pin, rename, restyle and remove, a project page, and agent-row project chips. Start task stays disabled while execution is gated, so live dots and task rows stay empty in real use; they are derived from `TaskSession.projectId` and agent status, and covered with sample tasks. Until reviewed merges (stage 4), any task with a Git worktree branch counts as "ready to review" once its agent stops. `ProjectService.touch` updates `lastActivityAt`, but nothing calls it yet: the coordinator should call it when a project task changes state once execution is enabled. In the meantime the sidebar orders projects by the latest activity of agents on their tasks. Project mentions are still to come.

## Next implementation stages

1. Writer leases, stop/restart reconciliation and adapter boundary verification. Runtimes with unverified boundaries serialize project writers; cwd alone is not isolation.
2. Structured project/task delegation, live activity, atomic area claims and a durable inbox for busy agents.
3. Sidebar creation/task views, grouped agent/project mentions and instruction-file policy enforcement.
4. One integration owner per repository, reviewed merges, conflicts and retained-workspace recovery.

Project memory and connectors are deferred. Claims will describe logical work ownership; they will not be advertised as filesystem write locks.

## Verification

`npm run test:projects` exercises disposable real Git repositories/worktrees, preservation of dirty/untracked files, checkout-hook suppression, concurrent setup, junction aliases, subfolders, branch/path validation, non-Git assignment, reuse after service restart, task configuration and persistence. It does not invoke a vendor model or prove a runtime sandbox.
