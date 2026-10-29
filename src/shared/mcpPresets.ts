// Suggested services shown in Connectors. Each opens the MCP editor pre-filled; the user only signs in or pastes a token.
// OAuth entries were checked (2026-10-13) to advertise dynamic client registration; Relay's browser sign-in needs that
// or a client-ID metadata document (see CLIENT_METADATA_URL in src/main/mcpOAuth.ts).
// Services whose OAuth needs a pre-registered app (GitHub, Stripe) use a pasted token instead.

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
}

export const MCP_PRESETS: McpPreset[] = [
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
];
