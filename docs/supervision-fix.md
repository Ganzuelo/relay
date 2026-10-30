# Supervision noise and stale reminders — 2026-10-30

## Checkout and activation evidence

Initial checkout: clean `main`, HEAD `a96f07f7f1d7a65a8dcee5655f3fe8dee21996b5`, equal to the locally recorded `origin/main`. No AGENTS.md was found in the repository or ancestor directories. No worktree/PR requirement was present. The prior implementation was present in source, not assumed absent.

Read-only process inspection found Relay PID 53468, launched as `electron.exe .` from this repository at 2026-10-29 20:29:15 local time. Before this task's build, dist/main/main.cjs had that same modification time and contained the acknowledge_review implementation. The renderer build was timestamped 20:21:20. This establishes on-disk code and process timing, not the exact bytes loaded by that process, its renderer cache or its vendor-side conversation. No live chat/task records were read or changed for verification. This task rebuilt dist, but did not restart Relay, deploy, push or change credentials.

## Root causes and changes

| Finding in the verified starting source | Scoped fix |
| --- | --- |
| MessageQueue used item.text in its preview, title and ARIA label even for typed supervision. Prior message filtering covered delivered chat, not queued text. | [MessageQueue.tsx](../src/renderer/components/MessageQueue.tsx) renders a safe queue label with a remove control for internal items. No prompt is mounted in the DOM or editor. |
| queueCommand edit, send-now and rebind explicitly deleted item.supervision and set initiation=user. The resulting execution could bypass stale-reminder checks, appear as a user message and enter future context. | [coordinator.ts](../src/main/coordinator.ts), queueCommand rejects conversions for internal entries; move/delete and queue resume retain provenance. |
| Existing dispatch checks did reject ordinary stale typed revisions. They did not protect the converted-user path above, bind exact owner task/authority identity or independently detect instruction/evidence drift. Scheduling charged attempts before delivery. | supervisionSnapshot/validSupervision bind assignment/revision, both tasks, current authority grant and instruction-bearing fields, with ticket/config checks. Validation occurs before enqueue, at arbitration, after yielding preparation and at durable consumption. pruneSupervision also removes stale entries in paused/busy queues. Attempts increment only at successful durable consumption; failed writes restore queue and accounting. Invalid dispatch creates no model call, transcript row, notification or authority. |
| execute always set unfinished assignments to running. A status/peer turn therefore withdrew review, incremented its revision, cleared reviewWait and finally became idle-unfinished. reviewWork then correctly rejected the missing review state. | workState preserves submitted review during runtime activity. report_work requires an explicit user-turn reopenReview flag and reason to withdraw it; peers cannot reopen it. review_work can request changes through a distinct review-decision transition and retains owner-active, terminal, evidence, ticket and coordinator authorization checks. |
| workLifecycle deliberately folded only approval wait/resume. Generated review/completion rows remained standalone conversation. | [workLifecycle.ts](../src/shared/workLifecycle.ts) folds automatic states into one stable indicator scoped by assignment, owner task, recipient and captured recipient task, positioned at its latest folded transition. Diagnostics remain expandable and raw rows stay persisted. Automatic transitions leave subsequent stateful/API/recovery history. Authored content and explicit waits/blockers/errors remain visible. |
| An internal prompt could also seed an empty checkpoint objective or task title before delivered-row filtering. | execute excludes supervision from title/objective initialization. Current prompts still reach the adapter once; they are not replayed as conversational history. |

These are source-established failure paths, reproduced with deterministic fixtures. They do not prove which queue action occurred in the reported live incident. In particular, the prior code already contained revision and exact review-wait checks; an intact typed reminder accepted before arbitration should have been dropped even before this fix.

## Verification and UI evidence

All tests use isolated profiles, scripted models, mocked vendor SDK transports or loopback servers. No live task/chat data was used. The async-preparation race injects a preparation gate; it does not create a real worktree. No agents were dispatched through Relay for this development task: the coordinator calls below execute only offline fixtures.

