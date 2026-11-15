// Intelligent UI: agents answer with interactive views (charts, calculators, explorable diagrams, comparison
// tools) when an interface works better than prose. Modeled on OpenAI's Intelligent UI and
// CopilotKit/OpenIntelligentUI (MIT): the agent calls `render_ui` with self-contained HTML/CSS/JS, and Relay
// shows it in a sandboxed iframe served from the private `relay-ui:` scheme.
//
// Isolation, enforced by Relay (not by asking the model):
// - iframe sandbox="allow-scripts allow-forms" without allow-same-origin: opaque origin, no Relay APIs or storage
// - CSP on every widget document: no network (connect-src 'none'), no remote scripts/images/fonts, no frames
// - main-process guard blocks any widget frame navigating away from relay-ui:
// - the only bridge is postMessage, validated in the renderer: resize, sendPrompt (user-focused, rate limited),
//   openLink (https only, opened in the system browser), error reports
//
// Streaming: while Claude Code writes the render_ui call, Relay shows a draft (relay-ui://draft/<agent id>) that
// receives the partial html/css by postMessage and morphs it in with Idiomorph. Drafts never run the agent's
// scripts or inline handlers; the finished call replaces the draft with the real view.
import { app, protocol, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { FormCard, FormField, TableCard } from '../shared/types';
import { AGENT_UI_INPUT_TYPES, AGENT_UI_NODE_TYPES, evalAgentUiExpr, type AgentUiNode, type AgentUiSpec } from '../shared/agentUi';
import { kitRuntime } from './uiKitRuntime';
import { UI_ICONS } from './uiKitIcons';

export const UI_SCHEME = 'relay-ui';
export const MAX_UI_BYTES = 150_000;

export interface UiPayload { title: string; html: string; css?: string; js?: string; height?: number }

/** Must run before app 'ready'. Electron keeps only one registration, so other private schemes come along here. */
export function registerUiScheme(...others: Electron.CustomScheme[]) {
  protocol.registerSchemesAsPrivileged([{ scheme: UI_SCHEME, privileges: { standard: true, secure: true } }, ...others]);
}

// Bundled libraries widgets may load with <script src="relay-ui://lib/<name>">. No CDNs: widgets have no network.
const LIBS: Record<string, string> = {
  'chart.js': 'chart.js/dist/chart.umd.min.js',
  'd3.js': 'd3/dist/d3.min.js',
  'idiomorph.js': 'idiomorph/dist/idiomorph.min.js', // for drafts
};

// Bright avatar colors from Grok Bot's tokens (--sand-bg-<color>-bright). Neutral agents keep Relay's blue.
const ACCENT_HEX: Record<string, string> = {
  brown: '#a16b39', red: '#fc2c3e', orange: '#f9670e', yellow: '#f69412', green: '#14c370',
  cyan: '#13b8a3', blue: '#1884fc', violet: '#905afb', magenta: '#fb3499',
};
/** A widget's accent: the agent's color as a strict hex value (safe to put in CSS), or undefined for neutral agents. */
export function accentHex(color: string): string | undefined {
  return /^#[0-9a-f]{6}$/i.test(color) ? color : ACCENT_HEX[color];
}

export function validateUi(p: UiPayload): UiPayload {
  const title = (p.title ?? '').trim().slice(0, 80);
  if (!title) throw new Error('Give the view a short title.');
  if (!p.html?.trim()) throw new Error('The view needs some HTML.');
  const size = Buffer.byteLength(p.html) + Buffer.byteLength(p.css ?? '') + Buffer.byteLength(p.js ?? '');
  if (size > MAX_UI_BYTES) throw new Error(`The view is ${Math.round(size / 1000)} KB; keep it under ${MAX_UI_BYTES / 1000} KB.`);
  const height = Math.round(Math.min(900, Math.max(80, Number(p.height) || 320)));
  return { title, html: p.html, css: p.css ?? '', js: p.js ?? '', height };
}

export const MAX_TABLE_ROWS = 500, MAX_COLUMNS = 12, MAX_FORM_FIELDS = 12;
const FIELD_TYPES = ['text', 'textarea', 'number', 'select', 'date', 'checkbox'] as const;
const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/** Checks a show_table call. Errors say what to fix, since the agent reads them and retries. */
export function validateTable(t: { title: string; columns: string[]; rows: unknown[][]; source?: string }): TableCard {
  const title = clip(t.title, 120);
  if (!title) throw new Error('Give the table a short title.');
  const columns = (t.columns ?? []).map(c => clip(c, 100));
  if (!columns.length || columns.length > MAX_COLUMNS || columns.some(c => !c)) throw new Error(`Give 1 to ${MAX_COLUMNS} named columns.`);
  const rows = t.rows ?? [];
  if (rows.length > MAX_TABLE_ROWS) throw new Error(`Show at most ${MAX_TABLE_ROWS} rows; summarize or split the rest.`);
  const bad = rows.findIndex(r => !Array.isArray(r) || r.length !== columns.length);
  if (bad >= 0) throw new Error(`Row ${bad + 1} has ${Array.isArray(rows[bad]) ? rows[bad].length : 0} cells; every row needs ${columns.length}, one per column (use "" for blanks).`);
  const cell = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : v == null ? '' : String(v).slice(0, 500));
  const source = clip(t.source, 300);
  return { title, columns, rows: rows.map(r => r.map(cell)), ...(source ? { source } : {}) };
}

