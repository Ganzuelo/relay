# Task worktrees

Git projects isolate coding tasks in their own worktrees by default. The setting is **Isolate coding tasks in worktrees**, under Coding tasks in Project settings. Turn it off and tasks share the project folder. A non-Git folder cannot turn it on.

The usual local sequence is: create the branch and worktree, edit, test, commit on the task branch, merge into the recorded integration branch, verify, then remove the worktree. Pushing is separate and stays under the existing command policy (`git push` still asks).

## Using it

Trust the project folder first (see [project-folder-trust.md](project-folder-trust.md)). With the setting on, **Work in <project>** gives the task its own worktree. **Work in the shared <project> folder** is the explicit exception. A project with the setting off still offers **Work in a <project> worktree**.

- **Integration branch.** Relay records it on the project: the origin default, otherwise `main`, otherwise `master`. It never substitutes whichever branch happens to be checked out. The project page shows the name, and review shows it again before the merge. This repository records `main`.
- **Creation.** The worktree is created on the task's next run, from the integration branch's current commit, on branch `relay/task/<id>`, in `%APPDATA%\Relay\relay\project-workspaces\<id>`. Uncommitted changes in the project folder are not copied. Dependencies such as `node_modules` are not copied either; agents are told to install them in the worktree.
- **While it runs.** The runtime's working folder is the worktree. Auto agents edit it and run non-risky commands without asking. Folder trust covers that app-managed worktree; permission ceilings still apply, so a narrower grant does not. The shared checkout stays readable but is not writable without approval. The agent tests and commits on its branch. It is told never to push, merge, or switch branches. Read-only agents get no worktree and read the shared checkout.
- **Review.** The chip above the composer shows the branch. **Review changes** lists the files and the diff against the base commit (truncated at 400 KB), and names the integration branch.
- **Merge** (user only, agent idle). Relay merges the task branch into the recorded integration branch (`--no-ff`) only when the project folder is already on that branch and the worktree is clean. It then checks that the merge landed on that branch and removes the worktree. It does not commit leftover files and it does not push. Uncommitted work, a checkout on another branch, or a conflict keeps the worktree and posts one request saying what to do. Merges run with Git hooks disabled.
- **Discard** (user only, two clicks). Removes the worktree and its branch without touching the checkout.
- **Afterwards.** The task stays in worktree mode; its next run starts a fresh worktree from the integration branch. The runtime's saved conversation is dropped whenever the working folder changes, and the task continues from its checkpoint and recent excerpts.

## Ownership

Exactly one task owns a worktree. A continuation (**Continue in a new session**) takes it over, while a plain new task gets a fresh one. With isolation on, that new task is a worktree task even if the previous one was explicitly using the shared folder. A handoff moves the worktree to the recipient's task, and the sender's next run starts a new worktree. Consultation messages and delegations don't share a worktree: the recipient can edit only its own workspace and asks before anything else. Every new worktree gets a random identity, so handed-over or merged worktrees never collide with new ones.

Changing a task's project or switching it back to the shared checkout requires merging or discarding its worktree first. Revoking folder trust stops bound runs, and later runs refuse until the folder is trusted again; the worktree itself is kept. Relay only ever removes folders inside its own workspace store.

## Implementation map

- `src/main/projects.ts`: `prepare` (creation and re-validation, pre-existing), `worktreeChanges`, `mergeWorktree`, `removeWorktree`.
- `src/main/coordinator.ts`: `setTaskProject(…, mode)`, `prepareTaskWorktree` at run start, `workingFolder`/`writableFolders`/`chosenFolder`, merge/discard/review IPC, continuation and handoff transfer, folder instructions.
- The former composer worktree choices, chip and `WorktreeDialog` are available in git history at `a3fe88d`; those controls have not been ported to `src/app`.
- Tests: `npm run test:worktree` (real Git repository, real coordinator and Claude adapter callback).

## Limits

- Not verified against live Claude Code or Codex sessions.
- Dependency installs are per worktree, which costs time and disk space for large projects.
- A queued handoff that is later canceled leaves the worktree on the recipient's task, where it can still be merged or discarded after switching to that task.
- A worktree left on an older, inactive task is only reachable by switching back to that task.
- Project-scheduled tasks (`session.projectId`: Start task and project ticket tasks) run through the same worktree path, plus a per-repository writer lease; see [projects.md](projects.md#execution-and-workspaces).
