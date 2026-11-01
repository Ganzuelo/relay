# Checkpoints

Relay snapshots a project task's folder before every agent turn, so a bad turn can be rolled back. Snapshots go into a hidden "shadow" Git repository in Relay's own store. The folder's real `.git`, if it has one, is never touched: no commits, branches, index or status changes appear in the user's history. The idea comes from Hermes Agent (see [hermes-agent-analysis.md](hermes-agent-analysis.md), item 2).

## Using it

A task bound to a trusted local project (see [project-folder-trust.md](project-folder-trust.md)) shows **Checkpoints** in the chip above the composer. It lists snapshots newest first, each labelled with the turn it preceded ("Before Builder's turn").

- **Roll back** (user only, agent idle, two clicks). Restores every file in the folder to that moment: edits revert, deleted files return, and files created since are removed. Relay snapshots the current state first ("Before rollback to …"), so a rollback is itself undoable from the same list. The chat records the rollback.
- **What's covered.** The task's worktree, or the shared project folder for shared tasks. Remote (SSH) projects have no folder trust and no checkpoints.
- **What's skipped.** Anything the folder's `.gitignore` ignores, plus `node_modules/`, `.venv/` and `__pycache__/`. Nested Git repositories are recorded as a commit pointer, not their contents. Empty folders aren't tracked, so a rollback leaves them behind.
- **Rolling back doesn't touch Git state.** Restored files show up as ordinary changes in the real repository; Relay doesn't commit, reset or switch branches.

## Limits

- **One snapshot per turn,** and none when nothing changed since the last one.
- **20 snapshots and 500 MB per folder.** Past either cap, the oldest snapshots are dropped: the kept chain is rebuilt on a fresh root with the same trees, labels and times, then unreachable objects are pruned. Kept snapshots get new ids, so the list is re-read after each change.
- **Fail-open.** A snapshot error (Git missing, a locked file) never blocks the turn. Rollback errors are shown in the dialog.
- **Not a trigger on each edit.** Hermes also snapshots before destructive shell commands mid-turn; Relay snapshots once at turn start only.

## How it works

The shadow repository for a folder is `%APPDATA%\Relay\relay\checkpoints\<sha1 of the folder path>.git`, used as `--git-dir` with the folder as `--work-tree`. Every Git call disables hooks, fsmonitor, commit signing, autocrlf and terminal prompts, so the user's global Git config can't break or slow snapshots. Calls for one folder are serialized, since tasks sharing a folder can start turns at the same moment and Git allows one index writer.

## Implementation map

- `src/main/checkpoints.ts`: `CheckpointService` (`snapshot`, `list`, `restore`, `restoreFile`, cap enforcement).
- `src/main/coordinator.ts`: `snapshotTaskCheckpoint` before each run (after worktree preparation), `listTaskCheckpoints`, `restoreTaskCheckpoint` (refused while the agent runs).
- `src/renderer/components/ChatView.tsx`: **Checkpoints** button and `CheckpointsDialog`.
- Tests: `npm run test:checkpoints` (real Git: untouched real history, rollback and its undo, per-file and folder restore, count and size caps, parallel snapshots, a hostile global Git config, coordinator wiring) and the hidden-Electron ChatView test in `npm run test:worktree`.
- Per-file restore (`restoreFile`) exists in the service but isn't exposed in the UI or to agents yet.
