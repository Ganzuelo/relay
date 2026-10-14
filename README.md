# Relay

<img src="assets/icon.png" alt="" width="64" align="right">

Relay is a desktop workspace for your AI agents. Create a team of agents, give each one a role, a runtime and its own skills, and let them work for you and with each other, all on your own computer.

Agents run on **Claude Code** and **Codex** locally, or chat through your **Claude** and **ChatGPT** subscriptions. API keys are optional.

## Features

- **Agents with roles.** Name an agent, pick its look, assign a role (Product Designer, Software Engineer, Researcher, Reviewer, Operations, or your own), and choose its runtime, model, permissions and working folder.
- **Runtimes and providers.** Claude Code (Agent SDK) and Codex (`codex app-server`) run with your own sign-ins; Claude and OpenAI chat through your subscription or an API key. Tool use surfaces as Allow/Decline cards.
- **Team work.** @mention another agent to ask it something, or let your primary agent split work across the team. Agents can ping you with desktop notifications.
- **Skills.** Agent Skills (`SKILL.md` folders) from built-in catalogs, any Git repo or your local skill folders. Agents suggest skills for their role and can draft new ones for your approval. Skills live only in Relay's own folder.
- **Memory.** Agents save durable facts (your preferences, decisions, project details) to a shared local memory and get the relevant ones at the start of each turn. Every save shows a card you can undo; review, edit, pin or turn memory off in Settings › Memory.
- **Connectors.** Connect MCP servers (suggested services or your own, over HTTP or stdio, with browser sign-in or tokens) and choose which agents can use them. Every call asks for approval.
- **Routines.** Schedules, one-time reminders, intervals and authenticated local webhooks that run an agent while Relay is open.
- **Tasks.** Each agent keeps separate task sessions with checkpoints, so you can start fresh or continue with context.
- **Interactive answers.** Agents can answer with sandboxed interactive views (charts, calculators, diagrams).

Everything is stored on your computer in `%APPDATA%\Relay\relay\`. API keys and connector credentials are encrypted with the operating system's keychain.

## Requirements

- Windows 10/11 (the app is built with Electron; macOS and Linux are untested)
- Node.js 22 or newer and npm
- Optional: [Claude Code](https://code.claude.com) and/or the [Codex CLI](https://developers.openai.com/codex), installed and signed in, for local agent runtimes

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
| `npm start` | Build, then launch |
| `npm run build` | Bundle the main process (esbuild) and renderer (Vite) into `dist/` |
| `npm run typecheck` | TypeScript check |
| `npm run icons` | Regenerate `assets/icon.png` and `assets/icon.ico` from `assets/icon.svg` |

Restart Relay after main-process changes; renderer-only changes need a window reload.

### Tests

Tests run offline against fake model transports and local fixtures. They make no paid model calls.

| Area | Command |
| --- | --- |
| Agents and @mentions | `npm run test:agents` |
| Memory | `npm run test:memory` |
| Roles | `npm run test:roles`, `npm run test:roles-ui` |
| Task sessions | `npm run test:sessions`, `npm run test:sessions-ui` |
| Connectors (MCP) | `npm run test:mcp`, `npm run test:mcp-oauth`, `npm run test:mcp-ui` |
| Model selection | `npm run test:models`, `npm run test:models-ui` |
| Routines | `npm run test:routines`, `npm run test:routines-ui` |

UI tests launch an isolated Electron profile on a local debug port and save screenshots to `scratch/captures/`.

## Project layout

```
src/main/        Electron main process
  coordinator.ts   app state, agent runs, approvals, agent-to-agent messages
  adapters/        one adapter per runtime (Claude Code, Codex, Anthropic, OpenAI-compatible)
  mcp.ts           Relay's local MCP server: skills, connectors, memory, views, messaging
  memory.ts        memory store (SQLite)
  routines.ts      schedules and webhooks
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
- [Connectors (MCP)](docs/mcp-connections.md)
- [Routines](docs/routines.md)
- [Model selection](docs/model-selection.md)
- [Interactive answers](docs/intelligent-ui.md)

## Status

Not built yet: voice, file attachments, group chats, a light theme, packaging and an installer. Grok (xAI) and Muse providers are present but disabled (`comingSoon` in `src/shared/types.ts`).

The app icon is [Lucide](https://lucide.dev)'s "workflow" icon (ISC license).
