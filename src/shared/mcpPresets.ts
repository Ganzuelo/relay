// Suggested services shown in Connectors. Each opens the MCP editor pre-filled; the user only signs in or pastes a token.
// OAuth entries were checked (2026-10-13) to advertise dynamic client registration; Relay's browser sign-in needs that
// or a client-ID metadata document (see CLIENT_METADATA_URL in src/main/mcpOAuth.ts).
// Services whose OAuth needs a pre-registered app (GitHub, Stripe) use a pasted token instead.

import { PLUGIN_DETAILS, type PluginDetails } from './pluginDetails';

export interface McpPreset {
  id: string;
  name: string;
  description: string;
  /** Monogram tile, shown only if the renderer has no bundled logo for this preset (src/renderer/assets/connectors). */
  mark: { text: string; bg: string; fg: string };
  transport: 'http' | 'stdio';
  url?: string;
  command?: string;
  args?: string[];
  auth: 'oauth' | 'token' | 'none';
  /** `auth: 'token'`: how the pasted token is sent. `header` is the HTTP header, or the environment variable for stdio presets. */
  token?: { label: string; header: string; prefix?: string; help: string; optional?: boolean };
  docsUrl: string;
  /** Service-specific prerequisites shown during setup (for example CLI authentication). */
  setupHint?: string;
  details?: PluginDetails;
}

