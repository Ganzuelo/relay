# Todo

Relay's single list of outstanding work. Add new items here, tick them off when they're done (with the date), and move finished detail into the feature's own doc. Last checked against the code on 2026-10-27; finished items from before then were removed.

## Up next

### Connectors: product-card details
Where: `src/renderer/components/McpConnections.tsx` (connection detail). See [mcp-connections.md](mcp-connections.md). The **+** add button and the header with **Sign in with {Service}** across from the logo are built (2026-10-27 check); the detail shows the description and tool list.
- **Still to add:** tools summarised in plain words (e.g. "Read and create issues"), related skills, which agents use it, auth method, and links (docs, privacy).
- **Layout:** fill the details area. No large empty regions, and no lone form floating in a tall panel.

### Make Relay's look our own
Grok-derived files and comments must be replaced before the repo could ever go public. Don't use `research/` reference code as the source for new designs.
- [ ] **Own design tokens.** `src/renderer/styles/tokens.css` holds 295 `--sand-*` tokens captured from Grok. Rename to a Relay prefix (e.g. `--relay-*`) and define our own palette; start at visual parity, then restyle. Also `accentFill`/`accentText` in `lib/ui.tsx` and the avatar SVGs' `--grok-bot-ink` variable (7 files).
- [ ] **Remove Grok references from code comments and docs** (32 files in `src/` and `docs/` as of 2026-10-27): rewrite as Relay's own behavior. Keep "Grok (xAI)" only as a provider name. Optional: rename the internal `Bot` type to `Agent`.
- [ ] When done: typecheck, build, the offline and UI test suites, check the README, push to `origin main`.

## Features

### Multi-device agent sync — deferred
- [ ] Revisit shared agents and history across Linux/Windows after Josh finishes related product exploration. Planning only; no implementation scheduled. See [multi-device-agent-sync-plan.md](multi-device-agent-sync-plan.md).

### Agent continuity — proposed
- [ ] Preserve agent conversations and work across configuration changes. Design only; see [agent-continuity-plan.md](agent-continuity-plan.md).

### Projects ([projects.md](projects.md))
- [x] Writer leases, stop/restart reconciliation and adapter boundary verification; runtimes with unverified boundaries serialize project writers. Project execution is enabled and Start task works for trusted local projects (2026-10-31, `npm run test:project-execution`).
- [x] Structured project/task delegation (atomic area claims and live project activity shipped 2026-10-31, `npm run test:project-execution`; claims are logical ownership, not filesystem locks). Agents delegate with `delegate_task`; no user-facing delegate dialog yet.
- [x] `@project` mentions in the composer (one `@` menu with Agents and Projects; sending binds the task to the project first) (2026-10-31, `npm run test:project-mentions`, worktree UI test).
- [x] AGENTS.md/CLAUDE.md upkeep policy enforcement: the Allow / Ask first / Never setting is enforced for file edits and shell writes in both runtimes, and stated in the agent's project instructions (2026-10-31, `npm run test:project-execution`).
- [x] One integration owner per repository: the user reviews & merges from Review; conflicts and retained-workspace recovery keep the worktree (2026-10-31).
- [x] Call `ProjectService.touch` when a project task changes state (2026-10-31).
- [x] Shadow-git checkpoints: a hidden-repo snapshot of the task folder before each turn, user rollback from **Checkpoints** (undoable), 20-snapshot / 500 MB caps; see [checkpoints.md](checkpoints.md) (2026-10-31, `npm run test:checkpoints`).
- [ ] Checkpoints: per-file restore in the UI, and mid-turn snapshots before destructive shell commands (Hermes does both).
- [ ] Remote projects: general file browsing and full remote execution.
- [ ] Live account check for Vercel and GitHub Pages status connections (only injected responses so far).
- [ ] Later: project memory scope and per-project connectors.

### Tickets ([tickets.md](tickets.md))
- [ ] Phase 3: resume notes, activity history, ticket page.
- [ ] Phase 4: branch/commit/session links, keys in text, agents filing tickets into the Inbox.

### Agents and handoffs
- [ ] Worktrees for parallel edits in handoffs (spec §3 in [requirements-agents-skills.md](requirements-agents-skills.md)); depends on project execution.
- [x] 2026-11-15: Relay's tool loop for API-key agents supports skills, handoffs, memory and routines across Anthropic Messages, OpenAI-compatible Responses and Chat Completions. See [Agents and skills](requirements-agents-skills.md) and `npm run test:api-tools`.
- [ ] Proactive check-ins for the primary agent (routines are built; see [routines.md](routines.md)).

### ChatGPT ([chatgpt-subscription-isolation-plan.md](chatgpt-subscription-isolation-plan.md))
- [ ] Stage 2: direct Responses adapter with a Relay-owned tool loop.
- [ ] Release gates: a real Relay authorization with an eligible account, refresh/resume, and no test chats in desktop and web lists.

### Connectors (MCP)
- [ ] A real OAuth sign-in with the user's account (e.g. Linear) and a tool call through an agent; so far OAuth is verified only against the local fixture.
- [ ] Client-ID metadata documents are live (https://relay.zpln.io, `Ganzuelo/relay-marketing`) and covered by the offline fixture; verify a real sign-in with ElevenLabs (first real metadata-document server), including that it accepts the loopback port.
- [ ] Legacy SSE, MCP resources and prompts.
- [ ] Connector (external MCP) calls still always ask, even in Auto.

### Intelligent UI ([intelligent-ui.md](intelligent-ui.md))
- [ ] Rendering UI returned by MCP services (MCP Apps).

### Memory ([memory.md](memory.md))
- [x] FTS5 session search: transcripts indexed in the memory database (backfilled from saved history), exposed to agents as `session_search` over their own conversations (2026-10-31, `npm run test:session-search`).
- [ ] Embeddings for meaning-level recall if keyword search proves too literal.
- [ ] Optional auto-extraction at task end (off by default; costs a model call).

### Providers and runtimes
- [ ] Muse integration (needs base URL, auth, protocol and docs from the user).
- [ ] Enable Grok (xAI): remove `comingSoon` in `RUNTIME_INFO`.
- [ ] Handle a retired model (today the vendor error just shows in chat).

### Not built yet
- [ ] Voice, group chats, avatar Generate/Upload.
- [ ] Message actions Grok has: reactions, Reply, sidebar sections, Hide from sidebar.
- [ ] Packaging: installer and exe icon (the `.ico` is ready).

## Verify live (built, only tested offline)
- [ ] Checkpoint rollback after a real agent turn on a large repository (snapshot time and store size).
- [ ] Guided new-agent setup interview with a real model (quality depends on the prompt in `src/main/setup.ts`).
- [ ] Auto permissions with real Claude Code and Codex runs (Codex `untrusted` on Windows is unverified).
- [ ] A runtime/model switch with a real vendor.
- [ ] Agent messages (`send_message`, handoffs) with Codex on either side, and the agent message rows and pair view with real agents.
- [ ] Whether real agents choose to call `remember`.
- [ ] Claude-account chat, API-key modes (needs keys), run-state avatar reactions on screen.
- [ ] Interaction cues: held sidebar order under real pointer movement, frame timing.