/** Checks a show_form call. */
export function validateForm(f: { title: string; intro?: string; fields: (Omit<Partial<FormField>, 'type'> & { type?: string })[]; submitLabel?: string }): FormCard {
  const title = clip(f.title, 120);
  if (!title) throw new Error('Give the form a short title.');
  const raw = f.fields ?? [];
  if (!raw.length || raw.length > MAX_FORM_FIELDS) throw new Error(`Ask for 1 to ${MAX_FORM_FIELDS} fields; use ask_user for a single multiple-choice question.`);
  const ids = new Set<string>();
  const fields = raw.map((x, i): FormField => {
    const label = clip(x.label, 100);
    if (!label) throw new Error(`Field ${i + 1} needs a label.`);
    const type = FIELD_TYPES.includes(x.type as FormField['type']) ? x.type as FormField['type'] : 'text';
    const id = clip(x.id, 40) || `field${i + 1}`;
    if (ids.has(id)) throw new Error(`Two fields use the id "${id}"; ids must be unique.`);
    ids.add(id);
    const options = type === 'select' ? [...new Set((x.options ?? []).map(o => clip(o, 80)).filter(Boolean))].slice(0, 20) : undefined;
    if (type === 'select' && (options?.length ?? 0) < 2) throw new Error(`The select field "${label}" needs at least two options.`);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const def = type === 'checkbox' ? x.default === true : type === 'number' ? num(x.default) : clip(x.default, 2000) || undefined;
    return { id, label, type, ...(options ? { options } : {}), ...(x.required ? { required: true } : {}),
      ...(clip(x.placeholder, 100) ? { placeholder: clip(x.placeholder, 100) } : {}), ...(clip(x.help, 200) ? { help: clip(x.help, 200) } : {}),
      ...(type === 'number' && num(x.min) !== undefined ? { min: num(x.min) } : {}), ...(type === 'number' && num(x.max) !== undefined ? { max: num(x.max) } : {}),
      ...(def !== undefined && def !== false ? { default: def } : {}) };
  });
  const intro = clip(f.intro, 400), submitLabel = clip(f.submitLabel, 30);
  return { title, ...(intro ? { intro } : {}), fields, ...(submitLabel ? { submitLabel } : {}) };
}

export const MAX_AGENT_UI_NODES = 120, MAX_AGENT_UI_DEPTH = 6;

/**
 * Checks a render_agent_ui component tree. Only allowlisted node types and fields survive; expressions are
 * parsed against the tree's own input names so a bad name or function fails here, where the agent can fix it.
 * Actions may only prompt (on click) or open an https link; nothing privileged is expressible.
 */
export function validateAgentUi(input: { title: string; spec: unknown; height?: number }): { title: string; spec: AgentUiSpec; height: number } {
  const title = clip(input.title, 80);
  if (!title) throw new Error('Give the view a short title.');
  const raw = input.spec as { root?: unknown; state?: unknown } | null;
  if (!raw || typeof raw !== 'object' || !raw.root || typeof raw.root !== 'object') throw new Error('Give the view a spec with a root node, e.g. {"root":{"type":"stack","children":[...]}}.');
  let count = 0;
  const names = new Set<string>();
  const clean = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : undefined);
  const node = (x: unknown, depth: number): AgentUiNode => {
    if (!x || typeof x !== 'object') throw new Error('Every AgentUI node must be an object with a type.');
    if (++count > MAX_AGENT_UI_NODES) throw new Error(`Keep the view under ${MAX_AGENT_UI_NODES} nodes; split it or simplify.`);
    if (depth > MAX_AGENT_UI_DEPTH) throw new Error(`AgentUI nodes nest at most ${MAX_AGENT_UI_DEPTH} levels deep.`);
    const r = x as Record<string, unknown>;
    const type = typeof r.type === 'string' ? r.type : '';
    if (!(AGENT_UI_NODE_TYPES as readonly string[]).includes(type)) throw new Error(`Unknown AgentUI node type "${type}". Use the documented node types only.`);
    const out: AgentUiNode = { type: type as AgentUiNode['type'] };
    if (typeof r.name === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]{0,39}$/.test(r.name)) { out.name = r.name; if ((AGENT_UI_INPUT_TYPES as readonly string[]).includes(type)) names.add(r.name); }
    else if (r.name !== undefined) throw new Error(`Invalid binding name "${String(r.name)}"; use a short identifier.`);
    for (const k of ['label', 'text', 'format', 'variant', 'placeholder', 'help', 'caption', 'icon', 'expr', 'visibleWhen', 'disabledWhen'] as const) {
      const v = clean(r[k], k === 'text' ? 2000 : 500); if (v !== undefined) out[k] = v;
    }
    if (typeof r.value === 'string' || typeof r.value === 'number' || typeof r.value === 'boolean' || r.value === null) out.value = r.value;
    if (Array.isArray(r.value) && r.value.every(v => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null)) out.value = r.value.slice(0, 50) as AgentUiNode['value'];
    for (const k of ['min', 'max', 'step'] as const) if (typeof r[k] === 'number' && Number.isFinite(r[k])) out[k] = r[k] as number;
    if (typeof r.required === 'boolean' && r.required) out.required = true;
    if (Array.isArray(r.options)) out.options = [...new Set(r.options.map(o => clean(o, 120)).filter((o): o is string => !!o))].slice(0, 20);
    if (Array.isArray(r.columns)) out.columns = r.columns.map(c => clean(c, 100) ?? '').slice(0, 12);
    if (Array.isArray(r.rows)) out.rows = r.rows.slice(0, 100).map(row => (Array.isArray(row) ? row.slice(0, 12).map(c => (typeof c === 'number' && Number.isFinite(c) ? c : clean(c, 300) ?? '')) : []));
    if (Array.isArray(r.labels)) out.labels = r.labels.map(c => clean(c, 60) ?? '').slice(0, 40);
    if (r.data !== undefined) {
      const d = r.data;
      const ok = Array.isArray(d) && d.length <= 100 && d.every(v => typeof v === 'number' || typeof v === 'string'
        || (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.values(v as object).every(x => typeof x === 'number' || typeof x === 'string')));
      if (!ok) throw new Error('Chart/table data must be a short array of numbers, strings, or flat {label,value} objects.');
      out.data = d;
    }
    if (r.action !== undefined) {
      const a = r.action as Record<string, unknown> | null;
      if (!a || typeof a !== 'object' || !['prompt', 'link', 'submit'].includes(String(a.kind))) throw new Error('An action kind must be prompt, link, or submit.');
      if (a.kind === 'link') {
        const url = clean(a.url, 1000) ?? '';
        let parsed: URL; try { parsed = new URL(url); } catch { throw new Error('A link action needs a valid https URL.'); }
        if (parsed.protocol !== 'https:') throw new Error('Only https links may open from a view.');
        out.action = { kind: 'link', url: parsed.href };
      } else out.action = { kind: a.kind as 'prompt' | 'submit', ...(clean(a.prompt, 2000) ? { prompt: clean(a.prompt, 2000) } : {}) };
    }
    if (r.children !== undefined) {
      if (!Array.isArray(r.children) || r.children.length > 40) throw new Error('Node children must be an array of at most 40 nodes.');
      out.children = r.children.map(c => node(c, depth + 1));
    }
    return out;
  };
  const root = node(raw.root, 0);
  const state: Record<string, string | number | boolean | null> = {};
  if (raw.state && typeof raw.state === 'object' && !Array.isArray(raw.state)) {
    for (const [k, v] of Object.entries(raw.state as Record<string, unknown>).slice(0, 40)) {
      if (/^[A-Za-z_$][A-Za-z0-9_$]{0,39}$/.test(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null)) { state[k] = typeof v === 'string' ? v.slice(0, 500) : v; names.add(k); }
    }
  }
  // Parse every expression against the tree's own names: syntax and name errors surface to the agent now.
  const dummy = Object.fromEntries([...names].map(n => [n, 0]));
  const checkExpr = (n: AgentUiNode) => {
    for (const e of [n.expr, n.visibleWhen, n.disabledWhen]) if (e) { try { evalAgentUiExpr(e, dummy); } catch (err) { throw new Error(`Bad expression "${e}": ${(err as Error).message}`); } }
    n.children?.forEach(checkExpr);
  };
  checkExpr(root);
  const height = Math.round(Math.min(900, Math.max(80, Number(input.height) || 320)));
  return { title, spec: { root, ...(Object.keys(state).length ? { state } : {}) }, height };
}

