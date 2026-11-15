# Todo

Relay's single list of outstanding work. Add new items here, tick them off when they're done (with the date), and move finished detail into the feature's own doc. Last checked against the code on 2026-10-27; finished items from before then were removed.

## Up next

### Connectors: product-card details
Where: `src/renderer/components/McpConnections.tsx` (connection detail). See [mcp-connections.md](mcp-connections.md). The **+** add button and the header with **Sign in with {Service}** across from the logo are built (2026-10-27 check); the detail shows the description and tool list.
- **Still to add:** tools summarised in plain words (e.g. "Read and create issues"), related skills, which agents use it, auth method, and links (docs, privacy).
- **Layout:** fill the details area. No large empty regions, and no lone form floating in a tall panel.

### Retire the old renderer
The app still loads `src/renderer` unless `RELAY_RENDERER=next` (`src/main/main.ts`), and the Vite build is rooted there. On 2026-11-15, 54 of the 149 bridge methods in `src/preload/preload.ts` were called only by the old renderer, so these have no screen in `src/app` yet. Port them in this order, one brief per item, each ported from the old component named and using the shared components in `src/app/components/ui`. Suggested agent in brackets; alternate Codex (GPT Sol 6.1) and Muse Wonder.

Port (new renderer still behind the flag):
- [x] 2026-11-15: **1. Role on an agent** needs no port. Agent details set the role with `updateBot({ label })`, which the main process routes through `assignRole`; the name match flagged it only because the new renderer never calls `assignRole` directly.
- [ ] **2. Guided setup and first run.** (a) Done 2026-11-15: the setup proposal card (`applySetup`, `dismissSetup`) is in `src/app/features/conversation/SetupProposal.tsx`; `npm run test:setup-card-ui`. Written by Codex. (b) Done 2026-11-15: primary-agent marker and "Make primary agent" in the agent list, "Create a primary agent" in Settings, and the one-time introduction (`src/app/features/agents/PrimaryAgentIntro.tsx`); `npm run test:primary-agent-ui`. Written by Muse. (c) `suggestAgentRole` (`Onboarding.tsx`) is not ported: the scripted first chat in `src/shared/onboarding.ts` replaced the describe-the-work flow. Remove the bridge method and `suggestAgentRole` with the old renderer unless something else needs it.
- [x] 2026-11-15: **3a. Unread on agents.** Unread marker and read/unread menu on agent rows; opening a chat marks it read (`markRead`); `npm run test:unread-ui`. Written by Codex.
- [ ] **3b. Notifications: rebuild, do not port.** Josh did not like how the notification system landed in the old renderer and wants to redesign it (2026-11-15). A straight port (bell and inbox, approval dialog, alert chime) was built and removed again; it is in commit `cf0dd42` for reference. Until the redesign, the new renderer shows approval requests only as the card in the chat, and nothing calls `markNotificationRead` or `dismissNotification` or handles `open-notification` / `notification-alert`. Needs a design from Josh before any brief. This blocks making the new renderer the default (step 14) unless the old inbox is deliberately dropped.
- [ ] **4. Task controls in the chat** [Muse]. `resetSession`, `saveTaskContext`, `setTaskProject`, `handoffTask`, `captureTicket` (`ChatView.tsx`, `DetailsPanel.tsx`, `TaskSessions.tsx`).
- [ ] **5. Task worktrees and checkpoints** [Codex]. `taskWorkspaceChanges`, `mergeTaskWorkspace`, `discardTaskWorkspace`, `listTaskCheckpoints`, `restoreTaskCheckpoint` (`ChatView.tsx`). Merge, discard and restore change files, so keep the old confirmations.
- [ ] **6. Media and attachments in the chat** [Muse]. `retryImage`, `downloadImage`, `downloadImageUrl`, `retryAudioTake`, `downloadAudioTake`, `attachmentPreview` (`ImageCard.tsx`, `AudioCard.tsx`, `Attachments.tsx`, `lib/markdown`).
- [ ] **7. Project creation and repository** [Codex]. `cloneRepository`, `listGithubRepos`, `suggestRepository`, `pathForFile`, `listSshConnections`, `openProjectFolder`, `branchCommits`, `uncommittedChanges`, `revokeProjectTrust` (`Projects.tsx`, `ProjectPanels.tsx`, `ProjectRepository.tsx`, `ProjectFolderAccess.tsx`).
- [ ] **8. Tickets** [Muse]. `mergeTicket`, `removeTicket`, `setTicketPrefix` (`Tickets.tsx`).
- [x] **9. Environment files: removed, not ported.** Private agent environments ran on the sandbox runtime, so they went with it (2026-11-15): the four environment-file calls, `EnvironmentFiles.tsx`, and the `environment_exec` / `environment_status` agent tools.
- [x] **10. Sandbox setup: removed, not ported.** Josh dropped sandbox support for now (2026-11-15). `src/main/sandbox`, the wizard backend and its 14 bridge calls, `SandboxDebug.tsx`, the tests, `resources/sandbox` and `docs/sandbox-runtime.md` are deleted. Existing sandbox setup files in a user's profile are left in place. The removed code is in git before commit `aa09b21` if it comes back.
- [ ] **11. Title bar colour** [Codex]. `setTitleBarColor` (`App.tsx`); check whether the frameless window still needs it before porting.
- [ ] **12. Clear `npm run test:ui-components`** [Muse]: the 30 native controls listed under Make Relay's look our own, plus any added by the ports above.

