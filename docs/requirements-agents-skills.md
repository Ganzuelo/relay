# Relay requirements: agents, skills, roles, handoffs

Status: approved 2026-10-13 ("follow your recommendations; iterate later"). Decisions:

| # | Decision | Choice |
| --- | --- | --- |
| 1.2 | Active skills per agent | Max 12 |
| 1.4 | Sources | Built-in catalog + trusted repos (pinned) + user-initiated Git URL / folder / import; verify public catalogs first |
| 1.5 | Self-selection autonomy | **Suggest** by default (agent proposes, user adds), global setting |
| 1.6 | Agent-authored skills | Drafts until the user approves |
| 2 | Roles | Separate reusable templates (implemented) |
| 2.1 | Template edits | Assignment snapshots; reselect to apply an edited template |
| 2.2 | Default skills | Installed, active, shared skills only; preserve agent additions; atomic max-12 validation |
| 2.3 | Starter defaults | Keep runtime; runtime-default model; Researcher/Reviewer read-only, others standard approvals |
| 2.4 | Role changes | Continue in a new task session with checkpoint and recent excerpts; preserve original transcript; reject while working; trigger debounced scout |
| Sessions | Task context | Implemented before MCP: per-task threads, editable checkpoints, durable agent notes, bounded API history, runtime context events |
| MCP | App integrations | Implemented: Relay-managed HTTP/stdio clients, encrypted credentials, per-agent access, tool discovery and approval-gated execution |
| 3 | Agent-initiated handoffs | Allowed, with approval each time |
| 6.2 | API agents | Relay tool loop implemented for Anthropic Messages, Responses and Chat Completions; offline verified |

Remaining **[DECIDE]** markers below are resolved by this table.

### Research findings (2026-10-13)
- **Built-in catalog sources (verified):**
  - `anthropics/skills`: 19 skills; mostly Apache-2.0, but `docx`, `pdf`, `pptx`, `xlsx` are source-available, not open source (README). Latest commit `dbd4588` (2026-10-09).
  - `openai/skills`: `skills/.curated` has 39 skills (incl. 7 Figma skills, Notion, Linear, Playwright, deploy targets, security); `.system` ships with Codex.
- **Third-party marketplaces** (skills.sh, SkillsMP, ClaudeSkill, Agensi, mcpmarket, etc.) exist, but size/curation claims are unverified marketing. Not trusted by default; users can add any Git repo as a source.
- **Claude Code delivery:** the Agent SDK discovers `<dir>/.claude/skills/` for each `additionalDirectories` entry (project setting source) on top of `~/.claude/skills`. Per-agent skills = a per-agent directory passed via `additionalDirectories`. The `skills` option is an allowlist (default: all discovered).
- **Codex delivery:** Codex scans `.agents/skills` (cwd → repo root), `~/.agents/skills`, admin, and system. App-server `skills/extraRoots/set` adds roots. **Verified locally:** a probe skill in an extra root appeared in `skills/list` as user scope. The setting is per app-server process, so per-agent isolation requires one app-server per Codex agent with skills.
- **The user's own CLI skills** (`~/.claude/skills`, Codex user skills from installed plugins) remain available to their runtimes; Relay shows them read-only and manages only its own library.

### Delivery decision (user, 2026-10-13): Relay serves skills itself
Skills are installed **only** in Relay's app directory and never into Claude Code's or Codex's own skill folders or settings. Relay delivers them to every runtime the same way:
- the agent's instructions get a short index of its enabled skills (name + description);
- Relay's local MCP server exposes `list_skills`, `load_skill(name)` and `read_skill_file(name, path)`, so agents load full instructions on demand;
- scripts stay in Relay's skill folders and run through the runtime's normal sandbox/approvals.
This replaces native delivery (`additionalDirectories`, `skills/extraRoots/set`, per-agent Codex processes). It works identically for Claude Code, Codex, and Claude/ChatGPT account agents. Trade-off: native extras (Claude `allowed-tools` frontmatter, `!command` context, Codex `$skill` mentions) are not used.