export const AGENT_UI_DESCRIPTION = `Show the user a polished interactive interface in the chat with render_agent_ui: Relay renders it natively from a component tree (Relay AgentUI). Prefer this over render_ui for calculators, comparisons, dashboards, itineraries, forms, charts and explorable answers: Relay renders real components, inputs update outputs locally with no agent turn, and nothing you write can run code in the app. Use render_ui only for custom SVG diagrams, games, or visuals this kit cannot express.

Give title and spec: {"root": <node>, "state"?: {name: value}}. A node is {"type": ..., plus fields below, "children": [nodes]}. Keep under 120 nodes, 6 levels deep. Write real content; label illustrative numbers as sample data and link sources with a link button.

Layout/text: stack, row, grid, card (label=title), separator, heading (text, variant sm|lg), text (text; expr+format compute), stat (label, expr or value, format, caption), badge (text, variant default|info|good|warn|bad), alert (label=title, text, variant), progress (label, expr/value, max, format), empty (label, text), skeleton.
Inputs (name binds a value): input (label, variant text|number, value, min, max, placeholder, help, required), textarea, select (options, value), radio (options), segmented (options), checkbox, switch, slider (min, max, step, value, format). Every input re-renders dependent expr nodes instantly and locally.
Containers: tabs > tab (label), accordion > accordion-item (label), details (label, progressive disclosure), dialog / sheet (label=trigger text; children shown on open).
Data: chart (variant line|area|bar|donut, labels, data as numbers or [{label,value}], expr may compute data, format), sparkline (data/expr), table (columns, rows, variant sortable|filterable|sortable-filterable), list > item (label, text, caption, icon, action), steps > step (label, text, caption, icon, variant done|current|upcoming).
Places & weather: map (label = destination, text = address or area, caption = travel time/distance, action = link to directions; children may add steps or notes) shows a directions card that opens Google Maps directions; weather (label = place, rows = [day, high, low, rainChancePercent, condition] with condition one of sun|cloud|rain|snow|storm, caption = source note) shows a forecast strip. icon (icon = name) and the icon field on stat/item/step use Lucide names: sun, cloud, cloud-rain, snowflake, thermometer, wind, map-pin, map, plane, car, train, home, calendar, clock, users, utensils, coffee, star, heart, zap, leaf, wallet, calculator, chart, target, check, info, alert, music, camera, code, layers, list, sparkles, trending-up, piggy-bank.
Actions: button (label, variant default|outline|ghost|destructive, action) and link (label, action link). action is {"kind":"prompt","prompt":"..."} (sends only when the user clicks; if you are busy the user is told to wait), {"kind":"link","url":"https://..."} (opens in the browser), or {"kind":"submit"} on a button inside the view: it validates required inputs, then sends one message listing every named input's label and value. Never ask for passwords, payment details or secrets.

Expressions (expr, visibleWhen, disabledWhen): a safe mini-language over input names: numbers, 'strings', true/false/null, + - * / % (string + joins), == != < <= > >=, && || !, a ? b : c, parentheses, and round floor ceil abs min max clamp pow sqrt len. No other names or functions exist. Examples: expr "price * rate / 100", visibleWhen "term > 15", a stat with format currency:USD:0. format: number, number:1, currency, currency:EUR, currency:USD:0, percent (12.5 means 12.5%), percent:1, compact; prefix + shows the sign. Guard divisions (rate == 0 ? 0 : ...) so outputs are never NaN.

Scenario recipes (compose these; do not fall back to a markdown table or bullet list):
- Directions / getting somewhere: a map node per destination (action link https://www.google.com/maps/dir/?api=1&destination=<url-encoded place and city>), caption with the travel time or distance once you know it, then steps for the journey legs and a prompt button for alternatives ("Show a no-highway route").
- Trip plan / itinerary: stat row (dates, stops, drive time, estimated cost), steps with one step per stop (caption = time, icon per stop, text = one line, child link button for directions), a map node for the whole route, tips as alert, and suggestion buttons for swaps. Ask with show_form first when dates, budget or party size are missing.
- Weather: look it up first (web search/fetch when you have it; never invent live weather). Show a stat hero (temperature now, icon, caption = conditions), small stats for rain chance and wind, a weather node for the days or an area chart for hourly temperature, an alert for storms/advisories, a short list of what it means for the user's plans, and a link button to the source.
- Web research / comparisons: search first, then show the answer, not the search process: a comparison grid or tabs (one card per option with stats and a badge for your pick), a chart when there are several measures, a sortable-filterable table for many items, and a link button per source. State where figures came from (caption or source link); label anything illustrative as sample data.
- Budgets, recipes, checklists, status, dashboards: stat heroes + progress for shares, list/steps with done|current|upcoming, charts for trends, segmented/switch controls that recompute totals locally.

Design: lead with the answer (a stat or chart), then the controls that change it, then detail. One focal point, units in labels, assumptions as a short text or alert. End with 1-3 prompt buttons for natural next questions when useful.`;

