# Intelligent UI (interactive answers)

Agents can answer with an interactive view (calculators, charts, explorable diagrams, comparison tools) when an interface works better than text, like OpenAI's Intelligent UI in ChatGPT (launched 2026-10-07). The design follows CopilotKit/OpenIntelligentUI (MIT): the agent writes self-contained HTML/CSS/JS, the host renders it in a sandbox, and a narrow bridge allows only deliberate follow-ups.

Decisions (user, 2026-10-13): build natively in Relay (not embedding OpenIntelligentUI's Next.js/LangGraph stack); agents decide when to use views on their own; on by default with a Settings toggle.

## How it works

1. **Tool:** Relay's MCP server exposes `render_ui(title, html, css?, js?, height?)` to every Relay-capable agent (Claude Code, Codex, and Claude/ChatGPT account agents). Its description is the design contract (theme variables, ready-made classes, bundled libraries, bridge API, accessibility and validation rules). `UI_INSTRUCTIONS` in the agent prompt says when to use it, and to use it instead of writing HTML files or opening a browser.
2. **Message:** the coordinator validates the view (title, ≤150 KB, height 80–900), closes the streaming text bubble so order is kept, and stores a `role: 'ui'` message with the view. Views only appear during an active run of that agent.
3. **Serving:** `relay-ui://widget/<message id>` (custom privileged scheme) returns a full document: CSP, Relay's dark theme and component CSS, the agent's accent color, the bridge script, then the agent's HTML/CSS/JS. `relay-ui://lib/chart.js` (Chart.js 4.5.1) and `relay-ui://lib/d3.js` (D3 7.9.0) are served from node_modules.
4. **Rendering:** `UiViewCard` shows an iframe with `sandbox="allow-scripts allow-forms"` (no same-origin), auto-resized from the bridge.

## Isolation (enforced, not prompted)

| Threat | Control | Verified |
| --- | --- | --- |
| Network access / data exfiltration | Widget CSP `connect-src 'none'`, no remote script/img/font/frame | `fetch` blocked |
| Reading Relay or its storage | Sandboxed iframe without same-origin (opaque origin) | parent access and localStorage blocked |
| Navigating the frame to a website | Parent CSP `frame-src relay-ui:` + main-process `will-frame-navigate` guard | navigation to https blocked |
| Sending messages without the user | Renderer accepts `prompt` only from this iframe, while focus is inside it, ≥1.5 s apart, max 20 per view | auto-send on load blocked; click sent; rapid double-click sent once |
| Links | `openLink` only https, only while the user is interacting; opens in the system browser | — |
| Breaking out of the wrapper | `</script>` and `</style>` in author code are escaped | — |

## Also changed

Agents without a chosen folder now work in their own empty folder (`%APPDATA%\Relay\relay\workspaces\<agent id>`) instead of the process's working directory (Relay's source folder). Found when a Codex test wrote an HTML file into the repo.

## Verified (isolated test profile)

- Deterministic probe (no model): all isolation checks above, Chart.js loading, theme, bridge prompt and rate limit.
- Live Claude Code: "How much should I tip…" → `render_ui` tip calculator (inputs, slider, presets, stats, table); clicking a preset updated it locally.
- Live Codex: first attempt wrote a file (its own visualize habit); after the instruction fix, "Compare the sizes of the eight planets…" → `render_ui` explorable planet view, no files written.

## Not built yet

Streaming partial views while the agent writes them; built-in declarative components (A2UI / json-render style) for tables and forms; rendering UI returned by external MCP services (MCP Apps); API-key agents (no tool loop yet); "open in larger window"; editing or regenerating a previous view.
