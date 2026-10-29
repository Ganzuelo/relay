# Task worktrees

A task bound to a trusted local Git project can work in its own Git worktree instead of the shared checkout. The agent edits, builds and tests on its own branch, and the user reviews and merges the result. Parallel agents no longer edit the same files in one checkout.

## Using it

Open the composer's **+** menu and choose **Work in a <project> worktree**. **Work in <project>** keeps the shared checkout. The project must be a local Git repository whose folder you trust (see [project-folder-trust.md](project-folder-trust.md)).

- **Creation.** The worktree is created on the task's next run, from the checkout's current `HEAD`, on branch `relay/task/<id>`, in `%APPDATA%\Relay\relay\project-workspaces\<id>`. Uncommitted changes in the checkout are not copied, and the creation event says so. Dependencies such as `node_modules` are not copied either; agents are told to install them in the worktree.
- **While it runs.** The runtime's working folder is the worktree (Claude Code `cwd`, Codex thread `cwd` and `workspace-write` root). Auto agents edit it and run non-risky commands without asking. The shared checkout stays readable but is not writable without approval. Agents may commit on their branch, but are told never to push, merge or switch branches. Read-only agents get no worktree and read the shared checkout.
- **Review.** The chip above the composer shows the branch. **Review changes** lists the changed and new files and shows the diff against the base commit (truncated at 400 KB).
- **Merge** (user only, agent idle). Relay commits any pending changes on the task branch using the task title, then merges the branch into whatever the checkout has checked out (`--no-ff`). It then removes the worktree and branch. Git refuses to overwrite your own uncommitted changes. A conflicting merge is aborted, so the checkout is left as it was and the worktree is kept for the agent to update. Merges run with Git hooks disabled, like the rest of Relay's Git calls.
- **Discard** (user only, two clicks). Removes the worktree and its branch without touching the checkout.
- **Afterwards.** The task stays in worktree mode; its next run starts a fresh worktree from the new `HEAD`. The runtime's saved conversation is dropped whenever the working folder changes, and the task continues from its checkpoint and recent excerpts.

## Ownership

Exactly one task owns a worktree. A continuation (**Continue in a new session**) takes it over, while a plain new task gets a fresh one. A handoff moves the worktree to the recipient's task, and the sender's next run starts a new worktree. Consultation messages and delegations don't share a worktree: the recipient can edit only its own workspace and asks before anything else. Every new worktree gets a random identity, so handed-over or merged worktrees never collide with new ones.

Changing a task's project or switching it back to the shared checkout requires merging or discarding its worktree first. Revoking folder trust stops bound runs, and later runs refuse until the folder is trusted again; the worktree itself is kept. Relay only ever removes folders inside its own workspace store.

## Implementation map

- `src/main/projects.ts`: `prepare` (creation and re-validation, pre-existing), `worktreeChanges`, `mergeWorktree`, `removeWorktree`.
- `src/main/coordinator.ts`: `setTaskProject(…, mode)`, `prepareTaskWorktree` at run start, `workingFolder`/`writableFolders`/`chosenFolder`, merge/discard/review IPC, continuation and handoff transfer, folder instructions.
- `src/renderer/components/ChatView.tsx`: composer menu choices, chip, `WorktreeDialog`.
- Tests: `npm run test:worktree` (real Git repository, real coordinator and Claude adapter callback; hidden-Electron ChatView with mocked IPC).

## Limits

- Not verified against live Claude Code or Codex sessions.
- Dependency installs are per worktree, which costs time and disk space for large projects.
- A queued handoff that is later canceled leaves the worktree on the recipient's task, where it can still be merged or discarded after switching to that task.
- A worktree left on an older, inactive task is only reachable by switching back to that task.
- The older `session.projectId` path (project scheduling) is still disabled.