### Build plan (skills phase)
1. Skill store in `%APPDATA%\Relay\relay\skills`: library + index, shallow-cloned source caches (avoids GitHub API rate limits), install = copy pinned folder.
2. Relay MCP server (local HTTP, per-agent token in the URL): skill tools above, plus `propose_skill` / `update_skill`. Claude via `mcpServers` (type `http`); Codex via thread config `mcp_servers.relay.url`.
3. Skill scout: on label/role change or on demand, the agent ranks catalog candidates for its role (one-shot call through its own runtime) and returns picks + gaps; results become Suggestions.
4. Agent-authored skills: `propose_skill` / `update_skill` create drafts that arrive as approval cards (the same MCP server is reused later for handoffs).
5. UI: Bot → Agent rename; agent Skills tab (enabled, suggestions, drafts, "Find skills for this role"); skill browser (catalog + sources + import) in Connect Apps; settings for autonomy and trusted sources.

## 0. What Relay is

Relay is the **coordination harness** for a team of agents. It owns agent identities, roles, skills, handoffs, shared context and approvals. Execution is delegated to existing agent runtimes (Claude Code, Codex) and, for API-only models, to a small loop Relay provides (section 6).

Terminology change: **"Bot" becomes "Agent"** everywhere in the UI and code.

Original sequence: Skills, Roles, Handoffs. Skills and Roles are built. External MCP app connections are built; Handoffs remain approved subsequent work.

---

## 1. Skills

### 1.1 Format
- A skill is a folder in the open **Agent Skills** format: `SKILL.md` with frontmatter (`name`, `description`), Markdown instructions, optional `scripts/`, `references/`, assets.
- Natively understood by Claude Code and Codex, so the same skill works on both.

