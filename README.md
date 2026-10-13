# Relay

Relay is a desktop clone of the Grok Bot (0.70.2) interface that runs your own agents and model providers.

## Run

```powershell
npm install            # first time; approve install scripts for electron and esbuild if npm asks
npm start              # build, then launch
npm run dev            # Vite dev server + Electron, hot reload for the UI
npm run typecheck
```

## What works

| Runtime | How it connects | Verified |
| --- | --- | --- |
| Claude Code | `@anthropic-ai/claude-agent-sdk`, your local Claude sign-in. Tool permissions surface as Allow/Decline cards. Session resumes by id. | Reply, tool call, approval allow/deny |
| Codex | `codex app-server` over stdio JSON-RPC, your local Codex sign-in. Command/file approvals surface as cards. Thread resumes by id. | Reply |
| Claude | **Claude account (default):** your Claude subscription through Claude Code, tools off. **API key (optional):** Anthropic Messages API, streaming. | Account sign-in detected (Pro); chat not yet sent. API key mode untested |
| OpenAI | **ChatGPT account (default):** Sign in with ChatGPT in Connect apps; chats run through Codex with a read-only sandbox. Shares the Codex CLI's sign-in. **API key (optional):** Responses API, streaming. | Account sign-in and chat working (confirmed by user). API key mode untested |
| Grok (xAI) | **Coming soon** (shown disabled). Adapter exists: OpenAI-compatible Responses API at `https://api.x.ai/v1`. | On hold |
| Muse | **Coming soon** (shown disabled). Adapter exists: base URL + protocol (OpenAI Chat, OpenAI Responses, or Anthropic Messages). | On hold — needs Muse's API details |

To enable Grok or Muse later, remove `comingSoon: true` from their entries in `src/shared/types.ts`.

Set a Bot's runtime, model, working folder and instructions in its details panel (click the name pill at the top of the chat). Connect providers from **Connect apps**.

## Layout

- `src/main/` — Electron main process: `coordinator.ts` (state, runs, approvals), `store.ts` (JSON state + safeStorage keys in `%APPDATA%/Relay/relay/` (migrated automatically from the old `Grok Clone` folder)), `adapters/` (one per runtime).
- `src/preload/` — the typed `window.relay` bridge.
- `src/renderer/` — React UI. `styles/tokens.css` holds the 295 `--sand-*` design tokens captured from Grok Bot; `assets/` holds its icon font and the 13 avatar shapes.

## Skills

Spec: `docs/requirements-agents-skills.md`. Skills use the open Agent Skills format (a folder with `SKILL.md`) and live **only** in Relay's folder (`%APPDATA%\Relay\relay\skills`); nothing is installed into Claude Code or Codex.

- **Delivery:** Relay serves skills itself through a local MCP server (`src/main/mcp.ts`, 127.0.0.1 only, per-agent token). Agents get an index of their skills in their instructions and load full instructions with `load_skill`. Works for Claude Code, Codex, and Claude/ChatGPT account agents; API-key agents not yet.
- **Catalog:** built-in sources `anthropics/skills` (19) and `openai/skills` curated (39), shallow-cloned and pinned to a commit; add any Git repo as an untrusted source; import your existing `~/.claude/skills`, `~/.codex/skills`, `~/.agents/skills` as copies.
- **Self-selection:** setting an agent's label (role) makes it pick skills for that role through its own runtime; picks appear as suggestions (or install automatically from trusted sources if Settings → Skills says so). It can also suggest skills to write itself.
- **Self-authored:** agents call `propose_skill` / `update_skill`; drafts show as approval cards in chat and in the Skills tab, and apply only after you approve.
- Max 12 skills per agent. Verified end to end: catalog sync, Product Designer suggestions, install, Claude Code and Codex loading a skill via MCP, agent-written draft → approval.

## Animated avatars

`src/renderer/lib/avatarMotion.ts` is a small procedural animator modeled on Grok Bot's: each Bot wobbles, breathes, glances and blinks on its own seeded rhythm, and reacts to its run (working, streaming, waiting for approval, a happy hop when it finishes, a droop when it fails). The details-panel avatar follows the pointer, and editing the avatar triggers a spin. One shared animation loop drives everything; off-screen avatars and hidden windows don't animate, small avatars run at 30fps, and the system's reduced-motion setting turns it off. It is an independent reimplementation, not Grok Bot's engine, so motion is similar rather than frame-identical.

## Not implemented

Voice input/chat, file attachments, routines/automations, group chats, team bots (skills/plugins/secrets), avatar Generate/Upload, light theme.
