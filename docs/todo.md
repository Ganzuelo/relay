# Todo

Relay's single list of outstanding work. Add new items here, tick them off when they're done (with the date), and move finished detail into the feature's own doc. Finished items were last removed on 2026-11-15; their detail is in git history (`docs/todo.md` at `23e890a`).

## Up next

### Connectors: detail page leftovers
Where: `src/app/features/plugins/detail.tsx`, `src/shared/pluginDetails.ts`. See [mcp-connections.md](mcp-connections.md). Checked 2026-11-15: plain-language capabilities, agent access, the auth explanation, developer, documentation and privacy links, and the third-party notice are built.
- [ ] Have the third-party notice wording checked before a public release. There are three versions in `PluginInformation`: online services, the five connectors that run on this computer through `npx`, and custom connections.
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

### Before the repository goes public
The Grok-derived tokens, comments and docs are gone and `npm run test:ui-components` passes (2026-11-15). Don't use the untracked `research/` reference code as the source for new designs.
- [ ] Rename the internal `Bot` type and `bots` state to `Agent` in one pass [Codex], at a moment when no other agent is editing.
- [ ] Merge `dev` into `main` after a full pass: typecheck, build, the offline and UI test suites, and a read of the README.
- [ ] The old `Grok Clone` profile folder is still in `%APPDATA%` on Josh's machine; nothing reads it now. Delete it by hand when convenient.

## Features

### Multi-device agent sync — deferred
- [ ] Revisit shared agents and history across Linux/Windows after Josh finishes related product exploration. Planning only; no implementation scheduled. See [multi-device-agent-sync-plan.md](multi-device-agent-sync-plan.md).

### Agent continuity ([agent-continuity-plan.md](agent-continuity-plan.md))
Phase 1 is built (2026-11-15): editing an agent, approving a setup, or switching back to an older task keeps the same task and conversation. Left from the plan:
- Decided 2026-11-15: a model or runtime switch does not send the earlier conversation to the new model. It stays visible in the task and only the checkpoint and later messages are sent, so history never reaches a different provider unasked.
- [ ] Recover conversations that were split into separate tasks before phase 1 (a previewable, reversible "recover previous conversation").
- [ ] Edits while an agent is working: apply after the current run instead of refusing.
- [ ] Pause for review when a provider's address or sign-in method changes, instead of starting a new task.
- [ ] Checkpoints the agent keeps up to date, and retrieval of older history beyond the recent excerpt.
- [ ] Verify live: an agent edited mid-conversation carries on sensibly with a real model.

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
From the 2026-11-15 audit of roles, skill discovery and routing. The seven fixes and their follow-ups are in (`npm run test:skills`, `node scripts/test-role-decision.mjs`): on-demand loading is limited to script-free skills that are the user's own (added from a folder, imported, or agent-written and approved) or from a trusted catalog source; a role that leads with review or audit stays read-only; a failed scout retries once after 30 minutes. What is left is below and under Verify live.
- [ ] Role picker fallback (used only when no model answers): matching is by shared words, so a description can still be offered a skill for the wrong framework or host (a React description offered aspnet-core, a Vercel one offered cloudflare-deploy). Low priority; a real fix is to stop suggesting skills on this path.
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
- [ ] Skills with a real model: that an agent follows a skill after `load_skill`, loads two when a task needs both, and whether an Auto agent runs a skill's bundled script without asking (the 2026-11-15 audit used stub adapters). Also whether the scout's wording makes a real model pick fewer skills, and the scout's automatic retry, which has no test.
- [ ] Claude-account chat, API-key modes (needs keys), run-state avatar reactions on screen.
- [ ] Interaction cues: held sidebar order under real pointer movement, frame timing.