export const SHOW_TABLE_DESCRIPTION = 'Show a data table in the chat, rendered by Relay: the user can sort columns and copy it into a spreadsheet. Use it for tabular data (comparisons, lists of items with attributes, results) when you have more than a few rows or want sorting; a short table can stay in markdown. For charts or custom interaction use render_ui instead. Give numbers as numbers (not strings) so they sort and align correctly; put units in the column name. Say in source where the data came from (user-provided, calculated, looked up, or illustrative).';
export const SHOW_FORM_DESCRIPTION = 'Ask the user to fill in a short form in the chat, when you need several pieces of information at once (e.g. trip dates, budget and party size). Relay shows it as a card; when the user submits, the answers arrive as their next message, so end your turn right after calling this. For one multiple-choice question use ask_user. Never ask for passwords, payment details or other secrets.';

/** What a streaming render_ui call has written so far. `cssDone`: the css argument is complete (or was skipped). */
export interface UiDraft { title: string; html: string; css: string; height?: number; cssDone: boolean }

/**
 * Reads the string and number fields of a partial JSON object, e.g. `{"title":"Tip","css":"body{` →
 * title "Tip", css "body{" (incomplete). Tolerates a cut anywhere, including mid-escape.
 */
export function parsePartialArgs(src: string): { values: Record<string, string | number>; complete: Set<string> } {
  const values: Record<string, string | number> = {}, complete = new Set<string>();
  let i = src.indexOf('{') + 1;
  if (!i) return { values, complete };
  const ws = () => { while (i < src.length && /[\s,]/.test(src[i])) i++; };
  // Returns the string read and whether its closing quote was reached. `i` must be on the opening quote.
  const str = (): [string, boolean] => {
    let out = '';
    for (i++; i < src.length; i++) {
      const c = src[i];
      if (c === '"') { i++; return [out, true]; }
      if (c !== '\\') { out += c; continue; }
      const e = src[i + 1];
      if (e === undefined) break;
      if (e === 'u') {
        if (i + 6 > src.length) break;
        out += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16) || 0xfffd); i += 5;
      } else { out += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[e] ?? e; i++; }
    }
    return [out, false];
  };
  while (i < src.length) {
    ws();
    if (src[i] !== '"') break;
    const [key, keyDone] = str();
    if (!keyDone) break;
    while (i < src.length && /[\s:]/.test(src[i])) i++;
    if (i >= src.length) break;
    if (src[i] === '"') {
      const [v, done] = str();
      values[key] = v;
      if (!done) break;
      complete.add(key);
    } else {
      const m = /^[^,}\s]+/.exec(src.slice(i));
      if (!m || i + m[0].length >= src.length) break; // a number can't be trusted until something follows it
      i += m[0].length;
      const n = Number(m[0]);
      if (Number.isFinite(n)) { values[key] = n; complete.add(key); }
    }
  }
  return { values, complete };
}

/** A render_ui call's partial arguments as a draft. The css counts as done once the model moved past it. */
export function uiDraft(partialJson: string): UiDraft {
  const { values: v, complete } = parsePartialArgs(partialJson);
  const s = (k: string) => (typeof v[k] === 'string' ? v[k] as string : '');
  return { title: s('title').slice(0, 80), html: s('html').slice(0, MAX_UI_BYTES), css: s('css').slice(0, MAX_UI_BYTES),
    height: typeof v.height === 'number' ? v.height : undefined, cssDone: complete.has('css') || (!('css' in v) && 'html' in v) };
}

/**
 * Makes partial HTML safe to show mid-stream: drops a cut-off tag or entity, <script>/<style>/<head> blocks
 * (complete or not) and inline event handlers. Adapted from CopilotKit's processPartialHtml (MIT).
 */
