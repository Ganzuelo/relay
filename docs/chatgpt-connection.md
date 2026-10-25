# ChatGPT connections in Relay

Relay now owns its ChatGPT OAuth connection. Existing Codex or ChatGPT desktop
sign-ins are neither imported nor signed out. Users must authorize Relay separately.

In Models, open OpenAI or Codex and choose **Continue with ChatGPT**. Use **Add
account** for another account/workspace registration. The account picker preserves
separate registrations even when email addresses match. **Disconnect Relay** ends
only the selected Relay renewable session; an unsuccessful remote revocation is
reported explicitly. Identity sign-in without plan permission cannot run inference.

Eligible subscription requests use the public Responses API through an isolated
Codex app-server. The current first-stage integration retains Codex's agent/tool
loop so Relay memory, skills, local connectors, approvals and delegation keep working.
Direct Responses with a Relay-owned tool loop is a later stage, not part of this change.

## Storage and migration

Under Electron's `userData/relay/` directory (normally `%APPDATA%/Relay/relay/`):

- `state.json`: Relay messages, tasks and metadata.
- `state.json.before-chatgpt-isolation`: one-time original-state backup when shared
  legacy references are detected. Failed reads/migrations stop rather than save an empty profile.
- `memory.db`: Relay's existing shared team memory.
- `chatgpt-oauth.enc`: OS-encrypted, versioned OAuth vault with account registrations,
  stable host ID, tokens and refresh generations; never sent to the renderer.
- `runtimes/codex/<registration-id>/`: private config/runtime home, rollouts, SQLite
  directory and logs for that Relay registration.

Legacy shared Codex references become `legacySessionRef`. Transcripts remain
readable. When continued, Relay creates a private successor using its saved
checkpoint and recent excerpts; this is partial recovery, not exact vendor-thread
replay. Nothing is removed from the old Codex home. A task bound to another account
can be viewed but cannot be sent until that account is selected; start a new task
to work without its context. Relay memory remains shared across the local Relay team.

The OAuth store uses atomic encrypted replacement and a cross-process lock; the
desktop also enforces one instance per profile. Each run owns a loopback model
transport and its own child. Relay checks credentials before each model request
and refreshes near expiry, including after overnight idle or a long tool wait.
An explicit HTTP 401 `token_expired` response triggers one generation-aware refresh
and one retry of that HTTP request. Concurrent rejections share the vault rotation;
other authorization errors, network failures and started streams are not retried.
Completed tools and the model turn are never replayed by this recovery. An uncertain interrupted refresh requires reconnection instead of
replaying a possibly consumed refresh token. Transient HTTP failures preserve
credentials; confirmed terminal refresh failures clear the unusable token set.

Account changes require idle ChatGPT runs and configuration probes. They pause queued
messages for review; queue fingerprints include the registration. API-key mode is
explicitly selected and separately billed. No quota, authorization, cancellation,
or connection error selects it automatically.

## Runtime boundaries

Relay passes an explicit private `CODEX_HOME`, `sqlite_home`, log directory and
ephemeral Codex credential policy. The custom provider uses a per-run
`127.0.0.1` endpoint with a random capability token, forwarding Responses HTTP/SSE
only to `https://api.openai.com/v1` (plus model listing). Both OAuth access and
refresh tokens stay in Relay; the child receives only the local capability.
The capability is excluded from shell-tool environments and scrubbed from server
notifications/errors. Cancellation closes the endpoint and aborts upstream requests.
Account binding is checked before forwarding. This transport deliberately renews
credentials without the child restart described in the official app-server guide,
so active tool turns can continue safely. Parent
provider credentials and app-control environment variables are not inherited.

The executable is resolved without shell interpolation. An explicit absolute
`RELAY_CODEX_EXECUTABLE` can select a known compatible standalone binary. Before
inference, Relay checks the returned thread path and refuses paths outside its
private home. Broken resume transport/auth errors stop the turn; only recognized
missing-thread errors create a recovery thread. Interrupted turns are failures,
not completed answers.

On Windows, new-thread paths and resumed SQLite paths can use different spellings
of the same location (`C:\...` versus `\\?\C:\...`). Relay normalizes both the
private home and returned path into the Windows namespace before checking
containment. Outside-home paths remain blocked before inference.

## Verification and release status

Run `npm run test:chatgpt` for synthetic OAuth/JWT validation, concurrent token
rotation, synthetic 12-hour renewal, single expired-token retry, streamed responses,
transport cancellation, consent, account/queue boundaries, encrypted restart,
legacy backup/migration, and actual-adapter isolation fixtures. No real tokens or
remote inference are used. Existing session, permission, model, memory, delegation,
connector, routine, setup and queue suites remain relevant.

On October 15, 2026, installed Codex 0.162.1 and its PATH launcher were probed with
fresh scratch homes. A complete turn against a loopback Responses fixture sent
`store:false` and `stream:true`, completed successfully, and persisted one thread
in private SQLite with zero matching rows in global Codex SQLite. No remote model
request, real login, refresh, logout or user-profile migration was performed.

A subsequent local-only probe reproduced the follow-up failure: after restarting
the app-server, `thread/resume` returned a `\\?\` path that the original guard
incorrectly rejected. With normalization, two turns completed on the same thread
across separate app-server processes, using two loopback Responses requests and
no remote inference. The adapter regression suite covers namespaced private
resumes and rejects outside-home resumes without sending a model request.

Before v1: confirm integration eligibility, complete a real Relay authorization
with an eligible account, and verify refresh/resume plus absence of new test chats
from desktop **and web** lists. Local isolation is verified; remote list exclusion
is not yet verified. Relay's repository remains private; a local MIT license does
not itself establish eligibility for OpenAI's open-source integration.

Official contracts: [registration](https://developers.openai.com/siwc/token-sharing-open-source/sign-in),
[app-server](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server),
[accounts](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions),
and [preview constraints](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).

## Rollback

Keep the original profile backup and old shared history. Do not run an old binary
over newly written state without restoring a **copy** of the backed-up profile:
old versions do not understand account bindings. A rollback must preserve the new
OAuth vault and transcripts separately and must not re-enable shared Codex writes
or revoke another application's grant. The separately billed API-key option remains
available by explicit user choice.
