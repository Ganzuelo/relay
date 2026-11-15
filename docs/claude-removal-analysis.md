# Pulling Claude Code and Claude from Relay's models — analysis

Status: analysis, not a decision. Written 2026-11-15 at the owner's request,
after the ChatGPT connection work made Relay's GPT route self-owned. It
separates three different things that all carry the Claude name in Relay,
because they have different terms exposure, different user value, and very
different removal costs. This is an engineering/product analysis, not legal
advice; the terms readings below are Anthropic's own published pages, read on
the date above, and a shipping decision should still get a counsel pass.

## Recommendation in one paragraph

For a shippable v1, pull **both** Claude Code (the local agent runtime) and
Claude (the chat provider, in both its account and API-key modes) from the
models Relay offers, and concentrate on the GPT/Codex route Relay now owns
end to end. The decisive factor is not that Claude is weak — Relay's Claude
Code adapter is one of the richest in the codebase — it is that Relay's
Claude *account* paths rest on subscription OAuth that Anthropic has
explicitly reserved for its own applications, which puts the flagship
"sign in and chat" experience on the shakiest terms ground exactly where a
shipping product can least afford surprise. The API-key Claude path is the
one defensible piece, and this analysis keeps it visible as a separable,
later, bring-your-own-key option rather than pretending it carries the same
risk as the subscription paths. Do not salt the earth: keep transcripts
readable, keep old state loadable, and keep the provider abstraction, so
re-adding a sanctioned Claude route later is a provider project, not a
resurrection.

## What "Claude" currently means in Relay

There are three distinct integrations, plus several Claude-named things that
are not model access at all.

1. **Claude Code runtime** (`runtime: 'claude-code'`). A local agent driven
   through the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) with the
   user's own Claude sign-in (`src/main/adapters/claude-code.ts`). Full
   tools, Relay approvals via `canUseTool`, Relay MCP tools, session resume
   through vendor session IDs. This is a *runtime*, in the same class as
   Codex.
2. **Claude chat, account mode** (`runtime: 'anthropic'`,
   `authMode: 'account'`). The same Agent SDK adapter in its `chat` flavour
   (`claudeChatAdapter`): web search/fetch only, no files or commands. The
   user value is "chat with my Claude subscription"; the mechanism is again
   the Agent SDK and the user's subscription sign-in, read through
   `readClaudeAccount()` / `q.accountInfo()`.
3. **Claude chat, API-key mode** (`runtime: 'anthropic'`,
   `authMode: 'apiKey'`). A direct Anthropic Messages API provider
   (`@anthropic-ai/sdk`, `src/main/adapters/anthropic.ts`). Plain
   user/assistant replay, no Relay tool loop (`RELAY_CAPABLE` contains only
   the account adapters). The user pastes a developer key; billing is theirs.
   With no stored key it can also resolve `ANTHROPIC_API_KEY` or an
   `ant auth login` profile, which blurs the "developer key" story and is
   worth tightening in any keep scenario.

Not model access, and **not** in scope for removal: `CLAUDE.md` project
instruction files and the instruction-file edit policy (user files in user
projects; Codex agents are told about them too), the `anthropic` skills
catalog source (a content source, governed by that repo's terms, not by
model-access terms), and historical transcript text that mentions Claude.
Removing models must not rename or delete any of that.

## The terms picture, per route