const PRESETS: McpPreset[] = [
  { id: 'linear', name: 'Linear', description: 'Issues, projects and cycles', mark: { text: 'L', bg: '#5e6ad2', fg: '#fff' },
    transport: 'http', url: 'https://mcp.linear.app/mcp', auth: 'oauth', docsUrl: 'https://linear.app/docs/mcp' },
  { id: 'notion', name: 'Notion', description: 'Pages, databases and search', mark: { text: 'N', bg: '#f5f5f5', fg: '#121212' },
    transport: 'http', url: 'https://mcp.notion.com/mcp', auth: 'oauth', docsUrl: 'https://developers.notion.com/docs/mcp' },
  { id: 'atlassian', name: 'Atlassian', description: 'Jira issues and Confluence pages', mark: { text: 'A', bg: '#1868db', fg: '#fff' },
    transport: 'http', url: 'https://mcp.atlassian.com/v1/mcp', auth: 'oauth', docsUrl: 'https://support.atlassian.com/rovo/docs/getting-started-with-the-atlassian-remote-mcp-server/' },
  { id: 'sentry', name: 'Sentry', description: 'Errors, issues and releases', mark: { text: 'S', bg: '#362d59', fg: '#fff' },
    transport: 'http', url: 'https://mcp.sentry.dev/mcp', auth: 'oauth', docsUrl: 'https://docs.sentry.io/product/sentry-mcp/' },
  { id: 'vercel', name: 'Vercel', description: 'Projects, deployments and logs', mark: { text: '▲', bg: '#000', fg: '#fff' },
    transport: 'http', url: 'https://mcp.vercel.com', auth: 'oauth', docsUrl: 'https://vercel.com/docs/mcp/vercel-mcp' },
  { id: 'supabase', name: 'Supabase', description: 'Databases and edge functions', mark: { text: 'S', bg: '#3ecf8e', fg: '#121212' },
    transport: 'http', url: 'https://mcp.supabase.com/mcp', auth: 'oauth', docsUrl: 'https://supabase.com/docs/guides/getting-started/mcp' },
  { id: 'canva', name: 'Canva', description: 'Designs and brand assets', mark: { text: 'C', bg: '#7d2ae8', fg: '#fff' },
    transport: 'http', url: 'https://mcp.canva.com/mcp', auth: 'oauth', docsUrl: 'https://www.canva.dev/docs/connect/canva-mcp-server-setup/' },
  { id: 'zapier', name: 'Zapier', description: 'Actions across thousands of apps', mark: { text: 'Z', bg: '#ff4f00', fg: '#fff' },
    transport: 'http', url: 'https://mcp.zapier.com/api/mcp/mcp', auth: 'oauth', docsUrl: 'https://zapier.com/mcp' },
  { id: 'monday', name: 'monday.com', description: 'Boards, items and updates', mark: { text: 'm', bg: '#ff3d57', fg: '#fff' },
    transport: 'http', url: 'https://mcp.monday.com/mcp', auth: 'oauth', docsUrl: 'https://developer.monday.com/apps/docs/mondaycom-mcp-integration' },
  { id: 'intercom', name: 'Intercom', description: 'Conversations and contacts', mark: { text: 'I', bg: '#0057ff', fg: '#fff' },
    transport: 'http', url: 'https://mcp.intercom.com/mcp', auth: 'oauth', docsUrl: 'https://developers.intercom.com/docs/guides/mcp' },
  { id: 'github', name: 'GitHub', description: 'Repos, issues and pull requests', mark: { text: 'G', bg: '#f5f5f5', fg: '#121212' },
    transport: 'http', url: 'https://api.githubcopilot.com/mcp/', auth: 'token', docsUrl: 'https://github.com/github/github-mcp-server',
    token: { label: 'Personal access token', header: 'Authorization', prefix: 'Bearer ', help: 'Create a fine-grained token in GitHub > Settings > Developer settings, with access only to the repositories agents should use.' } },
  { id: 'stripe', name: 'Stripe', description: 'Customers, payments and invoices', mark: { text: 'S', bg: '#635bff', fg: '#fff' },
    transport: 'http', url: 'https://mcp.stripe.com', auth: 'token', docsUrl: 'https://docs.stripe.com/mcp',
    token: { label: 'Restricted API key', header: 'Authorization', prefix: 'Bearer ', help: 'Use a restricted key (rk_…) with only the permissions agents need. Prefer a test-mode key first.' } },
  { id: 'context7', name: 'Context7', description: 'Up-to-date library documentation', mark: { text: 'C7', bg: '#10b981', fg: '#fff' },
    transport: 'http', url: 'https://mcp.context7.com/mcp', auth: 'token', docsUrl: 'https://context7.com',
    token: { label: 'API key', header: 'CONTEXT7_API_KEY', optional: true, help: 'Optional. Works without a key; a free key raises rate limits.' } },
  { id: 'huggingface', name: 'Hugging Face', description: 'Models, datasets and Spaces', mark: { text: 'HF', bg: '#ffd21e', fg: '#121212' },
    transport: 'http', url: 'https://huggingface.co/mcp', auth: 'token', docsUrl: 'https://huggingface.co/settings/mcp',
    token: { label: 'Access token', header: 'Authorization', prefix: 'Bearer ', optional: true, help: 'Optional. Without a token only public tools are available.' } },
  { id: 'cloudflare-docs', name: 'Cloudflare Docs', description: 'Search Cloudflare documentation', mark: { text: 'CF', bg: '#f38020', fg: '#fff' },
    transport: 'http', url: 'https://docs.mcp.cloudflare.com/mcp', auth: 'none', docsUrl: 'https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/' },
  { id: 'playwright', name: 'Playwright', description: 'Browse and test web pages locally', mark: { text: 'P', bg: '#2ead33', fg: '#fff' },
    transport: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'], auth: 'none', docsUrl: 'https://github.com/microsoft/playwright-mcp' },
  // No dynamic client registration; signs in with Relay's client-ID metadata document (checked 2026-10-28). The US host,
  // not api.elevenlabs.io: that is the resource its OAuth metadata names, and the SDK rejects a mismatch.
  { id: 'elevenlabs', name: 'ElevenLabs', description: 'Voices, speech and sound effects', mark: { text: 'XI', bg: '#000', fg: '#fff' },
    transport: 'http', url: 'https://api.us.elevenlabs.io/v1/mcp', auth: 'oauth', docsUrl: 'https://github.com/elevenlabs/elevenlabs-mcp' },
  // Added from publisher documentation on 2026-11-14. See docs/mcp-catalog.md for sources and prerequisites.
  { id: 'cloudflare', name: 'Cloudflare', description: 'Workers, DNS, storage and security', mark: { text: 'CF', bg: '#f38020', fg: '#121212' },
    transport: 'http', url: 'https://mcp.cloudflare.com/mcp', auth: 'oauth', docsUrl: 'https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/' },
  { id: 'neon', name: 'Neon', description: 'Postgres databases, branches and queries', mark: { text: 'N', bg: '#00e599', fg: '#121212' },
    transport: 'http', url: 'https://mcp.neon.tech/mcp', auth: 'oauth', docsUrl: 'https://neon.com/docs/ai/neon-mcp-server' },
  { id: 'snyk', name: 'Snyk', description: 'Scan code, dependencies and containers', mark: { text: 'S', bg: '#4c4a73', fg: '#fff' },
    transport: 'stdio', command: 'npx', args: ['-y', 'snyk@latest', 'mcp', '-t', 'stdio'], auth: 'token', docsUrl: 'https://snyk.io/articles/snyk-mcp-cheat-sheet/',
    token: { label: 'Snyk API token', header: 'SNYK_TOKEN', optional: true, help: 'Paste an API token from your Snyk account, or leave blank to use existing Snyk CLI credentials and the snyk_auth tool.' },
    setupHint: 'Runs the Snyk CLI locally through npx. Use your saved CLI sign-in, paste an API token below, or ask your agent to run snyk_auth to sign in before scanning.' },
  { id: 'google-maps', name: 'Google Maps', description: 'Places, routes, weather and air quality', mark: { text: 'G', bg: '#e8f0fe', fg: '#174ea6' },
    transport: 'http', url: 'https://mapstools.googleapis.com/mcp', auth: 'token', docsUrl: 'https://developers.google.com/maps/ai/maps-experience-agent-tools',
    token: { label: 'Google Maps API key', header: 'X-Goog-Api-Key', help: 'Enable Maps Experience agent tools in your Google Cloud project and configure billing. Use an API key restricted to that service.' } },
  { id: 'google-developer-docs', name: 'Google Developer Docs', description: 'Search official Google developer documentation', mark: { text: 'G', bg: '#e8f0fe', fg: '#174ea6' },
    transport: 'http', url: 'https://developerknowledge.googleapis.com/mcp', auth: 'token', docsUrl: 'https://developers.google.com/knowledge/mcp',
    token: { label: 'Google Cloud API key', header: 'X-Goog-Api-Key', help: 'Enable the Developer Knowledge API in your Google Cloud project, then create an API key restricted to that API.' } },
  { id: 'firebase', name: 'Firebase', description: 'Projects, authentication, databases and hosting', mark: { text: 'F', bg: '#ffca28', fg: '#121212' },
    transport: 'stdio', command: 'npx', args: ['-y', 'firebase-tools@latest', 'mcp'], auth: 'none', docsUrl: 'https://firebase.google.com/docs/ai-assistance/mcp-server',
    setupHint: 'Runs the Firebase CLI locally through npx using your Firebase CLI credentials. Sign in first with npx firebase-tools@latest login, or ask your agent to use the Firebase login tool. Select your project directory through the server tools.' },
  { id: 'mongodb', name: 'MongoDB', description: 'Query databases and inspect collections', mark: { text: 'M', bg: '#00684a', fg: '#fff' },
    transport: 'stdio', command: 'npx', args: ['-y', 'mongodb-mcp-server@latest', '--readOnly'], auth: 'token', docsUrl: 'https://github.com/mongodb-js/mongodb-mcp-server',
    token: { label: 'MongoDB connection string', header: 'MDB_MCP_CONNECTION_STRING', help: 'Paste your mongodb:// or mongodb+srv:// connection string. It is stored encrypted and passed through the server environment. This preset uses read-only mode.' } },
  { id: 'brave-search', name: 'Brave Search', description: 'Search websites, news, images and videos', mark: { text: 'B', bg: '#fb542b', fg: '#121212' },
    transport: 'stdio', command: 'npx', args: ['-y', '@brave/brave-search-mcp-server@latest', '--transport', 'stdio'], auth: 'token', docsUrl: 'https://github.com/brave/brave-search-mcp-server',
    token: { label: 'Brave Search API key', header: 'BRAVE_API_KEY', help: 'Create a Brave Search API subscription and copy its API key from the Brave Search API dashboard.' } },
  { id: 'firecrawl', name: 'Firecrawl', description: 'Search, scrape and crawl websites', mark: { text: 'FC', bg: '#ff6b35', fg: '#121212' },
    transport: 'http', url: 'https://mcp.firecrawl.dev/v2/mcp', auth: 'token', docsUrl: 'https://docs.firecrawl.dev/mcp-server',
    token: { label: 'Firecrawl API key', header: 'Authorization', prefix: 'Bearer ', optional: true, help: 'An API key unlocks your team plan. Leave blank to try the rate-limited keyless search, scrape, and parse tools.' } },
  { id: 'tavily', name: 'Tavily', description: 'Web search, extraction and research', mark: { text: 'T', bg: '#e7e5ff', fg: '#393478' },
    transport: 'http', url: 'https://mcp.tavily.com/mcp/', auth: 'oauth', docsUrl: 'https://docs.tavily.com/documentation/mcp' },
  { id: 'todoist', name: 'Todoist', description: 'Tasks, projects and reminders', mark: { text: 'T', bg: '#e44332', fg: '#fff' },
    transport: 'http', url: 'https://ai.todoist.net/mcp', auth: 'oauth', docsUrl: 'https://github.com/todoist/todoist-mcp' },
];

export const MCP_PRESETS: McpPreset[] = PRESETS.map(preset => ({ ...preset, details: PLUGIN_DETAILS[preset.id] }));
