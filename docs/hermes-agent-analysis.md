# Hermes Agent analysis — what Relay should borrow

Point-in-time research from 2026-10-31, comparing [Hermes Agent by Nous Research](https://github.com/NousResearch/hermes-agent)
(github.com/NousResearch/hermes-agent, docs at hermes-agent.nousresearch.com) against Relay.
Produced by a five-agent workflow over the Relay source, the official Hermes repo/docs, a
harness-internals deep dive, and a skeptic pass. Hermes is MIT-licensed (core), Python,
pre-1.0 (v0.22.5), with extreme churn (~2,900 commits in one recent release).

**Verdict: port patterns and contracts from a pinned commit, never the Python code.**
Relay already has equivalents for much of Hermes's headline surface — bounded memory
(the design was already borrowed once, see [memory.md](memory.md)), SKILL.md skills,
Routines (cron/scheduler), MCP client + server, persistent peer agents with supervision,
and profiles (= Bots). The value is in the deltas below.

## Ranked pulls

1. **FTS5 session/transcript search** — Hermes indexes full transcripts in SQLite
   (`state.db`) with a `session_search` tool (discovery/scroll/read/browse), tens of ms,
   zero LLM calls. Relay's FTS5 covers memory facts only; transcripts sit in one
   `state.json` with substring palette search. Highest certainty per unit effort.
   Requires the transcript store already deferred in the backlog.
2. **Shadow-git checkpoints** — Hermes snapshots into a shadow git store before file
   edits and destructive shell commands, with caps (~1 snapshot/dir/turn, 20 snapshots,
   500 MB), and restores while preserving hand edits. The real `.git` is untouched.
   Relay had worktrees but no pre-mutation undo. Trigger detection for shell commands
   is the fiddly part.
3. **Ephemeral delegation** — Hermes's `delegate_task` spawns isolated throwaway
   agents (fresh context, own terminal, `output_schema` with one bounded correction
   turn, up to ~10 concurrent, durable completion delivery). Relay's shipped answer
   (built later, different shape): `delegate_task` creates a persistent supervised
   project subtask instead. Hermes's exact throwaway-worker form is still available
   as an idea if short-lived research/fix swarms are ever wanted.
4. **Toolsets (least-privilege bundles)** — one registry, composite bundles per
   surface, platform/toolset exclusion rules. Smaller schemas mean cheaper and
   sharper tool choice. Relay loads ~35 MCP tools always; this is a hygiene win.
5. **Routines delta pack** — Relay already has cron/interval/webhook routines.
   Genuinely new from Hermes: no-agent mode (script stdout delivered verbatim,
   zero LLM), per-job model/reasoning pins, and delivery targets beyond local.
6. **Context compression mechanics**: 50% in-loop / 85%
   hygiene thresholds, prune-before-summarize, protected head/tail. Relay's
   Claude/Codex runtimes manage their own context, so this mostly matters for
   Relay's own tool loop if one is built for API-key agents.

## Tier 2 — adapt, don't copy

- **Gated learning loop + skill curator.** Hermes forks the agent to propose
  memory/skill writes and archives stale agent-created skills. Route every
  proposal through Relay's existing draft-plus-approve gate, never autonomous
  mutation. Treat "self-improvement" as unproven until A/B-tested on coding tasks.
- **Provider fallback chains + credential pools.** Error classifier, rotation,
  cooldowns, mid-session provider switch. Also helps the retired-model gap.
- **Memory-provider interface (Honcho-style, off by default).** Six lifecycle
  hooks; keep explicit cards, secret refusal, and auto-extraction off (poisoning
  and cross-project leakage).

## Do not copy

- **Always-on multi-platform gateway with host terminal.** Hermes's own security
  doc concedes only OS isolation bounds an adversarial LLM; chat/email prompt
  injection becomes RCE. Notify-only delivery is the most worth taking later.
- **Borrowed external logins** (`~/.codex/auth.json` adoption). Relay's isolated
  ChatGPT namespace plus OS-keychain storage is the correct opposite.
- **Autonomous skill create/patch/delete** and Hermes **profiles** (Bots already
  cover this). Hermes wholesale — it is a general personal assistant; copying it
  dilutes Relay's coding strengths (worktrees, tickets, deployments, sandbox,
  supervision).

## Caveats

- Effort sizes (S/M/L) were reasoned from docs and code shape, never measured.
- No live run of either system was performed for this analysis.
- Hermes star/repo counters seen during research were unverified; claims that
  mattered were corroborated against raw docs and Relay source.
- Since this analysis: writer leases, atomic area claims, structured delegation,
  `@project` mentions, AGENTS.md/CLAUDE.md policy enforcement, and item 1 (FTS5
  session search: transcript index in the memory database, backfilled from saved
  history, exposed as the agent-owned `session_search` tool) shipped (see
  [todo.md](todo.md)). Item 2 (shadow checkpoints) shipped as pre-turn snapshots with
  user rollback ([checkpoints.md](checkpoints.md)); mid-turn snapshots before destructive
  shell commands were left out.
