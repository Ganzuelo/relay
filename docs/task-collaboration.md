# Task collaboration (REL-22)

Implementation baseline: `3b9fa4f` (REL-14 ownership and REL-16 supervision included).

## Activation

Collaboration is enabled by default for the requested primary → specialist → collaborating specialist workflow, as Joshua requested. **Settings → General → Primary agent → Collaborate within authorized tasks** remains available as an optional control. Turning it off restores new-contact approvals, with the existing mention, current incoming reply, primary and role exceptions.

Existing profiles without a collaboration policy default to enabled, except profiles with explicit `primaryDelegation: false`, which retain new-contact mode. Explicit new-contact policies and invalid saved policy values remain restrictive. An explicit `primaryDelegation: false` still requires primary-agent contact approval even when task collaboration is enabled. No live profile is edited by this change.

The running main process must load the updated build. Restart the updated Relay application when active work can be stopped safely and send a fresh user turn to establish authority. No toggle step is needed unless a profile has a prior explicit restriction. Changing the toggle takes effect immediately and revokes outstanding task grants. This implementation has not been deployed or activated in the running instance.

## Authority and boundaries

The coordinator creates process-local grants from user-started tasks and explicit user handoffs. Authorized messages and handoffs propagate a grant bound to the actual sender session, recipient session, task configuration, objective, project and work contract. Linked ticket owner, project, scope and acceptance are rechecked. Agent text, supplied reply ids, and serialized message metadata cannot create grants.

Delivery checks the coordinator's retained proof again. Cancellation, task switching, scope changes, permission/configuration changes, ticket reassignment/closure and policy revocation invalidate affected grants. Revocation aborts affected active runs and reports blocked work to the original supervisor session without waking an unrelated task. The originating ticket scope is retained even when a handoff removes the former owner's work contract. Making a linked board private immediately revokes that origin and its descendants, and sharing it again does not revive old grants. Process restarts invalidate all grants; messages are never automatically replayed to recreate authority. Up to 4,096 delivery proofs/capability snapshots are retained; older deliveries fail closed.

First-contact messages create a dedicated recipient task when needed. They copy the message, not the sender's transcript, checkpoint or folder grants. Same-task messages can batch; different task scopes run separately. Handoffs retain their structured context and ownership transfer. Any added handoff folder access requires a separate approval, and the approved folder/configuration boundary is checked again before staging the handoff.

Execution uses the lower sender/recipient permission mode. Connector access is intersected; recipient-only connectors and remembered app grants cannot be borrowed. A recipient's Auto execution becomes Standard when its working directory is outside the sender's authorized folders. Read-only remains read-only. The adapter receives the effective mode, Relay commands and connector calls enforce it, and writable-folder lists remain bounded. The saved recipient configuration is not changed. Explicit user access approvals remain available through their existing paths.

Replies must reference incoming messages in the current run/task, or the coordinator-recorded report obligation for that same handoff task. Outgoing, unrelated and old cross-task copies are rejected. Mentions, visible peer transcripts, rejection/cancellation cards and supervision remain. Both messages and handoffs consume the same five-send turn budget; the six-hop chain limit also remains.

## Verification and limits

- `node scripts/test-agents.mjs`: 56 offline checks, including primary → Bingo → Bluey first contact with **zero** contact approval prompts, capability ceilings, forged grants/metadata, cross-task references, queued revocation and handoffs, folder approval rejection, migration, batching and loop/send limits.
- `npm run test:queue` (17 checks), `npm run test:routines` (10 checks), `npm run test:projects`, `npm run test:tickets` (7 checks), and `npm run test:setup`: passed.
- `npm run test:roles`: passed, including real adapter permission logic with vendor transports mocked.
- `npm run test:sessions`: passed with mocked vendor transports.
- `npm run test:mcp`: passed, including the real local MCP bridge, approval/denial, read-only restrictions and remembered-grant behavior.
- `npm run typecheck`, `npm run build`, `git diff --check`: passed.

Some test attempts encountered Windows `EPERM` while renaming isolated fixture `state.json.tmp` files. Subsequent isolated runs passed; persistence code was not changed for this unrelated transient failure.

These are offline coordinator/protocol tests, not a live vendor or running-app acceptance test. The pre-existing project execution gate remains in place. Task binding authenticates provenance and limits capabilities; it cannot determine whether arbitrary natural-language message content is semantically relevant to the task. Calyspo's scoped boundary review is complete; activation and acceptance checks in the updated running app remain outstanding. No deployment, subscription or overage changes are included.

## Calyspo review corrections

The first review withheld acceptance for three source-confirmed gaps. Calyspo completed a read-only rereview of the revised source on baseline `3b9fa4f` and approved the scoped policy/boundary changes, with no remaining blocker in these paths. Calyspo inspected the regression assertions but did not execute tests or builds. Live adapter cancellation and updated-app activation remain unverified:

1. Every coordinator execution entrypoint now declares a trusted initiation kind. Only actual user requests/accepted user queue submissions and explicit user handoff actions can establish roots. Synthetic supervision requires existing valid authority; otherwise its queued event is dropped with a visible escalation, without invoking an adapter. Agent-dispatched tickets use transient source proofs and permission ceilings, not a synthetic user identity. After restart these proofs cannot be reconstructed from queue metadata. Routines still run their approved schedules, but do not mint or borrow user-task collaboration grants. Missing legacy queue origins fail closed. Reviewing a specific item with Send now, Edit, or Rebind is an explicit user renewal; a generic queue Resume does not relabel automatic work as user authorization.
2. Task activation is centralized. Peer delivery, handoff delivery, ticket preparation, continuations and user switches invalidate the previous task and immediately abort invalid descendant signals before starting another adapter. Incoming target grants from a different valid origin remain intact; authority is checked again before execution.
3. Ticket availability and board sharing participate in live validation. Project privacy changes permanently revoke affected current and retained origin scopes, synchronously abort active descendants and reject queued work. This is a ticket-board visibility boundary, not generic project filesystem isolation.

Focused offline coordinator tests now cover a fresh coordinator loaded from actual fixture state files with durable supervision and delegated-ticket queues. Before explicit renewal they assert zero supervisor, worker, delegated recipient, collaborator and mocked environment actions, plus no new grant. A fresh user turn enables new authorized execution; a reviewed Send now separately renews the delegated queue entry. Other tests hold descendant adapters and assert their AbortSignals fire before another peer/handoff scope starts; privatize and reshare real fixture boards; and verify retained provenance after ownership transfer. The revision also checks positive delegated-ticket permission inheritance and routines failing to borrow an existing user grant.

Final revision validation: 56 agent checks and all queue, routine, project, ticket, setup, role, session and MCP regressions passed; typecheck, build and whitespace validation passed. No live vendor execution, application activation, deployment or subscription change was performed.
