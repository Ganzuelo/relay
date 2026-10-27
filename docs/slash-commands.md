# Slash commands

Typing `/` at the start of a chat draft opens a command list on the same surface as `@` mentions. The draft stays a plain textarea. The list reuses the mention menu: arrow keys move, Enter or Tab inserts `/{name} `, and Escape dismisses it. A second Enter runs the command. Once a space is typed, the list closes and the rest of the draft is the argument (`/ticket Fix the sidebar`).

`/` only counts as the first non-space character of the draft. A slash later in the message, on a later line, or in a path such as `/bin/bash` is ordinary text. An unknown name is sent to the agent unchanged. Only a registered command is intercepted.

## Commands

| Name | When it runs |
|---|---|
| `/ticket <text>` | Files an Inbox ticket for the agent's current project and links this chat. The text is required. This does not message the agent. |
| `/task` | Starts a new task, the same action as the `+` menu. It takes no extra text, and it waits until the agent is stopped. |
| `/handoff [name]` | Opens the handoff dialog. A following name preselects that agent when it matches one name or a unique prefix. |
| `/attach` | Opens the file picker. It takes no extra text. |
| `/{skill}` | Sends the message. For an agent that can call Relay tools, the model prompt gains one line telling it to call `load_skill` with that skill's name before answering. The user bubble keeps the typed text. The skill body stays behind `load_skill`. |

`ticket`, `task`, `handoff`, and `attach` are reserved. An enabled skill with one of those names stays a skill and is left off the list. The list shows the four built-ins, then the skills enabled for this agent when that agent can call Relay's tools (active skills only, at most the agent's usual cap). An API-key agent does not list skills; a typed `/{skill}` is sent as ordinary text.

`/handoff` and `/attach` run in the composer because they open a dialog or a file picker. Submitted or queued copies are refused with an error instead of being sent to the model. `/ticket` and `/task` also run in the main process, so a queued message edited into `/ticket …`, or sent with Send now, still files the ticket or starts the task instead of prompting the agent.

The `+` menu is unchanged. Its items call the same actions as `/attach`, `/task`, and `/handoff`.

## Code

`src/shared/commands.ts` (query detection, ranking, parsing, the skill note), `ChatView.tsx` (`Composer` list, backdrop token, keyboard), `coordinator.ts` (`submitPrompt`, queue edit, queue dispatch, and the `load_skill` line in `execute`). Tests: `npm run test:commands`.
