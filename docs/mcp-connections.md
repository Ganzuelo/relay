# Connecting services to Relay

MCP connections are called **Extensions** in the old app (Settings › Extensions, plug icon; internally still MCP connections, view id `connectors`) and **Plugins** in the new renderer (`src/app/features/plugins`: list, detail at `plugins/<id>`, Add at `plugins/new` with suggested services and a custom form at `plugins/custom`). Open **Extensions › Add custom extension** (or **Plugins › Add a plugin**). Give the service a name, choose its transport, and use **Save and test** to discover tools. Under **Agent access**, select the agents that may use it. Saving alone does not start a process or make a connection. A remote project's backing SSH connection never appears in Plugins; it is managed from that project (see [SSH servers](#ssh-servers)).

## Suggested services

Extensions lists **Suggested** services (`src/shared/mcpPresets.ts`) with their bundled logos (`src/renderer/assets/connectors`, see its `SOURCES.md`). Each card's **+** button ("Add <service>") opens a guided setup whose main action sits at the upper right of the header, across from the logo and name: **Sign in with <service>** for OAuth services (browser sign-in), **Connect** for token services (after pasting the key in the field below; later **Save and test**) and for public/local ones (later **Test connection**). Signed-in OAuth services show Signed in · Test · Sign out there instead. Connections remember their `presetId`, and added services leave the Suggested list.

To add a suggested service, append an entry to `MCP_PRESETS`:

- `auth: 'oauth'` only if the server advertises dynamic client registration. Check with an unauthenticated POST to the MCP URL: it should return 401, and the authorization server metadata should include `registration_endpoint`. Linear, Notion, Atlassian, Sentry, Vercel, Supabase, Canva, Zapier, monday.com, Intercom, Webflow and PayPal did on 2026-10-13. GitHub, Stripe and Asana did not.
- `auth: 'token'` with `token: { label, header, prefix?, help, optional? }` when the service takes a pasted key (GitHub, Stripe).
- `auth: 'none'` for public servers, or `transport: 'stdio'` with `command`/`args` for local ones.

## Browser sign-in (OAuth)

Choose **Sign in with browser** as the authentication for a remote server (or use a suggested OAuth service). Relay uses the MCP SDK's OAuth client: protected-resource and authorization-server discovery, client identification, PKCE (S256) and refresh. Servers that advertise `client_id_metadata_document_supported` get Relay's client-ID metadata document URL as the client ID (SEP-991; the document is `oauth/client-metadata.json` in the `Ganzuelo/relay-marketing` repo, served at relay.zpln.io, set by `CLIENT_METADATA_URL` in `src/main/mcpOAuth.ts`); others use dynamic client registration. The document lists the redirect without a port, relying on servers to accept any loopback port as RFC 8252 §7.3 requires. Relay opens the sign-in page in your default browser and listens once on `http://127.0.0.1:<port>/oauth/callback` for the redirect, checking the state value. The port is reused so the registered redirect stays valid; if it is taken, Relay registers again. Sign-in times out after 5 minutes and can be cancelled.

Client registration and tokens are stored encrypted under `mcp-oauth:<id>` in Relay's secrets and scrubbed from server text. Sign-in requests `offline_access` when the authorization server advertises it, even when the protected-resource metadata does not (Vercel), so the server issues a refresh token. Relay records access-token expiry with the session; an expired session without a refresh token reads as signed out, not signed in. Background use refreshes expired tokens silently but never opens a browser: if the session cannot be refreshed, the connection shows "Sign in required". Only `https:` (or local `http:`) sign-in pages are opened. Sign out drops tokens but keeps the client registration. Changing the server URL or authentication mode, or removing the connection, deletes the session. A client registered before `offline_access` was requested registers again on the next sign-in.

## Remote HTTP

Use the service's Streamable HTTP MCP endpoint (normally ending in `/mcp`). Use HTTPS; HTTP is allowed for localhost testing. Enter authentication in the Headers JSON field, for example:

```json
{"Authorization":"Bearer YOUR_SERVICE_TOKEN"}
```

Other API-key headers work too when required by the service. Relay does not return saved headers to the editor; blank keeps them. Select Replace saved credentials and leave the field empty to remove them. URLs containing credentials, query parameters or fragments are rejected; token-in-URL endpoints are not supported.

## Local command

Enter an executable such as `node`, `npx`, or the installed server executable. Enter arguments as a JSON array of strings, not a shell command. Set a working folder if required. Follow the service's own installation instructions; Relay does not install a server when you save its settings.

```json
["C:\\path\\to\\server.mjs"]
```

Environment variables use a JSON object:

```json
{"SERVICE_TOKEN":"YOUR_SERVICE_TOKEN"}
```

Testing or first use starts that executable under your account. Put secrets in Environment variables, not command arguments. Local servers inherit the MCP SDK's restricted default environment plus these values. Relay closes its child servers when a connection is changed, disabled, removed, or Relay exits.

## Using a connection

### SSH servers