Anthropic publishes the relevant lines itself, on the Claude Code
[legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
page and the
[Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview).
The load-bearing quotes, paraphrased tightly:

- OAuth authentication "is intended exclusively for purchasers of Claude
  Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is
  designed to support ordinary use of Claude Code and other native
  Anthropic applications." Developers building products or services that
  interact with Claude — explicitly including Agent SDK users — "should
  use API key authentication."
- Anthropic "does not permit third-party developers to offer Claude.ai
  login into their own applications, or to route requests through Free,
  Pro, or Max plan credentials on behalf of their users."
- Offering Claude Code *in* a product requires the Commercial Terms, an
  unmodified binary, and per-end-user authentication with their own API
  key, subscription credentials, or a 3P inference credential; the product
  may not pay for, resell, or intermediate usage on users' behalf.
- The Agent SDK itself is governed by the Commercial Terms "including when
  you use it to power products and services that you make available to your
  own customers and end users" — i.e. embedding the SDK in a shipped
  product is contemplated, on commercial (API-key-class) authentication.

Applied to Relay's three routes:

| Route | Authentication Relay relies on | Terms posture |
| --- | --- | --- |
| Claude chat, account mode | Subscription sign-in via Agent SDK | Weakest. Sits directly against the "native Anthropic applications" reservation and the third-party-login prohibition, even though each user signs in as themselves. |
| Claude Code runtime | User-installed `claude`, SDK drives it, usually subscription sign-in | Contested. The SDK-in-products clause permits the embedding shape under Commercial Terms, but the subscription OAuth that most users will actually use is the reserved path. Relay does not preinstall or modify the binary and never intermediates payment, which helps; it does not settle the OAuth question. |
| Claude chat, API-key mode | User's own developer API key | Strongest. This is the route Anthropic's pages steer product builders to. Relay stores the key locally, bills nothing itself, and resells nothing. |

Two consequences follow. First, "Claude" is not one terms decision: the
API-key provider and the subscription-driven experiences are separable, and
a cut can remove one without the other. Second, the riskiest surface is
precisely the one Relay presents most prominently — the Claude card in
Models says "Usage counts toward your Claude plan," which is the consumer-
subscription framing Anthropic has been narrowing since early 2026,
including server-side enforcement against third-party subscription OAuth.
A shipped product also inherits trademark constraints (plain-text factual
references are fine; no implied endorsement, no Anthropic/Claude branding
in Relay's own feature names) and a support burden: if Anthropic tightens
enforcement again, Relay's Claude users break through no fault of Relay's
code, and Relay owns the complaints.

## What keeping Claude is worth — honestly

The case for keeping it is real, and a removal decision should be made with
eyes open about what is being given up:

- **A second, genuinely different agent.** Relay's Claude Code adapter is
  not a stub: it has live approval plumbing, project-trust read rules,
  instruction-file policy, `render_ui` streaming, session resume, and model
  discovery via `supportedModels()`. For coding work it is a peer of the
  Codex runtime, and some users will prefer its behaviour.
- **Users whose only subscription is Claude.** Today they can both chat and
  run agents in Relay. GPT-only Relay tells them to buy or bring something
  else.
- **Vendor redundancy.** If OpenAI changes the SIWC program, quotas, or
  model access, a second provider is a fallback for chat (though not, today,
  for Relay-tool-using agents — only account-mode adapters are
  `RELAY_CAPABLE`, so the redundancy is thinner than it looks).
- **Model choice as a feature.** The Change-model flow, roles with preferred
  runtimes, and the engine-switch checkpoint machinery were all built
  partly to make cross-vendor switching clean. Removing Claude makes some
  of that machinery single-vendor (it stays necessary for Codex-vs-OpenAI
  and account-vs-API-key switches, so it is not wasted).

Against that, the value is concentrated in the runtime, not the chat
provider: API-key Claude chat offers no Relay tools, no skills, no
connectors — it is a plain chat completion with Relay's transcript around
it, the easiest capability in the product to live without or re-add.

## What removal costs in code

Measured on the current tree: **42 files under `src/` mention
claude/anthropic (231 hits)** — `src/main` 119, `src/renderer` 41,
`src/app` 48, `src/shared` 23 — plus **48 test scripts** that stub or
exercise Claude adapters and **16 docs**. The structural touchpoints:

- **Types and state.** `RuntimeKind` / `ProviderKind` unions and
  `RUNTIME_INFO` (`src/shared/types.ts:61-71`), `ACCOUNT_PROVIDERS`,
  `accounts.anthropic`, `runtimes.claudeCode`, and the persisted default
  provider record `anthropic: { … defaultModel: 'claude-opus-5-5' }`
  (`src/main/store.ts:31-37`). State files in the wild already contain
  these values; see migration below.
- **Routing.** `providerAdapters` / `accountAdapters` / `RELAY_CAPABLE`
  and `adapterFor` (`src/main/coordinator.ts:58-62`, `:1349-1353`),
  one-shot adapter selection (`:1218`), account refresh pairing OpenAI and
  Claude (`:1366-1367`), runtime readiness ordering (`:1402-1420`), and
  runtime detection (`detectClaudeCode`, `:1459-1460`).
- **A fallback that must not survive.** `createBot` currently defaults a
  new agent to Claude Code if installed, else Codex, else **`anthropic`**
  (`src/main/coordinator.ts:1475`), and onboarding's no-model error tells
  users to "sign in to Claude or ChatGPT, or install Claude Code or Codex"
  (`:1494`). In a GPT-only product both need a deliberate GPT-or-nothing
  behaviour, not a leftover Anthropic default.
- **Models UI and agent creation.** The `ClaudeCode` card and
  `Provider kind="anthropic"` card in
  `src/app/features/settings/Models.tsx:125-145` and `:243-246` (with the
  legacy renderer's `ConnectApps.tsx` mirroring it), the runtime list and
  readiness text in `src/app/features/agents/runtime.ts` and
  `src/shared/runtimeReady.ts`, the Claude family in the new-agent flow,
  and the dev `mockBridge.ts` seed data.
- **Capabilities vocabulary.** `runtimeProvider()` maps Claude runtimes to
  the `anthropic` capability provider (`src/main/capabilities.ts:29-31`)
  and the shared parser treats "use Claude" as an explicit image-provider
  request (`src/shared/capabilities.ts:45`, `:64`). If Claude is gone, an
  explicit "use Claude" request should get the existing
  never-silently-substitute explanation naming an unavailable provider —
  not a quiet GPT substitution and not a parser that has forgotten the
  word.
- **Dependencies.** `@anthropic-ai/claude-agent-sdk` and
  `@anthropic-ai/sdk` (`package.json:90-91`) and their `build-main.mjs`
  externals. Deleting the adapters without deleting these leaves the
  terms/support surface in the shipped bundle for zero user value.
- **Hardcoded model churn.** The Anthropic adapter carries a default model
  ID, a server-side-fallback model set, an effort-capable model regex, and
  a dated beta header (`src/main/adapters/anthropic.ts:8-12`, `:47`) —
  exactly the per-vendor maintenance tax that recurs every model
  generation, multiplied across discovery, roles, and tests.

Nothing here is architecturally load-bearing for GPT: the Codex/OpenAI
adapters do not import the Claude adapters, and the coordinator's routing
is a table, not a web. The work is breadth, not depth — many small,
mechanical removals plus a handful of real decisions (defaults, readiness,
migration, capability vocabulary).

## Existing users and saved state

Removal must be designed against state Relay has already written, not just
against the UI:

- **Saved agents on Claude engines.** Bots persist `runtime: 'claude-code'`
  or `'anthropic'` with vendor `sessionRef`s. On load after removal these
  agents must remain listed with transcripts fully readable, marked as a
  retired engine, and unable to send — with a clear path to continue on
  Codex/OpenAI through the existing Change-model flow, which already
  treats an engine switch as a clean break (new task from the editable
  checkpoint only; `docs/model-selection.md`). Never silently reassign a
  Claude agent to GPT: that changes both billing identity and model
  behaviour without consent, and Relay's own session rules forbid smuggling
  the old transcript into the new engine as context.
- **Provider configuration and keys.** `providers.anthropic` (default
  model, base URL, status) and any stored API key should be tolerated on
  load and ignored, not treated as corruption. Do not delete a user's
  stored key as part of an upgrade without telling them; leave it
  encrypted and unused, or remove it under an explicit notice in the
  release notes. The account status (`accounts.anthropic`) is not
  persisted and simply stops being refreshed.
- **Queue, routines, and roles.** Anything persisted that names a Claude
  runtime — queued commands bound to a bot, routine agent references, a
  role's `preferredRuntime` — resolves to the same retired-engine handling:
  visible, explainable, never auto-rerouted.
- **State schema.** Keep the loader liberal: accept and preserve unknown/
  retired runtime strings round-trip, so a downgrade or a data export does
  not destroy user history. Narrowing the TypeScript unions is for new
  code paths; persisted data gets a migration/guard, not a parse failure.

## Options

The owner's earlier framing — pull Claude Code *and* Claude — is one of
four distinguishable cuts. They are worth naming because the middle two
were missing from the first pass at this question:

| Option | What ships | Terms exposure left | Cost / reversibility |
| --- | --- | --- | --- |
| A. Full excision (recommended for v1) | GPT only: Codex runtime + OpenAI provider. Claude adapters, account plumbing, UI offers, and both Anthropic SDK dependencies deleted. | None from Anthropic model access. | Largest diff; breadth across the 42 files above. Re-adding later is a fresh provider project against the retained abstraction. |
| B. Remove subscription paths, keep API-key Claude | No Claude Code runtime, no Claude account mode. Claude remains as a BYOK chat provider (direct Messages API, user's own developer key). | Lowest available while still offering Claude; the sanctioned developer route. | Medium diff. Keeps the second-vendor support matrix, model-ID churn, and a tools-less chat provider to maintain and explain ("API key — billed separately" for two vendors). |
| C. Hide from the product, keep code dormant | Claude removed from Models, agent creation, and runtime lists; adapters and types remain compiled in, disabled. | Unclear benefit: the code still ships in the bundle, still imports the SDKs, and can drift untested. Helps only if re-enabling is expected soon. | Smallest diff, most reversible; worst hygiene. Dormant provider code that no test exercises tends to rot silently. |
| D. Models page only | Claude cards removed from Models settings; Claude runtimes/providers still selectable and runnable elsewhere. | Essentially unchanged. | Trivial diff; does not achieve a GPT-only product and leaves the riskiest account UX reachable. |

Option B is the credible alternative if model diversity turns out to matter
more than focus: it removes every subscription-OAuth surface (the actual
terms problem) while keeping a defensible Claude. Its honest price is that
Relay keeps paying the second-vendor tax — discovery, defaults, error
copy, capability vocabulary, test fixtures, per-generation model updates —
for a chat provider with no Relay tools. For a pre-shipping product that
has not yet validated its GPT experience, that trade favours A now and B
later if users ask for it.

Whichever option is chosen, two things should *not* be done: silently
falling back from a removed Claude engine to GPT (billing and behaviour
change without consent), and removing the retired-engine vocabulary from
state loading (which would make existing users' history unloadable).

## Risks of pulling Claude (the other direction)

- **Concentrated vendor risk.** GPT-only Relay depends entirely on
  OpenAI's SIWC program, whose own eligibility for Relay is still an open
  release gate (`docs/chatgpt-connection.md` — local isolation verified,
  private-client eligibility unconfirmed) plus plan quotas shared across
  apps. Removing Claude does not remove vendor-terms risk; it
  concentrates it in the vendor Relay has chosen to build on. That is an
  argument for finishing the OpenAI eligibility confirmation before or
  alongside the Claude cut, not for keeping a non-compliant fallback.
- **Losing Claude-preferring users and a strong coding agent.** Some users
  will not follow. The mitigation is timing: pull before there are paying
  users whose workflows break, which is precisely the current moment.
- **Focus benefit cuts both ways.** One vendor halves the QA matrix
  (discovery, streaming, approvals, compaction, model churn) and makes
  every Relay feature — memory, skills, connectors, routines, delegation —
  deep on one runtime instead of adequate on two. That is the actual
  product bet: Relay's differentiation is its workspace, not model
  breadth.

## Suggested sequencing if the decision is to pull

1. **Decide A vs B explicitly** (full excision vs API-key retention). This
   analysis recommends A for v1. Everything below assumes A; B deletes
   only the `claude-code.ts` adapter, the account half of the Anthropic
   provider, and their UI, and keeps `anthropic.ts` with tightened
   key-only semantics (drop the `ANTHROPIC_API_KEY` / `ant auth login`
   ambient resolution so "your own developer key" is literally true).
2. **State tolerance first.** Land the retired-engine handling: load,
   display, and transcript access for `claude-code` / `anthropic` bots,
   queue entries, and role preferences, with send paths refusing clearly
   and pointing at Change-model. Add a migration fixture bot to the
   session tests before touching the unions.
3. **User-facing removal.** Models page cards, agent-creation families,
   runtime lists and readiness, onboarding copy, `createBot` default
   (GPT-or-nothing), mock bridge seeds.
4. **Main-process excision.** Adapters, routing tables, account refresh,
   detection, provider defaults in `store.ts`, capability vocabulary
   (keeping the explicit-"Claude"-request explanation), then the type
   unions, then both `@anthropic-ai/*` dependencies and build externals.
5. **Tests and docs.** Update the 48 stubbing scripts to the GPT-only
   adapter set, retire Claude-specific fixtures deliberately (not by
   letting them fail), and update `README.md`, `docs/model-selection.md`,
   `docs/requirements-agents-skills.md`, and the Models UI copy. Keep
   `CLAUDE.md` instruction-file support and its docs untouched.
6. **Verification.** `npm run typecheck`, `npm run build`,
   `npm run test:models`, `npm run test:sessions`, `npm run test:agents`,
   `npm run test:models-ui`, the new-agent UI test, and a state fixture
   proving a pre-removal profile (Claude bot, queued item, role
   preference, stored provider record) loads with history intact and no
   send path available on the retired engine.

## Bottom line

Claude's subscription terms make Relay's Claude account experiences the
wrong foundation for a product about to ship, and the Claude Code runtime
inherits most of that exposure through the sign-in its users will actually
use. The API-key Claude provider is the only piece standing on clearly
sanctioned ground, and it is also the piece with the least Relay-specific
value. Pull both for v1, preserve users' history and a clean
Change-model path onto GPT, and treat "Claude returns as a BYOK provider"
as a demand-driven post-v1 decision. Before finalizing, confirm the one
thing this analysis cannot: that Relay's OpenAI SIWC eligibility is as
solid as this plan assumes — because after this cut, there is no second
vendor to fall back on.

Sources: Anthropic's [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
and [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
pages (read 2026-11-15); Relay source and docs as cited inline. Terms
change; re-check both pages at decision time.
