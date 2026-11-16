# Routines

Implemented 2026-10-13 with Relay's local scheduler and execution adapters.

## Use

Open **Routines** in the sidebar. Ask the agent in chat to set up a recurring task, or use **+** to create it directly. Calendar schedules use a time zone; the editor has daily, weekday and Monday presets and a custom five-field cron expression. Intervals, one-time reminders and local webhooks are supported too.

Agents create and edit routines with `list_routines` and `manage_routine`. Each change proposed through chat requires the existing Allow/Decline approval card. An agent can only manage its own routines. Direct editor actions are the user's authorization. These tools work in Claude Code, Codex, subscription chats and API-key chats with function-calling models. All supported runtimes can execute a saved routine.

The detail panel shows instructions, trigger, next scheduled run and the last 50 runs. Pause/Resume controls future runs. Test run also works on a paused routine and leaves it paused. Edit in chat seeds the composer; the pencil opens the editor. Deletion asks for confirmation and removes future runs. An already-running agent must be stopped with the normal Stop button.

## Boundaries

Slack/GitHub/email and the other native event subscriptions, cloud execution, team/private routing and cross-device sync are not connected in Relay.

## Local execution decisions

- The main process owns scheduling, so minimizing the window or closing a panel does not stop it. Quitting Relay or sleeping the computer stops execution. Keep Relay open for schedules. No Windows task, background service or cloud deployment was created.
- Five-field cron supports numbers, lists, ranges and steps with IANA time zones. Day-of-month and weekday follow standard cron wildcard/OR behavior. UTC time increases monotonically across DST: nonexistent local times are skipped; a repeated matching time during the fall-back hour can run twice. Impossible schedules are rejected within an eight-year search bound.
- A tick consumes and immediately persists its next occurrence before starting a model. Overdue runs within an hour catch up once. Older runs are recorded as skipped. Intervals restart their next delay from the current tick; there is no replay of all missed occurrences. One-time routines disable after their occurrence is consumed.
- Each run uses the owning agent's current active task, instructions, model, tools and permissions. Replies, tool calls, approvals and errors appear in its chat; run history links to that task. Future runs follow later agent configuration changes. Test runs use the same path.
- An agent already working or waiting for approval skips an automatic occurrence; a manual test returns a busy error. No queue accumulates. Errors and stops are recorded. Routines recovered as running from disk become stopped with a restart explanation.
- Ten automatic runs without reading the agent's chat pause the routine to avoid unattended usage. Opening its unread chat resets the count, and Resume starts a fresh count and schedule.
- Webhooks listen only on `127.0.0.1`, POST only, with an OS-encrypted 256-bit bearer secret and a 1,500-byte payload cap. Browser Origin requests are refused. The body is appended as external data, not instructions. The port/address changes on restart; the saved secret persists. External services need a separately configured tunnel. Credentials are shown only on request in the detail panel and never returned by `list_routines`.
- Deleting an agent removes its routines and stored webhook secrets. Role changes retain its routines. Pausing or deleting a routine doesn't kill an existing run.

## Code map

- `src/shared/routines.ts`: validation, cron calendar search and trigger labels.
- `src/main/routines.ts`: lifecycle, persistence callbacks, dispatch, history, inactivity and webhook listener.
- `src/main/coordinator.ts`: ordinary agent execution and approval integration.
- `src/main/mcp.ts`, `src/main/adapters/types.ts`: agent tools and runtime allowlist.
- `src/main/main.ts`, `src/preload/preload.ts`: lifecycle and renderer IPC.
- `src/app/features/routines/index.tsx`: list/detail/editor and composer seeding.
- `src/shared/types.ts`, `src/main/store.ts`, `src/app/state/store.ts`: persisted model, migration and live events.

## Verification

`npm run test:routines`: ten isolated checks with real coordinator, persistence, MCP HTTP transport and webhook listener, with scripted fake runtimes. Covers cron/DST/time zones, validation atomicity, ownership, paused tests, overlapping/busy runs, errors/stops, catch-up, once, webhook auth/body limits, inactivity, real Allow/Decline and restart/deletion. No vendor calls.

`npm run test:routines-ui`: separate Electron profile on a dynamically allocated debug port, a loopback Responses fixture, and actual renderer/main IPC. Checks empty state, composer seeding, editor validation, schedule, time zone, pause/resume, test result and history, restart, edit and delete confirmation. One fixture prompt, zero vendor prompts and zero renderer exceptions. Screenshots: `../captures/routines-01-editor.png`, `routines-02-detail.png`, `routines-03-empty.png`; report `routines-verification.json`. Screenshots visually inspected.

Typecheck/build and existing agents, memory, roles/permissions and task-session suites pass. No live subscription model invocation, actual external service/tunnel or cloud scheduling was tested. Existing user data and running windows were not driven or modified during verification.
