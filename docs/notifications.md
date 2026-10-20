# Notifications

The sidebar bell collects agent approval requests and explicit `notify_user` pings. Task completions and failures do not automatically generate notifications in this version.

## User flow

- The badge counts unread, undismissed pings and pending approvals. Resolved approvals vanish from the inbox and badge, including when resolved in chat. Opening the inbox does not clear it; opening an item marks that item read. Mark all as read clears unread state without resolving approvals.
- Pending approvals sort first, newest first within each group. They stay visible even after reading and cannot be dismissed until resolved.
- The inbox is a compact 380px dropdown aligned to the bell's right edge and constrained to the viewport. Notice text wraps as needed, with Approve/Reject or Open chat and Dismiss aligned beside its first line. Clicking the notice opens a centered modal with agent identity, request title, plain request details, and a footer with actions. The modal uses a single surface without nested cards. Existing optional remembered-grant actions remain available. Open chat navigates to the agent and originating task; if that requires changing tasks during an active run, the user must first stop that run.
- Approvals use the existing coordinator response API. Double submissions are blocked, stale responses fail clearly, and chat retains the resulting status. Resolving a request in the detail view returns to the inbox. Run cancellation and restart expire pending approvals, which also disappear from the inbox.
- Pings can be dismissed. Read/dismiss state and notification history persist in the local profile; notification read state is independent of chat read state. Resolved approval records remain stored while hidden from the inbox.
- Desktop alerts, taskbar flash, and the existing optional chime occur only when Relay is unfocused. Clicking a desktop alert opens the matching notification. Turning off sound does not disable the inbox or desktop alerts.
- The bell toggles the dropdown. Clicking outside, tabbing away, or pressing Escape closes it. Opening an item replaces the dropdown with a centered modal; Tab stays within that modal. Escape and the Close button return focus to the bell.

## Implementation

`RelayNotification` in shared types is persisted in `AppState.notifications`. The coordinator creates approval records from both runtime and Relay-tool approval messages, updates records as messages resolve, and creates ping records in `notifyUser`. Whole-list notification events synchronize renderers, including read/dismiss operations through preload IPC. Old profiles start with an empty inbox; old chat event text is not parsed into notification records.

`NotificationBell` owns the anchored dropdown inbox and centered detail modal. Inline and modal actions share the existing `respondApproval` API. The modal traps Tab focus and supports Escape and backdrop dismissal. Main owns focus checks and native alerts; the renderer plays the optional chime on a background-only alert event.

## Verification

- `npm run test:notifications`: offline coordinator/store lifecycle checks for approve/reject, duplicate responses, chat synchronization, pending dismissal protection, pings, Relay-tool approvals, stop/restart expiry, saved read/dismiss history and agent deletion.
- `npm run test:notifications-ui`: isolated Electron acceptance fixture, with offline agent responses and intercepted OS toasts; checks inline approve/reject, resolution from chat, centered modal without nested cards, keyboard focus trapping, focus gating and toast click routing, saved history, small-window layout and Escape/focus behavior.
- TypeScript and production main/renderer builds.

The notification lifecycle tests, Electron acceptance tests, TypeScript checks, and production builds pass. Electron screenshots verify the compact inbox and centered modal, including a 360px viewport. Native Windows toast delivery and audio playback are intercepted in the acceptance fixture.
