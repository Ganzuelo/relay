# Plan: agent messages as explicit sends (Grok Bot's model)

Status: implemented 2026-10-26 with the recommended defaults (`message_agent` removed; 6 hops, 5 sends; unread without notifications). Current behavior is described in [agent-mentions.md](agent-mentions.md).

## Why

Relay's `message_agent` runs the asked agent and returns its whole run as the tool result. That run is aimed at the asking agent, so Relay has to hide it afterwards. The hiding is done by `peerRunOf` tagging, `peerRuns()` grouping, `send_report` re-tagging and the timeout fallback. The user loses sight of the asked agent's work, and agents talk to each other when they should be talking to the user.

Grok Bot 0.75.5 (`/opt/Grok Bot/resources/app.asar`, REA Evidence `ev_175ef611…`) avoids this by design:
- **One-way sends.** Bot-to-bot is `SendGrokBotAgentMessageRequest {from_agent_id, to_agent_id, message_id, text, sent_at_ms, reply_to_id?}`. There is no response payload: a reply is another send, linked by `reply_to_id`. The desktop client never calls it; bots send it from Grok's servers.
- **Every message records its direction.** Transcript entries carry `toAgent` or `fromAgent`. A bot's ordinary text has neither and always renders as a normal bubble for the user.
- **Only agent messages collapse.** Consecutive agent messages fold into one `agent-comm-group` row: "Message from X", "Messaged X", "Messaged N Bots" for a fan-out, or "N messages" for a thread. Text to the user is never inside the group.

## Target behavior

1. **An agent's text always goes to its user.** Nothing an agent writes is hidden or returned to another agent.
2. **Agents reach each other only through `send_message`.** It posts the text into the other agent's chat and returns immediately: "Sent to Jim. Their reply will arrive in your chat."
3. **An incoming message starts a turn for the receiver.** The receiver answers its own user in visible text and replies to the sender only by calling `send_message` again.
4. **Each chat shows the exchange as one compact row.** Consecutive agent messages collapse into a "Messaged Jim" / "Message from Dwight" / "3 messages with Jim" row that opens the pair view.

## Data model (`src/shared/types.ts`)

- Add a `Message` role `'peer'` for agent messages. It's stored in **both** chats, with `toAgent` on the sender's copy and `fromAgent` on the receiver's copy. Shared fields: `peerMessageId` (the same id in both copies), `threadId` (the first message's id), `replyTo?`, and `text`.
- An incoming peer message is not a `user` message. The receiver's model sees it as the turn's prompt, but the chat shows it inside the group row.
- Keep `exchange`, `peerRunOf`, `peerReport` and `peerHandoff` **read-only**, so old transcripts still render (see Migration).

## Coordinator (`src/main/coordinator.ts`)

**New: `sendMessage(fromId, { to, text, replyTo? })`**
- Validates the target (exists, not self, under 16,000 characters) and writes both copies.
- Approval works as now: needed when the user didn't mention the target and the role or primary rules don't cover it. A reply in a thread the other agent started needs no approval.
- Delivers through an **inbox lane** that replaces the `reports` lane in `dispatch()`. If the receiver is idle, its turn starts. If it's busy, messages wait, and everything that queued up is delivered in **one** turn. This lets the primary agent combine replies naturally.
- Folder sharing stays with `handoff_task` only. A plain message no longer grants folder access.

**Turn prompt for a peer message:** "Dwight sent you this message while working for Josh. Josh reads your chat: answer him there. To reply to Dwight, call send_message." It keeps `speakAs()` and the identity instructions.

**Loop control** replaces `MAX_AGENT_DEPTH`:
- **Hop budget:** at most 6 agent messages in a row in one thread with no user turn in between. The next send is refused and the user is notified.
- **Per-turn cap:** at most 5 sends per turn, matching `MAX_MENTIONS`.
- No more "busy" refusals, because messages queue.

**Stop:** stopping an agent no longer cascades to other agents. It also drops that agent's queued inbox messages, and the chat says so.

**Runtimes without Relay tools** (API-key agents) can't call `send_message`:
- For @mentions, Relay sends the user's message to the mentioned agent on the agent's behalf, as now.
- When such an agent receives a message, Relay sends its final reply back to the sender as a `replyTo` message. Today's `!hasRelayTools` fallback covers this.

**`handoff_task`** becomes a structured send:
- It still creates the task session with the checkpoint and shared folders on the receiver, and sends a peer message carrying the handoff card.
- `requestedBy` keeps the delegator. The report is a `send_message` with `replyTo` set to the handoff message.
- `send_report` is removed; its instructions say to use `send_message`.

