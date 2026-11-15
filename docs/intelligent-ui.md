# Intelligent UI (interactive answers)

Agents can answer with an interactive view (calculators, charts, explorable diagrams, comparison tools) when an interface works better than text, like OpenAI's Intelligent UI in ChatGPT (launched 2026-10-07). The design follows CopilotKit/OpenIntelligentUI (MIT): the agent writes self-contained HTML/CSS/JS, the host renders it in a sandbox, and a narrow bridge allows only deliberate follow-ups.

Decisions (user, 2026-10-13): build natively in Relay (not embedding OpenIntelligentUI's Next.js/LangGraph stack); agents decide when to use views on their own; on by default with a Settings toggle.

## How it works

1. **Tool:** Relay's MCP server exposes `render_ui(title, html, css?, js?, height?)` to every Relay-capable agent (Claude Code, Codex, and Claude/ChatGPT account agents). Its description is the design contract (theme variables, ready-made classes, bundled libraries, bridge API, accessibility and validation rules). `UI_INSTRUCTIONS` in the agent prompt says when to use it, and to use it instead of writing HTML files or opening a browser.
2. **Message:** the coordinator validates the view (title, ≤150 KB, height 80–900), closes the streaming text bubble so order is kept, and stores a `role: 'ui'` message with the view. Views only appear during an active run of that agent.
3. **Serving:** `relay-ui://widget/<message id>` (custom privileged scheme) returns a full document: CSP, Relay's dark theme and component CSS, the agent's accent color, the bridge script, then the agent's HTML/CSS/JS. `relay-ui://lib/chart.js` (Chart.js 4.5.1) and `relay-ui://lib/d3.js` (D3 7.9.0) are served from node_modules.
4. **Rendering:** `UiViewCard` shows an iframe with `sandbox="allow-scripts allow-forms"` (no same-origin), auto-resized from the bridge.
5. **Streaming (Claude Code and Claude account agents):** the adapter watches `input_json_delta` for `mcp__relay__render_ui` and, at most every 120 ms, emits a `ui-draft` with the arguments parsed so far (`parsePartialArgs`). The coordinator shows a draft message that is sent to the window but never saved. The card loads `relay-ui://draft/<agent id>`, which gets the html by postMessage and merges it in with Idiomorph (served from node_modules like Chart.js), so new nodes fade in without flicker. The html waits until the css argument is finished. When `render_ui` arrives it replaces the draft under the same message id; the finished view loads invisibly over the draft and takes its place once loaded, with `?settled` so the entrance animation doesn't replay. A failed `render_ui` call or a run that ends early removes the draft (`message-removed`). The tool asks agents to write arguments in the order title, height, css, html, js. Codex sends tool calls only when they are complete, so its views appear when finished.
6. **Changing a view:** the card header has Ask for changes (prefills the composer with `Change the "<title>" view: ` through a `relay-compose` window event), Regenerate (sends `Regenerate the "<title>" view.`), and Open larger (a dialog with a second frame of the same view; same bridge rules, it just fills the dialog). `render_ui` results include the view id, and `replaces: <id>` makes the new view the current version: it is added at the bottom and the earlier card collapses to "Earlier version · Show · Go to latest" (`ui.replacedBy`). Agents find the id from their own earlier result; the user never sees it.
7. **Tables and forms (native cards):** `show_table(title, columns, rows, source?)` renders a sortable table in the chat (numeric columns detected from numbers or strings like "$1,234" and "12%", right-aligned and sorted by value; blanks sort last; Copy writes tab-separated text that pastes into spreadsheets; up to 500 rows × 12 columns). `show_form(title, intro?, fields, submitLabel?)` shows up to 12 fields (text, textarea, number, select, date, checkbox; required, min/max, defaults, help). Submitting sends one reply, `Title:` plus a `- Label: value` line per field, and the card locks once the user replies (like `ask_user`). Both are plain data rendered by React, so they need no sandbox; `validateTable`/`validateForm` return errors the agent can act on. Their completed tool cards are hidden.

## Isolation (enforced, not prompted)

| Threat | Control | Verified |
| --- | --- | --- |
| Network access / data exfiltration | Widget CSP `connect-src 'none'`, no remote script/img/font/frame | `fetch` blocked |
| Reading Relay or its storage | Sandboxed iframe without same-origin (opaque origin) | parent access and localStorage blocked |
| Navigating the frame to a website | Parent CSP `frame-src relay-ui:` + main-process `will-frame-navigate` guard | navigation to https blocked |
| Sending messages without the user | Renderer accepts `prompt` only from this iframe, while focus is inside it, ≥1.5 s apart, max 20 per view | auto-send on load blocked; click sent; rapid double-click sent once |
| Links | `openLink`, `<a href>` (clicks intercepted by the bridge) and `href` on `r-item`/`r-action`: only https, only while the user is interacting; opens in the system browser | — |
| Breaking out of the wrapper | `</script>` and `</style>` in author code are escaped | — |
| Unfinished code running in a draft | Drafts get html with `<script>`/`<style>` blocks, inline `on*` handlers and cut-off tags removed (`previewHtml`); the draft frame has no bridge, and the renderer accepts only `resize` and `draft-ready` from it | unit tests |

## Design system

Widget pages get Relay's dark theme plus ready-made classes (cards, stats, grids, segmented buttons, tables, form controls). On 2026-10-16 we checked OpenIntelligentUI's `packages/design-system` and agent skills, and ported what was mature:

- Tinted semantic pairs (`--info-bg/--info-text`, good, warn, bad) for `.badge` and `.note` callouts.
- SVG diagram classes: text `.t/.ts/.th`, shapes `.box/.node/.arr/.leader`, and nine color ramps `.c-blue` … `.c-gray`, using their dark-mode values.
- Form polish: hover, focus, disabled, `[aria-invalid=true]`, styled range thumb, checkbox and radio accent.
- A short fade-in for top-level elements (off under reduced motion).
- Their diagram and calculator guidance, condensed into the `render_ui` description: 680-wide viewBox, two text sizes and weights, sizing boxes to their text, `fill="none"` connectors, labelled sample data, `Number.isFinite` validation, `textContent` for user strings.

Not adopted: their light theme (Relay is dark-only), the CDN import map (our views have no network access), and the Websandbox bridge.

## Also changed

Agents without a chosen folder now work in their own empty folder (`%APPDATA%\Relay\relay\workspaces\<agent id>`) instead of the process's working directory (Relay's source folder). Found when a Codex test wrote an HTML file into the repo.

