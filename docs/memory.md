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
- **Saving is model-driven:** there is no background extraction pass. Each turn instructs the agent to check for durable facts before finishing, save explicit requests before confirming, and report failed saves. API-key agents currently receive relevant saved facts but cannot write memories.
- **Rules:** writes need an active run (so the card lands in the chat); max 10 writes per turn; facts are ≤ 500 chars; things that look like credentials are refused; near-duplicates (same normalized text or ≥ 80% word overlap) return the existing fact. Private facts are visible only to the agent that saved them. Agents can't change facts the user wrote, edited or pinned.
- **Trust:** agent facts start at 0.5; `rate_memory` adds 0.05 (helpful) or subtracts 0.10. Facts under 0.2 stop reaching agents. Facts the user writes or edits are 1.0. Ranking = (0.6 × BM25 + 0.4 × word overlap) × (0.5 + trust/2), +0.25 if pinned.

## What the user sees

- **Chat card:** one line with a brain icon ("Memory saved", "Memory updated", "Memory forgotten"). Expanding it shows the fact, the earlier wording or reason, category/private chips, **Undo** and **Review memories** (opens Settings > Memory). Successful `remember`/`update_memory`/`forget_memory` tool cards are hidden; failures stay visible.
- **Settings > Memory:** on/off toggle (off hides tools and turn-start memories but keeps saved facts), search, filter (all, pinned, written by you, category), Add, per-row pin/edit/delete, and Delete all (click twice to confirm).

## Verified (2026-10-13)

`npm run test:memory` (12 checks: store search/entities/trust/privacy/restore/budget, MCP tools over HTTP with scripted models, cards, undo, protection, write cap, toggle, user actions, restart persistence). `test:agents`, `test:roles`, `test:sessions`, `test:mcp`, typecheck and build pass. Isolated Electron (port 9225, seeded profile): cards, Undo, Review, add/edit/search/toggle/Delete all, 720×520. Captures `captures/memory-01…08`. **Not yet run with a live Claude Code/Codex model**, so how often real agents choose to call `remember` is untested.

## Possible next steps

## Retrieval improvement plan (2026-10-31)

Implemented first phase:

1. Log retrieval errors and tell the model that memory retrieval is unavailable, rather than silently supplying empty context.
2. Retrieve 50 ranked candidates. Give prompt matches first access to half the character and fact budget, then fill remaining space with pins and matches. Present pins first and include each fact once. The existing 12-fact / 2,000-character default remains.
3. Add offline retrieval evaluations for crowded pins, stemmed queries, unmatched queries, privacy, low trust, context budgets, and failure diagnostics. Run `npm run test:memory` and `npm run typecheck`.

Follow-up phases, requiring separate implementation: build a representative paraphrase evaluation set before choosing hybrid embedding search; add source-message provenance and explicit superseding facts; evaluate optional end-of-task extraction. Semantic deduplication and semantic paraphrase recall are not implemented in this phase.

## Further possibilities

- Embeddings for meaning-level recall if keyword search proves too literal.
- Optional auto-extraction at task end (Hermes `auto_extract`), off by default because it costs a model call.
- Memory scope per project/working folder.

## Saving investigation (2026-10-14)

The local profile had memory enabled, one fact in a healthy SQLite database, and one recorded successful memory tool call. There were no recorded memory tool failures. This establishes that persistence worked for that save; it does not establish why later models chose not to save.

Fixed an omitted Claude SDK allowlist: all five memory tools were registered on the MCP server but absent from `RELAY_TOOLS`. Standard Claude runs could ask for approval and read-only runs denied memory calls. Memory tools are now allowed in both the SDK list and the permission callback; workspace writes and external tools retain their existing checks. Also strengthened the per-turn save instructions for all Relay-capable runtimes.

`test:memory` now includes `test-memory-adapters.mjs`: the real Claude adapters, Coordinator, SQLite store and HTTP MCP server, with only the vendor SDK mocked. Six runtime/permission combinations cover all five tools, cards, resumed turns, context injection, the toggle and workspace/external-tool denial. The prior memory tests replaced the entire adapters and could not detect the omitted allowlist. Memory, roles, sessions, MCP and agent regressions, typecheck and build pass. Real model save frequency remains unverified; prompting alone does not guarantee automatic extraction. Restart Relay to load the rebuilt main process.
