# Connecting services to Relay

Open **Connect Apps > Add MCP server**. Give the service a name, choose its transport, and use **Save and test** to discover tools. Under **Agent access**, select the agents that may use it. Saving alone does not start a process or make a connection.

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

This version supports MCP tools over stdio and Streamable HTTP, including text/structured and other MCP tool-result content. Browser OAuth, legacy SSE transport, MCP resource/prompt browsing, server-initiated sampling/elicitation, and direct API-agent tool loops are not implemented. Services requiring browser sign-in cannot yet connect unless they also offer supported token/header authentication.

Verified with real local HTTP/stdio MCP fixtures, Relay's MCP bridge and coordinator approvals, plus isolated Electron UI/encryption/restart tests. No real third-party account or paid agent invocation was used.

Protocol references: [MCP tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools), [MCP transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports). Implementation follows the installed TypeScript SDK APIs.
