# AgentUI: interactive interfaces in chat

Agents can answer with a polished, interactive interface inside the chat — a calculator, comparison,
dashboard, itinerary, form, chart or explorable answer — instead of a wall of text. Product reference:
the in-conversation interface generation associated with OpenAI's IntelligentUI. That is a product
reference only; Relay implements its own tools, schema and rendering, with no assumed API or dependency.

## The two paths

|  | Native AgentUI (`render_agent_ui`) | Sandboxed views (`render_ui`) |
| --- | --- | --- |
| Agent writes | A validated component tree (data) | Self-contained HTML/CSS/JS |
| Relay renders | Real React components from `src/app/components/ui` (shadcn/ui) in the active renderer | A sandboxed iframe (`relay-ui://widget/<id>`) with the `r-*` kit |
| Local interaction | Declarative expressions over input state | The view's own JS via the kit (`relay.react`, `relay.set`) |
| Agent code in the host | None | None (opaque-origin iframe, no-network CSP) |
| Best for | Calculators, comparisons, dashboards, itineraries, forms, charts, choices | Custom SVG diagrams, games, unusual visuals |
| Streaming | Appears when the call completes | Streams as a draft (`relay-ui://draft/<agent id>`), then swaps in |

**Recommendation: the component tree is the default.** It is the simplest approach that gives useful
local interaction without exposing the host: the agent supplies only allowlisted data, Relay owns all
code, inputs update outputs through a small safe expression language, and the result uses the app's
actual theme, focus, and accessibility behavior. Sandboxed React generation would need an in-app
compiler/bundler, a larger supply-chain and review surface, and would still need a bridge for actions —
more machinery for less safety. The existing sandboxed HTML path stays for visuals the tree cannot
express, so nothing already saved breaks.

## How a native view travels

1. **Tool:** Relay's MCP server exposes `render_agent_ui(title, spec, replaces?, height?)` (always loaded,
   like `render_ui`). Its description (`AGENT_UI_DESCRIPTION` in `src/main/intelligentUi.ts`) is the contract.
2. **Validation:** `validateAgentUi` keeps only allowlisted node types/fields, caps the tree at 120 nodes /
   6 levels, checks every expression against the tree's own input names, and allows only `prompt`, `submit`,
   and https `link` actions. Bad calls fail with a fixable error the agent reads; nothing is saved.
3. **Persistence:** the coordinator stores a `role: 'ui'` message with `ui.spec` (html stays empty), under the
   same run rules as `render_ui`. `replaces: <view id>` collapses the earlier card to "Earlier version".
4. **Rendering:** `src/app/features/conversation/AgentUi.tsx` renders the tree with shared shadcn/ui
   components. Saved legacy views (html) render through the ported iframe card with the same draft,
   resize, link, prompt-rate-limit and error handling as the legacy renderer. A view whose content is
   missing shows an error card — a successful tool result is never silently hidden.
5. **Actions:** local changes never start a turn. A prompt/submit click sends one message through the
   bridge (`relay().sendPrompt`), with busy ("still working — try again when it finishes"), sending,
   success and failure states. Links open only https, in the browser. Nothing privileged is expressible:
   there is no tool, file, or settings action in the schema, and normal Relay authorization is untouched.

`show_table` and `show_form` remain native data cards, now rendered in the active renderer with sorting,
filtering, copy, validation and the same send feedback.

## Component inventory (what agents can compose)

No fetching packages, no installs: if it is not listed here, it does not exist. Fields and examples are in
the `render_agent_ui` tool description.

| Group | Nodes | shadcn/ui source in `src/app/components/ui` |
| --- | --- | --- |
| Layout | `stack`, `row`, `grid`, `card`, `separator` | Card + Tailwind layout |
| Text | `heading`, `text`, `stat`, `badge`, `alert`, `progress`, `empty`, `skeleton` | Badge, Alert, Progress |
| Inputs | `input`, `textarea`, `select`, `checkbox`, `radio`, `switch`, `slider`, `segmented` | Input, Textarea, Select, Checkbox, RadioGroup, Switch, Slider, Button |
| Containers | `tabs`/`tab`, `accordion`/`accordion-item`, `details`, `dialog`, `sheet` | Tabs, Accordion (Collapsible), Collapsible, Dialog, Sheet |
| Data | `table` (sortable/filterable), `chart` (bar/line/area/donut), `sparkline`, `list`/`item`, `steps`/`step` | Table + inline SVG charts |
| Places/weather | `map` (directions card, https link to Google Maps directions), `weather` (forecast strip: day, high, low, rain %, condition), `icon` + `icon` field on stat/item/step | Lucide icons, Button |

