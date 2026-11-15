export interface PluginSkill {
  name: string;
  description: string;
}

export interface PluginDetails {
  summary: string;
  capabilities: string[];
  /** Only skills actually bundled with this integration belong here, not related marketplace recommendations. */
  skills?: PluginSkill[];
  developer: { name: string; url: string; privacyUrl?: string };
}

const details = (summary: string, capabilities: string[], name: string, url: string, privacyUrl?: string): PluginDetails => ({ summary, capabilities, developer: { name, url, ...(privacyUrl ? { privacyUrl } : {}) } });

/** Product-level descriptions; current account permissions and discovered tools determine availability. */
export const PLUGIN_DETAILS: Record<string, PluginDetails> = {
  linear: details('Bring Linear work into your conversations so agents can help track issues, plan projects, and keep your team’s work up to date.',
    ['Find, create, and update issues', 'Work with projects and project updates', 'Review teams and development cycles'], 'Linear', 'https://linear.app', 'https://linear.app/privacy'),
  notion: details('Use your Notion workspace as context for research and writing, and turn conversations into organized pages and database entries.',
    ['Search workspace pages and databases', 'Read and update page content', 'Create and organize workspace content'], 'Notion', 'https://www.notion.com'),
  atlassian: details('Connect work tracked in Jira with knowledge in Confluence to investigate tasks, find team context, and document progress.',
    ['Search and update Jira issues', 'Read and create Confluence content', 'Find information across your Atlassian workspace'], 'Atlassian', 'https://www.atlassian.com', 'https://www.atlassian.com/legal/privacy-policy'),
  sentry: details('Investigate application problems using Sentry’s error reports and performance data, then use that context to guide debugging and issue triage.',
    ['Search errors and investigate issue details', 'Analyze application performance', 'Explore projects and triage issues'], 'Sentry', 'https://sentry.io', 'https://sentry.io/privacy/'),
  vercel: details('Give agents deployment context from Vercel so they can inspect projects, investigate build failures, and understand what is running.',
    ['Find projects and deployments', 'Inspect build and runtime logs', 'Look up Vercel documentation'], 'Vercel', 'https://vercel.com', 'https://vercel.com/legal/privacy-notice'),
  supabase: details('Work with your Supabase backend from a conversation, using database structure, queries, and project tools to build and troubleshoot your app.',
    ['Inspect database tables and run SQL', 'Work with database migrations', 'Manage Edge Functions and inspect project logs'], 'Supabase', 'https://supabase.com', 'https://supabase.com/privacy'),
  canva: details('Find and work with Canva designs and brand assets, helping your agent turn ideas and existing content into visual materials.',
    ['Find designs and inspect their content', 'Create and edit designs', 'Work with brand assets and export designs'], 'Canva', 'https://www.canva.com', 'https://www.canva.com/policies/privacy-policy/'),
  zapier: details('Connect your agent to the apps available through your Zapier account and carry out cross-app tasks using the actions you authorize.',
    ['Find actions across connected apps', 'Read and update app information', 'Carry out tasks spanning multiple services'], 'Zapier', 'https://zapier.com', 'https://zapier.com/privacy'),
  monday: details('Keep work organized in monday.com by giving agents context from your boards, items, and updates.',
    ['Find boards and work items', 'Create and update items', 'Read and post item updates'], 'monday.com', 'https://monday.com', 'https://monday.com/l/privacy/privacy-policy/'),
  intercom: details('Use customer conversations and contact information from Intercom to research support questions and understand customer context.',
    ['Search customer conversations', 'Read conversation details', 'Find contacts and customer information'], 'Intercom', 'https://www.intercom.com', 'https://www.intercom.com/legal/privacy'),
  github: details('Bring repository context, issues, and pull requests into your workflow so agents can investigate code and help coordinate development.',
    ['Explore repositories and source files', 'Search and manage issues', 'Inspect and work with pull requests'], 'GitHub', 'https://github.com', 'https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement'),
  stripe: details('Look up Stripe payment and customer information to understand billing activity and help with payment-related workflows.',
    ['Find customers and payment information', 'Work with invoices and billing data', 'Search Stripe documentation'], 'Stripe', 'https://stripe.com', 'https://stripe.com/privacy'),
  context7: details('Give your agent current library documentation and examples while it writes or reviews code, including context for the versions you use.',
    ['Find a library’s documentation', 'Retrieve relevant API references', 'Look up current code examples'], 'Upstash', 'https://upstash.com'),
  huggingface: details('Explore Hugging Face models, datasets, and Spaces to research machine learning resources and find tools for your projects.',
    ['Search models and datasets', 'Explore Spaces and repository information', 'Look up Hugging Face documentation'], 'Hugging Face', 'https://huggingface.co', 'https://huggingface.co/privacy'),
  'cloudflare-docs': details('Search Cloudflare’s documentation to help your agent understand platform features and find implementation guidance.',
    ['Search Cloudflare developer documentation', 'Find product configuration guidance', 'Look up platform API references'], 'Cloudflare', 'https://www.cloudflare.com', 'https://www.cloudflare.com/privacypolicy/'),
  playwright: details('Let your agent explore and test web pages in a local browser, using page content and interactions to check how your app behaves.',
    ['Navigate pages and inspect their content', 'Click controls and fill in forms', 'Capture screenshots and inspect browser activity'], 'Microsoft', 'https://github.com/microsoft/playwright-mcp', 'https://www.microsoft.com/en-us/privacy/privacystatement'),
  elevenlabs: details('Create and work with audio through ElevenLabs, using voice and speech tools to turn ideas into spoken content and sound.',
    ['Generate speech with available voices', 'Transcribe spoken audio', 'Create sound effects and work with voices'], 'ElevenLabs', 'https://elevenlabs.io', 'https://elevenlabs.io/privacy-policy'),
  cloudflare: details('Work with Cloudflare infrastructure from your conversations, from inspecting account configuration to managing the services behind your apps.',
    ['Find Cloudflare API operations', 'Work with Workers, DNS, and storage', 'Look up Cloudflare developer documentation'], 'Cloudflare', 'https://www.cloudflare.com', 'https://www.cloudflare.com/privacypolicy/'),
  neon: details('Build and investigate Postgres projects on Neon, using database branches and queries to support development workflows.',
    ['Explore projects and database branches', 'Run queries and inspect schema', 'Investigate database performance'], 'Neon', 'https://neon.com'),
  snyk: details('Find security problems in your code, dependencies, infrastructure, and container images, then use the findings to guide fixes.',
    ['Scan source code and dependencies', 'Check infrastructure configuration', 'Find vulnerabilities in container images'], 'Snyk', 'https://snyk.io', 'https://snyk.io/policies/privacy/'),
  'google-maps': details('Use Google Maps data to answer location questions and plan journeys with information about places, routes, weather, and air quality.',
    ['Search places and resolve locations', 'Calculate routes', 'Look up weather and air quality'], 'Google', 'https://developers.google.com/maps', 'https://policies.google.com/privacy'),
  'google-developer-docs': details('Search Google’s official developer documentation so your agent can ground implementation choices in current product guidance.',
    ['Search Google developer documentation', 'Retrieve full documentation pages', 'Get answers grounded in Google documentation'], 'Google', 'https://developers.google.com/knowledge', 'https://policies.google.com/privacy'),
  firebase: details('Build and manage Firebase-backed apps using project information, authentication tools, and database operations from the Firebase CLI.',
    ['Explore Firebase projects and apps', 'Work with authentication users and data', 'Inspect and validate security rules'], 'Google', 'https://firebase.google.com', 'https://policies.google.com/privacy'),
  mongodb: details('Explore a MongoDB database and answer questions about its collections and documents. This integration starts in read-only mode.',
    ['Inspect collections and database structure', 'Query documents and aggregate results', 'Investigate indexes and query behavior'], 'MongoDB', 'https://www.mongodb.com', 'https://www.mongodb.com/legal/privacy/privacy-policy'),
  'brave-search': details('Search the web through Brave to research topics, find recent coverage, and discover relevant pages, images, and videos.',
    ['Search web pages and news', 'Find images and videos', 'Research local places and businesses'], 'Brave', 'https://brave.com/search/api'),
  firecrawl: details('Turn websites into useful research material by searching, scraping, and extracting content your agent can work with.',
    ['Search the web and scrape pages', 'Parse documents and extract content', 'Crawl websites with an authenticated account'], 'Firecrawl', 'https://www.firecrawl.dev', 'https://www.firecrawl.dev/privacy-policy'),
  tavily: details('Research questions using web search and content extraction, then gather relevant material from pages and websites.',
    ['Search the web for relevant sources', 'Extract content from web pages', 'Crawl websites and research topics'], 'Tavily', 'https://www.tavily.com', 'https://tavily.com/privacy'),
  todoist: details('Turn conversations into organized tasks and keep track of work in Todoist with project and reminder context.',
    ['Find and organize tasks', 'Create and update tasks', 'Work with projects and due dates'], 'Doist', 'https://doist.com', 'https://www.todoist.com/privacy'),
};
