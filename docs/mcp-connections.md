# Connecting services to Relay

MCP connections are called **Extensions** in the app (account menu › Extensions, plug icon; internally still MCP connections, view id `connectors`). Open **Extensions › Add custom extension**. Give the service a name, choose its transport, and use **Save and test** to discover tools. Under **Agent access**, select the agents that may use it. Saving alone does not start a process or make a connection.

## Suggested services

Extensions lists **Suggested** services (`src/shared/mcpPresets.ts`) with their bundled logos (`src/renderer/assets/connectors`, see its `SOURCES.md`). Each card's **+** button ("Add <service>") opens a guided setup whose main action sits at the upper right of the header, across from the logo and name: **Sign in with <service>** for OAuth services (browser sign-in), **Connect** for token services (after pasting the key in the field below; later **Save and test**) and for public/local ones (later **Test connection**). Signed-in OAuth services show Signed in · Test · Sign out there instead. Connections remember their `presetId`, and added services leave the Suggested list.

To add a suggested service, append an entry to `MCP_PRESETS`:

- `auth: 'oauth'` only if the server advertises dynamic client registration. Check with an unauthenticated POST to the MCP URL: it should return 401, and the authorization server metadata should include `registration_endpoint`. Linear, Notion, Atlassian, Sentry, Vercel, Supabase, Canva, Zapier, monday.com, Intercom, Webflow and PayPal did on 2026-10-13. GitHub, Stripe and Asana did not.
- `auth: 'token'` with `token: { label, header, prefix?, help, optional? }` when the service takes a pasted key (GitHub, Stripe).
- `auth: 'none'` for public servers, or `transport: 'stdio'` with `command`/`args` for local ones.

## Browser sign-in (OAuth)

Choose **Sign in with browser** as the authentication for a remote server (or use a suggested OAuth service). Relay uses the MCP SDK's OAuth client: protected-resource and authorization-server discovery, dynamic client registration, PKCE (S256) and refresh. Relay opens the sign-in page in your default browser and listens once on `http://127.0.0.1:<port>/oauth/callback` for the redirect, checking the state value. The port is reused so the registered redirect stays valid; if it is taken, Relay registers again. Sign-in times out after 5 minutes and can be cancelled.

Client registration and tokens are stored encrypted under `mcp-oauth:<id>` in Relay's secrets and scrubbed from server text. Background use refreshes expired tokens silently but never opens a browser: if the session cannot be refreshed, the connection shows "Sign in required". Only `https:` (or local `http:`) sign-in pages are opened. Sign out drops tokens but keeps the client registration. Changing the server URL or authentication mode, or removing the connection, deletes the session.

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

Codex, Claude Code, ChatGPT-account and Claude-account agents discover assigned tools through Relay's existing MCP endpoint (`list_apps`, `list_app_tools`, `call_app_tool`). Ask the agent to use the connected service normally. Tool calls show a Relay approval card with the service, tool and exact arguments. Decline prevents forwarding the call. Read-only agents can only request tools declared read-only by the server; annotations are not a security guarantee, so these calls still require approval.

Headers and environment values are encrypted using Electron safeStorage in Relay's own profile and omitted from prompts and normal app state. Agent/runtime configuration files are not edited. Removing a connection also removes its agent assignments. Changing app access starts a task continuation, preserving the current checkpoint and recent excerpts. Stop an active agent before changing its connections.

Discovery does not call service tools. Servers connect lazily, share one connection per configured service, and report status/tool counts. Testing after restart reconnects using saved credentials. Calls have a 60-second timeout, discovery requests a 15-second timeout, and connection setup a 15-second timeout. Relay does not retry a tool call after an uncertain failure: check the service before repeating a write. Discovery/results are bounded to 1 MB and 1,000 tools; requests are bounded to 32,000 argument characters.

## Current boundaries

This version supports MCP tools over stdio and Streamable HTTP, with header/token or browser OAuth authentication, including text/structured and other MCP tool-result content. OAuth requires dynamic client registration (no pre-registered client IDs or client-ID metadata documents yet). Legacy SSE transport, MCP resource/prompt browsing, server-initiated sampling/elicitation, and direct API-agent tool loops are not implemented.

Verified with real local HTTP/stdio MCP fixtures, Relay's MCP bridge and coordinator approvals, plus isolated Electron UI/encryption/restart tests. No real third-party account or paid agent invocation was used.

Protocol references: [MCP tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools), [MCP transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports). Implementation follows the installed TypeScript SDK APIs.
