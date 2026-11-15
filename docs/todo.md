# Todo

Relay's single list of outstanding work. Add new items here, tick them off when they're done (with the date), and move finished detail into the feature's own doc. Finished items were last removed on 2026-11-15; their detail is in git history (`docs/todo.md` at `23e890a`).

## Up next

### Connectors: product-card details
Where: `src/renderer/components/McpConnections.tsx` (connection detail). See [mcp-connections.md](mcp-connections.md). The **+** add button and the header with **Sign in with {Service}** across from the logo are built (2026-10-27 check); the detail shows the description and tool list.
- **Still to add:** tools summarised in plain words (e.g. "Read and create issues"), related skills, which agents use it, auth method, and links (docs, privacy).
- **Layout:** fill the details area. No large empty regions, and no lone form floating in a tall panel.

### Retire the old renderer
The app still loads `src/renderer` unless `RELAY_RENDERER=next` (`src/main/main.ts`), and the Vite build is rooted there. Port what is left in this order, one brief per item, each ported from the old component named and using the shared components in `src/app/components/ui`. Item numbers are kept from the original list; the missing ones are done or were dropped (sandbox setup and environment files were removed with sandbox support on 2026-11-15). Suggested agent in brackets; alternate Codex (GPT Sol 6.1) and Muse Wonder.

Port (new renderer still behind the flag):
- [ ] **2. `suggestAgentRole`** (`Onboarding.tsx`) is deliberately not ported: the scripted first chat in `src/shared/onboarding.ts` replaced the describe-the-work flow. Remove the bridge method and `suggestAgentRole` with the old renderer (step 15) unless something else needs it.
- [ ] **3b. Notifications: rebuild, do not port.** Josh did not like how the notification system landed in the old renderer and wants to redesign it (2026-11-15). A straight port (bell and inbox, approval dialog, alert chime) was built and removed again; it is in commit `cf0dd42` for reference. Until the redesign, the new renderer shows approval requests only as the card in the chat, and nothing calls `markNotificationRead` or `dismissNotification` or handles `open-notification` / `notification-alert`. Needs a design from Josh before any brief. This blocks making the new renderer the default (step 14) unless the old inbox is deliberately dropped.
- [ ] **4. Task controls in the chat** [Muse]. `resetSession`, `saveTaskContext`, `setTaskProject`, `handoffTask`, `captureTicket` (`ChatView.tsx`, `DetailsPanel.tsx`, `TaskSessions.tsx`).
- [ ] **5. Task worktrees and checkpoints** [Codex]. `taskWorkspaceChanges`, `mergeTaskWorkspace`, `discardTaskWorkspace`, `listTaskCheckpoints`, `restoreTaskCheckpoint` (`ChatView.tsx`). Merge, discard and restore change files, so keep the old confirmations.
- [ ] **6. Media and attachments in the chat** [Muse]. `retryImage`, `downloadImage`, `downloadImageUrl`, `retryAudioTake`, `downloadAudioTake`, `attachmentPreview` (`ImageCard.tsx`, `AudioCard.tsx`, `Attachments.tsx`, `lib/markdown`).
- [ ] **7. Project creation and repository** [Codex]. `cloneRepository`, `listGithubRepos`, `suggestRepository`, `pathForFile`, `listSshConnections`, `openProjectFolder`, `branchCommits`, `uncommittedChanges`, `revokeProjectTrust` (`Projects.tsx`, `ProjectPanels.tsx`, `ProjectRepository.tsx`, `ProjectFolderAccess.tsx`).
- [ ] **8. Tickets** [Muse]. `mergeTicket`, `removeTicket`, `setTicketPrefix` (`Tickets.tsx`).
- [ ] **11. Title bar colour** [Codex]. `setTitleBarColor` (`App.tsx`); check whether the frameless window still needs it before porting.
- [ ] **12. Clear `npm run test:ui-components`** [Muse]: the 30 native controls listed under Make Relay's look our own, plus any added by the ports above.

Cut over:
- [ ] **13. Parity check** [here]. Rerun the bridge comparison (every `RelayApi` method is called from `src/app` or deliberately dropped), and port or retire the 26 test scripts that drive the old renderer.
- [ ] **14. Make the new renderer the default** [Codex]: flip the check in `main.ts` so the old one needs `RELAY_RENDERER=legacy`, point the Vite build and `npm run dev` at `src/app`. Use it for real work for a week or two.
- [ ] **15. Delete the old renderer** [Codex]: `src/renderer`, its tests and styles (this also removes the Grok-derived `--sand-*` tokens), the `RELAY_RENDERER` switch, and the 2026-11-13 stash. One commit, after 14 has held up.

