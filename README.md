# Relay

<img src="assets/icon.png" alt="" width="64" align="right">

Relay is a desktop workspace for your AI agents. Create a team of agents, give each one a role, a runtime and its own skills, and let them work for you and with each other, all on your own computer.

Agents run on **Claude Code** and **Codex** locally, or chat through your **Claude** and **ChatGPT** subscriptions. API keys are optional.

## Features

- **Agents with roles.** Name an agent, pick its look, assign a role (Product Designer, Software Engineer, Researcher, Reviewer, Operations, or your own), and choose its runtime, model, permissions and working folder.
- **Runtimes and providers.** Claude Code uses its Agent SDK sign-in. OpenAI and Codex use Relay's own ChatGPT connection with isolated Codex runtime history; API keys are an explicit, separately billed option. Tool use surfaces as Allow/Decline cards.
- **Team work.** @mention another agent to ask it something, or let your primary agent split work across the team. Agents can ping you with desktop notifications.
- **Skills.** Agent Skills (`SKILL.md` folders) from built-in catalogs, any Git repo or your local skill folders. Agents suggest skills for their role and can draft new ones for your approval. Skills live only in Relay's own folder.
- **Memory.** Agents save durable facts (your preferences, decisions, project details) to a shared local memory and get the relevant ones at the start of each turn. Every save shows a card you can undo; review, edit, pin or turn memory off in Settings › Memory.
- **Extensions.** Connect MCP servers (suggested services or your own, over HTTP or stdio, with browser sign-in or tokens) and choose which agents can use them. Every call asks for approval.
- **Routines.** Schedules, one-time reminders, intervals and authenticated local webhooks that run an agent while Relay is open.
- **Tasks.** Each agent keeps separate task sessions with checkpoints, so you can start fresh or continue with context.
- **Projects.** Group work on a folder on this computer, a cloned GitHub repository or a remote server over SSH. Project pages are built from modules: Repository (read-only Git view), Docs, Tickets and Deployments (Vercel and GitHub Pages status).
- **Tickets.** Local stories, bugs, tasks and spikes with keys (`REL-42`) across projects, assignable to agents or yourself, a Tickets page for what's in progress, in review and needs you, and a new-ticket composer on Ctrl/Cmd+Shift+K.
- **Chat.** Attach files and images, queue messages while an agent is busy, and use slash commands (`/ticket`, `/task`, `/handoff`, `/attach`, skills).
- **Interactive answers.** Agents can answer with sandboxed interactive views (charts, calculators, diagrams).
- **Appearance.** Light, dark or system theme, and a choice of font.

