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

export const UI_SCHEME = 'relay-ui';
export const MAX_UI_BYTES = 150_000;

export interface UiPayload { title: string; html: string; css?: string; js?: string; height?: number }

/** Must run before app 'ready'. */
export function registerUiScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: UI_SCHEME, privileges: { standard: true, secure: true } }]);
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
  'You can answer with an interactive view by calling the Relay tool `render_ui`. Use it when an interface is genuinely clearer or more useful than prose: comparing options, charts or data trends, calculators and estimators, explorable diagrams (click a part to learn about it), timelines, step-by-step walkthroughs, or choices the user should make by clicking.',
  'Keep plain text for short answers, conversation, code, and anything the user wants to copy. Do not use a view just to decorate an answer. A one-line lead-in before the view is enough; do not describe the view after showing it. Prefer one focused view per answer; you can combine prose and a view.',
  'To change or regenerate a view you showed earlier (for example when the user asks to change the "Tip calculator" view), call `render_ui` again with the complete new version and `replaces` set to the view id from its earlier result. Without `replaces`, a view is a new, separate card.',
  'For plain tabular data with more than a few rows, `show_table` gives the user a sortable, copyable table without you writing HTML. When you need several answers from the user at once, `show_form` asks for them in one card (then end your turn); for a single multiple-choice question use `ask_user`.',
  'The user is reading this chat inside Relay, so `render_ui` is how to show them something visual or interactive. Do not create HTML files, open a browser, or use other visualization skills for that; only write files when the user asks for a file. Embed the data in the view (you may look it up first).',
].join('\n');

/** Tool description: the design contract the agent writes against. */
export const RENDER_UI_DESCRIPTION = `Show the user an interactive view in the chat (Relay's Intelligent UI). Provide self-contained HTML, optional CSS and optional JavaScript; Relay wraps them in a themed page inside a sandbox.

Rules:
- Write the arguments in this order: title, height, css, html, js. The user watches the view build as you write it: styles apply once css is done, html appears as it streams, and js runs when the call finishes. So keep css lean, write html top to bottom with real content (not empty containers that js fills), and keep script tags out of the html except library tags.
- No network: no fetch/XHR/WebSocket, no external scripts, images, fonts or iframes. Inline all data. Images only as inline SVG or data: URIs.
- Libraries (optional): <script src="relay-ui://lib/chart.js"></script> (Chart.js 4) and <script src="relay-ui://lib/d3.js"></script> (D3 7). Put these tags in the html.
- Your js runs after the html is in the page (no need for DOMContentLoaded). Prefer attaching handlers with addEventListener in js.
- Theme: the page is dark and already styled; build on it instead of restyling. Use CSS variables for every color (never hardcode text or background hex): --bg, --surface, --surface-2, --text, --text-2, --text-3, --border, --border-strong, --accent, --accent-text, --good, --warn, --bad, tinted pairs --info-bg/--info-text, --good-bg/--good-text, --warn-bg/--warn-text, --bad-bg/--bad-text, and chart palette --c1..--c6 (for canvas charts read them with getComputedStyle). Fonts are the system UI font; --mono for code.
- Ready-made classes: .card, .row (flex, wraps), .grid (auto-fit columns), .stack (vertical gap), .stat (.stat-label/.stat-value), .muted, .badge (+ .good/.warn/.bad/.info), .note (callout box, + .good/.warn/.bad/.info), .btn, .btn-primary, .seg (segmented buttons: buttons with aria-pressed), table, input, select, textarea, input[type=range], checkbox/radio, label. Form controls are pre-styled, including focus, disabled and [aria-invalid=true]. Top-level elements fade in on load.
- Diagrams: prefer inline SVG with <svg width="100%" viewBox="0 0 680 H"> (H = lowest element's bottom + 40; keep content within x 40–640). Classes: text .th (14px heading), .t (14px), .ts (12px secondary); shapes .box (neutral), .node (clickable, hover), .arr (connector), .leader (dashed annotation line); color ramps on a <g> or shape: .c-blue .c-teal .c-green .c-amber .c-coral .c-red .c-pink .c-purple .c-gray (they set fill, stroke and text colors). Use 2–3 ramps per diagram and let color mean something (category or intensity), not a rainbow. Two text sizes (14/12) and two weights (400/500); sentence case. Size boxes to their text (about 8px per character at 14px, plus 48px padding); one-line boxes 44px tall, two-line 56px; at most 4–5 nodes per row and at least 60px between boxes; never route a connector through a box. Every connector path needs fill="none". Centered labels use text-anchor="middle" dominant-baseline="central". For arrowheads define <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M2 1L8 5L2 9" fill="none" stroke="context-stroke" stroke-width="1.5" stroke-linecap="round"/></marker>. Several small diagrams beat one dense one. Give each SVG a <title> or an adjacent text summary.
- Make it work well: real controls with visible labels, type="button" on non-submit buttons, keyboard access, responsive (it may be 400–760px wide; use repeat(auto-fit,minmax(min(100%,16rem),1fr)) for grids), clear empty/error states, units shown, respect prefers-reduced-motion. Validate numeric inputs with valueAsNumber, Number.isFinite and domain bounds; never show NaN, Infinity or a stale result, and mark bad inputs aria-invalid. Format numbers with Intl.NumberFormat. Put results in a role="status" element. Insert user-entered strings with textContent, not innerHTML. Give charts a text summary or data table. Update charts in place instead of recreating them on every input.
- Data: use the user's numbers or data you actually looked up. Label illustrative values as sample data inside the view; never invent live prices, weather or metrics. State formulas and assumptions in the view.
- Interactions stay local (filters, sliders, toggles update instantly). For a deliberate follow-up the user chooses, call relay.sendPrompt("question text") from a button click; it sends that text to you as the user's next message. Never send automatically (on load, timers or input changes). relay.openLink("https://...") opens a link in the user's browser.
- Keep it under ${MAX_UI_BYTES / 1000} KB. height is the initial height in px; the view resizes to fit its content.`;

