# Notifications

The sidebar bell collects agent approval requests and explicit `notify_user` pings. Task completions and failures do not automatically generate notifications in this version.

## User flow

- The badge counts unread, undismissed items. Opening the inbox does not clear it; opening an item marks that item read. Mark all as read clears unread state without resolving approvals.
- Pending approvals sort first, newest first within each group. They stay visible even after reading and cannot be dismissed until resolved.
- Bell → approval item opens request details inside the dropdown anchored beneath the bell with request details, Approve and Reject. Existing optional remembered-grant actions remain available. Open chat navigates to the agent and originating task; if that requires changing tasks during an active run, the user must first stop that run.
- Approvals use the existing coordinator response API. Double submissions are blocked, stale responses fail clearly, and both chat and inbox show the resulting status. Run cancellation and restart expire pending approvals.
- Pings and resolved approvals can be dismissed. Read/dismiss state and notification history persist in the local profile; notification read state is independent of chat read state. History remains readable after an agent is deleted.
- Desktop alerts, taskbar flash, and the existing optional chime occur only when Relay is unfocused. Clicking a desktop alert opens the matching notification. Turning off sound does not disable the inbox or desktop alerts.
- The bell toggles the dropdown. Clicking outside, tabbing away, or pressing Escape closes it. Escape and the Close button return focus to the bell; the rest of the app stays usable.

## Implementation

`RelayNotification` in shared types is persisted in `AppState.notifications`. The coordinator creates approval records from both runtime and Relay-tool approval messages, updates records as messages resolve, and creates ping records in `notifyUser`. Whole-list notification events synchronize renderers, including read/dismiss operations through preload IPC. Old profiles start with an empty inbox; old chat event text is not parsed into notification records.

`NotificationBell` owns the anchored dropdown inbox and detail view. It reuses `ApprovalCard` and the existing `respondApproval` API. Main owns focus checks and native alerts; the renderer plays the optional chime on a background-only alert event.

## Verification

- `npm run test:notifications`: offline coordinator/store lifecycle checks for approve/reject, duplicate responses, chat synchronization, pending dismissal protection, pings, Relay-tool approvals, stop/restart expiry, saved read/dismiss history and agent deletion.
- `npm run test:notifications-ui`: isolated Electron acceptance fixture, with offline agent responses and intercepted OS toasts; checks bell/dropdown review flow, focus gating and toast click routing, saved history, small-window layout and Escape/focus behavior.
- TypeScript and production main/renderer builds.

The implementation session verified the renderer against the real coordinator in an isolated Chrome fixture. Native Electron acceptance could not launch because the Windows sandbox denied access to Electron's installation directory. Actual Windows toast delivery and audio playback still need a desktop smoke test.