export function previewHtml(html: string): string {
  return html
    .replace(/<[^>]*$/, '')
    .replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(style|script|head)\b[^>]*>[\s\S]*$/gi, '')
    .replace(/&[a-zA-Z0-9#]*$/, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/<\/?(html|body)\b[^>]*>/gi, '');
}

/** Instructions appended to every Relay-capable agent's prompt while Intelligent UI is on. */
export const UI_INSTRUCTIONS = [
  '## Interactive answers (Relay)',
  'You can answer with a visual, interactive view by calling the Relay tool `render_agent_ui` (a native component tree; preferred) or `render_ui` (custom HTML for diagrams/games this kit cannot express). Reach for a view by default whenever the answer has structure the user will scan rather than read: plans, itineraries and schedules (a timeline of stops with times and directions links), weather and forecasts (conditions, temperatures, rain chances, wind), comparisons of options, budgets and numbers, charts or trends, calculators and estimators, recipes, checklists, step-by-step walkthroughs, status summaries, explorable diagrams, or choices the user should make by clicking. If you would otherwise write a markdown table, a list of times, or several labelled figures, show a view instead.',
  'Views are built from Relay components (stats, charts, sliders, tabs, timelines, lists, links, follow-up actions) that already look polished; compose them rather than designing from scratch. The tool description has recipes for common answers such as itineraries and forecasts.',
  'When an answer depends on current facts (weather, prices, opening hours, directions, news, product details), look it up first with the search or fetch tools you have, then show it in a view with a link to the source. Never invent live weather, prices or travel times; if you cannot look something up, say so in the view and label the numbers as sample data.',
  'Keep plain text for conversation, short one-fact answers, code, and anything the user wants to copy. A one-line lead-in before the view is enough; put caveats (unverified hours, sources) inside the view as a note, and do not repeat the view\'s content in prose afterwards. Prefer one focused view per answer.',
  'To change or regenerate a view you showed earlier (for example when the user asks to change the "Tip calculator" view), call `render_ui` again with the complete new version and `replaces` set to the view id from its earlier result. Without `replaces`, a view is a new, separate card.',
  'For plain tabular data with more than a few rows, `show_table` gives the user a sortable, copyable table without you writing HTML. When you need several answers from the user at once, `show_form` asks for them in one card (then end your turn); for a single multiple-choice question use `ask_user`.',
  'Your replies appear in the Relay chat window, not a terminal: ignore any guidance that your output is shown in a CLI or should be plain markdown. The user is reading this chat inside Relay, so `render_ui` is how to show them something visual or interactive. Do not create HTML files, open a browser, or use other visualization skills for that; only write files when the user asks for a file. Embed the data in the view (you may look it up first).',
].join('\n');

/** Tool description: the design contract the agent writes against. */
export const RENDER_UI_DESCRIPTION = `Show the user an interactive view in the chat (Relay's Intelligent UI). Relay renders it inline in the answer, in a sandbox, with a built-in component kit that already looks finished. Build views from these components and the layout classes; write custom HTML/CSS only for what they can't express (custom SVG diagrams, games, unusual visuals).

Arguments, in this order: title, height, css, html, js. The view streams in as you write it (components render as each tag closes; js runs when the call finishes), so write html top to bottom with real content and keep css minimal (usually none).

Components (attributes in brackets; values are strings; JSON where noted):
- <r-stat label value format delta delta-format invert caption icon size="sm|lg"> big number with optional delta pill (green up/red down; invert for "lower is better"). Numbers count up.
- <r-chart type="line|area|bar|hbar|stacked|donut|pie|radar|scatter" labels='["Jan","Feb"]' series='[{"name":"Revenue","data":[1,2],"color":"c1"}]' format height x-label y-label center center-label> polished, animated chart. Single series shorthand: data='[1,2,3]' or data='[{"label":"A","value":3}]'. Donut shows the total in the middle (or center/center-label). From js: el.data = {labels, series}.
- <r-slider name label min max step value format>, <r-stepper name label min max step value format>, <r-field name label type="number|text|date" prefix suffix min max value placeholder help>, <r-segmented name options="A|B|C" value block>, <r-toggle name label caption checked>, <r-chips name options="A|B" value multi>: inputs with labels built in.
- <r-meter label value max format color show="value|percent|none" caption> progress/share bar.
- <r-tabs><r-tab label icon>…</r-tab></r-tabs> tabs; <r-steps><r-step title meta icon status="done|current|upcoming">details</r-step></r-steps> timeline; <r-list><r-item icon title subtitle trailing trailing-caption color prompt href>…</r-item></r-list> rows (prompt makes the row a follow-up; href opens an https link).
- <r-action prompt icon variant="primary|ghost|suggestion" block>Label</r-action> sends a follow-up the user chooses; with href="https://…" instead it opens that link in the browser (maps, directions, sources, bookings). End views with 1–3 variant="suggestion" actions for natural next questions when useful.
- Links: plain <a href="https://…"> works anywhere (opens in the user's browser). Directions: https://www.google.com/maps/dir/?api=1&destination=<url-encoded place name and city>.
- <r-icon name size>, <r-sparkline values="1,3,2" color>. Icons (Lucide names): trending-up, trending-down, dollar-sign, piggy-bank, wallet, credit-card, landmark, receipt, calculator, percent, chart-line, chart-pie, bar-chart-3, target, flag, trophy, star, heart, zap, flame, leaf, sun, moon, cloud, cloud-rain, snowflake, thermometer, droplet, wind, map-pin, map, globe, plane, car, train-front, bike, home, building-2, briefcase, graduation-cap, book-open, calendar, clock, timer, users, user, utensils, coffee, shopping-cart, gift, package, truck, sparkles, lightbulb, rocket, shield-check, lock, check, x, info, alert-triangle, heart-pulse, dumbbell, music, film, camera, code, cpu, layers, list-checks, and more.
- format: number, number:1, currency, currency:EUR, currency:USD:0, percent (12.5 → 12.5%), percent:1, compact (1.2K); prefix + to show the sign (+percent:1).
- Colors (color/series color): accent, good, warn, bad, c1–c6 (blue, orange, green, violet, pink, teal) or hex.

Layout and type: .card (surface), .grid (responsive columns), .row (wrapping flex), .stack (vertical gap), dl.kv (label/value rows; .total on the last dt/dd pair), hr, .eyebrow (small caps label), h1–h3, .lead, .display (hero number), .muted, .badge/.note (+ .good/.warn/.bad/.info), table, .btn/.btn-primary. The page is dark and transparent over the chat; colors as CSS variables: --text, --text-2, --text-3, --surface, --surface-2, --border, --accent, --good, --warn, --bad, --c1..--c6.

Logic (js): relay.react(v => { … }) runs now and after every input; v has each named control's value (sliders/steppers/fields numbers, segmented/chips strings or arrays, toggles booleans). relay.set('#id', value) updates an r-stat/r-meter value or text; set an r-chart's .data to redraw it. relay.fmt(n, 'currency:USD:0') formats. Validate inputs (r-field value is null when empty or invalid); never show NaN or Infinity. Interactions stay local; only r-action/relay.sendPrompt sends a message, and only when the user clicks.

Design: lead with the answer (a hero r-stat or chart), then controls, then detail. One clear focal point, generous spacing, 1–2 accent colors, units in labels. Label illustrative numbers as sample data; never invent live prices, weather or metrics (show them only after looking them up, and link the source); state formulas and assumptions briefly (a .muted line). Accessible by default: components have labels and keyboard support; give custom SVGs a <title>.

Recipes:
- Itinerary or day plan: eyebrow (place · date) + h2 + a .lead line; a .grid of small r-stats (start time, stops, drive time, cost); <r-steps> with one r-step per stop (title = place, meta = time, icon such as map-pin, utensils, landmark, sun; details = one line + an <a> to directions); tips as a .note; a "Map the route" r-action href; suggestion actions for swaps ("Swap in the Alligator Farm").
- Weather or forecast: a .card with a hero r-stat (size lg, icon sun/cloud/cloud-rain, value = temperature, format number, caption = conditions) next to small r-stats for rain chance, wind and gusts; an area r-chart of hourly temperature and a short bar r-chart of rain chance (format percent), or r-tabs with one per day for multi-day forecasts; a .note.warn for storms or advisories; what it means for the user's plans as a short r-list; the source as an <a>.
- Comparison: r-tabs or a .grid of .cards, one per option, with r-stats and a .badge for the pick; a radar or bar r-chart when there are several measures.

Custom drawing when components don't fit: inline SVG with viewBox="0 0 680 H" and width="100%"; classes .t/.ts/.th (text), .box/.node/.arr/.leader, color ramps .c-blue .c-teal .c-green .c-amber .c-coral .c-red .c-pink .c-purple .c-gray on a <g>; connectors need fill="none". Libraries if truly needed: <script src="relay-ui://lib/chart.js"> or relay-ui://lib/d3.js.

Rules: no network (no fetch, external scripts, images or fonts; inline data; images only as SVG or data: URIs). Under ${MAX_UI_BYTES / 1000} KB. height is a rough initial height in px; the view resizes to fit.

Example:
<div class="eyebrow">Mortgage</div><h2>Monthly payment</h2>
<div class="grid"><div class="card"><r-stat id="pay" label="Per month" value="2398" format="currency:USD:0" size="lg" icon="home"></r-stat></div>
<div class="card stack"><r-field name="price" label="Home price" prefix="$" value="450000"></r-field><r-slider name="rate" label="Interest rate" min="2" max="9" step="0.05" value="6.5" format="percent:2"></r-slider><r-segmented name="term" options="15|30" value="30" block></r-segmented></div></div>
<r-action variant="suggestion" block prompt="How much house can I afford?">How much house can I afford?</r-action>
js: relay.react(v => { const r = v.rate/1200, n = v.term*12, P = (v.price ?? 0)*0.8; relay.set('#pay', r ? Math.round(P*r/(1-Math.pow(1+r,-n))) : 0); });`;

// Tinted pairs, SVG diagram classes and color ramps follow CopilotKit/OpenIntelligentUI's design system (MIT),
// using its dark-mode values since Relay is dark-only.
const BASE_CSS = `
:root{color-scheme:dark;--bg:#121212;--surface:#f5f5f50b;--surface-2:#f5f5f514;--surface-3:#2c2c2c;--field:#f5f5f50d;--text:#f5f5f5;--text-2:#f5f5f5a8;--text-3:#f5f5f58a;--border:#f5f5f517;--border-strong:#f5f5f52e;
--accent:#1884fc;--accent-text:#4d9bff;--good:#14c370;--warn:#f69412;--bad:#fc2c3e;
--info-bg:#0c447c;--info-text:#85b7eb;--good-bg:#173404;--good-text:#97c459;--warn-bg:#412402;--warn-text:#ef9f27;--bad-bg:#501313;--bad-text:#f09595;
--c1:#1884fc;--c2:#f69412;--c3:#14c370;--c4:#905afb;--c5:#fb3499;--c6:#13b8a3;--radius:12px;
--mono:ui-monospace,"Cascadia Mono",Consolas,monospace;
font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
*{box-sizing:border-box}html,body{margin:0;background:transparent;color:var(--text)}body{padding:3px 3px 6px}
h1,h2,h3{margin:0 0 8px;line-height:1.25;font-weight:600;letter-spacing:-.01em}h1{font-size:22px;letter-spacing:-.02em}h2{font-size:17px}h3{font-size:14.5px}p{margin:0 0 8px}
.eyebrow{font-size:11.5px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:var(--text-3);margin-bottom:6px}
.display{font-size:34px;font-weight:650;letter-spacing:-.025em;line-height:1.1;font-variant-numeric:tabular-nums}.lead{font-size:15px;color:var(--text-2);line-height:1.5}
r-tab,r-steps,r-list{display:block}
r-steps{padding-top:2px}r-list>r-item+r-item{border-top:1px solid var(--border)}
dl.kv{display:grid;grid-template-columns:1fr auto;gap:8px 16px;margin:0;font-size:13.5px}dl.kv dt{color:var(--text-2)}dl.kv dd{margin:0;text-align:right;font-weight:500;font-variant-numeric:tabular-nums}
dl.kv .total{padding-top:8px;border-top:1px solid var(--border);font-size:15px;color:var(--text);font-weight:600}
hr{border:0;border-top:1px solid var(--border);margin:14px 0}
body>*+*{margin-top:12px}body>.eyebrow+*{margin-top:0}body>r-action+r-action{margin-left:6px}
a{color:var(--accent-text);text-decoration:none}a:hover{text-decoration:underline}.muted{color:var(--text-2)}small,.small{font-size:12px;color:var(--text-3)}
code,pre{font-family:var(--mono);font-size:12.5px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:16px}
.row{display:flex;flex-wrap:wrap;gap:10px;align-items:center}.stack{display:flex;flex-direction:column;gap:10px}
.grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr))}
.stat{display:flex;flex-direction:column;gap:2px}.stat-label{font-size:12px;color:var(--text-2)}.stat-value{font-size:22px;font-weight:600;font-variant-numeric:tabular-nums}
.badge{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;font-size:11px;background:var(--surface-2);color:var(--text-2)}
.note{padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:var(--surface-2);font-size:13px}
.badge.info,.note.info{background:var(--info-bg);color:var(--info-text);border-color:transparent}
.badge.good,.note.good{background:var(--good-bg);color:var(--good-text);border-color:transparent}
.badge.warn,.note.warn{background:var(--warn-bg);color:var(--warn-text);border-color:transparent}
.badge.bad,.note.bad{background:var(--bad-bg);color:var(--bad-text);border-color:transparent}
button,.btn{font:inherit;color:var(--text);background:var(--surface-2);border:1px solid var(--border);border-radius:999px;padding:6px 14px;cursor:pointer;transition:background .15s,transform .1s}
button:hover,.btn:hover{background:#303030}button:active,.btn:active{transform:scale(.98)}
button:disabled,.btn:disabled{opacity:.45;cursor:default;transform:none}button:disabled:hover{background:var(--surface-2)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.btn-primary{background:var(--text);color:#121212;border-color:transparent}.btn-primary:hover{background:#fff}.btn-primary:disabled:hover{background:var(--text)}
.seg{display:inline-flex;gap:2px;padding:2px;border-radius:999px;background:var(--surface-2)}.seg button{border:0;background:transparent;color:var(--text-2)}
.seg button[aria-pressed=true]{background:var(--surface);color:var(--text);box-shadow:0 0 0 1px var(--border)}
input,select,textarea{font:inherit;color:var(--text);background:var(--field);border:1px solid var(--border);border-radius:8px;padding:6px 9px;transition:border-color .15s}
input:hover,select:hover,textarea:hover{border-color:var(--border-strong)}input:disabled,select:disabled,textarea:disabled{opacity:.5}
input::placeholder,textarea::placeholder{color:var(--text-3)}textarea{min-height:80px;resize:vertical}
[aria-invalid=true]{border-color:var(--bad)!important}
input[type=checkbox],input[type=radio]{width:16px;height:16px;margin:0;accent-color:var(--accent)}
input[type=range]{-webkit-appearance:none;appearance:none;height:4px;padding:0;border:0;border-radius:2px;background:var(--border-strong)}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;border-radius:50%;background:var(--text);border:3px solid var(--accent);cursor:pointer}
label{font-size:13px;color:var(--text-2)}
table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:7px 9px;border-bottom:1px solid var(--border)}th{color:var(--text-2);font-weight:500}
svg text{fill:var(--text-2)}
svg text.t{font:400 14px -apple-system,"Segoe UI",sans-serif;fill:var(--text)}svg text.ts{font:400 12px -apple-system,"Segoe UI",sans-serif;fill:var(--text-2)}
svg text.th{font:500 14px -apple-system,"Segoe UI",sans-serif;fill:var(--text)}
svg .box>rect,svg .box>circle,svg .box>ellipse,svg rect.box{fill:var(--surface-2);stroke:var(--border-strong)}
svg .node{cursor:pointer;transition:opacity .15s}svg .node:hover{opacity:.8}
svg .arr{stroke:var(--text-2);stroke-width:1.5;fill:none}svg .leader{stroke:var(--text-3);stroke-width:.5;stroke-dasharray:4 4;fill:none}
${Object.entries({
  purple: ['#3c3489', '#afa9ec', '#cecbf6'], teal: ['#085041', '#5dcaa5', '#9fe1cb'], coral: ['#712b13', '#f0997b', '#f5c4b3'],
  pink: ['#72243e', '#ed93b1', '#f4c0d1'], gray: ['#444441', '#b4b2a9', '#d3d1c7'], blue: ['#0c447c', '#85b7eb', '#b5d4f4'],
  green: ['#27500a', '#97c459', '#c0dd97'], amber: ['#633806', '#ef9f27', '#fac775'], red: ['#791f1f', '#f09595', '#f7c1c1'],
}).map(([c, [fill, stroke, text]]) => `svg .c-${c}>rect,svg .c-${c}>circle,svg .c-${c}>ellipse,svg rect.c-${c},svg circle.c-${c},svg ellipse.c-${c},svg path.c-${c}{fill:${fill};stroke:${stroke}}
svg .c-${c} text,svg .c-${c} text.t,svg .c-${c} text.th{fill:${text}}svg .c-${c} text.ts{fill:${stroke}}`).join('\n')}
body>*{animation:ui-in .35s cubic-bezier(.22,1,.36,1) both}body>:nth-child(2){animation-delay:.05s}body>:nth-child(3){animation-delay:.1s}
body>:nth-child(4){animation-delay:.15s}body>:nth-child(n+5){animation-delay:.2s}
html.draft{overflow:hidden}html.settled body>*,html.draft body>*{animation:none}.morph-enter{animation:ui-in .3s cubic-bezier(.22,1,.36,1) both}
@keyframes ui-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`;

// Runs before the widget's own code. The only way out of the sandbox is these postMessages.
// Heights use the unrounded box too: scrollHeight rounds down, which left fractional content a sliver to scroll.
const BRIDGE_JS = `(()=>{const post=(kind,data)=>parent.postMessage(Object.assign({relayUi:1,kind},data),'*');
window.relay=Object.freeze(Object.assign({},window.__relayKit,{sendPrompt(text){post('prompt',{text:String(text).slice(0,2000)})},openLink(url){post('link',{url:String(url)})}}));
let last=0;const size=()=>{const d=document.documentElement,h=Math.ceil(Math.max(d.scrollHeight,d.getBoundingClientRect().height));if(Math.abs(h-last)>1){last=h;post('resize',{height:h})}};
new ResizeObserver(size).observe(document.documentElement);addEventListener('load',size);
addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[href]');if(!a||a.getAttribute('href').startsWith('#'))return;e.preventDefault();if(a.protocol==='https:')post('link',{url:a.href})},true);
addEventListener('error',e=>post('error',{message:String(e.message||e.error||'Script error').slice(0,400)}));
addEventListener('unhandledrejection',e=>post('error',{message:String(e.reason&&e.reason.message||e.reason).slice(0,400)}));})();`;

const CSP = [
  "default-src 'none'", `script-src 'unsafe-inline' ${UI_SCHEME}:`, `style-src 'unsafe-inline'`, 'img-src data: blob:', 'font-src data:',
  'media-src data: blob:', "connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'", "object-src 'none'",
].join('; ');

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
// Keep author code from closing our own <script>/<style> wrappers early.
const safeScript = (s: string) => s.replace(/<\/script/gi, '<\\/script');
const safeStyle = (s: string) => s.replace(/<\/style/gi, '<\\/style');

/** `settled`: the view replaces a draft the user already watched build, so it skips the entrance animation. */
export function widgetDocument(ui: UiPayload, accent?: string, settled = false): string {
  const accentCss = accent ? `:root{--accent:${accent}}` : '';
  return `<!doctype html><html lang="en"${settled ? ' class="settled"' : ''}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(ui.title)}</title>
<style>${BASE_CSS}${accentCss}</style><style>${safeStyle(ui.css ?? '')}</style><script src="${UI_SCHEME}://lib/kit.js"></script><script>${BRIDGE_JS}</script></head>
<body>${ui.html}<script>${safeScript(ui.js ?? '')}</script></body></html>`;
}

// Draft pages only report their height. They take { relayUiDraft: 1, html, css } from the parent: html is already
// passed through previewHtml (no scripts or handlers) and css is sent only once the agent finished it.
const DRAFT_JS = `(()=>{window.relay=window.__relayKit;let last=0;const size=()=>{const d=document.documentElement,h=Math.ceil(Math.max(d.scrollHeight,d.getBoundingClientRect().height));if(Math.abs(h-last)>1){last=h;parent.postMessage({relayUi:1,kind:'resize',height:h},'*')}};
new ResizeObserver(size).observe(document.documentElement);
addEventListener('message',e=>{const d=e.data;if(e.source!==parent||!d||d.relayUiDraft!==1)return;
const style=document.getElementById('author-css');if(style.textContent!==(d.css||''))style.textContent=d.css||'';
const html=String(d.html||'');
try{Idiomorph.morph(document.body,html,{morphStyle:'innerHTML',callbacks:{afterNodeAdded(n){if(n.nodeType===1){n.classList.add('morph-enter');n.addEventListener('animationend',()=>n.classList.remove('morph-enter'),{once:true})}}}})}
catch{document.body.innerHTML=html}size()});
parent.postMessage({relayUi:1,kind:'draft-ready'},'*');})();`;

export function draftDocument(accent?: string): string {
  const accentCss = accent ? `:root{--accent:${accent}}` : '';
  return `<!doctype html><html lang="en" class="draft"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1"><style>${BASE_CSS}${accentCss}</style><style id="author-css"></style>
<script src="${UI_SCHEME}://lib/idiomorph.js"></script><script src="${UI_SCHEME}://lib/kit.js"></script><script>${DRAFT_JS}</script></head><body></body></html>`;
}

/**
 * Serves relay-ui://widget/<messageId>, relay-ui://draft/<agentId> and relay-ui://lib/<name>. `lookup` returns the
 * stored view for a message id; `accentFor` an agent's accent. Accent colors are hex-only (custom colors are
 * validated as #rrggbb; presets map to known hex values).
 */
export function handleUiScheme(lookup: (id: string) => { ui: UiPayload; accent?: string } | undefined, accentFor: (agentId: string) => string | undefined) {
  protocol.handle(UI_SCHEME, request => {
    const url = new URL(request.url);
    const headers = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
    if (url.hostname === 'widget') {
      const found = lookup(url.pathname.slice(1));
      if (!found) return new Response('Not found', { status: 404 });
      return new Response(widgetDocument(found.ui, found.accent, url.searchParams.has('settled')), { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (url.hostname === 'draft') {
      return new Response(draftDocument(accentFor(url.pathname.slice(1))), { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (url.hostname === 'lib') {
      if (url.pathname === '/kit.js') return new Response(kitSource(), { headers: { ...headers, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'max-age=86400' } });
      const rel = LIBS[url.pathname.slice(1)];
      if (!rel) return new Response('Not found', { status: 404 });
      // Read straight from node_modules: package export maps can hide these dist files from require.resolve.
      const file = path.join(app.getAppPath(), 'node_modules', ...rel.split('/'));
      return new Response(fs.readFileSync(file), { headers: { ...headers, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'max-age=86400' } });
    }
    return new Response('Not found', { status: 404 });
  });
}

let kitJs: string | undefined;
/** The component kit as a script: the runtime function with the icon set baked in. */
export const kitSource = () => (kitJs ??= `(${kitRuntime.toString()})(${JSON.stringify(UI_ICONS)});`);

/** Widget frames may only ever show relay-ui: documents; block any attempt to navigate a frame elsewhere. */
export function guardWidgetFrames(contents: WebContents) {
  contents.on('will-frame-navigate', e => {
    if (e.isMainFrame) return;
    if (!e.url.startsWith(`${UI_SCHEME}:`)) e.preventDefault();
  });
}
