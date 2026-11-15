# Project folder trust (REL-24)

Implementation and review notes. Calyspo completed a focused static boundary pass with no confirmed new vulnerability and closed the ambiguous Glob-expansion concern after inspecting the conservative guard and regressions. Calyspo did not rerun tests/build. The limitations below remain; coordinator acceptance is pending.

## Behavior and activation

Build with `npm run build`, then relaunch Relay after review. Existing projects remain untrusted; open the project and use **Project settings → Folder access → Trust folder…**. Adding a local project or saving a different local location opens a native confirmation naming the project and canonical folder. **Not now** saves the project without trust. The default button and Escape decline consent. Remote SSH locations retain their existing connector approvals.

Standard agents reuse trust for eligible Read, Glob and Grep calls. Standard edits and commands still ask. Auto agents reuse the folder for file edits while risky command approvals stay in place. Read-only agents stay read-only. The project/task must be identified by an application-owned session or ticket contract; trust does not expose every trusted project to every task.

### Task binding and peer runs

Choose **Work in <project>** from the composer's + menu to bind the current task to a trusted local project (`TaskSession.trustedProjectId`, set only through renderer IPC). A chip above the composer shows the binding; its close button clears it. Binding requires valid trust and an idle agent, and revokes the task's collaboration grants. New tasks, continuations, handoffs and delegated tasks keep the binding. A ticket from a different project makes the binding ambiguous, so neither applies. Revoking trust stops runs on bound tasks.

Runs started by another agent are capped by the sender's mode and writable folders. The recipient keeps its own private Relay workspace. It gets the project folder only when the sender's folders include it. Previously every peer-started run fell back from Auto to Standard, because the sender's folders never contained the recipient's workspace. A chosen working folder (`cwd`) outside the sender's folders still falls back to Standard.

Git projects isolate coding tasks in their own worktrees by default. Folder trust covers those app-managed worktrees; permission ceilings still apply. See [task-worktrees.md](task-worktrees.md).

Standard instructions now say that Relay asks the user before each edit or command. The old "Ask before commands and edits" wording led runtimes to request escalation, and to ask in chat, for reads. `list_work`, `list_tickets`, `manage_ticket` and `report_work` no longer prompt in Claude Code. `review_work`, `resolve_work`, `set_task_contract` and `claim_areas` still ask in Standard (`RELAY_TOOLS_ASK` in `src/main/adapters/types.ts`). Regressions: `scripts/test-task-trust.mjs`, `scripts/test-ticket-permissions.mjs`.

Use **Revoke trust** in Folder access. Revocation requests cancellation of affected active runtimes/tools and invalidates collaboration provenance, including original ticket provenance after transfer. Future, queued and resumed work must consult current trust. Trust is never copied into durable task folder grants. Already-started operations may finish; cancellation is not OS-level revocation of open handles or a guarantee that every spawned descendant is killed. Renew the authorized task from the user after cancellation.

## Implementation map

- `src/shared/projectTrust.ts`: versioned consent record, root identity and generation.
- `src/main/projectTrust.ts`: consent creation/validation, conservative read-tool eligibility and containment.
- `src/main/paths.ts`: nearest-existing-ancestor canonicalization, dangling-link and traversal rejection.
- `src/main/risk.ts`: canonical containment for file approval checks; command risk policy unchanged.
- `src/main/projectTrustController.ts`: user-only native confirmations, coalescing and stale-response rejection.
- `src/main/projects.ts`: preserve valid explicit consent on metadata edits; invalidate on location change/remove.
- `src/main/coordinator.ts`: task/ticket binding, sender ceiling intersection, live writable/read authority and cancellation.
- `src/main/main.ts`, `src/preload/preload.ts`, `src/shared/types.ts`: renderer-only consent/revoke IPC; no agent tool can mint consent.
- `src/main/adapters/claude-code.ts`, `src/main/adapters/types.ts`: live callback at canUseTool; no additionalDirectories or auto-approve setting.
- `src/renderer/components/ProjectFolderAccess.tsx`, `Projects.tsx`: validated status and accessible controls.

The Codex adapter already uses native filesystem reads rather than separate Read/Glob/Grep callbacks. Its Standard shell commands continue to ask; this feature does not classify shell commands as reads or loosen its sandbox/approval settings. Its file-change approval checks receive the same live writable folders and canonical containment. API-backed chat adapters gain no new native filesystem execution.

## Diagnosis and evidence

Bluey reconstructed the reported prompts as Claude Code agent mode, permissionMode default, Relay Standard, no task folder grant, project outside cwd. canUseTool generated `Bluey wants to use <Tool>` for Read/Glob/Grep. The full rendered prompt card was not captured.

`npm run test:project-trust` runs containment, coordinator/store lifecycle, actual adapter callbacks with mocked vendor transports, and a hidden Electron component test with mocked IPC. The adapter test reproduces 20 untrusted Standard read approvals, then allows 22 trusted read/search calls without approval. Standard Write/Edit/Bash and risky commands retain approval; live revoke restores the read approval path. The real coordinator/store test covers explicit cancel/confirm, metadata save, restart reuse, durable revoke, task isolation, sender ceiling, real handoff reuse, active cancellation, changed locations, coalesced dialogs and stale responses. The UI test exercises status, accessible controls, trust/revoke results, invalid identity and missing folders.

Checks passed: `npm run typecheck`, `npm run test:project-trust`, `npm run test:paths`, `npm run test:commands`, `npm run test:projects`, `npm run test:sessions`, `npm run test:agents` (56 checks), and `npm run build`. Final focused checks are rerun after review changes.

Platform evidence: Node v22.23.1; Microsoft Windows NT 10.0.26300.0; C: NTFS. Windows junction escape/retarget and root replacement tested. Existing path suite also passes its mapped-drive alias check. This is not evidence of durable trust on every network filesystem or an OS reboot.

## Limits requiring review

Path validation and recursive preflight are not atomic with native SDK file operations. A link or ancestor replaced between check and use can race the check. No handle-based filesystem broker or OS sandbox was added. Glob patterns use only a small literal/slash/*/? grammar; braces (including extension lists), extglobs, character classes, escapes, colon/absolute roots and parent-like components retain approval. Grep glob filters use the same restriction. This conservatively closes the ambiguous expansion concern without relying on undocumented vendor parsing. Regression cases cover the reported `{../outside,inside}/**` and related forms through both the validator and actual adapter callback.

Recursive Read/Glob/Grep eligibility is conservative: links anywhere in a search tree, more than 10,000 entries, depth over 64, unreadable paths, traversal and unknown identity fall back to approval. That may retain prompts for large or linked trees.

Root consent uses native realpath, device/inode and creation time, rechecked live. Missing/corrupt/unknown records and unsupported zero identity fail closed. Canonical spelling comparison is exact to avoid assuming all Windows folders are case-insensitive; aliases may conservatively prompt. Filesystem identity reuse, platform-specific reparse behavior, hostile concurrent mutation and non-NTFS durability need further review/coverage. No native live-vendor before/after session or full-app native-dialog visual test has been performed; actual adapter callbacks and real hidden Electron component behavior are tested with mocked boundaries.

The working tree includes unrelated team changes. No combined commit has been made. This note describes REL-24 only and does not claim acceptance or deployment.
