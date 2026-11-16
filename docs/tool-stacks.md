# Tool activity outline

Adjacent live and completed tool calls in the same run and task form a compact activity line. While running, it shows the current action and a spinner. Once complete, it shows the completed count and latest action. Clicking opens a separate, nonmodal tool activity pane for the current task. Physical card piles and the “Stack cards” control are removed.

The pane lists visible tool calls chronologically, with a status icon, name, and one-line preview capped at 80 characters. Each native disclosure expands its details and available output. Rows update as calls complete without losing disclosure state. Opening an activity line scrolls to that action. New calls follow the bottom only when the reader has not scrolled up. Close and Escape return focus to the opening control; switching agents/tasks closes the pane. Narrow panes fit the available chat width.

Failures retain their existing inline cards and also appear in the outline. Approvals, questions, written updates, and peer exchange lines remain visible and break activity groups. Run/task changes and hour-long gaps also break groups. Existing richer-card/peer visibility rules are preserved; interactive view arguments remain redacted. Stored tool records are unchanged.

Relay uses its existing detail/output records and ordinary scrolling for the tool activity pane. Inline failures and approvals remain visible.

## Verification

- `npm run typecheck`
- `npm run test:tool-stacks`: order, live completion stability, visibility boundaries, peer anchors, and richer-card hiding.
- `node scripts/test-tool-activity-ui.cjs`: isolated renderer fixture, live status/output updates, disclosure state, failure icons, Escape/focus, 360px layout, scroll preservation, and task switching. The test defaults to Electron; `RELAY_UI_BROWSER=/usr/bin/google-chrome node scripts/test-tool-activity-ui.cjs` was used on this Linux host because the local Electron dependency's sandbox helper is misconfigured. Chrome ran with its sandbox enabled.
- Renderer production build to an isolated scratch output, without replacing the running app's assets or restarting the shared instance.
