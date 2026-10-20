# @mentions: asking another agent

Built 2026-10-13, modeled on Grok Bot 0.70.2.

## What Grok Bot does (from the extracted renderer)

- **Composer** (`chunk-prompt-editor-*.js`): a TipTap `@` suggestion (`allowSpaces: true`) opens a listbox labelled "Mention": 28px rows, 2px gap, 6px inset, 16px agent avatars, at most 320px tall, ↑/↓, Enter/Tab picks, Escape dismisses. Empty states: "No matches for “{0}”" and "Nothing to mention yet". Entries cover agents, groups, "everyone" (rooms with 2+ agents), people and trigger-based automations. A pick inserts an atom pill serialized as `@Name`; recents are remembered.
- **Agent to agent** (`index.eager-app-*.js`, flag `sand_enable_bot2bot_cloud_agent_ui`): transcript entries carry `toAgent` (outbound) or `fromAgent` (inbound). The asking agent's status reads "Checking with {name}"; the asked agent's chat announces "{name} asked: {prompt}"; failure notice "Message from another Bot failed".

## What Relay does

1. Typing `@` in the composer lists the other agents (avatar, name, role, Busy). Picking inserts `@Name `. In the composer and the sent bubble a mention is a **chip** (Grok Bot, observed 2026-10-14): the agent's avatar drawn over the "@" and its name in the agent's accent color (`mentionInk`; on a bubble of the same color the name keeps the bubble's text color). Backspace at the end of a chip turns it back into "@" with the list open. The "@" stays in the text, transparent, so copying gives `@Name`.
2. On send, the mentioned agent ids go with the prompt. The current agent is told who was mentioned and calls Relay's MCP tool `message_agent` with a self-contained message.
3. Relay runs the other agent on that message in **its own chat** (with its normal tools, permissions and approvals). The answering turn is **in the open**, as in Grok Bot: what the asked agent writes in its chat is addressed to the user, and only the Relay tool `reply_to_agent` reaches the asking agent. `message_agent` waits for that reply (not for the turn to end), so the asked agent can keep telling the user what it did afterwards. Neither chat repeats the messages between the agents; each shows centred **exchange lines** (`ExchangeLine`, `PeerLine`, `ReplyLine`), like Grok Bot's bot-to-bot divider:
   - Asking chat: "Messaged ● X · working…" (or "· needs your approval" with Review, "· waiting for the report", "· no longer on the team"), then a second line "Message from ● X" once X replied; "Couldn't get an answer from ● X" on failure (`exchangeLine()`).
   - Asked chat: "Message from ● Y" for the request (`Message.peerOpen`), then the turn as usual (text, tools, inline approvals), and "Replied to ● Y" where it answered (`Message.agentReply`).
   - Clicking a line opens the **pair view** (`PairView`): header "● A ⇄ ● B" (current agent first; B opens B's chat), every exchange between the two (`pairHistory()`), each sender's name in its color above its run of bubbles and its avatar beside the last, typing dots while a reply is pending, read-only with "Close chat" in place of the composer, Escape closes. It opens at the clicked message with a short highlight. Asking-side exchange records remain authoritative; missing requests/replies are recovered from answering runs, identically from either side. Tools are internal run activity and are omitted from this conversation view; their records remain saved. The chat stays mounted underneath, so closing it returns to the same place and draft.
4. Runtimes without Relay tools (API-key agents) can't call `message_agent`, so Relay forwards the user's message to the mentioned agents itself and includes their replies in the prompt. Asked the other way round, such an agent can't call `reply_to_agent` either: its final text is the answer and its turn folds into one "Message from ● Y" line (Review opens its approvals), as all asked turns did before 2026-10-19.

### Replies in the open (2026-10-19)

Grok Bot 0.71.2's shipped app (`SendGrokBotAgentMessage`: from/to agent, text, optional `reply_to_id`, answered with a delivery receipt) sends agent messages explicitly, and chat entries with neither `fromAgent` nor `toAgent` are ordinary messages to the user. Relay used to fold the asked agent's whole turn and take its final text as the answer, so the agent had no way to talk to the user. Now:
- `reply_to_agent(message)` (replaces `send_report`) answers whoever is owed: a waiting `message_agent` call gets it at once (`AgentCaller.onReply`); otherwise it's delivered as a report to the asker's chat. With nobody waiting it says so.
- A turn that ends without `reply_to_agent` isn't read as an answer: the request stays owed (`TaskSession.requestedBy`), the asker is told the reply will come later, and the agent's next turns are reminded to send it.
- Once it has replied, stopping the asking agent no longer stops the asked one.
- Asking agents write their own brief ("Compare X…", "Send me…") rather than relaying the user secondhand ("Josh wants…").

`list_agents` gives agents the team roster (id, name, role, busy). Agent instructions list the team (up to 30).

### Peer-run ownership and reports (2026-10-14)

Since 2026-10-19 this folding applies only to runtimes without Relay's tools and to saved transcripts; `send_report` became `reply_to_agent`, and a report turn is no longer re-tagged.

- The incoming request gets the answering `runId` and `Message.peerRunOf` (caller plus canonical `exchangeId`). `ActiveRun.peerRunOf` is copied centrally by `putMessage()` onto every new run message, including tool-host cards and notices; updates keep their original ownership.
- A task that still owes `TaskSession.requestedBy` a report keeps it while the user resumes the task, but a turn the user starts is not peer work up front: it may be about something else (a failed handoff once left an agent's unrelated replies collapsed under "Messaged ● X" for hours). Only when the agent calls `send_report` does that turn become peer work: Relay tags its already emitted output and keeps tagging after delivery clears the debt, so it collapses into "Messaged ● X". The user's prompt stays visible. The report updates the original exchange's reply; if that record is missing, a saved exchange preserves the report text.
- Receiving a report creates a hidden-text "Message from ● X" line with `peerReport: true`; its recipient's new answer **to the user stays visible**. Normal user turns outside peer work, including the asking agent's final answer and later turns after the report is sent, stay visible.
- Old saved messages are grouped without rewriting them: after an untagged `fromAgent` request, output belongs to it until the next user message or task boundary. Existing `runId`s still group tool/assistant output. Old received reports are recognized by a matching local exchange reply, preserving their recipient's answer; old `send_report` tool runs use the latest requester's identity in the same task. Explicit ownership takes precedence. Orphaned requests and replies are recovered into pair history without duplicating canonical exchanges.
- Verification: `test:agents` covers ownership across emitted message types, approval updates, legacy boundaries, missing pair text and report turns. `test:queue-ui` seeds a legacy asked chat and uses a scripted offline peer runtime with real coordinator approvals to verify hidden bubbles, pair text, and both Allow and Decline through Review. Captures: `scratch/captures/queue-04-*`, `queue-05-*`, `queue-06-*`.

## Interaction cues (one phase, shown the same everywhere)

`agentPhase()` (`src/shared/agentPhase.ts`) derives what an agent is doing from its status, `Bot.waitingOn` and whether its last message is streaming: idle, working (composing), streaming, **checking** (a `message_agent(s)` call is in flight), approval (its own prompt) or error. The sidebar preview, the chat header pill ("Ada · Checking with Bea"), the typing dots and the avatar's motion all read it, and exchange lines use the same states (`exchangeView()` → `exchangeLine()`).
- `Bot.waitingOn` lists every agent whose reply the run is awaiting (parallel `message_agents` shows "Checking with Bea and Cy"). It's set and cleared around each `messageAgent` call in the coordinator, cleared when a run ends and on load, and dropped as soon as a timed-out ask hands off (the asker is composing again; the card shows "Waiting for X's report").
- A waited-on agent paused for approval surfaces on the asker: "Cy needs your approval" in its row and header, and "Messaged ● Cy · needs your approval" with Review on its line. It switches back when approved.
- Typing dots mean composing only, never while checking.
- `Bot.lastRun` (`outcome` done/stopped/error, `at`, run `id`) drives the avatar's end-of-run reaction: a happy hop only for a new 'done', a droop for 'error', nothing for a stop, and nothing when the header avatar switches to another agent (it is keyed by agent; `Avatar` re-attaches its motion actor when the seed changes and spins only when the same agent's look is edited).
- Avatar motion (`avatarMotion.ts`) eases between states from the pose on screen: per-oscillator running phases, profile/expression/gaze easing by elapsed time (same result at 30 and 60 fps), a calm attentive "checking" profile, and still poses under reduced motion (also applied live when the setting changes). Tests: `npm run test:motion`.
- Exchange lines: muted until hovered (then a background, a brighter name and a sliding chevron, like the header pill); the status fades when it changes and pulses while the other agent works; the "Message from" line fades in when the reply arrives.
- Reading position: each chat and task remembers where the reader was for the session (`readerPlaces` in `ChatView.tsx`) and returns there, or to the bottom if they were following along; the pair view doesn't disturb it.
- Sidebar order: a run another agent asked for moves that agent up only when it finishes (not when it starts). While the pointer or keyboard focus is in the agent list, or a row menu or rename is open, activity doesn't reorder rows; the held order is released, with the existing slide, when the pointer leaves. Pinning still applies immediately.

## Pinging the user

First live test ("tell @Bandit to ping me"): the handoff worked, but Relay had no way for an agent to alert the user, so Claude Code used its built-in `PushNotification`, which targets its terminal and skipped silently. Now:
- Relay MCP tool `notify_user(message)`: a persistent item in the notification bell and an event line in the agent chat. When Relay is unfocused, it also shows a desktop alert and flashes the taskbar; clicking the alert opens the matching inbox item. See [notifications.md](notifications.md). Needs an active run; at most 3 per turn; 300 characters.
- Claude Code's `PushNotification` is disallowed in Relay. Asked agents are told the user reads their chat in Relay and to use `notify_user`.

## Primary agent (Grok Bot's "primary Bot")

Grok 0.70.2 (`index-Bo3NzkuN.js`, flags `sand_grok_main_agent`, `sand_grok_force_main_agent_selection`): one account-level `mainAgent`, star badge on the sidebar avatar (screen-reader name "Main Bot"), pinned. Intro dialog "Introducing your primary Bot": "Your main point of contact. It checks in proactively and coordinates work with your other Bots." with "Create primary Bot" (new "Grok Bot", black blob) or "Choose an existing Bot" (searchable "Choose a primary Bot"). The primary Bot's menu offers "Replace with different Bot" instead of Delete; team Bots can't be primary. How it delegates and checks in runs on Grok's servers and isn't visible in the app.

Relay:
- Settings `primaryAgentId`, `primaryDelegation` (default on), `primaryIntroSeen`. Intro shows once when onboarded, 2+ agents and no primary; afterwards from Settings > General > Primary agent (Change / Set up + "Delegate without asking" toggle) or the Details tab ("Make primary agent"; on the primary: "Replace with a different agent", no Delete). Create makes "Relay Agent" (black blob).
- Sidebar: a gold role chip (reads "Primary" without a role) and the primary pinned first. (The earlier star badge was removed.)
- The primary gets coordinator instructions (break work into parts, delegate by role, combine results, say who did what). With delegation on, its `message_agent(s)` calls to unmentioned agents need no approval (`initiatedBy: 'primary'`); other agents still ask.
- `message_agents` (any agent): up to 5 different agents in parallel (`Promise.allSettled`); each reply or failure is reported under its own heading.
- Not built: proactive check-ins. Scheduled routines now exist ([routines.md](routines.md)) but don't drive check-ins yet.

## Rules

- @mentioned by the user: no extra approval. An agent messaging someone the user didn't mention: approval card in the asking chat ("Ada wants to message X"), matching the spec's "agent-initiated handoffs, approval each time".
- Busy agents are refused ("X is busy"), which also stops A → B → A cycles. Depth: user → A → B → C; C can't ask further.
- Stopping the asking agent stops the agent it's waiting on. Up to 5 mentions per message; replies returned to the asker are capped at 24,000 characters.
- `message_agent` calls are answered as an SSE stream (headers immediately, keep-alive every 15 s) so long runs don't hit HTTP client timeouts; Codex threads get `mcp_servers.relay.tool_timeout_sec = 3600` (default 60 s).

## Code

`src/shared/mentions.ts` (query detection, ranking, segments), `src/shared/agentPhase.ts` (`agentPhase`, `exchangeView`), `coordinator.ts` (`execute`, `messageAgent`, `listAgents`, `agentInstructions`), `mcp.ts` (`list_agents`, `message_agent`), `ChatView.tsx` (`Composer`, `MentionChip`, `ExchangeLine`, `PeerLine`, `PairView`), `Sidebar.tsx` (preview, held order), `lib/useBotMotion.ts`, `lib/avatarMotion.ts`, `app.css` (mentions section). Tests: `npm run test:agents` (phase, parallel peers, peer approval/resume, outcomes, ordering, peer deletion, exchange lines, pair history from both sides), `npm run test:queue-ui` (lines, pair view focus and Escape, chips and Backspace) and `npm run test:motion`.

## Not built

Groups, "everyone" and people mentions (Relay has no group chats or teammates); mention recents; true atom pills (chips are drawn over a plain textarea, so a renamed agent's old `@Name` text stops resolving); collapsing several lines in a row into "N messages with ● X"; full handoffs with context packets and worktrees (spec §3).
