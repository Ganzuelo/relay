# Agent model selection

The Details panel's Model dropdown reads the catalog for the selected runtime and connection when opened. Default clears the agent override and uses the existing runtime/provider default. Selecting a model saves immediately. Switching runtimes clears the previous model unless the update explicitly supplies a replacement. Changing the model uses Relay's existing task continuation behavior.

Discovery follows run routing:

- Codex and OpenAI with ChatGPT sign-in: the shared Codex app-server's `model/list`, including cursor pagination and excluding hidden models.
- Claude Code and Claude with account sign-in: Claude Agent SDK `supportedModels()` on an idle, nonpersistent query. No prompt is yielded; the query closes after discovery.
- API-key connections: the existing provider adapter's models endpoint, with SDK pagination where supported. Keys stay in the main process.
- Grok and Muse remain Coming soon.

The dropdown uses vendor display names, recognizes Claude's resolved model IDs, preserves saved IDs absent from the current list, scrolls long catalogs, and supports keyboard navigation. Loading and discovery errors are visible; Retry reloads. Changing agents or connection settings remounts the selector and discards stale responses. Discovery does not change provider connection status or create a Relay task/session. Catalog visibility does not guarantee a subsequent inference request succeeds; vendor access is enforced by the runtime.

Implementation: `ModelSelect.tsx`, `Coordinator.listModels`, adapter `listModels`, preload bridge, and shared `RuntimeModel`/`ModelListResult` types. Protocol verified with the installed `codex app-server generate-ts` and [official Codex documentation](https://learn.chatgpt.com/docs/app-server#list-models-modellist).

Verification:

- `npm run typecheck` and `npm run build`.
- `npm run test:models`: offline routing, duplicate handling, no state mutation, errors, coming-soon/invalid runtime handling, and runtime-switch model clearing.
- `npm run test:models-ui`: isolated Electron profile with a loopback API catalog; dropdown, saved model, keyboard, persistence, Default, error and retry.
- `node scripts/test-models-ui.cjs --native`: also reads native Codex/Claude catalogs; metadata only, no vendor prompts.
- Existing role, session and agent regressions pass. Roles/Sessions Electron test mocks now include the `protocol` export required by existing Intelligent UI code.

Screenshot and report: `../captures/models-dropdown.png`, `../captures/models-verification.json`.