// Tinted pairs, SVG diagram classes and color ramps follow CopilotKit/OpenIntelligentUI's design system (MIT),
// using its dark-mode values since Relay is dark-only.
const BASE_CSS = `
:root{color-scheme:dark;--bg:#161616;--surface:#1f1f1f;--surface-2:#262626;--text:#f5f5f5;--text-2:#f5f5f5a8;--text-3:#f5f5f58a;--border:#f5f5f51a;--border-strong:#f5f5f533;
--accent:#1884fc;--accent-text:#4d9bff;--good:#14c370;--warn:#f69412;--bad:#fc2c3e;
--info-bg:#0c447c;--info-text:#85b7eb;--good-bg:#173404;--good-text:#97c459;--warn-bg:#412402;--warn-text:#ef9f27;--bad-bg:#501313;--bad-text:#f09595;
--c1:#1884fc;--c2:#f69412;--c3:#14c370;--c4:#905afb;--c5:#fb3499;--c6:#13b8a3;--radius:12px;
--mono:ui-monospace,"Cascadia Mono",Consolas,monospace;
font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--text)}body{padding:14px}
h1,h2,h3{margin:0 0 8px;line-height:1.25;font-weight:600}h1{font-size:18px}h2{font-size:16px}h3{font-size:14px}p{margin:0 0 8px}
a{color:var(--accent-text);text-decoration:none}a:hover{text-decoration:underline}.muted{color:var(--text-2)}small,.small{font-size:12px;color:var(--text-3)}
code,pre{font-family:var(--mono);font-size:12.5px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:14px}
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
input,select,textarea{font:inherit;color:var(--text);background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:6px 9px;transition:border-color .15s}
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
window.relay=Object.freeze({sendPrompt(text){post('prompt',{text:String(text).slice(0,2000)})},openLink(url){post('link',{url:String(url)})}});
let last=0;const size=()=>{const d=document.documentElement,h=Math.ceil(Math.max(d.scrollHeight,d.getBoundingClientRect().height));if(Math.abs(h-last)>1){last=h;post('resize',{height:h})}};
new ResizeObserver(size).observe(document.documentElement);addEventListener('load',size);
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
<style>${BASE_CSS}${accentCss}</style><style>${safeStyle(ui.css ?? '')}</style><script>${BRIDGE_JS}</script></head>
<body>${ui.html}<script>${safeScript(ui.js ?? '')}</script></body></html>`;
}

// Draft pages only report their height. They take { relayUiDraft: 1, html, css } from the parent: html is already
// passed through previewHtml (no scripts or handlers) and css is sent only once the agent finished it.
const DRAFT_JS = `(()=>{let last=0;const size=()=>{const d=document.documentElement,h=Math.ceil(Math.max(d.scrollHeight,d.getBoundingClientRect().height));if(Math.abs(h-last)>1){last=h;parent.postMessage({relayUi:1,kind:'resize',height:h},'*')}};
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
<script src="${UI_SCHEME}://lib/idiomorph.js"></script><script>${DRAFT_JS}</script></head><body></body></html>`;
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
      const rel = LIBS[url.pathname.slice(1)];
      if (!rel) return new Response('Not found', { status: 404 });
      // Read straight from node_modules: package export maps can hide these dist files from require.resolve.
      const file = path.join(app.getAppPath(), 'node_modules', ...rel.split('/'));
      return new Response(fs.readFileSync(file), { headers: { ...headers, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'max-age=86400' } });
    }
    return new Response('Not found', { status: 404 });
  });
}

/** Widget frames may only ever show relay-ui: documents; block any attempt to navigate a frame elsewhere. */
export function guardWidgetFrames(contents: WebContents) {
  contents.on('will-frame-navigate', e => {
    if (e.isMainFrame) return;
    if (!e.url.startsWith(`${UI_SCHEME}:`)) e.preventDefault();
  });
}