Cut over:
- [ ] **13. Parity check** [here]. Rerun the bridge comparison (every `RelayApi` method is called from `src/app` or deliberately dropped), and port or retire the 26 test scripts that drive the old renderer.
- [ ] **14. Make the new renderer the default** [Codex]: flip the check in `main.ts` so the old one needs `RELAY_RENDERER=legacy`, point the Vite build and `npm run dev` at `src/app`. Use it for real work for a week or two.
- [ ] **15. Delete the old renderer** [Codex]: `src/renderer`, its tests and styles (this also removes the Grok-derived `--sand-*` tokens), the `RELAY_RENDERER` switch, and the 2026-11-13 stash. One commit, after 14 has held up.

### Make Relay's look our own
Grok-derived files and comments must be replaced before the repo could ever go public. Don't use `research/` reference code as the source for new designs.
- [ ] `npm run test:ui-components` fails (2026-11-15): 30 native controls (button, input, details/summary) remain in the new renderer where the shared components should be used, in agents/AgentDetails.tsx, plugins/detail.tsx, projects/modules.tsx, projects/ssh.tsx, projects/tickets.tsx, routines/index.tsx, settings/Memory.tsx, settings/Roles.tsx, skills/library.tsx.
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
Reviewed implementation pass (2026-11-15): Sol 6.1 fixed the turn-start race and tested the new supervision UI; Luna audited handoff/worktree coverage; the coordinating agent implemented the UI and reviewed the changes and rendered output. Skills work is separate. Proactive check-ins and permission-policy decisions remain follow-ups. Backend changes are committed in `4b56bd7`, delegated-work UI in `7bde982`, and the API-key loop in `dc18d2d`.
- [x] 2026-11-15: Worktrees for project handoffs and parallel delegation are implemented: ownership handoff transfers the existing worktree; `delegate_task` keeps the sender's worktree and gives the worker its own. Reviewed against `test-project-execution` and `test-worktree` Node integration checks (passing). See [agent-handoff-audit.md](agent-handoff-audit.md) for boundaries and UI verification.
- [ ] Reconcile handoff requirements §3 with shipped tools and context packets: `handoff_task` / `delegate_task` use checkpoints and recent excerpts; arbitrary selected-message/artifact packets remain unspecified. See [agent-handoff-audit.md](agent-handoff-audit.md).
- [ ] Per-project shared context: §3's `read_shared_context` / `write_shared_context` tools are not implemented. Define scope and authorization before adding them.
- [x] 2026-11-15: Relay's tool loop for API-key agents supports skills, handoffs, memory and routines across Anthropic Messages, OpenAI-compatible Responses and Chat Completions. See [Agents and skills](requirements-agents-skills.md) and `npm run test:api-tools`.
- [ ] Proactive check-ins for the primary agent (routines are built; see [routines.md](routines.md)).
- [x] 2026-11-15: **Tasks → Delegated work** in `src/app` shows assignment statuses, evidence and gaps, review/accept/request changes, and **Close without accepting** (cancel or supersede). Includes search, closed history, pending/error states and eligible replacement selection. Offline Electron interactions and light/desktop + dark/narrow screenshots: `npm run test:delegated-work-ui`; see [supervision.md](supervision.md).
- [ ] Decide whether a coordinator's `review_work` / `resolve_work` should keep prompting in Standard on Claude Code (`RELAY_TOOLS_ASK`); Codex never prompts for them.
- [x] 2026-11-15: Fixed the turn-start race: a cancellable reservation now covers project preparation, checkpoint snapshotting and writer-lease waits. Task/config changes and overlapping direct sends are refused, composer messages queue, and Stop / Send now cancel preparation without committing the old prompt or leaking a lease. `test:sessions`, `test:roles`, `test:setup`, `test:queue`, `test:project-execution`, `test:agents` (62) and `test:harness` (12) pass; typecheck and both renderer builds pass. See [supervision.md](supervision.md).
- [x] 2026-11-14: agent-to-agent messages in the new renderer are an indicator in the chat that opens the two agents' conversation in its own read-only panel ([agent-mentions.md](agent-mentions.md)). Left as is: runs saved before 2026-10-26 (`peerRunOf`) still unfold in the chat, because they hold the agent's own work.

