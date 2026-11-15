# MCP plugin catalog

Relay's built-in catalog lives in `src/shared/mcpPresets.ts`. The Plugins page and Add a plugin page use the same catalog, search, app icons, and installed state. Available services have a plus button; installed services have an action menu. Saved custom connections and additional installations remain visible in both views. **All plugins** counts catalog entries plus those extra connections; Enabled and Disabled count saved connections only.

The catalog contains 28 services. Supabase and Sentry were already included. The following 11 entries were added after checking publisher documentation on November 14, 2026:

| Service | Connection | Publisher reference and setup |
| --- | --- | --- |
| Cloudflare | Remote HTTP, browser OAuth | [Cloudflare MCP](https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/); `https://mcp.cloudflare.com/mcp`, account tools in addition to the existing public Cloudflare Docs connector. |
| Neon | Remote HTTP, browser OAuth | [Neon MCP](https://neon.com/docs/ai/neon-mcp-server); `https://mcp.neon.tech/mcp`. |
| Snyk | Local stdio | [Snyk setup](https://snyk.io/articles/snyk-mcp-cheat-sheet/), [publisher credential configuration](https://github.com/snyk/agentic-integration-wrappers/blob/main/manifest.json); `npx -y snyk@latest mcp -t stdio`, optional encrypted `SNYK_TOKEN`, or CLI sign-in via `snyk_auth`. |
| Google Maps | Remote HTTP, API key | [Maps Experience agent tools](https://developers.google.com/maps/ai/maps-experience-agent-tools); `https://mapstools.googleapis.com/mcp`, key in `X-Goog-Api-Key`, service activation and billing required. |
| Google Developer Docs | Remote HTTP, API key | [Developer Knowledge](https://developers.google.com/knowledge/mcp); `https://developerknowledge.googleapis.com/mcp`, key in `X-Goog-Api-Key`, Developer Knowledge API enabled. |
| Firebase | Local stdio | [Firebase MCP](https://firebase.google.com/docs/ai-assistance/mcp-server); `npx -y firebase-tools@latest mcp`, Firebase CLI account credentials or `firebase_login` tool. |
| MongoDB | Local stdio, connection string | [MongoDB MCP](https://github.com/mongodb-js/mongodb-mcp-server); `npx -y mongodb-mcp-server@latest --readOnly`, encrypted connection string in `MDB_MCP_CONNECTION_STRING`. |
| Brave Search | Local stdio, API key | [Brave MCP](https://github.com/brave/brave-search-mcp-server); `npx -y @brave/brave-search-mcp-server@latest --transport stdio`, encrypted `BRAVE_API_KEY`. |
| Firecrawl | Remote HTTP, optional API key | [Firecrawl MCP](https://docs.firecrawl.dev/mcp-server), [publisher server configuration](https://github.com/firecrawl/firecrawl-mcp-server); `https://mcp.firecrawl.dev/v2/mcp`, optional `Authorization: Bearer` key. Keyless access exposes limited, rate-limited tools. |
| Tavily | Remote HTTP, browser OAuth | [Tavily MCP](https://docs.tavily.com/documentation/mcp); `https://mcp.tavily.com/mcp/`. |
| Todoist | Remote HTTP, browser OAuth | [Todoist MCP](https://github.com/todoist/todoist-mcp); `https://ai.todoist.net/mcp`. |

Read-only OAuth metadata discovery against Cloudflare, Neon, Tavily, and Todoist confirmed that all four advertise dynamic client registration and client-ID metadata document support. No account sign-in, tool invocation, or paid request was performed. Tests exercise Relay's setup and credential wiring using fixtures; live account functionality still depends on service permissions, plans, and successful user sign-in.

Google Gmail, Drive, Calendar, Docs, Sheets, and Slides are intentionally deferred. Their [official Workspace MCP setup](https://developers.google.com/workspace/guides/configure-mcp-servers) requires Developer Preview access and pre-registered OAuth client credentials, which Relay's current generic MCP sign-in does not accept. The Google Developer Docs and Maps presets use API keys; Firebase uses its own CLI sign-in.

Logos ship locally with Relay. See `src/renderer/assets/connectors/SOURCES.md` for attribution.

## Plugin detail pages

`src/shared/pluginDetails.ts` contains a usage summary, capability descriptions, and developer identity for every built-in preset, informed by each service's linked documentation. Both available and installed plugin pages show the summary, **Capabilities**, optional **Skills**, and **Developer information**, in that order. Connection settings, agent access, and discovered tool schemas remain available below those sections.

The Skills section appears only when the integration supplies a nonempty list of bundled skills. The current built-in MCP presets do not bundle Relay skills, and related marketplace skills are not presented as included. Custom connections describe capabilities using discovered tools and explicitly state when developer information has not been supplied.
