# Agent panel activity

The active renderer (`src/app`) uses a 40 px shadcn Avatar in the sidebar, Lucide Bot geometry,
configured agent colors and existing panel behavior. `AgentActivityAvatar` owns the
decorative face and separate overlapping badge. `agentPresence` is their single
lifecycle projection; the row exposes its label as hidden text and a tooltip,
without an announcing live region.

`LiveAgentAvatar` connects this component to the store in the agents panel, the
chat header and Agent Details. The header retains its 32 px size and Details its
88 px size. Details can preview an unsaved color independently of lifecycle state;
the panel and header keep the saved color until the agent is updated.

| Existing signal | Face / badge |
| --- | --- |
| `bot.status = idle` | Idle / neutral dot |
| `bot.status = working`, no latest streaming assistant message | Working / rotating arc |
| `message` with latest current-task assistant `streaming: true`, while working | Responding / sequential dots |
| `message` with `streaming: false` (runtime text break) or a later tool message | Working / rotating arc |
| `bot.status = waiting` (approval requested) | Rest / amber attention mark, “Needs you” |
| `bot.status = error` | Rest / danger cross, “Stopped” |
| Idle with `waitingOn` | Rest / neutral dot, peer wait text; amber attention if a peer needs approval |
| Completion or cancellation → `bot.status = idle` | Idle / neutral dot |

Approval and error override any streaming flags. Terminal status wins over stale
messages; streams in another task or the completed `lastRun.id` cannot activate
speech. Existing coordinator `finally` cleanup finalizes messages and emits the
terminal bot event on completion, cancellation and runtime failures (including
connection failures reported by the runtime). Token deltas do not restart motion
or rerender the panel avatar; the store selector returns a primitive projection.

## Missing lifecycle signals

There is no listening state in `BotStatus`, no agent-level capture event, and the
current Composer has not ported voice capture. The listening pose and waveform
are implemented and previewable, but are intentionally unreachable in production
until a real agent capture lifecycle exists. Approval and peer waits do not mean
listening.

The preload event API has no disconnect/reconnect signal. A runtime-reported
disconnect follows the existing error path; a silent transport loss cannot be
distinguished from a long-running task by this UI. No backend contracts, synthetic
activity timers or silence timeouts were added. A future transport lifecycle must
provide connectivity and a fresh authoritative snapshot on reconnect before the
UI can reliably handle that separate case.

## Preview and verification

Run `npx vite --config vite.app.config.ts`, then open
`http://127.0.0.1:5198/dev/avatar-preview.html`. It shows the same component at
40 px and 128 px, all four activity states plus attention/error, with a theme
switch and no simulated lifecycle timers.

Run `node scripts/test-agent-avatars.mjs` for event/reducer mapping and
`node scripts/test-agent-avatars-ui.mjs` for real Electron panel integration,
indicator geometry, themes, accessibility, navigation, search, hidden/offscreen
pausing and reduced motion. The UI check saves light/dark screenshots to
`scratch/agent-avatar-preview-{light,dark}.png`.

All motion is CSS/SVG. Seeded idle loops have long pauses and independent blink
timing. IntersectionObserver and page visibility pause loops without React frame
updates. Reduced motion retains a static attentive tilt, focused eyes and each
recognizable badge glyph. Observers and listeners are cleaned up on unmount.