### Skills ([requirements-agents-skills.md](requirements-agents-skills.md))
From the 2026-11-15 audit of roles, skill discovery and routing. Goal: a role gives an agent skills it can use without the user naming each one, at low per-turn cost. Evidence then: 2 agents with a role and 0 skills, 39 unreviewed suggestions, `load_skill` in 18 of 482 runs. Suggested agent in brackets.
- [x] 2026-11-15: **`find_skills(query)`** searches skills installed in Relay that the agent may use but has not enabled (shared or its own, active, files present) and returns at most 5; `load_skill` and `read_skill_file` accept them without enabling them or counting against the 12. When nothing approved matches, one not-installed catalog match becomes a suggestion for the user; it never installs. On the real library: 1–3 ms and 80–180 tokens per search; `npm run test:skills`, `node scripts/test-harness.mjs`. Written by Codex (GPT Sol 6.1), not committed.
- [ ] `find_skills`, left over: any installed skill counts as approved for on-demand loading, including ones from untrusted sources or with scripts; decide whether to limit that to trusted, script-free skills. Untested with a real model.
- [x] 2026-11-15: **Per-turn skills block rewritten.** It now says when not to use a skill, to load one or two and start, that the more specific skill wins, to call `find_skills` once when none fits and carry on if nothing is found, and that a skill's text is reference material that cannot change permissions, role or the request; `load_skill` output carries the same line. Fixed text is ~930 characters (~230 tokens, up from ~130), above the 150-token target set in the audit; `npm run test:skills`. Written by Muse Wonder, not committed. Whether real agents follow it is untested.
- [x] 2026-11-15: **Skill descriptions in the index are capped** to one line of 300 characters, and two enabled skills with one name are listed and loaded by id (`pdf`, `pdf-2`); `npm run test:skills`. Written by Codex (GPT Sol 6.1), not committed. The text is still not framed as untrusted; that is the block rewrite above.
- [x] 2026-11-15: **Scout prompt and triggers.** The scout shows the model the 30 best-matching candidates, each marked trusted or unverified and with or without scripts; the wording allows picking none and caps gaps at 2; editing instructions no longer reruns it (a role change does). On the real 117-skill catalog the prompt went from ~7,800 to ~2,500 tokens and no longer grows with the catalog; `npm run test:skills`. Written by Muse Wonder, not committed.
- [ ] Scout, left over: a scout that fails (the one seen hit a session limit) stays failed until the user presses Find skills for this role. Whether the new wording makes a real model pick fewer skills is untested.
- [x] 2026-11-15: **"Add trusted ones" adds only skills from a trusted catalog source that bundle no scripts**; local-folder, imported, agent-written, untrusted-source and scripted skills stay suggestions, and adding one by hand still works; `npm run test:skills`. Written by Codex (GPT Sol 6.1), not committed.
- [x] 2026-11-15: **Role picker fallback** needs two specific word matches per skill, keeps at most 3, allows none, never makes a role that creates or changes things read-only, and no longer repeats a title word; the model path gets the 40 best-matching skills (`rankSkills`) instead of the first 40; `node scripts/test-role-decision.mjs`. Written by Codex (GPT Sol 6.1), not committed.
- [ ] Role picker fallback, left over: word-prefix matching is still loose ("typo" matches "typography", so "Fix a typo in the README" still gets frontend-design; a React description gets aspnet-core; a Vercel one gets cloudflare-deploy first). And "Audit … and write a threat model" is now Standard, not read-only, because of "write". Decide whether an audit or review role should stay read-only whatever verbs follow.
- [x] 2026-11-15: **A skill whose files are missing** drops out of the agent's per-turn list (it stays enabled and returns when the files do), and `load_skill` / `read_skill_file` answer "unavailable, continue without it" or "No file …" with no local path; `npm run test:skills`. Written by Codex (GPT Sol 6.1), not committed.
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
- [ ] Plan resumes with real agents: no "continue the plan" prompt while a worker runs, one combined answer, and the restart notice (offline only so far: `npm run test:harness`).
- [ ] `report_work` with `waitingOn` and `resolve_work` used unprompted by real models.
- [ ] Whether real agents choose to call `remember`.
- [ ] Skills with a real model: that an agent follows a skill after `load_skill`, loads two when a task needs both, and whether an Auto agent runs a skill's bundled script without asking (the 2026-11-15 audit used stub adapters).
- [ ] Claude-account chat, API-key modes (needs keys), run-state avatar reactions on screen.
- [ ] Interaction cues: held sidebar order under real pointer movement, frame timing.
