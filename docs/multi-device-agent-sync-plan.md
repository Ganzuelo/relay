# Multi-device agent sync — deferred feature plan

Status: **Deferred / discovery only.** Requested by Josh on October 25, 2026. Revisit after further product discussion; this document does not authorize implementation, infrastructure provisioning, or account migration.

## Goal

Sign into Relay on Linux and Windows and see the same agents, instructions, skills, and conversation history. Both installations should remain useful offline. Support compatible app releases without letting an older installation discard newer data.

## Current foundation

Source reviewed: `src/main/store.ts` and `src/shared/types.ts`.

Relay currently saves application state locally in `userData/relay/state.json`. Provider keys are stored separately using Electron safeStorage encryption. Runtime availability and account status are detected locally on load. Startup also reconciles interrupted runs and pending approvals. These behaviors must remain device-specific rather than being applied to another computer's active work through sync.

This was a focused storage review, not a complete audit of networking or authentication. Inventory all additional stores, memory, session records, attachments, and runtime dependencies before implementation. Do not synchronize the entire local profile or copy OS-encrypted secrets between computers.

## Proposed scope and boundaries

| Data or behavior | Initial approach |
| --- | --- |
| Agent identity, name, avatar, instructions, roles | Shared stable identity and versioned configuration |
| Skill definitions | Sync approved portable content; track versions and missing dependencies |
| Conversation history | Sync durable messages and outcomes; distinguish local runtime continuation from readable history |
| Permissions and folder grants | Device-local authorization; first use on another computer requires local configuration |
| Provider credentials and connector tokens | Device-local initially; authenticate separately |
| Runtime sessions, working status, approvals | Device-owned; another device can display status but cannot inherit authorization |
| Project paths and environment files | Local initially; explicit per-device project mappings later |
| Routines | Keep execution on a designated device; never duplicate schedules through profile sync |
| Shared memory, attachments, preferences | Decide exact scope, retention, and opt-in behavior during discovery |

Initial execution stays on the computer being used. Viewing the same agent and history does not guarantee that a provider's existing runtime session can resume on another OS. Define a supported continuation flow when the original runtime or project is unavailable.

## Infrastructure proposal

A managed backend is a starting candidate, not a vendor decision.

| Component | Responsibility | Candidate |
| --- | --- | --- |
| Authentication | Account identity, device enrollment, session revocation | Supabase Auth |
| Database | Account-scoped agents, messages, revisions, device records, deletion markers | Managed PostgreSQL |
| Sync API | Validate schema, enforce ownership, accept idempotent changes, serve incremental updates | Small hosted service or managed functions |
| Live notifications | Tell devices to fetch changes; durable catch-up remains through the sync API | Supabase Realtime or WebSocket service |
| Private object storage | Authorized attachment and portable skill downloads, size limits and lifecycle rules | Supabase Storage or S3-compatible storage |
| Operations | Backups with restore drills, monitoring, redacted logs, migrations, rate limits | Managed services plus error tracking |

Use separate development and production environments, TLS, account-level access controls, and server-side authorization on every read/write and object download. Choose encryption and key-recovery requirements before committing to a storage design; encryption at rest does not provide end-to-end encryption.

Earlier discussion used $25–$75/month as a rough early hosting allowance, excluding model costs. This is an unverified planning estimate, not a current vendor quote. Recheck storage, egress, backup, realtime, monitoring, and support costs when revisiting.

## Sync design to investigate

- Keep durable local data and an outgoing change queue. Commit local edits and queued changes together; reconnect with incremental cursors and bounded batches.
- Give entities and operations stable IDs, server revisions, and device attribution. Retry safely with idempotency keys; avoid relying on device clock order.
- Treat conversation messages as append-oriented records. Represent edits, deletions, and partial/interrupted outcomes explicitly. Uploading a message must never automatically replay a tool or rerun a task.
- Detect conflicting configuration edits using base revisions. Preserve both versions for resolution rather than silently losing instructions. Retain deletion markers long enough to prevent offline devices resurrecting deleted agents.
- Keep live run ownership on one device. Define whether simultaneous separate conversations are allowed; use server admission/leases if shared execution is introduced. Do not claim exactly-once external side effects from message deduplication alone.
- Separate portable agent settings from local grants, paths, runtime IDs, and availability. Existing permission fields in role snapshots need an explicit migration boundary.
- Version the protocol and stored entities. Preserve unknown fields where safe; block unsupported writes or offer read-only access when an older app cannot safely interpret data. Publish a supported version window.
- Provide sync state, pending changes, conflict resolution, export, sign-out behavior, device revocation, account deletion, and recovery from expired cursors.

## Delivery stages

1. **Discovery and decisions.** Inventory stores and runtime assumptions; decide the questions below, write the schema and threat model, and prototype sync against isolated profiles.
2. **Agent profiles pilot.** Add account enrollment, local backup/import preview, stable identities, configuration sync, conflict handling, and per-device setup. Existing local-only use continues to work. Never merge profiles by agent name alone.
3. **Conversation history.** Add durable incremental message sync, interrupted-turn handling, attachments if approved, and explicit continuation on the current device. Validate offline recovery and mixed app versions before widening access.
4. **Operational readiness.** Complete tenant isolation tests, recovery drills, deletion/export, quotas, migrations, monitoring, staged rollout, and a rollback that preserves local and remote data.
5. **Optional remote execution, separately scoped.** Add device presence, authenticated outbound connections, a durable task queue, ownership leases, cancellation, and local authorization. A Linux PC must be online to run its tasks. Desktop streaming, previews, and file transfer need their own design and infrastructure review.

No delivery estimate until discovery is complete. A staged pilot should precede any production migration.

## Acceptance checks for a future implementation

- Linux and Windows share agent identity and durable history after reconnecting; local credentials, grants, paths, and runtime availability remain independent.
- Two offline computers editing the same instructions produce a recoverable conflict; retries, duplicate events, and crashes do not lose messages.
- Deletions survive an old device reconnecting; revoked devices cannot fetch new data; accounts cannot read one another's records or objects.
- Syncing history never executes tools, reuses another device's approval, or schedules duplicate routines.
- An older supported app preserves newer fields; an unsupported release cannot overwrite incompatible data.
- Migration from a copied local profile, interrupted uploads, expired cursors, backup restoration, export, and rollback preserve user data.
- Provider-session limitations are visible before continuation; missing projects or tools produce actionable setup guidance.

## Decisions to revisit with Josh

- Is the first goal shared agent profiles, full conversation continuity, or control of an always-on home computer?
- Which additional ideas should shape this feature before work starts?
- Is this personal single-user sync first, or should accounts support shared teams and ownership transfers?
- What must remain local, and is end-to-end encryption required? How should key loss and recovery work?
- Should memory, skills, attachments, project metadata, and preferences sync by default or individually?
- What should happen when both computers use the same agent at once?
- How long must offline devices and older app versions remain supported?
- What hosting budget, retention policy, regions, and self-hosting expectations apply?

Revisit gate: Josh has finished exploring the related ideas and approves a scoped discovery effort. No backend has been provisioned and no sync behavior has been added by this plan.