Everything is stored on your computer in `%APPDATA%\Relay\relay\`. API keys, connector credentials and Relay's ChatGPT OAuth credentials are encrypted with the operating system's keychain. Existing Codex credentials and shared history are preserved.

## Requirements

- Windows 10/11 (the app is built with Electron; macOS and Linux are untested)
- Node.js 22 or newer and npm
- Optional: [Claude Code](https://code.claude.com), installed and signed in, and/or the [Codex CLI](https://developers.openai.com/codex), installed, for local agent runtimes. Authorize ChatGPT separately inside Relay for OpenAI/Codex; account and integration eligibility apply.

## Getting started

```powershell
npm install
npm start
```

npm 12 blocks install scripts by default. After a fresh install, approve and rebuild Electron and esbuild once:

```powershell
npm install-scripts approve electron esbuild
npm rebuild electron esbuild
```

On first launch Relay walks you through creating your first agent and connecting a runtime.

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server + Electron with hot reload for the UI |
| `npm start` | Launch the development app with hot reload and sandbox controls (same as `npm run dev`) |
| `npm run build` | Bundle the main process (esbuild) and renderer (Vite) into `dist/` |
| `npm run typecheck` | TypeScript check |
| `npm run icons` | Regenerate `assets/icon.png` and `assets/icon.ico` from `assets/icon.svg` |

Restart Relay after main-process changes; renderer-only changes need a window reload.

Both `npm start` (also `npm start dev`) and `npm run dev` enable the agent sandbox backend and show its controls in **Settings › Computer**. No flags or environment variables are needed. Sandbox setup runs when requested from those controls; launching Relay does not install it automatically. `RELAY_SANDBOX_INSTALL=dry-run` remains available to preview setup commands.

### Tests

Tests run offline against fake model transports and local fixtures. They make no paid model calls.

| Area | Command |
| --- | --- |
| Agents and @mentions | `npm run test:agents` |
| Memory | `npm run test:memory` |
| Roles | `npm run test:roles`, `npm run test:roles-ui` |
| Task sessions | `npm run test:sessions`, `npm run test:sessions-ui` |
| Relay ChatGPT connections and isolation | `npm run test:chatgpt` |
| Extensions (MCP) | `npm run test:mcp`, `npm run test:mcp-oauth`, `npm run test:mcp-ui` |
| Model selection | `npm run test:models`, `npm run test:models-ui` |
| Routines | `npm run test:routines`, `npm run test:routines-ui` |
| Message queue | `npm run test:queue`, `npm run test:queue-ui` |
| Attachments | `npm run test:attachments`, `npm run test:attachments-ui` |
| Slash commands | `npm run test:commands` |
| Notifications | `npm run test:notifications`, `npm run test:notifications-ui` |
| Tool activity | `npm run test:tool-stacks` |
| Interactive answers (streaming) | `npm run test:intelligent-ui` |
| Appearance | `npm run test:appearance-ui` |
| Projects and worktrees | `npm run test:projects` |
| Remote (SSH) projects | `npm run test:ssh`, `npm run test:ssh-ui` |
| Repository and deployment integrations | `npm run test:deployments`, `npm run test:project-integrations-ui` |
| Tickets | `npm run test:tickets`, `npm run test:tickets-ui` |
| Guided agent setup | `npm run test:setup` |
| Agent sandbox runtime and setup | `npm run test:sandbox`, `npm run test:sandbox-setup-ui` |
| File paths and mapped network drives | `npm run test:paths` |
| Avatar motion | `npm run test:motion` |

UI tests launch an isolated Electron profile on a local debug port and save screenshots to `scratch/captures/`.

`test:projects` creates disposable Git repositories in `scratch/` and the system temp folder. `test:paths` also checks a mapped network drive when the machine has one; it only reads from the drive.

## Project layout

```
src/main/        Electron main process
  coordinator.ts   app state, agent runs, approvals, agent-to-agent messages
  adapters/        one adapter per runtime (Claude Code, Codex, Anthropic, OpenAI-compatible)
  mcp.ts           Relay's local MCP server: skills, connectors, memory, views, messaging
  memory.ts        memory store (SQLite)
  projects.ts      projects, Git overview and worktrees
  tickets.ts       tickets
  deployments.ts   Vercel and GitHub Pages status
  ssh*.ts          SSH commands, saved connections and host keys
  attachments.ts   chat attachments
  sessions.ts      task sessions
  setup.ts         guided new-agent setup
  routines.ts      schedules and webhooks
  sandbox/         agent sandbox runtime: checklist, install actions, saved runs, box security policy
  store.ts         JSON state and encrypted secrets
src/preload/     the typed window.relay bridge
src/renderer/    React UI (components, styles, lib)
src/shared/      types and logic shared by main and renderer
scripts/         build, dev and test scripts
docs/            feature notes and specs
assets/          app icon
```

## Docs

- [Agents, skills and roles](docs/requirements-agents-skills.md)
- [Agent mentions and the primary agent](docs/agent-mentions.md)
- [Memory](docs/memory.md)
- [Extensions (MCP)](docs/mcp-connections.md)
- [Routines](docs/routines.md)
- [Model selection](docs/model-selection.md)
- [ChatGPT connections and isolated history](docs/chatgpt-connection.md)
- [Interactive answers](docs/intelligent-ui.md)
- [Message queue](docs/message-queue.md)
- [Attachments](docs/attachments.md)
- [Slash commands](docs/slash-commands.md)
- [Notifications](docs/notifications.md)
- [Tool activity](docs/tool-stacks.md)
- [Projects](docs/projects.md) and the [project integration contract](docs/project-hub-contract.md)
- [Tickets](docs/tickets.md)
- [Agent sandbox runtime](docs/sandbox-runtime.md)
- Plans: [ChatGPT subscription isolation](docs/chatgpt-subscription-isolation-plan.md) (stage 1 built), [agent continuity](docs/agent-continuity-plan.md) (proposed), [multi-device sync](docs/multi-device-agent-sync-plan.md) (deferred)
- [Todo](docs/todo.md): outstanding work

## Status

Not built yet: voice, group chats, packaging and an installer. Project execution is gated until writer scheduling ships, so agents can't yet start tasks from a project page. Grok (xAI) and Muse providers are present but disabled (`comingSoon` in `src/shared/types.ts`).

## License

Relay's original source code is available under the [MIT License](LICENSE).
You can use, modify, and redistribute it, including commercially, under that license.
See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute.

Third-party code and artwork retain their own licenses. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled artwork notices.
Provider access remains subject to each provider's terms and authorization requirements.

The `private: true` setting in `package.json` prevents accidental npm publication;
it does not restrict the MIT license or set the GitHub repository's visibility.
