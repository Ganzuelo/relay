# Agent model selection

The Details panel shows the agent's runtime and model as read-only text ("Codex · Default") with a **Change…** button. The Change model dialog holds a draft runtime and model; its Model dropdown reads the catalog for the draft runtime and connection. Default clears the agent override and uses the runtime/provider default. Nothing is saved until **Switch**. Switching runtimes clears the previous model unless the update explicitly supplies a replacement.

**A switch is a clean break for the conversation, not for the agent.** The agent's setup (role, instructions, skills, memories, agent notes, connectors, project workspace) carries over unchanged. The new task starts from the editable checkpoint only: no transcript excerpts, because the old model's words (for example "I'm Codex, based on GPT-6") would otherwise read as the new model's own. "Engine" means runtime, model, provider sign-in mode and, for Default, the provider default model (`engineOf` in `src/main/sessions.ts`); a provider switching between account and API key counts too. Reopening a task that ran on another engine continues it on the current one, again from its checkpoint only. Other configuration changes (instructions, role, permissions, folder, connectors) keep carrying recent excerpts, now labeled by speaker ("User:", the agent's name) instead of "assistant:". Every run's instructions say which engine it is on and, after a switch, that earlier claims about its identity no longer apply.

Roles: a role's preferred runtime/model applies only when creating an agent. Assigning a role to an existing agent leaves its engine alone and posts a chat note suggesting the role's engine, which the user can apply through Change model.

Discovery follows run routing:

- Codex and OpenAI with ChatGPT sign-in: the shared Codex app-server's `model/list`, including cursor pagination and excluding hidden models.
- Claude Code and Claude with account sign-in: Claude Agent SDK `supportedModels()` on an idle, nonpersistent query. No prompt is yielded; the query closes after discovery.
- API-key connections: the existing provider adapter's models endpoint, with SDK pagination where supported. Keys stay in the main process.
- Grok and Muse remain Coming soon.

The dropdown uses vendor display names, recognizes Claude's resolved model IDs, preserves saved IDs absent from the current list, scrolls long catalogs, and supports keyboard navigation. Loading and discovery errors are visible; Retry reloads. Changing agents or connection settings remounts the selector and discards stale responses. Discovery does not change provider connection status or create a Relay task/session. Catalog visibility does not guarantee a subsequent inference request succeeds; vendor access is enforced by the runtime.

Implementation: `ModelSelect.tsx`, `Coordinator.listModels`, adapter `listModels`, preload bridge, and shared `RuntimeModel`/`ModelListResult` types. Protocol verified with the installed `codex app-server generate-ts` and [official Codex documentation](https://learn.chatgpt.com/docs/app-server#list-models-modellist).

Verification:

- `npm run typecheck` and `npm run build`.
- `npm run test:sessions`: engine switches carry only the checkpoint, excerpts are speaker-labeled, runs get engine instructions, reopening an old-engine task continues fresh.
- `npm run test:models`: offline routing, duplicate handling, no state mutation, errors, coming-soon/invalid runtime handling, and runtime-switch model clearing.
- `npm run test:models-ui`: isolated Electron profile with a loopback API catalog; model read-only in the panel, Change model dialog (Switch applies), dropdown, saved model, keyboard, persistence, Default, error and retry.
- `node scripts/test-models-ui.cjs --native`: also reads native Codex/Claude catalogs; metadata only, no vendor prompts.
- Existing role, session and agent regressions pass. Roles/Sessions Electron test mocks now include the `protocol` export required by existing Intelligent UI code.

Screenshot and report: `../captures/models-dropdown.png`, `../captures/models-verification.json`.
