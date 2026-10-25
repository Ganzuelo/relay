# Tool activity outline

Adjacent live and completed tool calls in the same run and task form a compact activity line. While running, it shows the current action and a spinner. Once complete, it shows the completed count and latest action. Clicking opens a separate, nonmodal tool activity pane for the current task. Physical card piles and the “Stack cards” control are removed.

The pane lists visible tool calls chronologically, with a status icon, name, and one-line preview capped at 80 characters. Each native disclosure expands its details and available output. Rows update as calls complete without losing disclosure state. Opening an activity line scrolls to that action. New calls follow the bottom only when the reader has not scrolled up. Close and Escape return focus to the opening control; switching agents/tasks closes the pane. Narrow panes fit the available chat width.

Failures retain their existing inline cards and also appear in the outline. Approvals, questions, written updates, and peer exchange lines remain visible and break activity groups. Run/task changes and hour-long gaps also break groups. Existing richer-card/peer visibility rules are preserved; interactive view arguments remain redacted. Stored tool records are unchanged.

## Grok comparison and evidence

The selected target was the installed `/opt/Grok Bot/resources/app.asar`, whose package manifest and isolated runtime identify Grok Bot **0.75.5**. The nearby downloaded 0.43.0 installer is a different artifact.

REA 6.7.0 partial application evidence `ev_995158c4c1eb7b92bd4b374d6eff39f9cfcf8b252b62f2280a2884d80885c1ef` identifies ASAR SHA-256 `ba9ab1a6c420d76831aaffc87fb1d990049be7a85240291208c15358b6db8ce0`. Its inventoried renderer `dist/renderer/assets/index.eager-app-eFX2l83r.js` has SHA-256 `1f9fcb874ff89cf918f2bcf40416c07760af6600f0a0a1e4d2f7fedb1988e047`, matching the separately inspected extracted bytes. Whole-bundle semantic analysis timed out at 90 seconds; this is partial evidence, not complete application reconstruction.

Focused manual inspection of that matching shipped bundle found:

- `PK` (character offset 1908009) classifies raw tool calls as hidden transcript entries; the transcript renderer returns null for `tool-call` around offset 2365853.
- `RZt` (around offset 2858000) renders compact outline disclosure rows. `PZt` selects loading, failure, or wrench icons; `FZt` previews the first summary line, capped at 80 characters. `IZt` provides the expandable tool summary.
- `qZt` (around offset 2866500) renders a separate outline dialog, and `DZt` handles Escape. `VZt` measures detail heights and virtualizes long lists; its row-pitch constant is 30 pixels.

These are static observations, not runtime proof that every branch executes. Relay adapts the outline pattern to its existing detail/output records, retains inline failures/approvals, and uses ordinary scrolling instead of Grok's virtualized outline and subagent tabs. The activity line and these visibility decisions are Relay choices, not claims of a pixel-identical clone.

REA fuse evidence `ev_7cee1d9e5a782f03e09841fe5a74dbf66d32dca94f5adbee560c1e569129609c` showed the packaged main-process inspector disabled. The existing signed-in app was not restarted or modified. A separate empty profile was launched and closed. REA target evidence `ev_8d82422bc881c2b519954a2338ae5e7488f67d2d20f29f32a3fcf3d9e975b11b` and renderer evidence `ev_ba472aa8ef1d2d8b9424d50d247ff341bd4271b13d864a5c63bd2b4006f2e414` identify the running file page. Its accessible UI showed the sign-in screen, so authenticated tool behavior and exact animations remain unverified live. Evidence captures remain in `/tmp/grok-tool-stack-evidence.json` and `/tmp/grok-outline-runtime-page.json` for this session; these temporary files are not part of the repository.

## Verification

- `npm run typecheck`
- `npm run test:tool-stacks`: order, live completion stability, visibility boundaries, peer anchors, and richer-card hiding.
- `node scripts/test-tool-activity-ui.cjs`: isolated renderer fixture, live status/output updates, disclosure state, failure icons, Escape/focus, 360px layout, scroll preservation, and task switching. The test defaults to Electron; `RELAY_UI_BROWSER=/usr/bin/google-chrome node scripts/test-tool-activity-ui.cjs` was used on this Linux host because the local Electron dependency's sandbox helper is misconfigured. Chrome ran with its sandbox enabled.
- Renderer production build to an isolated scratch output, without replacing the running app's assets or restarting the shared instance.
