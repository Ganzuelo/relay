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
import { app, protocol, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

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

/** Instructions appended to every Relay-capable agent's prompt while Intelligent UI is on. */
export const UI_INSTRUCTIONS = [
  '## Interactive answers (Relay)',
  'You can answer with an interactive view by calling the Relay tool `render_ui`. Use it when an interface is genuinely clearer or more useful than prose: comparing options, charts or data trends, calculators and estimators, explorable diagrams (click a part to learn about it), timelines, step-by-step walkthroughs, or choices the user should make by clicking.',
  'Keep plain text for short answers, conversation, code, and anything the user wants to copy. Do not use a view just to decorate an answer. A one-line lead-in before the view is enough; do not describe the view after showing it. Prefer one focused view per answer; you can combine prose and a view.',
  'The user is reading this chat inside Relay, so `render_ui` is how to show them something visual or interactive. Do not create HTML files, open a browser, or use other visualization skills for that; only write files when the user asks for a file. Embed the data in the view (you may look it up first).',
].join('\n');

/** Tool description: the design contract the agent writes against. */
export const RENDER_UI_DESCRIPTION = `Show the user an interactive view in the chat (Relay's Intelligent UI). Provide self-contained HTML, optional CSS and optional JavaScript; Relay wraps them in a themed page inside a sandbox.

Rules:
- No network: no fetch/XHR/WebSocket, no external scripts, images, fonts or iframes. Inline all data. Images only as inline SVG or data: URIs.
- Libraries (optional): <script src="relay-ui://lib/chart.js"></script> (Chart.js 4) and <script src="relay-ui://lib/d3.js"></script> (D3 7). Put these tags in the html.
- Your js runs after the html is in the page (no need for DOMContentLoaded). Prefer attaching handlers with addEventListener in js.
- Theme: the page is dark and already styled. Use CSS variables --bg, --surface, --surface-2, --text, --text-2, --text-3, --border, --accent, --accent-text, --good, --warn, --bad and chart palette --c1..--c6. Ready-made classes: .card, .row (flex, wraps), .grid (auto-fit columns), .stack (vertical gap), .stat (.stat-label/.stat-value), .muted, .badge, .btn, .btn-primary, .seg (segmented buttons: buttons with aria-pressed), table, input, select, input[type=range], label. Fonts are the system UI font.
- Make it work well: real controls with labels, keyboard access, responsive (it may be 400–760px wide), clear empty/error states, units shown, validate numeric inputs (no NaN/Infinity), respect prefers-reduced-motion.
- Interactions stay local (filters, sliders, toggles update instantly). For a deliberate follow-up the user chooses, call relay.sendPrompt("question text") from a button click; it sends that text to you as the user's next message. Never send automatically (on load, timers or input changes). relay.openLink("https://...") opens a link in the user's browser.
- Keep it under ${MAX_UI_BYTES / 1000} KB. height is the initial height in px; the view resizes to fit its content.`;

const BASE_CSS = `
:root{color-scheme:dark;--bg:#161616;--surface:#1f1f1f;--surface-2:#262626;--text:#f5f5f5;--text-2:#f5f5f5a8;--text-3:#f5f5f58a;--border:#f5f5f51a;
--accent:#1884fc;--accent-text:#4d9bff;--good:#14c370;--warn:#f69412;--bad:#fc2c3e;
--c1:#1884fc;--c2:#f69412;--c3:#14c370;--c4:#905afb;--c5:#fb3499;--c6:#13b8a3;--radius:12px;
font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--text)}body{padding:14px}
h1,h2,h3{margin:0 0 8px;line-height:1.25}h1{font-size:18px}h2{font-size:16px}h3{font-size:14px}p{margin:0 0 8px}
a{color:var(--accent-text)}.muted{color:var(--text-2)}small,.small{font-size:12px;color:var(--text-3)}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:14px}
.row{display:flex;flex-wrap:wrap;gap:10px;align-items:center}.stack{display:flex;flex-direction:column;gap:10px}
.grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(160px,1fr))}
.stat{display:flex;flex-direction:column;gap:2px}.stat-label{font-size:12px;color:var(--text-2)}.stat-value{font-size:22px;font-weight:600}
.badge{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;font-size:11px;background:var(--surface-2);color:var(--text-2)}
button,.btn{font:inherit;color:var(--text);background:var(--surface-2);border:1px solid var(--border);border-radius:999px;padding:6px 14px;cursor:pointer}
button:hover,.btn:hover{background:#303030}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.btn-primary{background:var(--text);color:#121212;border-color:transparent}.btn-primary:hover{background:#fff}
.seg{display:inline-flex;gap:2px;padding:2px;border-radius:999px;background:var(--surface-2)}.seg button{border:0;background:transparent;color:var(--text-2)}
.seg button[aria-pressed=true]{background:var(--surface);color:var(--text);box-shadow:0 0 0 1px var(--border)}
input,select,textarea{font:inherit;color:var(--text);background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:6px 9px}
input[type=range]{padding:0;accent-color:var(--accent)}label{font-size:13px;color:var(--text-2)}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:7px 9px;border-bottom:1px solid var(--border)}th{color:var(--text-2);font-weight:500}
svg text{fill:var(--text-2)}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`;

// Runs before the widget's own code. The only way out of the sandbox is these postMessages.
const BRIDGE_JS = `(()=>{const post=(kind,data)=>parent.postMessage(Object.assign({relayUi:1,kind},data),'*');
window.relay=Object.freeze({sendPrompt(text){post('prompt',{text:String(text).slice(0,2000)})},openLink(url){post('link',{url:String(url)})}});
let last=0;const size=()=>{const h=Math.ceil(document.documentElement.scrollHeight);if(Math.abs(h-last)>1){last=h;post('resize',{height:h})}};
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

export function widgetDocument(ui: UiPayload, accent?: string): string {
  const accentCss = accent ? `:root{--accent:${accent}}` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(ui.title)}</title>
<style>${BASE_CSS}${accentCss}</style><style>${safeStyle(ui.css ?? '')}</style><script>${BRIDGE_JS}</script></head>
<body>${ui.html}<script>${safeScript(ui.js ?? '')}</script></body></html>`;
}

/**
 * Serves relay-ui://widget/<messageId> and relay-ui://lib/<name>. `lookup` returns the stored view for a message id.
 * Accent colors are hex-only (custom colors are validated as #rrggbb; presets map to known hex values).
 */
export function handleUiScheme(lookup: (id: string) => { ui: UiPayload; accent?: string } | undefined) {
  protocol.handle(UI_SCHEME, request => {
    const url = new URL(request.url);
    const headers = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
    if (url.hostname === 'widget') {
      const found = lookup(url.pathname.slice(1));
      if (!found) return new Response('Not found', { status: 404 });
      return new Response(widgetDocument(found.ui, found.accent), { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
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
