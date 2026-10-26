# @mentions: asking another agent

Built 2026-10-13, modeled on Grok Bot 0.70.2.

## What Grok Bot does (from the extracted renderer)

- **Composer** (`chunk-prompt-editor-*.js`): a TipTap `@` suggestion (`allowSpaces: true`) opens a listbox labelled "Mention": 28px rows, 2px gap, 6px inset, 16px agent avatars, at most 320px tall, ↑/↓, Enter/Tab picks, Escape dismisses. Empty states: "No matches for “{0}”" and "Nothing to mention yet". Entries cover agents, groups, "everyone" (rooms with 2+ agents), people and trigger-based automations. A pick inserts an atom pill serialized as `@Name`; recents are remembered.
- **Agent to agent** (`index.eager-app-*.js`, flag `sand_enable_bot2bot_cloud_agent_ui`): transcript entries carry `toAgent` (outbound) or `fromAgent` (inbound). The asking agent's status reads "Checking with {name}"; the asked agent's chat announces "{name} asked: {prompt}"; failure notice "Message from another Bot failed".

## What Relay does

1. Typing `@` in the composer lists the other agents (avatar, name, role, Busy). Picking inserts `@Name `. In the composer and the sent bubble a mention is a **chip** (Grok Bot, observed 2026-10-14): the agent's avatar drawn over the "@" and its name in the agent's accent color (`mentionInk`; on a bubble of the same color the name keeps the bubble's text color). Backspace at the end of a chip turns it back into "@" with the list open. The "@" stays in the text, transparent, so copying gives `@Name`.
2. On send, the mentioned agent ids go with the prompt. The current agent is told who was mentioned and calls Relay's MCP tool `send_message` with a self-contained message.
3. **Messages between agents are one-way sends** (since 2026-10-26, Grok Bot 0.75.5's `SendGrokBotAgentMessageRequest {from_agent_id, to_agent_id, text, reply_to_id?}`; plan and evidence in [agent-messages-plan.md](agent-messages-plan.md)). `send_message` returns immediately. The message is stored in **both** chats as a `role: 'peer'` message (`Message.peer`: direction, shared `messageId`, `threadId`, `replyTo`, `hop`, `initiatedBy`), and starts a turn for the recipient once it's free. The recipient answers its own user in visible text and replies to the sender only by calling `send_message` again. A message sent back to the agent that just wrote is detected as a reply automatically, and so is the report to the agent that handed over a task.
   - **An agent's own text always goes to its user.** Nothing it writes is returned to another agent or hidden.
   - Each chat folds consecutive agent messages into one centred row (`AgentCommRow`, `agentCommSummary()`/`agentCommLabel()`, like Grok's `agent-comm-group`): "Message from ● X", "Messaged ● X", "Messaged N agents", or "N messages with X and Y". While the agent waits on a recipient, the row shows "· working…" or "· needs your approval" with **Review**, which opens the recipient's chat. A handoff reads "Handed off task to ● X" / "Task from ● Y" with its checkpoint card. A delivery failure shows under the row.
   - Clicking a row opens the **pair view** (`PairView`): header "● A ⇄ ● B" (current agent first; B opens B's chat), every message between the two (`pairHistory()`, which reads each agent message's sender copy), each sender's name in its color above its run of bubbles and its avatar beside the last, read-only with "Close chat" in place of the composer, Escape closes. It opens at the clicked message with a short highlight. The chat stays mounted underneath, so closing it returns to the same place and draft.
   - The sidebar preview reads "Messaged Jim: …" / "Message from Jim: …", like Grok's `sent_agent_message`/`received_agent_message`.
4. Runtimes without Relay tools (API-key agents) can't call `send_message`. For an @mention, Relay sends the user's message to the mentioned agents itself. When such an agent receives a new message, Relay sends its final reply back as the answer (`afterPeerRun`). Replies get no automatic answer, so the agents don't bounce.

Saved transcripts are not rewritten: old `exchange` cards, `fromAgent` requests and `peerRunOf` runs still render through `ExchangeLine`, `PeerLine` and `peerRuns()`, collapsed as before. The sections below dated before 2026-10-26 describe that earlier `message_agent` behavior.

`list_agents` gives agents the team roster (id, name, role, busy). Agent instructions list the team (up to 30).

### Peer-run ownership and reports (2026-10-14)

- The incoming request gets the answering `runId` and `Message.peerRunOf` (caller plus canonical `exchangeId`). `ActiveRun.peerRunOf` is copied centrally by `putMessage()` onto every new run message, including tool-host cards and notices; updates keep their original ownership.
- A task that still owes `TaskSession.requestedBy` a report keeps it while the user resumes the task, but a turn the user starts is not peer work up front: it may be about something else (a failed handoff once left an agent's unrelated replies collapsed under "Messaged ● X" for hours). Only when the agent calls `send_report` does that turn become peer work: Relay tags its already emitted output and keeps tagging after delivery clears the debt, so it collapses into "Messaged ● X". The user's prompt stays visible. The report updates the original exchange's reply; if that record is missing, a saved exchange preserves the report text.
- Receiving a report creates a hidden-text "Message from ● X" line with `peerReport: true`; its recipient's new answer **to the user stays visible**. Normal user turns outside peer work, including the asking agent's final answer and later turns after the report is sent, stay visible.
- Old saved messages are grouped without rewriting them: after an untagged `fromAgent` request, output belongs to it until the next user message or task boundary. Existing `runId`s still group tool/assistant output. Old received reports are recognized by a matching local exchange reply, preserving their recipient's answer; old `send_report` tool runs use the latest requester's identity in the same task. Explicit ownership takes precedence. Orphaned requests and replies are recovered into pair history without duplicating canonical exchanges.
- Verification: `test:agents` covers ownership across emitted message types, approval updates, legacy boundaries, missing pair text and report turns. `test:queue-ui` seeds a legacy asked chat and uses a scripted offline peer runtime with real coordinator approvals to verify hidden bubbles, pair text, and both Allow and Decline through Review. Captures: `scratch/captures/queue-04-*`, `queue-05-*`, `queue-06-*`.

### Who a handed-off task talks to (2026-10-25)

A live handoff (Dwight → Jim, a continuity bug) stayed a conversation between the agents: Jim's progress, findings and full design went to Dwight, who echoed them back in a checkpoint, and Josh could only read it behind "Message from ● Dwight". Now:
- `message_agent` is for questions the asker needs answered to continue; giving another agent ownership of work is `handoff_task` (`DELEGATION_INSTRUCTIONS`, tool descriptions). Handoffs carry what the receiver doesn't know, not its own findings.
- The receiving agent owns a handed-off task and works on it with the user. Its turns aren't peer work: no `peerRunOf`, and the request is marked `peerHandoff`, so `peerRuns()` doesn't hide the run. The request shows as "Task from ● X" and the work as normal bubbles. `TaskSession.requestedBy.handoff` records the handoff.
- When the task is done, the receiver calls `send_report` with a short note (outcome, where results are, what the delegator must do). For a handoff, `send_report` doesn't re-tag the turn. Relay no longer sends the final reply of the first turn as the report, because the task may take several turns with the user. Agents without Relay tools are the exception: their final reply is still the report.
- The delegator's report turn is told the user already worked with the receiver, so it shouldn't repeat the findings.
- Inferred handoff `files` come only from file tools (`FILE_TOOL`). Commands and tool arguments (a `message_agent` JSON blob, `/bin/bash -lc …`) used to leak in through a match on any slash.
- Timed-out `message_agent` calls keep the earlier behavior: the run is peer work, and `send_report` re-tags it.

## Interaction cues (one phase, shown the same everywhere)

`agentPhase()` (`src/shared/agentPhase.ts`) derives what an agent is doing from its status, `Bot.waitingOn` and whether its last message is streaming: idle, working (composing), streaming, **checking** (idle, waiting to hear back from agents it messaged), approval (its own prompt) or error. The sidebar preview, the chat header pill ("Ada · Waiting for Bea"), the typing dots and the avatar's motion all read it.
- `Bot.waitingOn` lists the agents this one started a conversation with that haven't written back yet ("Waiting for Bea and Cy"). Any message back from that agent ends the wait. It's also cleared when the user starts a new turn for the agent, and on load. The agent's own work comes first: while it is working, it shows as working.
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
- The primary gets coordinator instructions (break work into parts, delegate by role, combine results, say who did what). With delegation on, its `send_message` calls to unmentioned agents need no approval (`initiatedBy: 'primary'`); other agents still ask.
- To split work, the primary sends one message per agent and finishes its turn. Replies that arrive while it's busy are delivered together in one turn, where it combines them.
- Not built: proactive check-ins. Scheduled routines now exist ([routines.md](routines.md)) but don't drive check-ins yet.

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
