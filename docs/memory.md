# Relay Memory

Durable facts that agents save and recall across chats, tasks and runtimes. The design follows Hermes Agent's "holographic" memory provider (local SQLite fact store, full-text search, entity links, trust scores), without its HRR vectors: those are bag-of-words, so they add little over FTS5 with stemming.

## Where things live

| Piece | File |
| --- | --- |
| Store (SQLite via built-in `node:sqlite`, FTS5 `porter unicode61`) | `src/main/memory.ts` |
| Agent tools on Relay's MCP server | `src/main/mcp.ts` (`MemoryToolHost`) |
| Rules, turn-start context, cards, undo, user actions | `src/main/coordinator.ts` ("Relay Memory" section) |
| Chat card + Settings > Memory | `src/renderer/components/Memory.tsx`, styles under "Relay Memory" in `app.css` |
| Tests | `npm run test:memory` (`scripts/test-memory.mjs`) |

Data: `%APPDATA%\Relay\relay\memory.db` (separate from state.json). `Settings.memory` (default on) and `AppState.memoryCount`.

## How agents use it

- **Turn start:** pinned facts plus the ones most relevant to the prompt (up to 12 facts / 2,000 chars) are appended to the agent's instructions under "Relay memory". This also reaches API-key agents, which can't call tools.
- **Tools** (Claude Code / Codex / account chat): `remember`, `recall` (query or `about` a name), `update_memory`, `forget_memory`, `rate_memory`.
- **Rules:** writes need an active run (so the card lands in the chat); max 10 writes per turn; facts are ≤ 500 chars; things that look like credentials are refused; near-duplicates (same normalized text or ≥ 80% word overlap) return the existing fact. Private facts are visible only to the agent that saved them. Agents can't change facts the user wrote, edited or pinned.
- **Trust:** agent facts start at 0.5; `rate_memory` adds 0.05 (helpful) or subtracts 0.10. Facts under 0.2 stop reaching agents. Facts the user writes or edits are 1.0. Ranking = (0.6 × BM25 + 0.4 × word overlap) × (0.5 + trust/2), +0.25 if pinned.

## What the user sees

- **Chat card:** one line with a brain icon ("Memory saved", "Memory updated", "Memory forgotten"). Expanding it shows the fact, the earlier wording or reason, category/private chips, **Undo** and **Review memories** (opens Settings > Memory). Successful `remember`/`update_memory`/`forget_memory` tool cards are hidden; failures stay visible.
- **Settings > Memory:** on/off toggle (off hides tools and turn-start memories but keeps saved facts), search, filter (all, pinned, written by you, category), Add, per-row pin/edit/delete, and Delete all (click twice to confirm).

## Verified (2026-10-13)

`npm run test:memory` (12 checks: store search/entities/trust/privacy/restore/budget, MCP tools over HTTP with scripted models, cards, undo, protection, write cap, toggle, user actions, restart persistence). `test:agents`, `test:roles`, `test:sessions`, `test:mcp`, typecheck and build pass. Isolated Electron (port 9225, seeded profile): cards, Undo, Review, add/edit/search/toggle/Delete all, 720×520. Captures `captures/memory-01…08`. **Not yet run with a live Claude Code/Codex model**, so how often real agents choose to call `remember` is untested.

## Possible next steps

- Embeddings for meaning-level recall if keyword search proves too literal.
- Optional auto-extraction at task end (Hermes `auto_extract`), off by default because it costs a model call.
- Memory scope per project/working folder.