### Make Relay's look our own
Grok-derived files and comments must be replaced before the repo could ever go public. Don't use `research/` reference code as the source for new designs.
- [ ] `npm run test:ui-components` fails (2026-11-15): 30 native controls (button, input, details/summary) remain in the new renderer where the shared components should be used, in agents/AgentDetails.tsx, plugins/detail.tsx, projects/modules.tsx, projects/ssh.tsx, projects/tickets.tsx, routines/index.tsx, settings/Memory.tsx, settings/Roles.tsx, skills/library.tsx.
- [ ] **Own design tokens.** `src/renderer/styles/tokens.css` holds 295 `--sand-*` tokens captured from Grok, and `lib/ui.tsx` has `accentFill`/`accentText`. Both are only in the old renderer (the new one has no `--sand-` references), so deleting it (step 15) clears this.
- [ ] **Remove Grok references from code comments and docs**: rewrite as Relay's own behavior. As of 2026-11-15 the new renderer has none; 10 files in the old renderer go at step 15; that leaves 12 files in `src/main` and `src/shared` and 6 docs. Two are code, not comments: `migrateFromGrokClone()` in the main process and the avatar colours taken from Grok's tokens. Keep "Grok (xAI)" only as a provider name. Optional: rename the internal `Bot` type to `Agent`, in one pass after the cutover.
- [ ] When done: typecheck, build, the offline and UI test suites, check the README, push to `origin main`.

## Features

### Multi-device agent sync — deferred
- [ ] Revisit shared agents and history across Linux/Windows after Josh finishes related product exploration. Planning only; no implementation scheduled. See [multi-device-agent-sync-plan.md](multi-device-agent-sync-plan.md).

### Agent continuity — proposed
- [ ] Preserve agent conversations and work across configuration changes. Design only; see [agent-continuity-plan.md](agent-continuity-plan.md).

### Projects ([projects.md](projects.md))
- [ ] Checkpoints: per-file restore in the UI, and mid-turn snapshots before destructive shell commands (Hermes does both).
- [ ] Remote projects: general file browsing and full remote execution.
- [ ] Live account check for Vercel and GitHub Pages status connections (only injected responses so far).
- [ ] Later: project memory scope and per-project connectors.

### Tickets ([tickets.md](tickets.md))
- [ ] Phase 3: resume notes, activity history, ticket page.
- [ ] Phase 4: branch/commit/session links, keys in text, agents filing tickets into the Inbox.

### Agents and handoffs
Follow-ups from the 2026-11-15 implementation pass (turn-start race fix, delegated-work UI, API-key tool loop; see [supervision.md](supervision.md) and [agent-handoff-audit.md](agent-handoff-audit.md)).
- [ ] Reconcile handoff requirements §3 with shipped tools and context packets: `handoff_task` / `delegate_task` use checkpoints and recent excerpts; arbitrary selected-message/artifact packets remain unspecified. See [agent-handoff-audit.md](agent-handoff-audit.md).
- [ ] Per-project shared context: §3's `read_shared_context` / `write_shared_context` tools are not implemented. Define scope and authorization before adding them.
- [ ] Proactive check-ins for the primary agent (routines are built; see [routines.md](routines.md)).
- [ ] Decide whether a coordinator's `review_work` / `resolve_work` should keep prompting in Standard on Claude Code (`RELAY_TOOLS_ASK`); Codex never prompts for them.

### Skills ([requirements-agents-skills.md](requirements-agents-skills.md))
Left over from the 2026-11-15 audit of roles, skill discovery and routing, whose seven fixes are in (`npm run test:skills`, `node scripts/test-role-decision.mjs`). Goal: a role gives an agent skills it can use without the user naming each one, at low per-turn cost.
- [ ] `find_skills`, left over: any installed skill counts as approved for on-demand loading, including ones from untrusted sources or with scripts; decide whether to limit that to trusted, script-free skills. Untested with a real model.
- [ ] Scout, left over: a scout that fails (the one seen hit a session limit) stays failed until the user presses Find skills for this role. Whether the new wording makes a real model pick fewer skills is untested.
- [ ] Role picker fallback, left over: word-prefix matching is still loose ("typo" matches "typography", so "Fix a typo in the README" still gets frontend-design; a React description gets aspnet-core; a Vercel one gets cloudflare-deploy first). And "Audit … and write a threat model" is now Standard, not read-only, because of "write". Decide whether an audit or review role should stay read-only whatever verbs follow.
- [ ] **Installed skills never update.** Show when an installed skill differs from its source at the source's current commit (compare folder contents, not just the commit), and offer the update with a diff as [requirements-agents-skills.md](requirements-agents-skills.md) §1.4 says. Needs a field on the shared types and a place in the skills UI, so do it with the new renderer's skills page, after the cutover above.
- Decided: do not adopt Vercel's `find-skills`. It ranks by installs and stars, triggers on routine questions, and installs with `npx skills add -g -y` outside Relay's library and approval. Kept from it: search approved skills first, and proceed without one when nothing fits.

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
- [ ] Plan resumes with real agents: no "continue the plan" prompt while a worker runs, one combined answer, and the restart notice (offline only so far: `npm run test:harness`).
- [ ] `report_work` with `waitingOn` and `resolve_work` used unprompted by real models.
- [ ] Whether real agents choose to call `remember`.
- [ ] Skills with a real model: that an agent follows a skill after `load_skill`, loads two when a task needs both, and whether an Auto agent runs a skill's bundled script without asking (the 2026-11-15 audit used stub adapters).
- [ ] Claude-account chat, API-key modes (needs keys), run-state avatar reactions on screen.
- [ ] Interaction cues: held sidebar order under real pointer movement, frame timing.