### 1.2 Library and assignment
- Relay keeps one **skill library** on disk (`%APPDATA%\Relay\relay\skills\<skill>\`), with metadata per skill: source, version (commit/hash), installed date, author (user / agent name / source), trust level, enabled agents.
- Skills are installed once, then **enabled per agent**.
- **[DECIDE]** Per-agent cap on active skills (proposal: 12), since every enabled skill adds its description to the agent's context.

### 1.3 The agent's Skills tab
A new tab in the agent details panel: **Details · Skills · Library · Computer**.
- Lists the agent's enabled skills: name, one-line description, origin badge (Installed / Created by \<agent\> / Suggested), on/off toggle, menu (view, edit, update, remove from agent, uninstall).
- **Add skills**: search the library + catalog, install, enable.
- **Suggestions** section: skills the agent proposed for itself (1.5), each with Add / Dismiss and the agent's one-line reason.
- Empty state: "Skills are repeatable ways of working so your agent completes tasks consistently." (Grok Bot's own wording.)

### 1.4 Installing skills
Sources, in order of trust:
1. **Built-in catalog**: a curated list shipped with Relay (pinned versions).
2. **Trusted repositories**: public skill repos the user approves (e.g. Anthropic's `anthropics/skills` on GitHub), pinned to a commit.
3. **Any Git URL or local folder**: user-initiated only.
4. **Import** from `~/.claude/skills`, `~/.codex/skills`, `~/.agents/skills` (this PC currently has `reverse-engineer-anything` and `synced`).

Every install shows the skill's `SKILL.md`, lists any scripts, and records the exact version. Updates show a diff before applying.

**[DECIDE]** Which repositories/registries count as discovery sources (1.5). These must be verified before we depend on them; I have not yet checked which public catalogs exist and are reliable.

### 1.5 Self-selected skills (role-driven)
When an agent gets a role, or its label or instructions change (e.g. label set to **Product Designer**), the agent picks skills for itself:
1. Relay asks the agent (through its own runtime) to name the capabilities its role needs.
2. Relay searches the library + discovery sources for matching skills and gives the agent the candidates (name, description, source, popularity signal where available).
3. The agent ranks them and returns its picks with a one-line reason each.
4. Picks are applied according to the **autonomy setting**:
   - **Suggest** (proposed default): picks appear under Suggestions; the user adds them.
   - **Auto-add trusted**: picks from the catalog/trusted repos install and enable automatically; others become suggestions.
   - **Full auto**: everything the agent picks is installed (not recommended; third-party skills can contain scripts).
5. Also available on demand: **"Find skills for this role"** button.

**[DECIDE]** Default autonomy level, and whether it is global or per agent.

### 1.6 Self-authored skills (learning, like Hermes)
Agents can write and improve their own skills from experience:
- **Create**: after finishing a task that went well, or after the user corrects how something should be done, the agent can propose "Save this as a skill". It drafts `SKILL.md` (when to use it, steps, standards, examples).
- **Improve**: when a skill was used and the user corrected the result, the agent can propose an edit to that skill.
- Every create/edit is versioned with a diff and can be reverted.
- Authored skills are **private to the agent** by default; the user can share them with other agents or the whole library.
- **[DECIDE]** Review before use (proposed default: new/edited skills are drafts until the user approves) vs. immediate activation.
- How agents do this: Relay exposes tools `propose_skill(name, description, body)` and `update_skill(name, diff)` through its local MCP server (6.2), so Claude Code and Codex agents can call them mid-task.

### 1.7 Delivery to each runtime
This table reflects the Relay-owned MCP delivery decision above and replaces the original native-directory plan.

| Runtime | How enabled skills reach the agent |
| --- | --- |
| Claude Code / Claude account | Short skill index in instructions; Relay HTTP MCP attached through the Agent SDK |
| Codex / ChatGPT account | Short skill index in instructions; Relay HTTP MCP configured per thread |
| API-key agents | Role instructions and Relay skill tools through provider function calling |

### 1.8 Safety
- Skills are instructions plus optional scripts; treat third-party ones like code.
- Scripts never run outside the runtime's own sandbox and approval rules.
- Auto-install only from pinned, trusted sources. Anything else needs a click.
- Show source and version on every skill; one-click uninstall removes it from all agents.

---

## 2. Roles

**Implemented 2026-10-13.** Roles are separate reusable templates, with title, instructions, default skill IDs, optional preferred runtime/model, permission defaults, and reserved handoff-target IDs.

- Five editable starter templates: Product Designer, Software Engineer, Researcher, Reviewer, Operations. They do not preinstall skills or force a runtime. Researcher and Reviewer default to read-only; the others use standard runtime approvals.
- **Assign a Role** opens a compact dropdown of available roles plus **New role**. The new-role form saves and assigns the template. The arrow and text are vertically centered; arrow keys and Escape work in the dropdown.
- Manage existing templates in **Settings > Roles**: New, edit and trash controls. Deleting a template preserves assigned snapshots. Free-text titles are entered in the New role form; normalized label matching and ad-hoc creation remain supported by the coordinator API.
- Selecting a role stores a snapshot on the agent and shows its title as the label. Role instructions precede the agent's own additions in run and scout instructions. The Details panel displays inherited instructions separately.
- Template edits affect future assignments. Reselect a role to apply its current template to an existing agent. Saving a template alone never scouts or modifies assigned agents.
- Default skills must be installed, active and shared, not private drafts. Assignment removes old role-only skills, keeps manually enabled additions, adds the new defaults, and rejects the whole assignment if the union exceeds 12. Applying defaults does not download skills; the subsequent scout follows the global autonomy setting, including auto-add trusted when enabled. If a default was uninstalled, remove it from the template before reassigning.
- Runtime preference, when set, replaces the agent runtime. Blank model means runtime/provider default. Permissions apply on assignment and can be adjusted on the agent.
- Role changes create a continuation with the saved checkpoint and recent excerpts; the original task transcript stays available, and use the existing 1.5-second scout debounce. Changed agent instructions do not trigger scouting; use Find skills for this role. Stale results from a previous role are discarded; an already-running vendor call is not cancelled.
- Configuration changes are blocked during an active agent run. Switching roles resets suggestions. Removing a role retains manual skills/instructions and the runtime/model but resets permissions to standard.
- Legacy labels become assignment snapshots without altering existing instructions/runtime/skills or triggering scouts on startup.
- Permission modes: standard approvals (existing adapter behavior), or read-only. Codex receives a read-only sandbox and escalation requests are declined. Claude Code receives read/search tools and refuses workspace write tools. Relay skill proposals remain drafts requiring approval. API-key agents ask before calling `review_work`, `resolve_work`, `set_task_contract`, or `claim_areas`. Read-only API-key turns omit and reject those tools.
- Handoff targets are reserved metadata only until phase 3.

### Verification

Passed `npm run typecheck` and `npm run build`. Offline coordinator/store integration and actual adapter configuration tests pass. Isolated Electron instance on 9225 verified starter roles, editing, assignment, default/manual skills, composed scout/run instructions, ad-hoc role creation and persistence after restart. Screenshots and report: `../captures/roles-*.png`, `roles-verification.json`.

The UI test uses a loopback response fixture (three calls); no paid vendor prompts. Live Claude/Codex permission enforcement and skills MCP loading were not re-tested in this phase.

---

## 3. Handoffs

- A **handoff** sends work from one agent to another with a **context packet**: goal, decisions so far, selected messages, files/artifacts, what's done, what remains, and the sender.
- Started by:
  - the **user** ("Hand off to…" on a message or chat), or
  - an **agent**, via the MCP tool `handoff(to, goal, context)`.
- The receiving agent's chat shows a handoff card (from whom, why, the packet); the sender's chat shows where the work went and, later, the result.
- **Shared context**: a per-project notes space all agents can read/write (`read_shared_context`, `write_shared_context`), so packets stay small.
- Parallel work on the same files uses separate folders or git worktrees; agents never edit the same working tree at once.
- **[DECIDE]** Agent-initiated handoffs: allowed? With approval every time (proposed), or automatic between agents you mark as a team?

---

## 4. Agent creation flow (combining the above)

1. New agent → name, avatar, label (e.g. "Product Designer").
2. Relay matches the label to a role (or creates an ad-hoc role).
3. The agent runs skill self-selection (1.5) and shows its picks under Suggestions (or installs them, per autonomy).
4. The agent greets the user, mentioning its role and the skills it picked.

---

## 5. UI changes summary
- Rename Bot → Agent throughout.
- Agent details: new **Skills** tab; role picker on the label.
- Connect Apps gets a **Skills** section (browse catalog / trusted repos, install, import).
- Settings: skill autonomy level; trusted sources list.
- Chat: handoff cards; "Hand off to…" action; "Save as skill" proposals as approval-style cards.

## 6. Platform pieces these need
1. **Relay MCP server** (local): `handoff`, `list_agents`, `read/write_shared_context`, `propose_skill`, `update_skill`, `load_skill`. Attached to every Claude Code / Codex run.
2. **Relay agent loop for API-key agents** (implemented 2026-11-15): direct Anthropic Messages, OpenAI-compatible Responses, and Chat Completions can call Relay skills, handoffs and supervision, memory, and routines. Calls use the agent's existing local MCP handlers with their validation and approval flows. Direct API turns use bounded Relay history, with up to 16 tool rounds and 32 calls per turn. Native workspace execution, remote projects, guided setup, plugins, and interactive UI are outside this tool set. Verify with `npm run test:api-tools`.
3. **Skill store**: library on disk, metadata, versions, per-agent skill directories.
4. **Discovery service**: queries the chosen sources (1.4) and ranks candidates.

## 7. External MCP app connections (implemented 2026-10-13)

Relay combines agent runtimes with connected services. Connect Apps now includes a Connected services section: add/edit/test/disable/remove an MCP server, inspect tools and schemas, and grant individual agents access.

- HTTP: Streamable HTTP, HTTPS except loopback; optional encrypted headers/bearer token. No embedded credentials/query parameters in URLs. Stdio: executable, argument array, optional cwd, encrypted environment overrides. Save alone never launches/connects; Test and agent discovery/use do.
- Relay owns connections and brokers calls through its existing local MCP server with three tools: `list_apps`, `list_app_tools`, `call_app_tool`. No edits to Claude Code/Codex folders. Assigned tools are discovered on demand rather than stuffing all schemas into agent prompts.
- Every external tool call requires a Relay approval card showing service/tool/arguments; declining prevents forwarding. Read-only agents also require a server read-only annotation. Annotations remain untrusted claims, not sandbox enforcement. Calls require an active run and respect cancellation, assignments and disabled state. No automatic write retry.
- Credentials are encrypted with Electron safeStorage in Relay's profile, never returned in app state or tool instructions. Known secret values are redacted from metadata, results and errors. Command arguments are not secret storage. Changing/removing access while an agent runs is rejected; changing access/config starts a task continuation without a scout.
- Connections are lazy and shared per service, statuses reset to untested on restart, and local processes close on change/removal/shutdown. Discovery is paginated and bounded; requests time out. Errors are visible, including an explicit message for unsupported browser OAuth.
- Current boundary: tools only, stdio/Streamable HTTP. Legacy SSE, resources/prompts and sampling/elicitation remain unbuilt. Subscription runtimes get tools via the existing Relay bridge; API-key agents get the bounded Relay tool set in §6.2, which does not include external connector calls. See `mcp-connections.md` for OAuth implementation and live verification status.

Verification: typecheck/build, MCP integration (real local HTTP/stdio + Relay bridge + coordinator allow/deny, access isolation, read-only checks, auth errors, redaction, abort, persistence/removal), existing Roles/Sessions regressions, isolated Electron 9225 (create/test/tool schemas/access, actual encrypted credentials and restart, removal, minimum layout). Screenshots: `../captures/mcp-*.png`; report `mcp-verification.json`. No paid prompts or real third-party accounts used. Live vendor invocation of the new app wrapper tools remains unverified; their shared bridge transport was previously verified for skills.

Role menu positioning: centered vertically and horizontally within the agent details sidebar, with viewport bounds and resize handling.


## 8. Task sessions and context continuity (implemented 2026-10-13)

Approved after investigating Relay and Grok: keep one shared Codex app-server/account connection, separate agent identities and task conversations. Grok renderer evidence supports agent/session routing and fresh-conversation operations; its backend compaction algorithm remains unknown.

- Each agent owns persisted task sessions (id, title, parent continuation, configuration fingerprint, vendor ref, checkpoint, bounded carryover and runtime context status). Messages are tagged with a task id. Legacy agents migrate into one task with their existing vendor ref and transcript intact.
- The task title beneath the agent header opens Task sessions. New task starts without previous task conversation; Continue with checkpoint starts a fresh vendor session with the checkpoint and up to 6,000 characters of recent transcript excerpts. Reopen resumes the chosen task when its configuration still matches. Role/runtime/model/permissions/instructions/folder/provider changes create a continuation instead of silently clearing context. Existing configurations are not restored when reopening an old task: incompatible tasks create a continuation under current settings.
- Checkpoints contain objective, decisions, files/artifacts, completed work and remaining work (2,000 characters each). Objective and task title initialize from the first prompt; the other fields are explicitly editable. Agent notes (4,000 characters) persist across all that agent's tasks. No automatic paid summary or claims that excerpts are a complete summary. These are same-agent context transitions; cross-agent handoffs remain phase 3.
- Stateful runtimes receive bounded recovery context on new threads. Codex resume failure carries the same checkpoint/excerpts into its replacement thread. Claude resume errors still surface; use Continue with checkpoint to recover, without automatically retrying potentially executed work.
- Direct API input uses a 32,000-character budget for role/agent instructions, checkpoint and recent complete user/assistant turns plus the new prompt. Single prompts above 16,000 characters or fixed context above the budget are rejected visibly. This is a conservative character bound, not an exact tokenizer or a guarantee for arbitrary small-context models. Older transcript is preserved on disk and the UI shows when history was limited.
- Codex thread-scoped token usage and contextCompaction completion events are normalized; Claude compact_boundary events are normalized (post-compaction tokens when supplied). The task header and transcript expose these events. No manufactured percentages for unsupported providers; runtime compaction remains runtime-owned.
- Task/config/context changes are rejected while the agent runs. Saving checkpoint edits changes the context instructions used on subsequent turns; it does not retroactively erase facts already in a vendor thread. Use New task for a clean conversation (agent notes and role still apply).

Verification: typecheck/build; offline session/coordinator and real-adapter tests with fake transports; existing Roles regression tests; isolated Electron port 9225, three loopback responses and zero paid prompts. Captures: `../captures/sessions-01-checkpoint.png` through `sessions-07-small-window.png`; `sessions-verification.json`. Verified migration, isolation, resume, configuration continuity, budget behavior, events, UI, restart and 720x520 layout. Live vendor compaction, long-running memory quality and real API context-limit behavior are not verified.
