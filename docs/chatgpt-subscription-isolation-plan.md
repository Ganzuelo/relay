# Relay: independent conversations with ChatGPT plan access

Investigation date: October 15, 2026. Planning only; no application, credential, or history migration has been performed.

## Decision

Separate three things that Relay currently couples: permission to use a ChatGPT plan, the agent runtime, and conversation storage.

Recommended target: Relay-owned OAuth and local history, direct public Responses requests for the OpenAI provider, and an explicitly selected **isolated Codex app-server** for Codex agents. Deliver isolation first using app-server for both existing account-backed modes; retain today's tools while building the direct agent loop. Do not simply reroute the current OpenAI provider to its API-key adapter: that adapter lacks Relay tool execution and complete Responses replay.

Subscription access must be authorized for Relay itself. Never copy another application's refresh tokens or silently fall back to API billing. Distribution eligibility needs resolution before shipping the new subscription integration: this repository is currently private and has no declared license.

## Evidence scope and confidence

Relay analysis covers the working tree based on commit `e30422c5b2b54568790586cb1530e2e7d8723f0f`, including existing uncommitted changes. No AGENTS.md was found in the repository or the inspected immediate parent locations. Those changes were left alone.

Hermes analysis is pinned to commit [3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df](https://github.com/NousResearch/hermes-agent/tree/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df). The REA skill routes accessible source repositories to normal source analysis; packaged/runtime REA analysis was unnecessary to establish these Hermes mechanisms. REA is an investigation aid, not a proposed Relay dependency.

Local checks read Relay session-reference metadata and queried Codex SQLite in read-only mode. They did not open credential files or output token values, chat titles, messages, or session IDs. Process inspection collected executable paths and parent IDs, not environment blocks or command lines. No model request, login, logout, refresh, or destructive history operation was run. Official documentation was fetched on the investigation date. Future live verification remains necessary.

## Confirmed diagnosis

Relay creates real persistent Codex threads in the shared Codex state area, including when the user selects ordinary OpenAI chat with a ChatGPT account.

Local correlation found **nine unique saved OpenAI/Codex session references; eight match `C:/Users/Josh/.codex/state_5.sqlite`**. Every matching row has `originator=relay`, `cli_version=0.162.1`, `source=vscode`, `model_provider=openai`, and `history_mode=paginated`; all eight referenced rollout files exist. A sampled rollout's session metadata independently identifies `originator=relay`. The ninth reference's absence is unexplained; it must not be treated as proof of a remote conversation.

The inspection shell had no CODEX_HOME override. Relay's source supplies neither a private home nor a private SQLite directory. Its UI explicitly describes the sign-in as shared and warns that signing out also signs out Codex. The installed desktop process is named ChatGPT.exe within an OpenAI.Codex package, so desktop visibility can involve Codex-backed local chats even when the product is called ChatGPT.

This establishes shared local persistence as a concrete explanation for the reported desktop symptom. It does **not** establish that these chats were created in ChatGPT's server-side web conversation list. No authenticated browser history comparison or retained network capture was available in this investigation. Relay's inspected source does not directly call a ChatGPT conversation-creation endpoint; app-server's internal network/storage behavior is a separate boundary. Do not claim either that server-side syncing occurred or that it is impossible.

Changing `store:false` alone cannot repair this: app-server can retain resumable local threads regardless of Responses storage settings. Current OpenAI documentation explicitly describes that distinction. [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).

## Relay's current flow and relevant files

| Stage | Evidence in Relay | Current behavior |
| --- | --- | --- |
| Desktop and IPC | `src/main/main.ts:118`, `src/preload/preload.ts:45` | Main process opens sign-in URLs in the system browser; renderer receives account status. |
| Authentication | `src/main/adapters/codex.ts:120-160` | Singleton server handles account/read, account/login/start with type chatgpt, login completion/cancel, and account/logout. Relay does not own this OAuth grant or its renewal. |
| Process | `src/main/adapters/codex.ts:20-43` | PATH-resolved `codex app-server`, stdio JSON RPC, default inherited environment; initialize identifies Relay. No CODEX_HOME, sqlite_home, custom inference provider, or credential-isolation setting is supplied. |
| Runtime routing | `src/main/coordinator.ts:32-36`, `:483-487` | Codex agents use codexAdapter. OpenAI with account mode uses codexChatAdapter. Both share the same singleton; API-key mode explicitly uses openaiAdapter. |
| Requests and agents | `src/main/adapters/codex.ts:174-204`, `:270` | thread/start or thread/resume, then turn/start. Normal threads are persistent. Only one-off probes pass ephemeral. Chat mode changes instructions, sandbox and approvals; it does not change storage ownership. |
| Relay tools | `src/main/coordinator.ts:1028-1058`, `src/main/mcp.ts:249-265` | Relay serves skills, memory, connectors and agent messaging over a per-agent loopback MCP connection, attached to Codex thread config. Codex executes the underlying agent/tool loop. |
| History | `src/main/coordinator.ts:1013-1014`, `src/main/sessions.ts:6-37` | Codex thread ID is saved as bot.sessionRef and TaskSession.sessionRef. Resume relies on vendor runtime state; failure creates a new thread with bounded recovery context. Configuration fingerprints omit account identity and runtime storage namespace. |
| Application state | `src/main/store.ts:12-14`, `:39-87` | Messages, tasks, queues and configuration in `%APPDATA%/Relay/relay/state.json`; atomic JSON replacement. Runtime/account status is rechecked on load. |
| Memory and skills | `src/main/coordinator.ts:259-261`, `src/main/memory.ts`, `src/main/skills/store.ts:14` | Relay owns memory.db and skills. Memory is shared across the Relay team by design; it is not ChatGPT account memory. |
| API-key path | `src/main/adapters/openai-compatible.ts:9-18`, `:38-54`, `src/main/store.ts:93-110` | Separate encrypted keys via Electron safeStorage. Public Responses or configured base URL; user/assistant text replay, no tool loop, no explicit store:false, no requirement to receive response.completed. |
| UI | `src/renderer/components/ConnectApps.tsx:136-200` | Account/API-key choice is explicit; API keys already say billed per use. Account mode currently requires installed Codex and exposes the shared sign-in. |

The effective PATH command resolves to `C:/Users/Josh/AppData/Local/Programs/OpenAI/Codex/bin/codex.exe`. A running launcher also had descendants under `.codex/packages/app-server-daemon/releases/0.162.1-...`. Process ancestry alone does not prove which client owns those descendants, but it makes launcher/daemon namespace isolation an explicit acceptance requirement. Do not assume merely setting an environment variable always isolates a packaged launcher.

Current lifecycle weaknesses relevant to the change:

- read/login/logout use one global account, without saved per-registration selection or run-level account binding.
- Account switching is absent from session fingerprints. Existing thread IDs can remain after authentication changes.
- Resume failure is caught generically and starts a fresh thread. A transport/authentication error should not be mistaken for a missing thread.
- Codex turn completion rejects only failed status; an interrupted terminal status can resolve. Coordinator additionally checks its abort signal, but unsolicited interruption still needs explicit handling.
- Cancellation before turn/started may miss turn/interrupt. Stream/listener cleanup on failed turn/start also needs coverage.
- API-key storage writes the whole secrets file without the atomic transaction/locking needed for rotating OAuth grants. Reuse its encryption facility, not that write pattern unchanged.

## What Hermes does

These are source observations, not proof of live service behavior or approval for Relay to duplicate its authentication.

**Default provider.** `openai-codex` normally uses Hermes's own agent loop and Responses transport. Its existing endpoint is `https://chatgpt.com/backend-api/codex`, with Codex's OAuth registration and the older auth.openai.com/oauth/token endpoint. That differs materially from today's documented SIWC public API route. [Constants](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/hermes_cli/auth_constants.py#L75-L96).

Hermes builds input from its own messages, supplies instructions and tools, defaults store to false, and streams Responses events. Request overrides can replace that default. Its session_id header tracks a Hermes transcript; the header is not evidence of a ChatGPT conversation-list entry. No Codex thread/start is needed on this default path. [Request construction](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/agent/transports/codex.py#L731-L855).

Hermes stores conversations in its own profile-local state.db, normally `~/.hermes/state.db`, including messages and replay sidecars. Independence comes from local transcript ownership plus its own tool loop and request context, not just a storage flag. [Session storage](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/website/docs/developer-guide/session-storage.md#L3-L27).

**Authentication and refresh.** Fresh login defaults to a Codex device flow; browser login is optional PKCE with a localhost callback and Codex registration. Fresh credentials are stored in Hermes's own auth.json. Refresh transactions reread under a lock, track the credential source and persist rotation; renewal starts near expiry. [Device login](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/hermes_cli/auth_codex.py#L1107-L1125), [browser parameters](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/hermes_cli/auth_codex_browser.py#L33-L95), [ownership and atomic save](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/hermes_cli/auth.py#L796-L858), [refresh](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/hermes_cli/auth_codex.py#L482-L563).

There is a significant exception: `auth.adopt_external_logins` defaults true and can borrow CODEX_HOME/auth.json (otherwise ~/.codex/auth.json). Hermes explicitly warns that shared rotating refresh families can log another application out. Principal checks and compare-and-swap recovery reduce races but do not create a separate grant. Relay should prohibit external-token adoption. [Default and warning](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/agent/credential_sources.py#L32-L45), [adoption](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/hermes_cli/auth_codex.py#L217-L255).

**Optional runtime.** `model.openai_runtime: codex_app_server` opts into persistent Codex threads. The transport accepts a private codex_home, but normal construction does not pass it and inherits shared Codex state/auth. Hermes documents per-profile CODEX_HOME as optional isolation. This is not the independent default transport and is not a safe template to copy unchanged. [Selector](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/hermes_cli/runtime_provider.py#L328-L340), [spawn](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/agent/transports/codex_app_server.py#L91-L148), [caller](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/agent/codex_runtime.py#L649-L663), [thread persistence](https://github.com/NousResearch/hermes-agent/blob/3bdb82d6ec4bb1dfb6b7f5a9306d79a7cb6ad3df/agent/transports/codex_app_server_session.py#L261-L308).

## Supported route and eligibility

Official docs offer plan usage for eligible requests through app-authorized OAuth; this grants no access to existing ChatGPT conversations or account context. The overview targets open-source/local apps and directs paid or remotely hosted products to an interest form. The quickstart additionally mentions selected private clients. Identity-only Sign in with ChatGPT does not itself authorize subscription inference. [Overview](https://developers.openai.com/siwc/token-sharing-open-source), [quickstart](https://developers.openai.com/siwc/quickstart), [commercial registration](https://developers.openai.com/siwc/request-client-id).

Relay's `package.json` has private set to the string "true" and no license field; root has no LICENSE. GitHub metadata reports PRIVATE, isPrivate=true, licenseInfo=null. Source accessibility to its owner, npm's private flag, and a dependency's ISC icon license do not establish open-source licensing. Current architecture is local Electron with loopback tools, not hosted inference. Therefore:

- Keep Relay private: confirm selected-private-client eligibility/approval with OpenAI; do not assume dynamic OSS registration grants general private-product access.
- Choose an actual open-source release: explicitly select/publish a suitable license and meet the documented integration requirements; public visibility alone is insufficient. This investigation does not make that product decision.
- Paid or Relay-operated remote service: obtain the applicable partner approval; ordinary website sign-in is not a substitute for plan-usage permission.
- User-owned VM: docs describe local OAuth followed by secure credential transfer and VM-owned refresh, with a distinct persistent VM host ID. This is not general permission to operate a multi-tenant SaaS proxy. [VM guidance](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms).

No evidence establishes that Relay already has private-client or partner approval. This is a release gate, not a reason to delete existing credentials or stop technical planning.

**OAuth contract to implement:** fresh state, nonce and PKCE S256; exact 127.0.0.1 callback URI; stable opaque ext_agent_host_id. Initial eligible registration uses dynamic_agent_client and Relay's agent_name_hint; retain the issued client ID. Request identity scopes plus offline_access, resource.invoke and chatgpt.tokens.use.direct, with resource=https://api.openai.com/v1. Exchange through /api/accounts/oauth/token; validate ID-token signature/JWKS, issuer, audience, expiration, nonce and selected identity. Verify granted scopes, not callback claims, before inference. Persist each verified identity/issued-client pair separately. [Registration](https://developers.openai.com/siwc/token-sharing-open-source/sign-in).

**Request contract:** bearer OAuth access token to public POST https://api.openai.com/v1/responses; store:false and stream:true. Use the selected account's GET /v1/models catalog (models array, visibility, slug and display_name), rather than assuming the API-key SDK catalog shape. A stream succeeds only at response.completed; account for late response.failed. [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference).

Replay required context in input; HTTP previous_response_id and persistent conversation linkage are unsupported. Use developer/instructions, supported function/custom tool shapes and local execution. Hosted MCP/connectors, file search, Code Interpreter, native computer use and Responses tool_search are unavailable on this route; many ordinary Responses options are also restricted. Add an explicit request allowlist rather than copying the API-key payload. This is not a guarantee of unrestricted access to every ChatGPT capability. [Preview constraints](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).

Serialize refresh per session and atomically replace the full credential generation. Keep tokens in protected main-process storage. Sign-out revokes the selected renewable session, clears its tokens, and retains registration/host identity; transient infrastructure failures must not erase credentials. Plus's five-hour usage pool is shared across applications; do not promise a fresh Relay allowance. [Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions). Documented access lifetime is one hour; rotating refresh lifetime is 30 days, renewed on successful refresh. [Token reference](https://developers.openai.com/siwc/token-sharing-open-source/token-reference).

## Architecture and file-level implementation plan

### Stage 1: Relay-owned authorization and isolated runtime

1. Add `src/main/openaiOAuth.ts`, `src/main/openaiAccounts.ts`, and `src/main/openaiCredentials.ts`. Own OAuth, account registration, granted capability state, expiry, revocation and refresh. Main-process-only token access; renderer receives sanitized summaries. Reuse safeStorage encryption with atomic writes, restrictive Windows ACLs and a cross-process refresh lock. Prefer a single instance owning credentials; recover stale locks and reread generation before refresh. Preserve old generations only as needed for crash-safe commit, never use a rotated token again.
2. In `src/main/store.ts`, add versioned account metadata and a dedicated encrypted OAuth store. Do not place OAuth secrets in state.json, browser localStorage, URLs, analytics or exception text. Leave API keys and MCP credentials intact. Retain stable host ID across restarts, logout and ordinary reauthorization. Credential import from Codex is forbidden.
3. Replace the singleton in `src/main/adapters/codex.ts` with a manager (`src/main/codexProcess.ts`) keyed by Relay registration and runtime namespace. Before launch, assign a Relay-private CODEX_HOME and sqlite_home below `%APPDATA%/Relay/relay/runtimes/codex/<opaque-registration-id>/`. Keep logs/config/cache/rollouts there too. Audit inherited environment and launcher/daemon behavior; use a pinned supported executable whose private namespace is verified. Do not alter HOME globally or inherit provider secrets and app-control credentials indiscriminately.
4. Configure the documented custom Responses provider: public base URL, wire_api=responses, env_key=ACCESS_TOKEN, requires_openai_auth=false, supports_websockets=false. Supply only Relay's access token in the child environment; Relay alone holds refresh/ID tokens. Keep initialize's stable Relay identity. On renewal, drain/interrupt safely, replace the child, initialize and resume the private thread. These steps follow the official app-server route. [App-server integration](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server).
5. Explicit SQLite isolation matters in addition to CODEX_HOME because configuration supports a separate sqlite_home. Do not import the user's global Codex config, MCP servers, auth, hooks or state wholesale. Deliberately allow project instructions only under existing Relay policy. Test system/project overrides and fail visibly if they force shared storage or a different provider. [Configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference).
6. In `src/main/coordinator.ts`, bind each dispatched run to an immutable registration, billing mode and runtime namespace. Separate "can use Relay tools" from "history is held by vendor runtime"; RELAY_CAPABLE currently conflates them. On account switch, block new dispatch, drain/cancel active work, then activate a validated account and refresh model choices. A pending login cancellation leaves the current account unchanged. Queue entries must retain their account/billing binding or require review before dispatch under changed settings.
7. In `src/shared/types.ts` and `src/main/sessions.ts`, replace ambiguous references with a versioned runtime binding: engine, registration ID, storage namespace, runtime version and thread ID; retain legacySessionRef separately. Include account/namespace in configuration checks. Never resume account A's thread with B's credentials. Preserve Relay transcripts across account switches, but require an explicit continuation/copy decision before sending old-account context under another identity. Keep app memory as explicit Relay-owned scope; offer profile separation if users need stronger local account boundaries.
8. Update `src/main/main.ts`, `src/preload/preload.ts`, and account IPC types for list/add/select/cancel/disconnect. Remove account/login and account/logout calls to the global Codex server. On exit, stop Relay-owned children and flush state. A sign-out must affect only Relay's chosen registration.
9. Update `ConnectApps.tsx`, `ChatView.tsx` and runtime descriptions. Show Continue with ChatGPT, current account/workspace label, Using ChatGPT plan, first-use confirmation and Manage usage. Keep "API key — billed separately" explicit, including in the composer when active. Remove shared-login wording only after migration is functional. Never auto-select API mode when consent, entitlement, or quota fails. [UI guidance](https://developers.openai.com/siwc/ui-ux-guidelines).

### Stage 2: direct Responses for the ordinary OpenAI provider

Add `src/main/adapters/openai-chatgpt.ts`, a typed Responses event/replay store and a Relay tool runner. Keep API-key transport separately configured in openai-compatible.ts. Do not use the same unrestricted baseURL override for subscription credentials.

Relay must persist ordered Responses items, function/custom call IDs and results, required reasoning replay items, interruption status and tool execution journal alongside its readable transcript. Dispatch local tools through existing ConnectionService/Relay authorization and memory services; maintain agent-message limits and cancellation. Implement all current Relay capabilities before making this the default: memory, skills, connectors, routines, notifications, views, approvals and delegation. It is insufficient to pass only today's user/assistant text history to the model.

The direct adapter has no Codex subprocess, shared thread ID or Codex session files. Resume reconstructs input from Relay state, with explicit local compaction/checkpoints. Persist side-effect results before continuation, never automatically replay uncertain tools after a crash, and retain full visible history even when context is compacted. A dropped stream is partial/unknown until reconciled; do not turn it into success or blindly resend tool effects.

Keep isolated app-server as the explicit Codex runtime and as the initial bridge until direct feature parity is verified. Independence of UI/history does not require rewriting the Codex agent immediately; isolating its state is the smaller safe first delivery. Direct Responses is the cleaner long-term default for a Relay-owned general assistant, at the cost of owning more agent machinery.

## Migration, preservation and rollback

1. Back up the Relay profile before an implementation migration, including state, encrypted-key dependencies, memory and skills. Use SQLite backup/checkpoint-aware procedures for open databases. Do not rename, move, delete or revoke shared ~/.codex history/auth.
2. Keep every existing Relay conversation readable. Mark legacy Codex references with the shared namespace; never attempt to resume them automatically inside the new private home.
3. Ask users to authorize Relay anew. Do not import, refresh, revoke or rewrite Codex's existing token set. The initial one-time Relay authorization is necessary to establish independent credential ownership.
4. Continue a legacy conversation as a linked Relay-owned successor with checkpoint and available transcript. State clearly when context is partial: Relay's display/tool summaries may not contain every Codex runtime item. Do not promise byte-for-byte resumption from bounded excerpts. If exact historical runtime continuation is later required, design a separate opt-in, supported export/import process scoped to identified Relay sessions; do not copy the entire Codex database.
5. Existing desktop-visible entries remain in place. The fix prevents new shared entries; historical cleanup is a separate user decision. Preserve the unmatched ninth reference and surface recovery limits rather than discarding it.
6. Version the schema and migration ledger. Store new private references separately, use feature flags for the new auth/transport, and test restoration to a profile copy. Rollback preserves new transcripts and credentials; it must not silently reactivate global Codex login/history writes or revoke Relay's new grant. An older binary should refuse an unsupported schema rather than overwrite it. API-key mode remains available only by explicit selection.

## Verification and acceptance

Run offline fixtures first; then a deliberate live acceptance pass with eligible authorized accounts. No live acceptance was performed during this investigation.

| Scenario | Required evidence |
| --- | --- |
| OAuth and consent | Reject mismatched state/nonce/client/identity, bad signature, missing issued ID and insufficient scopes. Declining plan use leaves identity-only status and makes no inference request. Cancel/timeout does not replace active credentials. |
| Independent credential ownership | Relay fresh login/refresh/logout succeeds while Codex/desktop remain signed in. Compare file metadata or hashes without printing token material. No reads/writes to external auth stores by the new path. |
| Restart/resume | Restart Relay and child runtime separately. Resume same private thread for app-server; replay Relay items for direct mode. Messages, checkpoints, tools, memory and approvals remain scoped correctly. Verify unavailable-thread vs network/auth errors separately. |
| Refresh and races | Simulate expiry, server refresh timing, two processes, rotation, crash between response and commit, stale lock, transient 5xx and terminal reuse/invalid_grant. Exactly one refresh owner; latest generation survives restart. Token changes never cross registrations. |
| Account switching | A/B and two registrations with the same email. Pending login leaves A active; switch drains active work and invalidates stale catalogs. No thread/history/tool output from A reaches B without an explicit continuation action. Queued tasks do not change billing identity silently. |
| Quota and eligibility | Test HTTP admission detail bodies, 401/403, quota 429, usage unavailable 503, and late response.failed. Preserve request ID and sanitized diagnostic shape. Pause dispatch at applicable limits; no API fallback, guessed reset time or repeated consent loop. |
| Cancellation | Stop before turn/started, during text, while awaiting approval and during a tool. Late deltas cannot resume the run; mark interrupted/partial. Restart must not replay side effects. Test subscription cancellation/revocation separately: no webhook assumed; detect denied access/refresh, preserve history and explain reauthorization/eligibility. |
| Tools and capabilities | Memory, skills, MCP connectors, UI views, delegation, routines and permission boundaries work on both supported paths. Unsupported hosted tools/options fail before network dispatch. Direct request schema uses current namespace/additional_tools requirements. |
| Local history exclusion | Create unique nonsecret canaries in OpenAI account chat and Codex runtime, including one-off/background/delegated paths. Assert no matching Relay thread, rollout, SQLite row or index entry is created in global Codex state. Private namespace contains app-server sessions; direct mode creates none. Test with desktop open and closed, inherited CODEX_HOME pointing elsewhere, alternate sqlite_home, project overrides and launcher daemon reuse. |
| Desktop and web exclusion | Baseline each signed-in desktop and web conversation list; create and resume canaries; refresh/restart desktop and web after a synchronization interval. Verify absence in both independently. Use sanitized endpoint/path tracing if a canary appears remotely. Existing legacy entries do not fail this test. |
| Failure/rollback | Kill child or Relay mid-turn; no fake completed state, secret logging or duplicate irreversible tools. Restore profile copy; old and new conversations remain readable. Disable new transport without rejoining global history. |

For quota recovery, distinguish subscription_sharing_usage_limit_exceeded from temporary subscription_sharing_usage_unavailable, ineligible user/workspace and invalid authorization. Temporary failures retain credentials; confirmed terminal refresh failures require login. API errors can be plain detail bodies before SSE, not just SDK error objects. [Errors and recovery](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery).

Existing tests to extend: `scripts/test-sessions.mjs`, `test-session-adapters.mjs`, `test-models.mjs`, `test-memory-adapters.mjs`, `test-role-permissions.mjs`, `test-agents.mjs`, and queue fixtures. Add dedicated OAuth, refresh/locking, billing-identity and filesystem-isolation fixtures plus an opt-in live checklist. Existing mocked session tests do not establish filesystem isolation or absence from remote history. Builds/tests were not run because this deliverable changes documentation only.

## Remaining unknowns and release gates

- Confirm Relay's intended licensing/distribution and OpenAI private/commercial eligibility. No automatic approval is inferred from a working Codex sign-in.
- Reproduce the user's symptom against both desktop and web: shared local Relay threads are proven; remote conversation-list creation or synchronization remains unproven.
- Verify the selected pinned Codex build and launcher actually obey private CODEX_HOME/sqlite_home and public-provider overrides, including inherited/project/system policy. Current binary behavior was not reverse engineered or actively probed.
- Establish model and tool availability for Relay's approved grant/account in a live smoke test; catalog visibility is not an unconditional entitlement guarantee.
- Explain the unmatched legacy session reference if exact recovery matters. Preserve it regardless.
- Recheck official preview contracts before implementation and release. The Hermes backend/OAuth route is existing source behavior, not the currently documented SIWC integration contract.