**Removed:**
- `messageAgent` and `messageAgents`, along with the caller runs in `execute()`: the `caller` option, `HandedOff`, the timeout fallback and the signal cascade.
- `sendReport`, `deliverReport` and re-tagging.
- `run.caller` and `peerRunOf` tagging in `putMessage`.
- Most of `waitingOn` (see UI).

## MCP tools (`src/main/mcp.ts`)

- Add `send_message {agent, message, reply_to?}`. Its description: "your reply arrives later as a new message; your own text goes to the user."
- Remove `message_agent`, `message_agents` and `send_report`. Old vendor threads that still call them get an error telling them to use `send_message`.
- Keep `list_agents`, `handoff_task` and `notify_user`.
- Update `agentInstructions`, `DELEGATION_INSTRUCTIONS` and the primary-agent instructions for the asynchronous flow: "send, finish your turn, combine the replies when they arrive."

## Renderer (`ChatView.tsx`, `src/shared/agentPhase.ts`)

- **Grouping:** add `agentCommGroups(messages)`. It folds consecutive `peer` messages into one row with a summary of `single`, `fanout` or `thread`, using Grok's label rules. It replaces `peerRuns()` for new messages.
- **Rows:** add `AgentCommRow`, which replaces `ExchangeLine`/`PeerLine` for new messages. Hover and focus states stay the same.
  - Handoff messages keep the handoff card (objective, next step, files, Open @Jim).
  - Pending approvals for a send keep **Review**.
- **Pair view:** `pairHistory()` becomes a straightforward list of peer messages between the two agents, from either copy and ordered by time. Request/reply recovery is only needed for old transcripts.
- **Status:** the "checking" phase is removed, because nothing blocks any more.
  - The sidebar preview shows "Messaged Jim" / "Message from Jim", like Grok's `sent_agent_message`/`received_agent_message` previews.
  - The header shows "Waiting for Jim" only while an outgoing message has no reply and the agent is idle. This is derived from the open thread, not from `waitingOn`.

## Migration

- Don't rewrite saved messages. Old `exchange`, `fromAgent` user messages and `peerRunOf` runs keep rendering through the current legacy code paths, collapsed as they are today. New messages use `peer` rows.
- On load, clear any stale `requestedBy` whose report can no longer arrive through the old tools, and say so in an event line.
- Queued `reports` and `handoffs` live only in memory, so nothing needs migrating across a restart.

## Build order

Each step keeps `npm run typecheck` and `npm run test:agents` passing.

1. Add the types and coordinator `sendMessage` with the inbox lane, prompts, approvals and loop control, plus the `send_message` tool next to the old ones. Add new tests.
2. Move `handoff_task` and its report onto `send_message`. Update the handoff tests.
3. Renderer: add `agentCommGroups`, `AgentCommRow`, the pair view from peer messages, and the sidebar and header previews.
4. Remove `message_agent(s)`, `send_report`, caller runs and the re-tagging code. Keep the legacy rendering. Update the mention-forwarding fallback.
5. Rewrite the affected `test-agents.mjs` checks and add the scenario checks below. Fix `test-queue-ui.cjs` so it finds Linux's `electron` binary, and update it. Update `docs/agent-mentions.md`.
6. Isolated Relay check, extending `scratch/verify-handoff-ui.cjs`, with screenshots.

## Acceptance scenarios (offline fixtures)

- **The Dwight → Jim case.** Dwight sends Jim a task. Jim's findings and questions are visible bubbles in Jim's chat, addressed to Josh. Dwight's chat shows only "Messaged Jim", then "Message from Jim" when Jim replies with `send_message`.
- **Primary fan-out.** The primary sends to three agents. Replies that arrive while it's busy are delivered in one turn, and its combined answer is visible.
- **Ping-pong.** Two agents keep replying to each other. The seventh hop is refused and the user is notified.
- **Approvals.** Messaging an agent the user didn't mention needs approval, and replying in a thread doesn't. Review works from the group row.
- **Stop.** Stopping an agent drops its queued inbox messages and doesn't stop the other agent.
- **API-key agent.** An @mention and a reply both work through the fallback.
- **Legacy transcript.** Old exchange cards and peer lines still render, and the pair view still recovers their text.

## Decisions for Josh

1. **Remove `message_agent` entirely** (recommended, matches Grok), or keep it for a while as a blocking wrapper?
2. **Loop limits:** 6 hops per thread without a user turn, and 5 sends per turn?
3. **Should a peer message mark the receiving agent unread and notify you, like a normal reply?** Recommended: unread yes; notification only when the receiver itself calls `notify_user`.
