# Connector logos

Brand logos for the suggested connectors in `src/shared/mcpPresets.ts`, one SVG per preset id. They are shown in Settings › Connectors (`PresetMark` in `src/renderer/components/McpConnections.tsx`, loaded by `src/renderer/lib/connectorLogos.ts`). Each logo is a trademark of its owner and is used only to identify that service; Relay claims no affiliation or endorsement.

Bundled locally; nothing is fetched at runtime. Rendered through `<img>`, so SVG script and external loads can't run. Checked when added (2026-10-14): only shape, gradient and clip elements; no script, event handlers, `<image>`, `<foreignObject>`, `<style>`, external `href` or `url()` references.

Gathered by Chilli (Relay research agent) on 2026-10-14 and normalized with a small build step (viewBox crop, brand colour fill, `<title>` removed). Sources:

| File | Source | Changes |
|---|---|---|
| atlassian.svg | Atlassian's current logo mark (official brand asset) | Mark only, fill #1868DB |
| canva.svg | Simple Icons `canva` (CC0) | Teal→purple brand gradient (#00C4CC→#7D2AE8) |
| cloudflare-docs.svg | Cloudflare's official logo SVG | None |
| context7.svg | Context7's official logo (light variant) | viewBox cropped to the 28×28 mark |
| elevenlabs.svg | Simple Icons `elevenlabs` (CC0), added 2026-10-28 | Fill #000000 |
| github.svg | Simple Icons `github` (CC0) | Fill #181717 |
| huggingface.svg | Hugging Face's official logo SVG | None |
| intercom.svg | Simple Icons `intercom` (CC0) | Fill #000000 |
| linear.svg | Simple Icons `linear` (CC0) | Fill #5E6AD2 |
| monday.svg | monday.com's official logo SVG | Background circle removed; viewBox cropped to the mark |
| notion.svg | Simple Icons `notion` (CC0) | Fill #000000 |
| playwright.svg | Playwright's official logo SVG | None |
| sentry.svg | Sentry's official glyph SVG | viewBox cropped to the glyph; fill #362D59 |
| stripe.svg | Stripe's official favicon SVG | None |
| supabase.svg | Supabase's official icon SVG | None |
| vercel.svg | Simple Icons `vercel` (CC0) | Fill #000000 |
| zapier.svg | Simple Icons `zapier` (CC0) | Fill #FF4F00 |

Custom connectors (no preset) show a generic cube. A preset without a file here falls back to its monogram `mark`.

## Catalog additions — November 14, 2026

All 28 built-in presets have a bundled app icon. Both renderers resolve SVG and PNG assets. Custom connections keep the generic plugin icon because Relay has no verified brand identity for an arbitrary server.

| File | Source | Changes |
| --- | --- | --- |
| cloudflare.svg | Existing Cloudflare official mark, copied from cloudflare-docs.svg | None |
| neon.svg | [Simple Icons neon](https://github.com/simple-icons/simple-icons/blob/develop/icons/neon.svg), CC0 | Fill #00E599; title removed |
| snyk.svg | [Simple Icons snyk](https://github.com/simple-icons/simple-icons/blob/develop/icons/snyk.svg), CC0 | Fill #4C4A73; title removed |
| firebase.svg | [Simple Icons firebase](https://github.com/simple-icons/simple-icons/blob/develop/icons/firebase.svg), CC0 | Fill #DD2C00; title removed |
| mongodb.svg | [Simple Icons mongodb](https://github.com/simple-icons/simple-icons/blob/develop/icons/mongodb.svg), CC0 | Fill #00684A; title removed |
| brave-search.svg | [Simple Icons brave](https://github.com/simple-icons/simple-icons/blob/develop/icons/brave.svg), CC0 | Fill #FB542B; title removed |
| google-maps.svg | [Simple Icons googlemaps](https://github.com/simple-icons/simple-icons/blob/develop/icons/googlemaps.svg), CC0 | Fill #4285F4; title removed |
| google-developer-docs.svg | [Simple Icons google](https://github.com/simple-icons/simple-icons/blob/develop/icons/google.svg), CC0 | Fill #4285F4; title removed |
| todoist.svg | [Simple Icons todoist](https://github.com/simple-icons/simple-icons/blob/develop/icons/todoist.svg), CC0 | Fill #E44332; title removed |
| firecrawl.png | [Firecrawl official favicon](https://firecrawl.dev/favicon.png) | Unmodified PNG |
| tavily.png | [Tavily official app icon](https://tavily.com/icon1.png) | Unmodified PNG |

New SVGs were checked for scripts, styles, embedded images, event handlers, and external references; PNG signatures were verified before saving. Images are bundled and rendered through `img`, with no runtime downloads.
