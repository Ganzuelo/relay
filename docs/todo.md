# Todo

Relay's single list of outstanding work. Add new items here, tick them off when they're done (with the date), and move finished detail into the feature's own doc. Pulled from `HANDOFF.md` and the feature docs on 2026-10-14; the handoff file now points here.

## Up next

### Connectors: add button and product-card details
Where: `src/renderer/components/McpConnections.tsx` (suggested services list and connection detail), styles in `app.css`. See [mcp-connections.md](mcp-connections.md). Wait until the connector logo work has landed.
- **List:** replace each suggested service's "Connect" pill with an add icon button (`plus`, labelled "Add {Service}").
- **Details:** clicking add opens the connector's details. The header row has the app icon, name and subtext on the left, and **"Sign in with {Service}"** directly across from them on the right (the primary action, not at the bottom of a form).
- **Product card:** each connector's details should read like a small product card that shows what the MCP server does, modelled on Grok Bot's connector page. Grok shows the skills, apps and information associated with a connector. Show:
  - a one- or two-line description of the service and what agents can do with it
  - its tools, grouped or summarised in plain words (e.g. "Read and create issues")
  - related skills, and which agents use it
  - status, auth method, and links (docs, privacy)
- **Layout:** fill the details area. No large empty regions, and no lone form floating in a tall panel.
- **Research first:** open a connector's detail page in Grok Bot and screenshot it, the same way as [research/grok-mentions.md](research/grok-mentions.md), before designing.

### Commit the pending work
- [ ] Commit the uncommitted message queue, agent interaction cues (`agentPhase`), motion and sound work, then the chips / exchange lines / pair view and the sidebar logo + bell on top (see the mentions work in [agent-mentions.md](agent-mentions.md)). They're interleaved in the same files, so the first must go in before the second.

### Make Relay's look our own
Grok-derived files and comments must be replaced before the repo could ever go public. Don't use `research/` reference code as the source for new designs.
- [x] Replace the icon font with Lucide (2026-10-14).
- [x] Draw our own avatar shapes (2026-10-13).
- [ ] **Own design tokens.** `src/renderer/styles/tokens.css` holds 295 `--sand-*` tokens captured from Grok (about 280 uses in `app.css`). Rename to a Relay prefix (e.g. `--relay-*`) and define our own palette; start at visual parity, then restyle. Also `accentFill`/`accentText` in `lib/ui.tsx` and the avatar SVGs' `--grok-bot-ink` variable.
- [ ] **Remove Grok references from code comments and docs** (about 23 files in `src/` and `docs/`): rewrite as Relay's own behavior. Keep "Grok (xAI)" only as a provider name. Optional: rename the internal `Bot` type to `Agent`.
- [x] **Delete `simple.md`** (a "Hello World" placeholder from the first commit) (2026-10-15).
- [ ] Decide whether `docs/research/` (Grok screenshots and notes) belongs in the repo; the old rule was that research material stays in the gitignored `research/` folder.
- [ ] When done: typecheck, build, the offline and UI test suites, check the README, push to `origin main`.

## Features

### Multi-device agent sync — deferred
- [ ] Revisit shared agents and history across Linux/Windows after Josh finishes related product exploration. Planning only; no implementation scheduled. See [multi-device-agent-sync-plan.md](multi-device-agent-sync-plan.md).

### Projects ([projects.md](projects.md), [projects-sidebar.md](projects-sidebar.md))
- [ ] Writer leases, stop/restart reconciliation and adapter boundary verification; runtimes with unverified boundaries serialize project writers.
- [ ] Structured project/task delegation, live project activity, area claims and a durable inbox for busy agents (`message_agent` currently refuses busy recipients).
- [ ] `@project` mentions in the composer (one `@` menu with Agents and Projects); project task views; AGENTS.md/CLAUDE.md upkeep policy (Allow / Ask / Never).
- [ ] One integration owner per repository: review & merge step, conflicts, retained-workspace recovery.
- [ ] Later: project memory scope and per-project connectors.

### Tickets ([tickets.md](tickets.md))
- [x] Phase 1: tickets with keys, types and priority replace project tasks; migration, `tickets.json`, MCP aliases (2026-10-25).
- [x] Phase 2: cross-project Work view (Now, Needs you, Inbox, Up next) and quick capture (2026-10-25).
- [ ] Phase 3: resume notes, activity history, ticket page.
- [ ] Phase 4: branch/commit/session links, agents filing tickets into the Inbox.

### Agents and handoffs
- [x] Hide entire agent-to-agent runs and report turns behind exchange lines; preserve pair text and approval access through Review (2026-10-14; [agent-mentions.md](agent-mentions.md)).
- [ ] Full handoffs (spec §3 in [requirements-agents-skills.md](requirements-agents-skills.md)): context packets in both chats, a user "Hand off to…" action, worktrees for parallel edits.
- [ ] Relay's own tool loop for API-key agents, so they get skills, handoffs, memory tools and routines.
- [ ] Collapse several exchange lines in a row into "N messages with ● X".
- [ ] Proactive check-ins for the primary agent (routines are built; see [routines.md](routines.md)).

### Connectors (MCP)
- [ ] A real OAuth sign-in with the user's account (e.g. Linear) and a tool call through an agent; so far OAuth is verified only against the local fixture.
- [ ] Client-ID metadata documents (servers without dynamic registration), legacy SSE, MCP resources and prompts.
- [ ] Connector (external MCP) calls still always ask, even in Auto.

### Intelligent UI ([intelligent-ui.md](intelligent-ui.md))
- [ ] Rendering UI returned by MCP services (MCP Apps).

### Memory ([memory.md](memory.md))
- [ ] Embeddings for meaning-level recall if keyword search proves too literal.
- [ ] Optional auto-extraction at task end (off by default; costs a model call).

### Providers and runtimes
- [ ] Muse integration (needs base URL, auth, protocol and docs from the user).
- [ ] Enable Grok (xAI): remove `comingSoon` in `RUNTIME_INFO`.
- [ ] Handle a retired model (today the vendor error just shows in chat).

### Not built yet (from the status table)
- [x] Notification bell: approval requests and agent pings, persistent read/dismiss state, quick review dropdown. See [notifications.md](notifications.md).
- [ ] Computer tab, voice, file attachments, group chats, avatar Generate/Upload, light theme.
- [ ] Message actions Grok has: reactions, Reply, sidebar sections, Hide from sidebar.
- [ ] Packaging: installer and exe icon (the `.ico` is ready).

## Verify live (built, only tested offline)
- [ ] Guided new-agent setup interview with a real model (quality depends on the prompt in `src/main/setup.ts`).
- [ ] Auto permissions with real Claude Code and Codex runs (Codex `untrusted` on Windows is unverified).
- [ ] A runtime/model switch with a real vendor.
- [ ] Agent-to-agent messages with Codex on either side; the new exchange lines and pair view with real agents.
- [ ] Whether real agents choose to call `remember`.
- [ ] Claude-account chat, API-key modes (needs keys), run-state avatar reactions on screen.
- [ ] Interaction cues: held sidebar order under real pointer movement, frame timing.