SSH belongs to **Projects**, rather than the Extensions setup. Save SSH connections in **Settings › SSH** (or with **Add remote** in Create project's location menu): a display name, the hostname (`host`, `user@host`, an IP address or a local SSH config alias), an optional port, and **No Auth** (your SSH agent or default keys) or **Identity** (a key file on this computer, such as `~/.ssh/id_ed25519`). Then pick the connection under **Remote devices** in Create project and choose an absolute remote folder, such as `/srv/app` (**Browse…** lists folders on the server). Each project keeps its own copy of the connection.

Relay saves metadata only; private keys and passwords are never imported. OpenSSH must be installed locally. Encrypted keys must already be unlocked in your SSH agent. The first time Relay connects to a new server, it shows the server's key fingerprint and asks you to confirm it; only the confirmed key is written to `known_hosts`. A changed key is still refused: resolve it in a terminal.

**Create project** does not run commands on the server. On the project page, **Test connection** connects and runs `true` in the selected remote folder on the POSIX host. Select agents under **Agent access** there. Assigned agents discover `ssh_exec` using `list_app_tools`, then call it through `call_app_tool` with `command`, optional literal remote `cwd`, and optional `timeoutMs` (1–300 seconds, default 60). Commands default to the project's remote folder. Discovery itself never contacts the SSH server. Every command requires approval, including for Auto agents; arbitrary shell execution is unavailable to read-only agents and cannot receive an Always allow grant. The underlying connection is hidden from Extensions and is removed with the project.

Each command gets an independent remote shell, with stdout, stderr, exit code and a truncation flag returned to the agent. Output is capped at 256 KiB combined while remaining output is drained. Agent interruption, timeout and Relay shutdown terminate the local SSH client. Remote processes may continue after disconnection: commands are never retried automatically. Connection edits/removal are blocked while an SSH operation is active.

Relay uses local OpenSSH configuration (including aliases and configured jump hosts) with batch authentication, strict host-key checking, no agent/X11 forwarding, no configured port forwarding or local commands, and no shared multiplexed connection. The SSH process receives a limited local environment including the SSH-agent socket and OS paths, excluding app/provider tokens. Local SSH configuration remains trusted local configuration. This phase supports remote commands only; remote file browsing/editing and remote agent runtimes are future work.

### MCP services

Codex, Claude Code, ChatGPT-account and Claude-account agents discover assigned tools through Relay's existing MCP endpoint (`list_apps`, `list_app_tools`, `call_app_tool`). Discovery accepts up to 4 MB of tool metadata per server; when a listing exceeds 64 KB (ElevenLabs, for example), `list_app_tools` returns names and descriptions only and the agent passes `tool` to fetch one input schema. Ask the agent to use the connected service normally. Tool calls show a Relay approval card with the service, tool and exact arguments. Decline prevents forwarding the call. Read-only agents can only request tools declared read-only by the server; annotations are not a security guarantee, so these calls still require approval.

Headers and environment values are encrypted using Electron safeStorage in Relay's own profile and omitted from prompts and normal app state. Agent/runtime configuration files are not edited. Removing a connection also removes its agent assignments. Changing app access keeps the current task and visible transcript. The next turn starts a fresh runtime thread using the task checkpoint and recent excerpts so updated tools and instructions take effect. Stop an active agent before changing its connections.

Discovery does not call service tools. Servers connect lazily, share one connection per configured service, and report status/tool counts. Testing after restart reconnects using saved credentials. Calls have a 60-second timeout, discovery requests a 15-second timeout, and connection setup a 15-second timeout. Relay does not retry a tool call after an uncertain failure: check the service before repeating a write. Discovery/results are bounded to 1 MB and 1,000 tools; requests are bounded to 32,000 argument characters.

## Current boundaries

This version supports MCP tools over stdio and Streamable HTTP, with header/token or browser OAuth authentication, including text/structured and other MCP tool-result content. OAuth requires dynamic client registration or a client-ID metadata document; pre-registered client IDs are not supported. Legacy SSE transport, MCP resource/prompt browsing, server-initiated sampling/elicitation, and direct API-agent tool loops are not implemented.

Verified with real local HTTP/stdio MCP fixtures, Relay's MCP bridge and coordinator approvals, plus isolated Electron UI/encryption/restart tests. No real third-party account or paid agent invocation was used.

Protocol references: [MCP tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools), [MCP transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports). Implementation follows the installed TypeScript SDK APIs.

## Plugin marketplace sources

The Plugins page and Add a plugin catalog have an **Add marketplace** action. Its modal accepts a GitHub `owner/repository` or an HTTPS/SSH Git URL, a Git ref (default `main`), and optional sparse directory paths, one per line. Blank sparse paths load the full repository; `.claude-plugin` is always included when sparse checkout is used.

Relay fetches the selected branch, tag, or commit and reads `.claude-plugin/marketplace.json`. A catalog needs a marketplace name, owner name, and a plugins array with unique plugin names and sources. The saved source includes its selected ref, sparse paths, resolved commit, and catalog metadata. Sources survive app restarts and can be edited, rechecked, or removed under **Marketplaces**. A failed check preserves the existing source and keeps the modal open for correction.

This registers a catalog source; it does not install or execute catalog plugins. The current MCP plugin installation flow remains separate. Private repositories use existing Git credentials without prompting inside Relay.
