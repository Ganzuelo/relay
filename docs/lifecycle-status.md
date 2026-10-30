# Assignment lifecycle status

Automatic queued/running/waiting/review/complete transitions render as one updating status indicator per assignment, owner task, recipient agent and captured recipient task. Expand it to inspect diagnostic revisions and timestamps. Actual approval cards, explicit report_work waits, meaningful blockers/errors and authored results remain separate. Review/completion event blurbs (including Accepted after review) appear only in the indicator and its diagnostics. The indicator sits at the latest folded transition; its stable identity preserves expanded diagnostics as it updates.

## Storage and model context

The coordinator records typed causes (approval-wait, approval-resume, explicit-report, lifecycle, review-decision) on revision-specific event messages. Raw messages remain persisted; the indicator is a derived ChatView projection, never written over stored history. All ten wait/resume transitions from five cycles survive save/load. Automatic transitions are removed before constructing adapter history, including stateful adapter input and recovery context. API history and recent excerpts retain their existing conversational-role filters. Audio/UI/table cards retain their existing handling and fields.

Supervisor events use the assignment's captured supervisor session. Missing origin sessions do not fall back into an unrelated current task. Relay tool approval callbacks likewise retain the worker session captured when the request began. Approval decisions, grants, collaboration validation/revocation and acceptance authority are unchanged.

## Historical records

Folding is read-only and deliberately conservative. An untyped pair must have exact generated work:<assignment>:<revision>:<recipient> identities, a unique matching saved assignment, correct recipient/session, exact generated text and consecutive revisions. The owner transcript must contain the matching waiting/resume pair directly after an approved card, with matching run IDs, correct ordering and matching mirrored timestamps/text. Authored roles and card/payload-bearing rows are excluded. A proven latest generated event updates the indicator; automatic review/completion fold too, while meaningful blockers/errors stay visible.

Old rows stay visible if assignments/names/deliverables changed, origin sessions are missing, approval/run evidence is missing, records are interleaved, approvals were denied/expired, or identity/text is ambiguous. No stored history is deleted or rewritten. This intentionally leaves some historical noise rather than hiding uncertain content.

## Verification

- npm run test:work-lifecycle: isolated real Coordinator tests for both approval paths, five cycles -> one indicator + five cards + ten diagnostics, conservative historical folding, authored/ambiguous rows, explicit same-text waits, denial/cancellation, errors and folded review/completion, concurrent assignments, worker/supervisor task isolation, real save/load and actual adapter history filtering. Hidden Electron window exercises the real ChatView, updating stable indicator, expanded diagnostics, five cards, legacy folding, authored text, task switching and reload. No vendor calls or production profile.
- npm run typecheck and npm run build: passed.
- node scripts/test-agents.mjs: all 56 checks passed, including supervision and collaboration revocation.
- npm run test:sessions: passed, including actual adapters with mocked vendor transports.
- node scripts/test-notifications.mjs: passed, including deny/stop/reload and approval synchronization.
- npm run test:audio: passed, including card updates, persistence and recovery.
- git diff --check: passed.

## Changed files and activation

Implementation: src/shared/types.ts, src/shared/workLifecycle.ts (new), src/main/supervision.ts, src/main/coordinator.ts, src/renderer/components/ChatView.tsx, src/renderer/styles/app.css. Tests: scripts/test-work-lifecycle.mjs and scripts/test-work-lifecycle-ui.mjs (new), package.json test command. This document records review evidence. Shared files already contained other work; existing audio/project/appearance changes were preserved and are not part of this deliverable.

Build artifacts have been generated locally. No production relaunch or deployment was performed. The main-process cause tagging and context filter activate on the next normally authorized Relay restart using this build; the renderer projection then folds safe existing records. Existing native vendor conversation already sent before this change cannot be retroactively removed. Coordinator acceptance remains pending until review_work accepts the submitted evidence.

2026-10-30: the broader presentation scope, queue privacy, dispatch validation and review preservation are documented in [supervision-fix.md](supervision-fix.md). Earlier verification above describes the approval-only implementation; current regression results and activation limitations are recorded there.
