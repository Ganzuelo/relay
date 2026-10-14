# @mentions: asking another agent

Built 2026-10-13, modeled on Grok Bot 0.70.2.

## What Grok Bot does (from the extracted renderer)

- **Composer** (`chunk-prompt-editor-*.js`): a TipTap `@` suggestion (`allowSpaces: true`) opens a listbox labelled "Mention": 28px rows, 2px gap, 6px inset, 16px agent avatars, at most 320px tall, ↑/↓, Enter/Tab picks, Escape dismisses. Empty states: "No matches for “{0}”" and "Nothing to mention yet". Entries cover agents, groups, "everyone" (rooms with 2+ agents), people and trigger-based automations. A pick inserts an atom pill serialized as `@Name`; recents are remembered.
- **Agent to agent** (`index.eager-app-*.js`, flag `sand_enable_bot2bot_cloud_agent_ui`): transcript entries carry `toAgent` (outbound) or `fromAgent` (inbound). The asking agent's status reads "Checking with {name}"; the asked agent's chat announces "{name} asked: {prompt}"; failure notice "Message from another Bot failed".

## What Relay does

1. Typing `@` in the composer lists the other agents (avatar, name, role, Busy). Picking inserts `@Name `; mentions are highlighted in the composer and in the sent bubble.
2. On send, the mentioned agent ids go with the prompt. The current agent is told who was mentioned and calls Relay's MCP tool `message_agent` with a self-contained message.
3. Relay runs the other agent on that message in **its own chat** ("Ada asked", with its normal tools, permissions and approvals) and returns its written reply as the tool result. The asking chat shows a card: "Checking with X" → "X replied" (expand for request/reply, Open chat; "needs your approval" + Review when X is waiting).
4. Runtimes without Relay tools (API-key agents) can't call `message_agent`, so Relay forwards the user's message to the mentioned agents itself and includes their replies in the prompt.

`list_agents` gives agents the team roster (id, name, role, busy). Agent instructions list the team (up to 30).

## Pinging the user

First live test ("tell @Bandit to ping me"): the handoff worked, but Relay had no way for an agent to alert the user, so Claude Code used its built-in `PushNotification`, which targets its terminal and skipped silently. Now:
- Relay MCP tool `notify_user(message)`: Windows notification titled with the agent's name (click opens its chat), taskbar flash when Relay isn't focused, and an event line in the agent's chat. Needs an active run; at most 3 per turn; 300 characters.
- Claude Code's `PushNotification` is disallowed in Relay. Asked agents are told the user reads their chat in Relay and to use `notify_user`.

## Primary agent (Grok Bot's "primary Bot")

Grok 0.70.2 (`index-Bo3NzkuN.js`, flags `sand_grok_main_agent`, `sand_grok_force_main_agent_selection`): one account-level `mainAgent`, star badge on the sidebar avatar (screen-reader name "Main Bot"), pinned. Intro dialog "Introducing your primary Bot": "Your main point of contact. It checks in proactively and coordinates work with your other Bots." with "Create primary Bot" (new "Grok Bot", black blob) or "Choose an existing Bot" (searchable "Choose a primary Bot"). The primary Bot's menu offers "Replace with different Bot" instead of Delete; team Bots can't be primary. How it delegates and checks in runs on Grok's servers and isn't visible in the app.

Relay:
- Settings `primaryAgentId`, `primaryDelegation` (default on), `primaryIntroSeen`. Intro shows once when onboarded, 2+ agents and no primary; afterwards from Settings > General > Primary agent (Change / Set up + "Delegate without asking" toggle) or the Details tab ("Make primary agent"; on the primary: "Replace with a different agent", no Delete). Create makes "Relay Agent" (black blob).
- Sidebar: star badge (`PrimaryStar`) and the primary pinned first.
- The primary gets coordinator instructions (break work into parts, delegate by role, combine results, say who did what). With delegation on, its `message_agent(s)` calls to unmentioned agents need no approval (`initiatedBy: 'primary'`); other agents still ask.
- `message_agents` (any agent): up to 5 different agents in parallel (`Promise.allSettled`); each reply or failure is reported under its own heading.
- Not built: proactive check-ins (needs scheduled routines).

## Rules

- @mentioned by the user: no extra approval. An agent messaging someone the user didn't mention: approval card in the asking chat ("Ada wants to message X"), matching the spec's "agent-initiated handoffs, approval each time".
- Busy agents are refused ("X is busy"), which also stops A → B → A cycles. Depth: user → A → B → C; C can't ask further.
- Stopping the asking agent stops the agent it's waiting on. Up to 5 mentions per message; replies returned to the asker are capped at 24,000 characters.
- `message_agent` calls are answered as an SSE stream (headers immediately, keep-alive every 15 s) so long runs don't hit HTTP client timeouts; Codex threads get `mcp_servers.relay.tool_timeout_sec = 3600` (default 60 s).

## Code

`src/shared/mentions.ts` (query detection, ranking, segments), `coordinator.ts` (`execute`, `messageAgent`, `listAgents`, `agentInstructions`), `mcp.ts` (`list_agents`, `message_agent`), `ChatView.tsx` (`Composer`, `AgentExchangeCard`, `PeerRequest`, `MentionText`), `app.css` (mentions section). Tests: `npm run test:agents`.

## Not built

Groups, "everyone" and people mentions (Relay has no group chats or teammates); mention recents; atom pills (Relay keeps a plain textarea with a highlight layer, so a renamed agent's old `@Name` text stops resolving); full handoffs with context packets and worktrees (spec §3).
