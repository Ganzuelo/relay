# Provider-aware image generation

Relay routes every agent image request through one capability registry and one tool,
`generate_image`. Agents no longer pick whichever connector happens to expose an
image tool, and a chat model name is never treated as proof that its runtime can
generate images: every route is declared from actual evidence (a runtime protocol
type, a documented provider API, or a discovered connector tool).

## Capability matrix

| Route | Image generation | Evidence | Live-tested |
|---|---|---|---|
| ChatGPT via Codex runtime (native) | Yes — first-class `imageGeneration` ThreadItem in the app-server protocol; Relay also probes `modelProvider/capabilities/read` per turn and warns when it reports `imageGeneration: false` | `codex app-server generate-ts` on the installed codex-cli 0.166 (`ImageGenerationItem`: base64 `result`, `revisedPrompt`, `failure`) | No (offline item-mapping tests only) |
| OpenAI API (direct integration) | Yes — Images API `images.generate`, default image model `gpt-image-1` (a configured `gpt-image*`/`dall*` default model is honored) | [OpenAI image generation guide](https://developers.openai.com/api/docs/guides/image-generation); installed `openai` SDK `images.generate` | No (fake-client fixtures only) |
| Claude Code runtime / Anthropic API | No — never declared | Anthropic Messages API accepts image input but has no image-generation endpoint | n/a |
| xAI (Grok) / Muse providers | Not declared | No verified image endpoint is wired in Relay | n/a |
| MCP connectors | Declared per discovered tool classified as image generation (`generate_image`, `text_to_image`, …; viewers/searchers excluded) | Relay's own tool discovery for that connection | Fixture MCP server only |

Source-backed means the protocol/API documentation or generated protocol types say
the capability exists. Nothing above was live-tested against a paid provider in
this task, and no paid generation was made.

## Routing policy

Implemented in `src/shared/capabilities.ts` (`resolveCapability`) and executed by
`Coordinator.generateImage`:

1. An explicit provider request wins. "Use ChatGPT to generate…" (or the agent
   passing `provider: 'openai'`) only ever routes to that provider's routes —
   native first, then direct, then its connectors. If none is configured, the
   agent is told the provider is unavailable and given the available fallback to
   explain; it must ask before using another provider. Relay never silently
   substitutes, and never claims the unavailable provider was used.
2. Without an explicit request, image generation exposed natively by the active
   runtime is preferred (today: Codex/ChatGPT). Relay makes no call itself; the
   runtime generates in its own turn and Relay shows the result as a card.
3. If native support is unavailable, a configured direct integration for the
   preferred provider carries it (today: OpenAI API key from Models).
4. Anything else — another provider's direct integration or any connector — is a
   fallback that needs the user's agreement first. `generate_image` returns
   `needs_user_agreement` with candidate route ids; only a follow-up call with
   the agreed `approvedRouteId` executes it.

## Permissions, spending, and duplicates

- Routing bypasses nothing: connector calls still go through the existing
  connector approval and read-only rules; the direct OpenAI call first asks with
  a spending approval naming the service, image model, chat model and prompt;
  denial means zero provider calls and no card.
- Read-only agents cannot generate images at all.
- Credentials stay where they already live (encrypted store for API keys,
  connector credential handling unchanged); prompts never carry credentials.
- Paid calls are single-attempt (`maxRetries: 0` for the direct client, the
  existing no-retry connector call) and an in-flight guard keyed by agent +
  route + prompt refuses a concurrent duplicate with `already_generating`.
  Generation failures surface once; Relay never silently retries a generation.
  (Retrying a *download* into Relay's local copy is unchanged and free.)

## Display and provenance

Generated images keep using Relay's existing image cards: local persistence
under `relay/images`, `relay-image://` display, Download, and the generating /
completed / partial / failed states. Native Codex items now land in the same
cards. Each card records and shows the actual service (e.g. "ChatGPT (Codex)",
"OpenAI API", or the connector name), the image (generation) model, and the
chat model that asked — three distinct values. Tool activity shows the same
split: the `generate_image` result and native "Generated image" activity name
the service and both models.

## Activation

Nothing to migrate. After building, agents on Relay-tool runtimes (Codex,
Claude Code) get the `generate_image` tool and updated instructions
automatically. Direct OpenAI generation activates when an OpenAI API key is
saved in Models; native generation activates with a signed-in ChatGPT/Codex
runtime. Do not restart Relay as part of this change; it takes effect on the
next launch.

## Limitations

- Native Codex generation depends on the installed Codex exposing the
  `imageGeneration` item; the per-turn capability probe warns when it does not,
  and routing then falls back through the normal policy.
- The direct integration generates one image per call (no edits, sizes, or
  batches yet), and only for OpenAI.
- Search and audio have registry kinds reserved but no routes; audio keeps its
  existing connector-card path.
- Connector classification is name/description based; a misleadingly named
  connector tool could be classified wrong, but it still goes through the
  usual approvals and the ask-first fallback rule.

## Verification (offline, zero live vendor calls)

- `npm run test:capabilities` — explicit-provider parsing, the full resolver
  matrix (explicit win, no silent substitution, native > direct > agreed
  fallback, unavailable), connector classification, native item mapping, and
  the routed tool end-to-end: approval denial (0 calls, no card), explicit
  ChatGPT via direct key (1 call, card shows OpenAI API / gpt-image-1 / chat
  model), explicit Claude explained with 0 substituted calls, agreed fallback
  (1 call), provider failure (exactly 1 attempt), missing configuration
  (unavailable), native preference (0 Relay calls), concurrent duplicate
  (1 paid call).
- `npm run test:image` — existing normalization, retrieval boundary, storage,
  card lifecycle, restart recovery, connector approval path: unchanged.
- `npm run test:image-ui` — real Electron window: generating/completed/partial
  cards, service + image model + chat model on the card, Download/Retry,
  reload and full restart from local copies.
- `npm run test:mcp`, `npm run test:audio`, `npm run test:chatgpt`,
  `npm run test:sessions`, `npm run test:agents` — existing connector, runtime
  and coordinator behavior still passes.
- `npm run typecheck` and `npm run build` — clean.