Scenario recipes are in the tool description, so agents compose them without new tools: directions
(map + steps), trip plans (stats + steps + map + form-first when details are missing), weather
(lookup first, then stat hero + weather strip + source link), and web research (search first, then
comparison cards/tabs or a sortable table with source links). Agents must never invent live weather,
prices or travel times; anything unlooked-up is labelled sample data. No live map is embedded — the
map node is a directions card that opens the user's browser, which keeps the view offline-safe.
| Actions | `button`, `link` (prompt / submit / https link only) | Button |

Compositions that cover most answers: a hero `stat` + controls for calculators; `tabs` or a `grid` of
`card`s for comparisons; `steps` for itineraries/timelines; `list` for status and checklists; `table`
with `sortable-filterable` for explorable data; `details`/`accordion` for progressive disclosure;
`empty`/`skeleton`/`alert` for empty, loading and error states. Tooltips are part of the host chrome
(view actions), not agent content.

New shared components added for this kit: `checkbox`, `slider`, `tabs`, `accordion`, `progress`, `alert`,
`table`. They follow the existing shadcn style (data-slot, cva variants, theme tokens). Checkbox, Slider
and Tabs use native/button semantics because their Radix packages are not in the dependency set;
Accordion reuses the installed Radix Collapsible.

## Standard: multiple-choice questions

Every multiple-choice question in chat uses one component, `MultipleChoice`
(`src/app/features/conversation/MultipleChoice.tsx`). Don't build another one.

- **Header:** the Lucide `CircleQuestionMark` icon (muted), then the question text. No "Question:" label. The
  question wraps; it is never truncated.
- **Options:** one vertical list, lettered **A, B, C…** in a small square badge, one full-width row per option.
- **Answered:** the chosen row stays highlighted and its letter becomes a check; the other rows are disabled.
  A multi-select marks each pick the same way before it is sent.
- **Uses:** the scripted first chat's required picks (`ui.choice`, see `src/shared/onboarding.ts`: model family,
  version, role; the composer is locked until the user picks) and agents' `ask_user` questions (which also accept a
  typed answer, noted in the card's footer).

## Expressions

`expr`, `visibleWhen` and `disabledWhen` use a safe mini-language (no `eval`, no property access, no
assignment): literals, input names, `+ - * / %`, comparisons, `&& || !`, ternary, and
`round floor ceil abs min max clamp pow sqrt len`. Non-finite results render as empty, never NaN.
Formatting: `number`, `number:1`, `currency:USD:0`, `percent:1`, `compact`, with a leading `+` for signs.

## Migration from `r-*`

Existing `render_ui` views and the `r-*` kit keep working unchanged (saved views included). New views
should prefer the tree; the mapping is direct:

| `r-*` / kit | AgentUI node |
| --- | --- |
| `r-stat` | `stat` (expr instead of `relay.set`) |
| `r-chart`, `r-sparkline` | `chart`, `sparkline` |
| `r-slider`, `r-stepper`, `r-field` | `slider`, `input` |
| `r-segmented`, `r-chips` | `segmented`, `select` |
| `r-toggle` | `switch` / `checkbox` |
| `r-meter` | `progress` |
| `r-tabs`/`r-tab` | `tabs`/`tab` |
| `r-steps`/`r-step` | `steps`/`step` |
| `r-list`/`r-item` | `list`/`item` |
| `r-action` (prompt/href) | `button`/`link` with a prompt/link action |
| `.card`, `.grid`, `.badge`, `.note`, `table` | `card`, `grid`, `badge`, `alert`, `table` |

Custom SVG diagrams and games have no tree equivalent by design — keep them on `render_ui`.

## Boundaries verified in code

- Active renderer is `src/app` (per `src/app/DESIGN.md`); legacy rendering under `src/renderer` was used
  only as the behavioral reference for the ported iframe card. No "Bluey assessment" of AgentUI exists in
  the repo (Bluey appears only as an agent name in tests/docs), so there was nothing to consult there.
- Streaming drafts apply to `render_ui` only: the adapters stream that tool's input, and the draft card
  is ported. Native trees arrive complete, so they show a "Building…" tool line, then the finished card.

## Tests

- `npm run test:agent-ui` — expression language, initial state, formatting, and the validator (including
  rejected unknown types, non-https links, and bad expressions).
- `npm run test:intelligent-ui` — the legacy streaming/draft/document contract, unchanged.
- `npm run test:ui-components` — visible controls in `src/app` stay inside the shared shadcn boundary.
- `npm run test:agent-ui-ui` — Electron fixture in the active renderer: a calculator updates locally with
  no agent turn, a prompt action sends once, a table sorts, and a form validates before sending. (Not run
  in the authoring sandbox: Electron could not launch there due to a Windows ACL on `node_modules/electron`.)