- `npm run test:agents`: 61 checks. Real Coordinator/queue/MCP/store coverage includes review → queued reminder → acceptance, a busy coordinator, cancellation, revision/evidence changes, explicit waits, both session switches, revoked authority, supersession, acceptance/revocation during async preparation, persisted review waits, restart with no authority, exact-once current delivery and no history replay. Stale cases assert zero additional model calls, rows, notifications and attempts. Status/peer/approval turns preserve review; peer reopening is rejected; explicit user changes and coordinator-requested changes work.
- `npm run test:work-lifecycle`: real coordinator approval paths, persistence/reload, safe legacy folding, concurrent assignment/task isolation, stateful history and recovery. The real non-stateful coordinator/API adapter uses a mocked OpenAI SDK transport and verifies the current prompt occurs once in the request, with no internal/automatic historical payload. Actual ChatView/MessageQueue Electron tests run at 420px and 1100px, inspect text/DOM/ARIA/title, preserve five approval cards and authored results/errors/lookalikes, expand diagnostics, switch tasks and reload.
- Passed: `npm run test:queue` (17 checks), `test:sessions` (including actual adapters with mocked transports), `test:tickets` (7 checks), `test:notifications`, `test:handoff-ui`, `test:queue-ui` (5 loopback calls, zero vendor calls), `test:tickets-ui`, `npm run typecheck`, `npm run build`, `git diff --check`.
- The first handoff UI launch timed out because the inherited shell had ELECTRON_RUN_AS_NODE=1. It passed with that variable removed for the test shell; no production environment was changed. Hidden screenshot capture uses software offscreen rendering and a bounded retry for intermittent UnknownVizError; non-capture assertion failures are not retried.

Reproduce before/after evidence after the lifecycle fixture is generated:

```powershell
npm run test:work-lifecycle
node scripts/test-supervision-ui.mjs --before=a96f07f7f1d7a65a8dcee5655f3fe8dee21996b5
```

The optional baseline reads those verified Git sources into an isolated test bundle; it does not checkout or modify them. The same fixture is rendered in both versions. The deliberately authored completion lookalike remains a bubble in both versions; only the generated review/completion event lines fold.

| Evidence | Narrow | Wide |
| --- | --- | --- |
| Before | [420px](evidence/supervision/before-420.png) | [1100px](evidence/supervision/before-1100.png) |
| After | [420px](evidence/supervision/after-420.png) | [1100px](evidence/supervision/after-1100.png) |

[Expanded diagnostics](evidence/supervision/after-diagnostics.png) retain all twelve fixture transitions. The test also writes reproducible PNGs to scratch/supervision-evidence.

## Limits and main integration

Raw stored evidence is preserved. Typed rows fold; conservative legacy classification still requires exact generated IDs, matching saved assignment/session and corroborating data. Ambiguous random-ID rows, historical prompts whose provenance was already stripped, renamed assignments and old uncorroborated events may remain visible. There is no generic text-prefix filter or history deletion. Previously delivered vendor context, model-authored repetition, and already-polluted legacy checkpoint text cannot be erased by this renderer change. Reopening intent and relevance of a user response remain model decisions constrained by explicit tools and task authority.

There is no conversation export feature in this checkout. The shared workConversation projection and session history/excerpt filters exclude internal payloads; full diagnostic state backups intentionally retain raw evidence. New future conversation exports must use the conversational projection.

Changes are local commits directly on main; no merge/cherry-pick is needed in this checkout. Unrelated worktree/project edits appeared concurrently during the task and were preserved unstaged; shared coordinator/type files were staged by supervision-only hunks. Later full builds include the shared working directory, so review those unrelated edits separately before activating that build. Changed files cover coordinator/supervision/MCP/types, queue/lifecycle projection, regression scripts/test command and these docs/evidence. dist is ignored and was rebuilt locally. A normal authorized release/restart is still needed to activate main-process changes; a renderer reload alone is insufficient. Existing process memory was not verified or modified.

Manual checks after a separately authorized activation:

1. Submit review in a disposable task, keep the coordinator busy or its queue paused, accept the work, then release/resume. Confirm no reminder turn or transcript line; list_work remains complete.
2. Acknowledge an exact review revision waiting on the user, reload/restart, send an unrelated query and check that it stays paused. Resume that exact revision or submit new evidence; only the applicable assignment resumes.
3. Query/message a worker in review; inspect the unchanged submission and accept after its turn ends. Request implementation changes explicitly, then submit new evidence and review it.
4. Inspect narrow/wide chats and queue previews: one assignment indicator, expandable diagnostics, no raw internal instructions or standalone automatic completion line; approvals, results, meaningful errors and authored lookalikes remain visible. Check handoff/peer navigation and another task.