## Verified (isolated test profile)

- Deterministic probe (no model): all isolation checks above, Chart.js loading, theme, bridge prompt and rate limit.
- Live Claude Code: "How much should I tip…" → `render_ui` tip calculator (inputs, slider, presets, stats, table); clicking a preset updated it locally.
- Live Codex: first attempt wrote a file (its own visualize habit); after the instruction fix, "Compare the sizes of the eight planets…" → `render_ui` explorable planet view, no files written.

- Streaming (2026-10-16), live Claude Code: "interactive explainer of how a heat pump works" → placeholder at about 20 s, styled html from about 23 s, diagram nodes and table rows appearing until about 43 s, finished view swapped in at about 50 s with no inner scrollbar. Stopping mid-stream removed the draft and saved nothing. `npm run test:intelligent-ui` covers the partial parser, the draft sanitizer and the documents.
- Fixed with streaming: frame heights now use the unrounded box size; `scrollHeight` rounds down, which left fractional content a sliver to scroll.
- Changing views (2026-10-16), live Claude Code: tip calculator → Ask for changes prefilled and focused the composer → "add a rounding option…" → the agent called `render_ui` with `replaces` (finding the id itself); the first card collapsed and the new one appeared below. Open larger showed a 970×640 frame and Escape closed it.
- Tables and forms (2026-10-16), live Claude Code: 12 most populous countries → `show_table`; numeric columns detected, sorting ascending/descending with `aria-sort`, Copy produced tab-separated rows. "Help me plan a weekend trip, ask with show_form" → an 11-field form (required text and dates, numbers, selects, textarea); filled and submitted, the reply arrived formatted and the card locked.

## Proactive views (2026-10-28)

A live test asked for a day plan and a forecast and got a markdown table and bullet points. The agent had `render_ui` but the prompt only named calculators, charts and diagrams and warned against decorating answers, and views had no way to show links (the plan's "Directions" and the forecast's source). Changed:

- `UI_INSTRUCTIONS` now tells agents to use a view by default when an answer has structure to scan (plans, itineraries, forecasts, comparisons, budgets, recipes, checklists, status), and to show a view instead of a markdown table or a list of labelled figures.
- `RENDER_UI_DESCRIPTION` has recipes for itineraries, forecasts and comparisons, and a Google Maps directions URL pattern.
- Links: `<a href="https://…">` works in views (the bridge intercepts the click and sends `link`); `r-item` and `r-action` take `href`.
- Tool search: Claude Code defers MCP tools behind tool search by default, so agents saw only the name `render_ui`. `render_ui`, `show_table` and `show_form` now set `_meta["anthropic/alwaysLoad"]` and are always in the prompt.
- Terminal framing: Claude Code's preset prompt says output is shown in a CLI as markdown; `UI_INSTRUCTIONS` now says replies appear in the Relay chat window and overrides that.
- Claude account agents (chat mode) had no tools at all (`tools: []`), so they couldn't look up a forecast to show. They now get `WebSearch` and `WebFetch`, allowed without prompts (still no files or commands), matching ChatGPT-account agents, which search the web through Codex.

## Not built yet

Rendering UI returned by external MCP services (MCP Apps) and interactive UI tools for API-key agents.
