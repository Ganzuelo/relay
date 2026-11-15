# Todo

Relay's single list of outstanding work. Add new items here, tick them off when they're done (with the date), and move finished detail into the feature's own doc. Finished items were last removed on 2026-11-15; their detail is in git history (`docs/todo.md` at `23e890a`).

## Up next

### Connectors: detail page leftovers
Where: `src/app/features/plugins/detail.tsx`, `src/shared/pluginDetails.ts`. See [mcp-connections.md](mcp-connections.md). Checked 2026-11-15: plain-language capabilities, agent access, the auth explanation, developer, documentation and privacy links, and the third-party notice are built.
- [ ] Third-party notice wording. Every connector now says it is run by its developer, not Relay (2026-11-15, `npm run test:plugins-ui`). Five suggested connectors run on this computer through `npx` (playwright, snyk, firebase, mongodb, brave-search), and for a local one like Playwright "is run by Microsoft" and "what your agents send to it" are not accurate. Give locally run connectors their own wording, and have all of it checked before a public release.
- [ ] Privacy policy links: 24 of 28 suggested services have one. Missing: notion, context7 (Upstash), neon (its page now redirects to Databricks) and brave-search (only the website policy was found, not one for the Search API). Add them once Josh confirms the right addresses.
- [ ] Decide whether related skills should appear. The "Skills" section shows only skills bundled with a service, and none defines any.
- [ ] Look at the layout in the app: fill the details area, no large empty regions, no lone form floating in a tall panel.

### Rebuild what the old renderer had
`src/app` is the only renderer since 2026-11-15: it became the default in `a3fe88d` and `src/renderer`, the `RELAY_RENDERER` switch and the old UI tests were deleted in `7a5d2f4`. The features below had a screen only in the old renderer, so they are missing from the app until rebuilt. Their bridge methods and main-process handlers are still in place. The old components are the reference: read them with `git show a3fe88d:src/renderer/components/<file>`. One brief per item, built from the shared components in `src/app/components/ui`. Suggested agent in brackets; alternate Codex (GPT Sol 6.1) and Muse Wonder.
- [ ] **Notifications: redesign, do not port.** Josh did not like how the notification system landed in the old renderer (2026-11-15). A straight port (bell and inbox, approval dialog, alert chime) is in commit `cf0dd42` for reference. Until the redesign, approval requests appear only as the card in the chat, and nothing calls `markNotificationRead` or `dismissNotification` or handles `open-notification` / `notification-alert`. Needs a design from Josh before any brief.
- [ ] **Task controls in the chat** [Muse]. `resetSession`, `saveTaskContext`, `setTaskProject`, `handoffTask`, `captureTicket` (old `ChatView.tsx`, `DetailsPanel.tsx`, `TaskSessions.tsx`).
- [ ] **Task worktrees and checkpoints** [Codex]. `taskWorkspaceChanges`, `mergeTaskWorkspace`, `discardTaskWorkspace`, `listTaskCheckpoints`, `restoreTaskCheckpoint` (old `ChatView.tsx`). Merge, discard and restore change files, so keep the old confirmations.
- [ ] **Media and attachments in the chat** [Muse]. `retryImage`, `downloadImage`, `downloadImageUrl`, `retryAudioTake`, `downloadAudioTake`, `attachmentPreview` (old `ImageCard.tsx`, `AudioCard.tsx`, `Attachments.tsx`, `lib/markdown`).
- [ ] **Project creation and repository** [Codex]. `cloneRepository`, `listGithubRepos`, `suggestRepository`, `pathForFile`, `listSshConnections`, `openProjectFolder`, `branchCommits`, `uncommittedChanges`, `revokeProjectTrust` (old `Projects.tsx`, `ProjectPanels.tsx`, `ProjectRepository.tsx`, `ProjectFolderAccess.tsx`).
- [ ] **Ticket actions** [Muse]. `mergeTicket`, `removeTicket`, `setTicketPrefix` (old `Tickets.tsx`).
- [ ] **Title bar colour** [Codex]. `setTitleBarColor` is still on the bridge but nothing calls it; check whether the frameless window needs it, and remove the method if not.
- [ ] **Bridge clean-up** [here]. Rerun the bridge comparison: every `RelayApi` method is either called from `src/app`, listed above, or removed with its handler. Known to remove: `suggestAgentRole` (the scripted first chat in `src/shared/onboarding.ts` replaced it).
- [ ] **UI test coverage.** The 23 UI tests that drove the old renderer were deleted with it (sessions, queue, roles, routines, models, MCP, attachments, audio, image, code blocks, handoff, notifications, appearance, motion, tickets, worktree, supervision, work lifecycle, tool activity, and four project screens). Write new-renderer tests as each area is touched; the main-process tests for the same areas remain.
- [ ] The 2026-11-13 stash ("shadcn foundation in the old renderer") is still there. Josh to decide whether to drop it.

### Make Relay's look our own
Grok-derived files and comments must be replaced before the repo could ever go public. Don't use `research/` reference code as the source for new designs. The Grok-derived `--sand-*` design tokens went with the old renderer.
- [ ] `npm run test:ui-components` fails (2026-11-15) [Muse]: 30 native controls (button, input, details/summary) where the shared components should be used, in agents/AgentDetails.tsx, plugins/detail.tsx, projects/modules.tsx, projects/ssh.tsx, projects/tickets.tsx, routines/index.tsx, settings/Memory.tsx, settings/Roles.tsx, skills/library.tsx.
- [ ] **Remove Grok references from code comments and docs**: rewrite as Relay's own behavior. As of 2026-11-15 they are in 12 files in `src/main` and `src/shared` and 6 docs; recount before starting. Two are code, not comments: `migrateFromGrokClone()` in the main process and the avatar colours taken from Grok's tokens. Keep "Grok (xAI)" only as a provider name. Optional: rename the internal `Bot` type to `Agent`, in one pass.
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
- [ ] **Installed skills never update.** Show when an installed skill differs from its source at the source's current commit (compare folder contents, not just the commit), and offer the update with a diff as [requirements-agents-skills.md](requirements-agents-skills.md) §1.4 says. Needs a field on the shared types and a place in the skills page.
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
