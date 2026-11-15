# @mentions: asking another agent

Built 2026-10-13, modeled on Grok Bot 0.70.2.

## What Grok Bot does (from the extracted renderer)

- **Composer** (`chunk-prompt-editor-*.js`): a TipTap `@` suggestion (`allowSpaces: true`) opens a listbox labelled "Mention": 28px rows, 2px gap, 6px inset, 16px agent avatars, at most 320px tall, ↑/↓, Enter/Tab picks, Escape dismisses. Empty states: "No matches for “{0}”" and "Nothing to mention yet". Entries cover agents, groups, "everyone" (rooms with 2+ agents), people and trigger-based automations. A pick inserts an atom pill serialized as `@Name`; recents are remembered.
- **Agent to agent** (`index.eager-app-*.js`, flag `sand_enable_bot2bot_cloud_agent_ui`): transcript entries carry `toAgent` (outbound) or `fromAgent` (inbound). The asking agent's status reads "Checking with {name}"; the asked agent's chat announces "{name} asked: {prompt}"; failure notice "Message from another Bot failed".

## What Relay does

1. Typing `@` in the composer lists the other agents (avatar, name, role, Busy). Picking inserts `@Name `. In the composer and the sent bubble a mention is a **chip** (Grok Bot, observed 2026-10-14): the agent's avatar drawn over the "@" and its name in the agent's accent color (`mentionInk`; on a bubble of the same color the name keeps the bubble's text color). Backspace at the end of a chip turns it back into "@" with the list open. The "@" stays in the text, transparent, so copying gives `@Name`.
2. On send, the mentioned agent ids go with the prompt. The current agent is told who was mentioned and calls Relay's MCP tool `send_message` with a self-contained message.
3. **Messages between agents are one-way sends** (since 2026-10-26, Grok Bot 0.75.5's `SendGrokBotAgentMessageRequest {from_agent_id, to_agent_id, text, reply_to_id?}`). `send_message` returns immediately. The message is stored in **both** chats as a `role: 'peer'` message (`Message.peer`: direction, shared `messageId`, `threadId`, `replyTo`, `hop`, `initiatedBy`), and starts a turn for the recipient once it's free. The recipient answers its own user in visible text and replies to the sender only by calling `send_message` again. A message sent back to the agent that just wrote is detected as a reply automatically, and so is the report to the agent that handed over a task.
   - **An agent's own text always goes to its user.** Nothing it writes is returned to another agent or hidden.
   - Each chat folds consecutive agent messages into one centred row (`AgentCommRow`, `agentCommSummary()`/`agentCommLabel()`, like Grok's `agent-comm-group`): "Message from ● X", "Messaged ● X", "Messaged N agents", or "N messages with X and Y". While the agent waits on a recipient, the row shows "· working…" or "· needs your approval" with **Review**, which opens the recipient's chat. A handoff reads "Handed off task to ● X" / "Task from ● Y" with its checkpoint card. A delivery failure shows under the row.
   - Clicking a row opens the **pair view** (`PairView`): header "● A ⇄ ● B" (current agent first; B opens B's chat), every message between the two (`pairHistory()`, which reads each agent message's sender copy), each sender's name in its color above its run of bubbles and its avatar beside the last, read-only with "Close chat" in place of the composer, Escape closes. It opens at the clicked message with a short highlight. The chat stays mounted underneath, so closing it returns to the same place and draft.
   - The sidebar preview reads "Messaged Jim: …" / "Message from Jim: …", like Grok's `sent_agent_message`/`received_agent_message`.
4. API-key agents with function-calling models also use `send_message`. For a run without Relay tools, Relay forwards the user's @mentions itself and sends the final reply to an incoming request back as the answer (`afterPeerRun`). Replies get no automatic answer, so the agents don't bounce.

`list_agents` gives agents the team roster (id, name, role, busy). Agent instructions list the team (up to 30).

### New renderer (`src/app`, 2026-11-14)

The chat never shows what agents said to each other. Consecutive agent messages are one centred indicator ("Messaged Bea", "Message from Bea", "2 messages with Bea"; with several agents, each name is its own link). While the agent still waits on someone it messaged, the indicator adds "· working…", "· waiting for a reply" or "· needs your approval". The indicator opens the conversation between the two agents in a side panel (`PairConversation.tsx`, built on `pairHistory()`): every message both ways, opened at the one that was clicked, with the task updates between the two folded at the end and a button to the other agent's chat. It is read-only and can be reopened from any indicator, in either agent's chat. Legacy exchange cards and "Message from" lines open the same panel. Regression: `npm run test:agent-messages-ui`.

### Handoffs

`send_message` is for messages; giving another agent ownership of work is `handoff_task`, and splitting a project task into a parallel supervised subtask (keeping your own task and worktree) is `delegate_task` (`DELEGATION_INSTRUCTIONS`, tool descriptions). The receiving agent owns the task and works on it with the user, so its turns stay visible. The request shows as "Task from ● X" with its checkpoint card, and `TaskSession.requestedBy` records the delegator. Messaging the delegator back needs no approval.

### Legacy transcripts

Before 2026-10-26, agents talked through a blocking `message_agent` tool and reported back with `send_report`. Both tools are gone. Saved transcripts are not rewritten: old `exchange` cards, `fromAgent` requests, `peerRunOf` runs and `peerReport`/`peerHandoff` markers still render through `ExchangeLine`, `PeerLine` and `peerRuns()`, collapsed as before, and the pair view recovers their text.

## Interaction cues (one phase, shown the same everywhere)

`agentPhase()` (`src/shared/agentPhase.ts`) derives what an agent is doing from its status, `Bot.waitingOn` and whether its last message is streaming: idle, working (composing), streaming, **checking** (idle, waiting to hear back from agents it messaged), approval (its own prompt) or error. The sidebar preview, the chat header pill ("Ada · Waiting for Bea"), the typing dots and the avatar's motion all read it.
- `Bot.waitingOn` lists the agents this one started a conversation with that haven't written back yet ("Waiting for Bea and Cy"). Any message back from that agent ends the wait. It's also cleared when the user starts a new turn for the agent, and on load. The agent's own work comes first: while it is working, it shows as working.
- A waited-on agent paused for approval surfaces on the asker: "Cy needs your approval" in its row and header, and "Messaged ● Cy · needs your approval" with Review on its line. It switches back when approved.
- Typing dots mean composing only, never while checking.
- `Bot.lastRun` (`outcome` done/stopped/error, `at`, run `id`) drives the avatar's end-of-run reaction: a happy hop only for a new 'done', a droop for 'error', nothing for a stop, and nothing when the header avatar switches to another agent (it is keyed by agent; `Avatar` re-attaches its motion actor when the seed changes and spins only when the same agent's look is edited).
- Avatar motion (`avatarMotion.ts`) eases between states from the pose on screen: per-oscillator running phases, profile/expression/gaze easing by elapsed time (same result at 30 and 60 fps), a calm attentive "checking" profile, and still poses under reduced motion (also applied live when the setting changes). Tests: `npm run test:motion`.
- Exchange lines: muted until hovered (then a background, a brighter name and a sliding chevron, like the header pill); the status fades when it changes and pulses while the other agent works; the "Message from" line fades in when the reply arrives.
- Reading position: each chat and task remembers where the reader was for the session (`readerPlaces` in `ChatView.tsx`) and returns there, or to the bottom if they were following along; the pair view doesn't disturb it.
- Sidebar order: the most recently active unpinned agent is always on top. Any run start (including one another agent asked for) and any run finish moves that agent up. Only an open row menu or rename holds the order; it is released, with the existing slide, when the menu or rename closes. Pinning still applies immediately.

## Pinging the user

First live test ("tell @Bandit to ping me"): the handoff worked, but Relay had no way for an agent to alert the user, so Claude Code used its built-in `PushNotification`, which targets its terminal and skipped silently. Now:
- Relay MCP tool `notify_user(message)`: a persistent item in the notification bell and an event line in the agent chat. When Relay is unfocused, it also shows a desktop alert and flashes the taskbar; clicking the alert opens the matching inbox item. See [notifications.md](notifications.md). Needs an active run; at most 3 per turn; 300 characters.
- Claude Code's `PushNotification` is disallowed in Relay. Asked agents are told the user reads their chat in Relay and to use `notify_user`.

## Primary agent (Grok Bot's "primary Bot")

Grok 0.70.2 (`index-Bo3NzkuN.js`, flags `sand_grok_main_agent`, `sand_grok_force_main_agent_selection`): one account-level `mainAgent`, star badge on the sidebar avatar (screen-reader name "Main Bot"), pinned. Intro dialog "Introducing your primary Bot": "Your main point of contact. It checks in proactively and coordinates work with your other Bots." with "Create primary Bot" (new "Grok Bot", black blob) or "Choose an existing Bot" (searchable "Choose a primary Bot"). The primary Bot's menu offers "Replace with different Bot" instead of Delete; team Bots can't be primary. How it delegates and checks in runs on Grok's servers and isn't visible in the app.

Relay:
- Settings `primaryAgentId`, `primaryDelegation` (default on), `primaryIntroSeen`. Intro shows once when onboarded, 2+ agents and no primary; afterwards from Settings > General > Primary agent (Change / Set up + "Delegate without asking" toggle) or the Details tab ("Make primary agent"; on the primary: "Replace with a different agent", no Delete). Create makes "Relay Agent" (black blob).
- Sidebar: a gold role chip (reads "Primary" without a role) and the primary pinned first. (The earlier star badge was removed.)
- The primary gets coordinator instructions (break work into parts, delegate by role, combine results, say who did what). With delegation on, its `send_message` calls to unmentioned agents need no approval (`initiatedBy: 'primary'`); other agents still ask.
- To split work, the primary sends one message per agent and finishes its turn. That opens a coordination plan on the task: the goal, who has not replied, and the replies held so far. Relay does not start the primary for the first reply. It resumes that same task once every reply is in, or 90 seconds after the last ask, whichever comes first. The resume prompt is internal (hidden from the chat and from later model history). The primary stays quiet unless it has the combined answer, or it calls `wait_for_user` when it needs the user. If that resume stops with people still out and without `wait_for_user`, Relay runs it once more. A user message consumes the plan. Stopping the run holds any further resume until the user sends a message. Replies that arrive while the primary is already busy are still delivered together.
- Scheduled routines exist ([routines.md](routines.md)) and do not drive check-ins. The plan above is what resumes the primary without a user prompt.

## Project mentions

- The same `@` menu lists **Agents and Projects** together (projects show a folder icon, "Project · {path}"). Project and agent names share one namespace in Relay — neither may reuse the other's name — so `@Name` is never ambiguous.
- Picking a project inserts `@Name ` like an agent mention, and the sent bubble draws it as a dotted-underline chip. One project per message.
- On send, if the task is not already in that project, Relay binds it first (`setTaskProject`: folder trust + worktree mode) and only then submits, so the run gets the project's worktree, area claim and boundary checks from the first turn. An untrusted or remote project fails the send with that reason, and the draft is kept.
- Binding through the composer (a project mention or **Work in…**) now also sets project scheduling (`TaskSession.projectId`), so composer-bound tasks show in the project's live activity and claim areas, not only Start-task and ticket tasks.

## Rules

- @mentioned by the user: no extra approval. An agent messaging someone the user didn't mention: approval card in the asking chat ("Ada wants to message X"), matching the spec's "agent-initiated handoffs, approval each time".
- Answering an agent that wrote first needs no approval (`initiatedBy: 'reply'`), and neither does messaging the agent that handed over the current task.
- Messages to a busy agent wait in its inbox (`Coordinator.inbox`) and are delivered together in one turn when it's free. Stopping an agent drops the messages waiting for it ("Stopped before reading a message from other agents.") and doesn't stop anyone else.
- Loop control: at most 6 agent messages in a row without a user turn (`MAX_PEER_HOPS`, counted on `peer.hop`); the next send is refused with an event line. At most 5 sends per turn (`MAX_PEER_SENDS`). Up to 5 mentions per message.
- Relay tools that can wait on the user's approval (`send_message`, `handoff_task`) are answered as an SSE stream (headers immediately, keep-alive every 15 s); Codex threads get `mcp_servers.relay.tool_timeout_sec = 3600` (default 60 s).

## Code

`src/shared/mentions.ts` (query detection, ranking, segments), `src/shared/agentPhase.ts` (`agentPhase`, `agentCommSummary`, `agentCommLabel`, `pairHistory`, legacy `exchangeView`/`peerRuns`), `coordinator.ts` (`execute`, `sendMessage`, `postPeer`, `deliverPeerMessages`, `afterPeerRun`, `listAgents`, `agentInstructions`), `mcp.ts` (`list_agents`, `send_message`, `handoff_task`), `ChatView.tsx` (`Composer`, `MentionChip`, `AgentCommRow`, `HandoffCard`, legacy `ExchangeLine`/`PeerLine`, `PairView`), `Sidebar.tsx` (preview, held order), `lib/useBotMotion.ts`, `lib/avatarMotion.ts`, `app.css` (mentions section). Tests: `npm run test:agents` (one-way sends and replies, approvals, loop and per-turn limits, inbox batching, stop, primary delegation, handoffs and reports, runtimes without Relay tools, row labels, legacy pair history), `npm run test:queue-ui` (legacy lines, pair view focus and Escape, chips and Backspace) and `npm run test:motion`.

## Not built

Groups, "everyone" and people mentions (Relay has no group chats or teammates); mention recents; true atom pills (chips are drawn over a plain textarea, so a renamed agent's old `@Name` text stops resolving); full handoffs with context packets and worktrees (spec §3).
