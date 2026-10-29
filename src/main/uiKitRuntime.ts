// @ts-nocheck -- browser code: serialized with toString() and served as relay-ui://lib/kit.js, never run in main.
/**
 * Relay's component kit for interactive views: custom elements with built-in styling and motion, so agents assemble
 * polished views instead of designing each one. Everything renders in shadow DOM (theme variables inherit in), and
 * hosts never get attributes the agent didn't write, so drafts can be morphed safely while they stream.
 *
 * Must stay self-contained: it is serialized with Function.prototype.toString and receives the icon set as its only input.
 */
export function kitRuntime(ICONS) {
  'use strict';
  if (window.__relayKit) return;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // A view replacing the draft the user watched build skips entrance motion (charts drawing, numbers counting).
  const motion = () => !reduceMotion && !document.documentElement.classList.contains('settled');
  const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name, size = 16) => ICONS[name]
    ? `<svg width="${+size || 16}" height="${+size || 16}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>` : '';
  const list = v => {
    if (v == null || v === '') return [];
    if (Array.isArray(v)) return v;
    const s = String(v).trim();
    if (s.startsWith('[')) { try { return JSON.parse(s); } catch { return []; } }
    return s.split(s.includes('|') ? '|' : ',').map(x => x.trim()).filter(Boolean);
  };
  const json = (v, fallback) => { if (v == null || v === '') return fallback; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return fallback; } };
  const toNum = v => (typeof v === 'number' ? v : v == null || v === '' ? NaN : Number(String(v).replace(/[,\s]/g, '').replace(/^[$€£¥]/, '').replace(/%$/, '')));
  // Named colors agents may use anywhere a color is accepted; anything else must be a hex value.
  const color = (c, i = 0) => {
    const named = { accent: '--accent', good: '--good', warn: '--warn', bad: '--bad', blue: '--c1', orange: '--c2', green: '--c3', violet: '--c4', purple: '--c4', pink: '--c5', teal: '--c6' };
    if (c && /^c[1-6]$/.test(c)) return cssVar('--' + c);
    if (c && named[c]) return cssVar(named[c]);
    if (c && /^#[0-9a-f]{3,8}$/i.test(c)) return c;
    return cssVar('--c' + ((i % 6) + 1));
  };
  const alpha = (hex, a) => {
    const h = hex.replace('#', ''), f = h.length === 3 ? h.split('').map(x => x + x).join('') : h.slice(0, 6);
    const n = parseInt(f, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };

  // ---- Formatting: "number", "number:1", "currency", "currency:EUR", "currency:USD:0", "percent", "percent:1",
  // "compact"; a leading "+" shows the sign. Percent takes percent units (12.5 -> "12.5%").
  function fmt(v, spec = 'number') {
    if (v == null || v === '') return '';
    const n = toNum(v);
    if (!Number.isFinite(n)) return String(v);
    let s = String(spec || 'number'), signed = false;
    if (s[0] === '+') { signed = true; s = s.slice(1); }
    const [kind, a, b] = s.split(':');
    const digits = d => (d !== undefined && d !== '' && !isNaN(+d) ? { minimumFractionDigits: +d, maximumFractionDigits: +d } : null);
    let o;
    if (kind === 'currency') {
      const code = a && isNaN(+a) ? a.toUpperCase() : 'USD';
      o = { style: 'currency', currency: code, ...(digits(a && !isNaN(+a) ? a : b) ?? {}) };
    } else if (kind === 'percent') {
      const d = digits(a) ?? (Number.isInteger(n) ? { maximumFractionDigits: 0 } : { maximumFractionDigits: 1 });
      return new Intl.NumberFormat(undefined, { ...d, ...(signed ? { signDisplay: 'exceptZero' } : {}) }).format(n) + '%';
    } else if (kind === 'compact') {
      o = { notation: 'compact', maximumFractionDigits: a !== undefined ? +a : 1 };
    } else o = digits(a) ?? { maximumFractionDigits: 2 };
    if (signed) o.signDisplay = 'exceptZero';
    try { return new Intl.NumberFormat(undefined, o).format(n); } catch { return String(n); }
  }
  fmt.currency = (n, code = 'USD', d) => fmt(n, `currency:${code}${d !== undefined ? ':' + d : ''}`);
  fmt.number = (n, d) => fmt(n, d !== undefined ? `number:${d}` : 'number');
  fmt.percent = (n, d) => fmt(n, d !== undefined ? `percent:${d}` : 'percent');
  fmt.compact = n => fmt(n, 'compact');
  // Axis ticks: the same format, compacted once numbers get long.
  const tickFmt = spec => v => {
    if (Math.abs(v) < 10000) return fmt(v, spec);
    const [kind, code] = String(spec || '').replace('+', '').split(':');
    if (kind === 'currency') { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: (code && isNaN(+code) ? code : 'USD').toUpperCase(), notation: 'compact', maximumFractionDigits: 1 }).format(v); } catch { /* fall through */ } }
    return kind === 'percent' ? fmt(v, spec) : fmt(v, 'compact');
  };

  const tween = (from, to, ms, step) => {
    if (!motion() || from === to) { step(to); return; }
    const start = performance.now();
    const frame = t => { const k = Math.min(1, (t - start) / ms), e = 1 - Math.pow(1 - k, 3); step(from + (to - from) * e); if (k < 1) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  };

  // ---- Base element
  const BASE = `:host{font:inherit;color:var(--text);-webkit-font-smoothing:antialiased}*{box-sizing:border-box}
button{font:inherit;color:inherit;background:none;border:0;margin:0;padding:0;cursor:pointer}button:disabled{cursor:default}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.num{font-variant-numeric:tabular-nums}
svg{display:block;flex:none}[hidden]{display:none!important}`;
  const baseSheet = new CSSStyleSheet();
  baseSheet.replaceSync(BASE);
  class KitEl extends HTMLElement {
    constructor() {
      super();
      this.root = this.attachShadow({ mode: 'open', ...(this.constructor.shadow ?? {}) });
      this.root.adoptedStyleSheets = [baseSheet, this.constructor.sheet];
    }
    connectedCallback() { if (!this.built) { this.built = true; this.build?.(); } this.update?.(); }
    attributeChangedCallback() { if (this.built) this.update?.(); }
    a(name, d = '') { const v = this.getAttribute(name); return v === null ? d : v; }
    n(name, d) { const v = toNum(this.getAttribute(name)); return Number.isFinite(v) ? v : d; }
    has(name) { return this.hasAttribute(name) && this.getAttribute(name) !== 'false'; }
    $(sel) { return this.root.querySelector(sel); }
    emit(type) { this.dispatchEvent(new Event(type, { bubbles: true, composed: true })); }
    changed() { this.emit('input'); this.emit('change'); }
  }
  const define = (name, cls, css) => {
    cls.sheet = new CSSStyleSheet();
    cls.sheet.replaceSync(css);
    if (!customElements.get(name)) customElements.define(name, cls);
  };

  // ---- <r-icon name size>
  define('r-icon', class extends KitEl {
    static observedAttributes = ['name', 'size'];
    update() { this.root.innerHTML = icon(this.a('name'), this.n('size', 16)); }
  }, ':host{display:inline-flex;vertical-align:-.15em;flex:none}');

  // ---- <r-stat label value format delta delta-format invert tone caption icon size>
  define('r-stat', class extends KitEl {
    static observedAttributes = ['label', 'value', 'format', 'delta', 'delta-format', 'invert', 'tone', 'caption', 'icon', 'size'];
    build() { this.root.innerHTML = '<div class="label"><span class="ic"></span><span class="lt"></span></div><div class="row"><span class="value num"></span><span class="delta num"></span></div><div class="cap"></div>'; }
    get value() { return this.a('value'); }
    set value(v) { this.setAttribute('value', v); }
    update() {
      this.$('.ic').innerHTML = icon(this.a('icon'), 14);
      this.$('.lt').textContent = this.a('label');
      this.$('.cap').textContent = this.a('caption');
      const raw = this.a('value'), n = toNum(raw), spec = this.a('format', 'number'), el = this.$('.value');
      if (Number.isFinite(n) && raw.trim() !== '') {
        const from = this.shown ?? (motion() ? 0 : n);
        this.shown = n;
        tween(from, n, 700, x => { el.textContent = fmt(Number.isInteger(n) && !spec.includes(':') && !spec.startsWith('currency') ? Math.round(x) : x, spec); });
      } else { this.shown = undefined; el.textContent = raw; }
      const d = this.a('delta'), box = this.$('.delta');
      box.hidden = !d;
      if (d) {
        const dn = toNum(d), sign = Number.isFinite(dn) ? Math.sign(dn) : /^\s*[-−]/.test(d) ? -1 : /^\s*\+/.test(d) ? 1 : 0;
        const tone = this.a('tone') || (sign === 0 ? 'neutral' : (sign > 0) !== this.has('invert') ? 'good' : 'bad');
        box.className = 'delta num ' + tone;
        box.innerHTML = icon(sign > 0 ? 'trending-up' : sign < 0 ? 'trending-down' : 'minus', 13)
          + esc(Number.isFinite(dn) && /^[-+]?[\d.,]+$/.test(d.trim()) ? fmt(dn, this.a('delta-format', '+number')) : d);
      }
    }
  }, `:host{display:block;min-width:0}.label{display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--text-2);min-height:18px}
.ic{color:var(--accent-text);display:inline-flex}.ic:empty{display:none}
.row{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 10px;margin-top:4px}
.value{font-size:28px;font-weight:600;letter-spacing:-.02em;line-height:1.15}
:host([size=lg]) .value{font-size:40px;letter-spacing:-.025em}:host([size=sm]) .value{font-size:20px}
.delta{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;font-weight:500;padding:2px 8px 2px 6px;border-radius:999px;transform:translateY(-3px)}
.delta.good{color:var(--good-text);background:color-mix(in srgb,var(--good) 14%,transparent)}
.delta.bad{color:var(--bad-text);background:color-mix(in srgb,var(--bad) 15%,transparent)}
.delta.warn{color:var(--warn-text);background:color-mix(in srgb,var(--warn) 15%,transparent)}
.delta.neutral{color:var(--text-2);background:var(--surface-2)}.cap{font-size:12px;color:var(--text-3);margin-top:2px}.cap:empty{display:none}`);

  // ---- <r-meter label value max format color caption show="percent|value|none">
  define('r-meter', class extends KitEl {
    static observedAttributes = ['label', 'value', 'max', 'format', 'color', 'tone', 'caption', 'show'];
    build() { this.root.innerHTML = '<div class="head"><span class="lt"></span><span class="v num"></span></div><div class="track"><div class="fill"></div></div><div class="cap"></div>'; }
    get value() { return this.n('value', 0); }
    set value(v) { this.setAttribute('value', v); }
    update() {
      const v = this.n('value', 0), max = this.n('max', 100), p = Math.max(0, Math.min(100, (v / (max || 1)) * 100));
      this.$('.lt').textContent = this.a('label');
      const show = this.a('show', 'value');
      this.$('.v').textContent = show === 'none' ? '' : show === 'percent' ? fmt(p, 'percent') : fmt(v, this.a('format', 'number')) + (this.has('max') ? ' / ' + fmt(max, this.a('format', 'number')) : '');
      this.$('.cap').textContent = this.a('caption');
      const fill = this.$('.fill');
      fill.style.background = color(this.a('color') || this.a('tone') || 'accent');
      if (!this.drawn && motion()) { this.drawn = true; fill.style.width = '0%'; requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = p + '%'; })); }
      else { this.drawn = true; fill.style.width = p + '%'; }
    }
  }, `:host{display:block}.head{display:flex;justify-content:space-between;gap:12px;font-size:13px;margin-bottom:7px}.lt{color:var(--text-2)}.v{font-weight:500}
.head:has(.lt:empty):has(.v:empty){display:none}.track{height:8px;border-radius:999px;background:var(--surface-2);overflow:hidden}
.fill{height:100%;border-radius:inherit;transition:width .9s cubic-bezier(.22,1,.36,1)}.cap{font-size:12px;color:var(--text-3);margin-top:6px}.cap:empty{display:none}`);

  // ---- <r-slider name label value min max step format>
  define('r-slider', class extends KitEl {
    static observedAttributes = ['label', 'value', 'min', 'max', 'step', 'format'];
    build() {
      this.root.innerHTML = '<div class="head"><label for="r" class="lt"></label><output class="num" for="r"></output></div><input id="r" type="range"><div class="ends num"><span class="lo"></span><span class="hi"></span></div>';
      const r = this.$('input');
      r.addEventListener('input', () => { this.v = r.valueAsNumber; this.paint(); });
      r.addEventListener('change', () => this.emit('change'));
    }
    get value() { return this.v ?? this.n('value', this.n('min', 0)); }
    set value(x) { this.setAttribute('value', x); }
    update() {
      const r = this.$('input'), min = this.n('min', 0), max = this.n('max', 100);
      r.min = min; r.max = max; r.step = this.a('step', 'any') || 'any';
      if (this.lastAttr !== this.a('value')) { this.lastAttr = this.a('value'); this.v = this.n('value', min); }
      r.value = this.v;
      this.$('.lt').textContent = this.a('label');
      this.$('.lo').textContent = fmt(min, this.a('format', 'number'));
      this.$('.hi').textContent = fmt(max, this.a('format', 'number'));
      this.paint();
    }
    paint() {
      const r = this.$('input'), min = +r.min, max = +r.max, v = r.valueAsNumber;
      r.style.setProperty('--p', ((v - min) / (max - min || 1)) * 100 + '%');
      this.$('output').textContent = fmt(v, this.a('format', 'number'));
    }
  }, `:host{display:block}.head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;font-size:13px}.lt{color:var(--text-2)}
output{font-size:15px;font-weight:600;color:var(--text)}
input{-webkit-appearance:none;appearance:none;width:100%;height:24px;margin:4px 0 0;background:transparent;cursor:pointer}
input::-webkit-slider-runnable-track{height:6px;border-radius:999px;background:linear-gradient(var(--accent),var(--accent)) 0/var(--p,50%) 100% no-repeat,var(--surface-2)}
input::-webkit-slider-thumb{-webkit-appearance:none;width:20px;height:20px;margin-top:-7px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.5),0 0 0 0 color-mix(in srgb,var(--accent) 35%,transparent);transition:box-shadow .15s}
input:hover::-webkit-slider-thumb{box-shadow:0 1px 3px rgba(0,0,0,.5),0 0 0 5px color-mix(in srgb,var(--accent) 25%,transparent)}
input:active::-webkit-slider-thumb{box-shadow:0 1px 3px rgba(0,0,0,.5),0 0 0 8px color-mix(in srgb,var(--accent) 22%,transparent)}
input:focus-visible{outline:none}input:focus-visible::-webkit-slider-thumb{box-shadow:0 0 0 3px var(--bg),0 0 0 5px var(--accent)}
.ends{display:flex;justify-content:space-between;font-size:11.5px;color:var(--text-3);margin-top:1px}:host([hide-ends]) .ends{display:none}`);

  // ---- <r-stepper name label value min max step format>
  define('r-stepper', class extends KitEl {
    static observedAttributes = ['label', 'value', 'min', 'max', 'step', 'format'];
    build() {
      this.root.innerHTML = '<span class="lt" id="l"></span><div class="box" role="group" aria-labelledby="l"><button class="b dec" aria-label="Decrease">−</button><output class="num" aria-live="polite"></output><button class="b inc" aria-label="Increase">+</button></div>';
      const go = dir => { const s = this.n('step', 1); this.v = this.clamp(Math.round((this.value + dir * s) / s) * s); this.paint(); this.changed(); };
      this.$('.dec').addEventListener('click', () => go(-1));
      this.$('.inc').addEventListener('click', () => go(1));
    }
    clamp(x) { return Math.min(this.n('max', Infinity), Math.max(this.n('min', -Infinity), x)); }
    get value() { return this.v ?? this.n('value', 0); }
    set value(x) { this.setAttribute('value', x); }
    update() {
      if (this.lastAttr !== this.a('value')) { this.lastAttr = this.a('value'); this.v = this.clamp(this.n('value', this.n('min', 0))); }
      this.$('.lt').textContent = this.a('label');
      this.paint();
    }
    paint() {
      this.$('output').textContent = fmt(this.value, this.a('format', 'number'));
      this.$('.dec').disabled = this.value <= this.n('min', -Infinity);
      this.$('.inc').disabled = this.value >= this.n('max', Infinity);
    }
  }, `:host{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px}.lt{color:var(--text-2)}.lt:empty{display:none}
.box{display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:999px;background:var(--surface-2)}
.b{width:30px;height:30px;border-radius:50%;font-size:17px;line-height:1;color:var(--text);transition:background .15s}.b:hover:not(:disabled){background:var(--surface-3)}.b:disabled{opacity:.35}
output{min-width:44px;text-align:center;font-size:15px;font-weight:600}`);

  // ---- <r-segmented name options value label block>  options: "A|B|C" or JSON ["A","B"] or [{"value","label"}]
  const options = el => list(el.a('options')).map(o => (typeof o === 'object' ? { value: String(o.value ?? o.label), label: String(o.label ?? o.value), icon: o.icon } : { value: String(o), label: String(o) }));
  define('r-segmented', class extends KitEl {
    static observedAttributes = ['options', 'value', 'label'];
    build() {
      this.root.innerHTML = '<div class="seg" role="radiogroup"><span class="pill"></span></div>';
      this.$('.seg').addEventListener('keydown', e => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const opts = options(this), i = opts.findIndex(o => o.value === this.value), d = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
        this.pick(opts[(i + d + opts.length) % opts.length].value, true);
      });
      new ResizeObserver(() => this.place(false)).observe(this);
    }
    get value() { return this.v ?? this.a('value', options(this)[0]?.value ?? ''); }
    set value(x) { this.setAttribute('value', x); }
    pick(v, focus) { this.v = v; this.paint(); if (focus) this.$('[aria-checked=true]')?.focus(); this.changed(); }
    update() {
      if (this.lastAttr !== this.a('value')) { this.lastAttr = this.a('value'); this.v = undefined; }
      const seg = this.$('.seg'), opts = options(this);
      seg.setAttribute('aria-label', this.a('label'));
      const key = JSON.stringify(opts);
      if (key !== this.key) {
        this.key = key;
        seg.querySelectorAll('button').forEach(b => b.remove());
        for (const o of opts) {
          const b = document.createElement('button');
          b.setAttribute('role', 'radio'); b.dataset.v = o.value;
          b.innerHTML = icon(o.icon, 14) + esc(o.label);
          b.addEventListener('click', () => this.pick(o.value));
          seg.append(b);
        }
      }
      this.paint();
    }
    paint() {
      for (const b of this.root.querySelectorAll('button')) { const on = b.dataset.v === this.value; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; }
      this.place(this.placed);
    }
    place(animate = true) {
      const b = this.$('[aria-checked=true]'), pill = this.$('.pill');
      if (!b || !b.offsetWidth) return;
      pill.style.transition = animate && motion() ? '' : 'none';
      pill.style.width = b.offsetWidth + 'px';
      pill.style.transform = `translateX(${b.offsetLeft - 3}px)`;
      this.placed = true;
    }
  }, `:host{display:inline-block;max-width:100%}:host([block]){display:block}
.seg{position:relative;display:inline-flex;max-width:100%;overflow-x:auto;scrollbar-width:none;padding:3px;border-radius:999px;background:var(--surface-2)}
:host([block]) .seg{display:flex}:host([block]) button{flex:1}
button{position:relative;z-index:1;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:6px 14px;border-radius:999px;font-size:13px;color:var(--text-2);white-space:nowrap;transition:color .2s}
button:hover{color:var(--text)}button[aria-checked=true]{color:var(--text);font-weight:500}
.pill{position:absolute;top:3px;bottom:3px;left:3px;width:0;border-radius:999px;background:var(--surface-3);box-shadow:0 1px 2px rgba(0,0,0,.35),inset 0 0 0 1px var(--border);transition:transform .28s cubic-bezier(.22,1,.36,1),width .28s cubic-bezier(.22,1,.36,1)}`);

  // ---- <r-toggle name label checked caption>
  define('r-toggle', class extends KitEl {
    static observedAttributes = ['label', 'checked', 'caption'];
    build() {
      this.root.innerHTML = '<div class="txt"><span class="lt" id="l"></span><span class="cap"></span></div><button role="switch" aria-labelledby="l"><span class="knob"></span></button>';
      this.$('button').addEventListener('click', () => { this.c = !this.checked; this.paint(); this.changed(); });
    }
    get checked() { return this.c ?? this.has('checked'); }
    set checked(x) { if (x) this.setAttribute('checked', ''); else this.removeAttribute('checked'); }
    get value() { return this.checked; }
    update() {
      if (this.lastAttr !== this.has('checked')) { this.lastAttr = this.has('checked'); this.c = undefined; }
      this.$('.lt').textContent = this.a('label'); this.$('.cap').textContent = this.a('caption');
      this.paint();
    }
    paint() { this.$('button').setAttribute('aria-checked', this.checked); }
  }, `:host{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13.5px}.txt{display:flex;flex-direction:column;gap:1px}
.cap{font-size:12px;color:var(--text-3)}.cap:empty{display:none}
button{flex:none;position:relative;width:38px;height:22px;border-radius:999px;background:var(--surface-3);box-shadow:inset 0 0 0 1px var(--border);transition:background .2s}
button[aria-checked=true]{background:var(--accent);box-shadow:none}
.knob{position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.4);transition:transform .22s cubic-bezier(.22,1,.36,1)}
button[aria-checked=true] .knob{transform:translateX(16px)}`);

  // ---- <r-chips name options value multi label>
  define('r-chips', class extends KitEl {
    static observedAttributes = ['options', 'value', 'multi', 'label'];
    build() { this.root.innerHTML = '<div class="chips" role="group"></div>'; }
    get value() {
      const sel = this.sel ?? list(this.a('value')).map(String);
      return this.has('multi') ? sel : sel[0] ?? '';
    }
    set value(x) { this.setAttribute('value', Array.isArray(x) ? JSON.stringify(x) : x); }
    update() {
      if (this.lastAttr !== this.a('value')) { this.lastAttr = this.a('value'); this.sel = undefined; }
      const box = this.$('.chips'), sel = new Set(this.has('multi') ? this.value : [this.value]);
      box.setAttribute('aria-label', this.a('label'));
      box.replaceChildren(...options(this).map(o => {
        const b = document.createElement('button');
        b.setAttribute('aria-pressed', sel.has(o.value));
        b.innerHTML = (sel.has(o.value) && this.has('multi') ? icon('check', 13) : icon(o.icon, 13)) + esc(o.label);
        b.addEventListener('click', () => {
          const cur = this.has('multi') ? [...this.value] : [];
          this.sel = this.has('multi') ? (cur.includes(o.value) ? cur.filter(x => x !== o.value) : [...cur, o.value]) : [o.value];
          this.update(); this.root.querySelectorAll('button')[options(this).findIndex(x => x.value === o.value)]?.focus(); this.changed();
        });
        return b;
      }));
    }
  }, `:host{display:block}.chips{display:flex;flex-wrap:wrap;gap:6px}
button{display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 12px;border-radius:999px;font-size:13px;color:var(--text-2);background:var(--surface);box-shadow:inset 0 0 0 1px var(--border);transition:background .15s,color .15s}
button:hover{color:var(--text);background:var(--surface-2)}
button[aria-pressed=true]{color:var(--accent-text);background:color-mix(in srgb,var(--accent) 16%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent) 45%,transparent)}`);

  // ---- <r-field name label type value min max step prefix suffix placeholder help>
  define('r-field', class extends KitEl {
    static observedAttributes = ['label', 'type', 'value', 'min', 'max', 'step', 'prefix', 'suffix', 'placeholder', 'help'];
    build() {
      this.root.innerHTML = '<label class="lt" for="i"></label><div class="box"><span class="pre"></span><input id="i"><span class="suf"></span></div><div class="help"></div>';
      const i = this.$('input');
      i.addEventListener('input', () => this.check());
      i.addEventListener('change', () => this.emit('change'));
    }
    get value() {
      const i = this.$('input');
      if (i.type !== 'number') return i.value;
      const n = i.valueAsNumber;
      return Number.isFinite(n) ? n : null;
    }
    set value(x) { this.setAttribute('value', x); }
    get valid() { return this.$('input').checkValidity() && !(this.$('input').type === 'number' && this.$('input').value !== '' && this.value === null); }
    update() {
      const i = this.$('input');
      i.type = ['number', 'text', 'date', 'email', 'search'].includes(this.a('type')) ? this.a('type') : 'number';
      for (const k of ['min', 'max', 'placeholder']) { if (this.has(k)) i.setAttribute(k, this.a(k)); else i.removeAttribute(k); }
      i.step = this.a('step', 'any');
      if (this.lastAttr !== this.a('value')) { this.lastAttr = this.a('value'); i.value = this.a('value'); }
      this.$('.lt').textContent = this.a('label');
      this.$('.pre').textContent = this.a('prefix'); this.$('.suf').textContent = this.a('suffix');
      this.$('.help').textContent = this.a('help');
      this.check();
    }
    check() { this.$('.box').classList.toggle('bad', !this.valid); this.$('input').setAttribute('aria-invalid', !this.valid); }
  }, `:host{display:block}.lt{display:block;font-size:13px;color:var(--text-2);margin-bottom:6px}.lt:empty{display:none}
.box{display:flex;align-items:center;gap:6px;height:38px;padding:0 12px;border-radius:10px;background:var(--field);box-shadow:inset 0 0 0 1px var(--border);transition:box-shadow .15s}
.box:hover{box-shadow:inset 0 0 0 1px var(--border-strong)}.box:focus-within{box-shadow:inset 0 0 0 1px var(--accent),0 0 0 3px color-mix(in srgb,var(--accent) 22%,transparent)}
.box.bad{box-shadow:inset 0 0 0 1px var(--bad)}
input{flex:1;min-width:0;height:100%;border:0;outline:0;background:transparent;color:var(--text);font:inherit;font-size:14.5px;font-variant-numeric:tabular-nums;color-scheme:dark}
input::placeholder{color:var(--text-3)}input::-webkit-inner-spin-button,input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.pre,.suf{color:var(--text-3);font-size:14px}.pre:empty,.suf:empty{display:none}.help{font-size:12px;color:var(--text-3);margin-top:5px}.help:empty{display:none}`);

  // ---- <r-tabs> with <r-tab label icon> children. Manual slot assignment: hidden tabs are simply not slotted, so
  // the light DOM keeps exactly the attributes the agent wrote.
  define('r-tabs', class extends KitEl {
    static shadow = { slotAssignment: 'manual' };
    static observedAttributes = ['value'];
    build() {
      this.root.innerHTML = '<div class="bar" role="tablist"><span class="ink"></span></div><div class="panel" role="tabpanel"><slot></slot></div>';
      this.i = 0;
      new MutationObserver(() => this.update()).observe(this, { childList: true, subtree: true, attributes: true, attributeFilter: ['label', 'icon'] });
      new ResizeObserver(() => this.ink(false)).observe(this);
      this.$('.bar').addEventListener('keydown', e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const n = this.tabs().length; this.select((this.i + (e.key === 'ArrowLeft' ? -1 : 1) + n) % n, true);
      });
    }
    tabs() { return [...this.children].filter(c => c.localName === 'r-tab'); }
    get value() { return this.tabs()[this.i]?.getAttribute('label') ?? ''; }
    select(i, focus) {
      this.i = i; this.update();
      if (focus) this.root.querySelectorAll('.bar button')[i]?.focus();
      const p = this.$('.panel'); if (motion()) { p.classList.remove('in'); void p.offsetWidth; p.classList.add('in'); }
      this.changed();
    }
    update() {
      const tabs = this.tabs(), bar = this.$('.bar');
      const want = this.a('value'); if (want && this.lastAttr !== want) { this.lastAttr = want; const k = tabs.findIndex(t => t.getAttribute('label') === want); if (k >= 0) this.i = k; }
      this.i = Math.min(this.i, Math.max(0, tabs.length - 1));
      const key = tabs.map(t => t.getAttribute('label') + '|' + t.getAttribute('icon')).join('\n');
      if (key !== this.key) {
        this.key = key;
        bar.querySelectorAll('button').forEach(b => b.remove());
        tabs.forEach((t, i) => {
          const b = document.createElement('button');
          b.setAttribute('role', 'tab');
          b.innerHTML = icon(t.getAttribute('icon'), 14) + esc(t.getAttribute('label') || `Tab ${i + 1}`);
          b.addEventListener('click', () => this.select(i));
          bar.append(b);
        });
      }
      bar.querySelectorAll('button').forEach((b, i) => { b.setAttribute('aria-selected', i === this.i); b.tabIndex = i === this.i ? 0 : -1; });
      this.$('slot').assign(...(tabs[this.i] ? [tabs[this.i]] : []));
      this.ink(this.inked);
    }
    ink(animate = true) {
      const b = this.root.querySelectorAll('.bar button')[this.i], ink = this.$('.ink');
      if (!b || !b.offsetWidth) return;
      ink.style.transition = animate && motion() ? '' : 'none';
      ink.style.width = b.offsetWidth + 'px'; ink.style.transform = `translateX(${b.offsetLeft}px)`;
      this.inked = true;
    }
  }, `:host{display:block}.bar{position:relative;display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;border-bottom:1px solid var(--border);margin-bottom:14px}
.bar button{display:inline-flex;align-items:center;gap:6px;padding:8px 10px 10px;font-size:13.5px;color:var(--text-2);white-space:nowrap;transition:color .15s}
.bar button:hover{color:var(--text)}.bar button[aria-selected=true]{color:var(--text);font-weight:500}
.ink{position:absolute;left:0;bottom:-1px;height:2px;width:0;border-radius:2px;background:var(--accent);transition:transform .3s cubic-bezier(.22,1,.36,1),width .3s cubic-bezier(.22,1,.36,1)}
.panel.in{animation:in .35s cubic-bezier(.22,1,.36,1)}@keyframes in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}`);
  define('r-tab', class extends HTMLElement {}, '');

  // ---- <r-steps> with <r-step title meta status="done|current|upcoming" icon>…details…</r-step>
  define('r-steps', class extends HTMLElement {}, '');
  define('r-step', class extends KitEl {
    static observedAttributes = ['title', 'meta', 'status', 'icon'];
    build() { this.root.innerHTML = '<div class="rail"><span class="dot"></span><span class="line"></span></div><div class="body"><div class="head"><span class="t"></span><span class="meta"></span></div><div class="content"><slot></slot></div></div>'; }
    update() {
      const st = this.a('status', 'upcoming');
      this.$('.dot').className = 'dot ' + st;
      this.$('.dot').innerHTML = st === 'done' ? icon('check', 11) : icon(this.a('icon'), 12);
      this.$('.t').textContent = this.a('title'); this.$('.meta').textContent = this.a('meta');
    }
  }, `:host{display:grid;grid-template-columns:22px 1fr;column-gap:12px}.rail{display:flex;flex-direction:column;align-items:center}
.dot{flex:none;display:grid;place-items:center;width:20px;height:20px;margin-top:1px;border-radius:50%;color:var(--text-3);box-shadow:inset 0 0 0 2px var(--border-strong);background:var(--bg)}
.dot.done{background:var(--accent);color:#fff;box-shadow:none}.dot.current{color:var(--accent-text);box-shadow:inset 0 0 0 2px var(--accent),0 0 0 4px color-mix(in srgb,var(--accent) 20%,transparent)}
.line{flex:1;width:2px;margin:4px 0;border-radius:2px;background:var(--border)}:host(:last-of-type) .line{display:none}
.body{padding-bottom:18px;min-width:0}:host(:last-of-type) .body{padding-bottom:0}
.head{display:flex;justify-content:space-between;align-items:baseline;gap:10px;min-height:22px}.t{font-weight:500;font-size:14px}
.meta{font-size:12px;color:var(--text-3);white-space:nowrap}.content{font-size:13px;color:var(--text-2);margin-top:2px}`);

  // Opens an https link through the bridge (finished views only); returns whether the element had one to open.
  const follow = el => { const h = el.a('href'); if (!h) return false; if (window.relay?.openLink) window.relay.openLink(h); return true; };

  // ---- <r-list> with <r-item icon title subtitle trailing trailing-caption color prompt href>…extra…</r-item>
  define('r-list', class extends HTMLElement {}, '');
  define('r-item', class extends KitEl {
    static observedAttributes = ['icon', 'title', 'subtitle', 'trailing', 'trailing-caption', 'color', 'prompt', 'href'];
    build() {
      this.root.innerHTML = '<div class="row"><div class="ic"></div><div class="main"><div class="t"></div><div class="s"></div><slot></slot></div><div class="tr"><div class="tv num"></div><div class="tc"></div></div><span class="go"></span></div>';
      this.$('.row').addEventListener('click', () => { const p = this.a('prompt'); if (follow(this)) return; if (p && window.relay?.sendPrompt) window.relay.sendPrompt(p); });
      this.$('.row').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && (this.has('prompt') || this.has('href'))) { e.preventDefault(); this.$('.row').click(); } });
    }
    update() {
      const ic = this.$('.ic'), c = color(this.a('color') || 'accent');
      ic.innerHTML = icon(this.a('icon'), 16); ic.hidden = !this.a('icon');
      ic.style.color = c; ic.style.background = alpha(c, 0.14);
      this.$('.t').textContent = this.a('title'); this.$('.s').textContent = this.a('subtitle');
      this.$('.tv').textContent = this.a('trailing'); this.$('.tc').textContent = this.a('trailing-caption');
      const link = this.has('href') && !!window.relay?.openLink;
      const clickable = link || (this.has('prompt') && !!window.relay?.sendPrompt);
      const row = this.$('.row'); row.classList.toggle('click', clickable);
      if (clickable) { row.tabIndex = 0; row.setAttribute('role', link ? 'link' : 'button'); } else { row.removeAttribute('tabindex'); row.removeAttribute('role'); }
      this.$('.go').innerHTML = clickable ? icon(link ? 'arrow-up-right' : 'chevron-right', 16) : '';
    }
  }, `:host{display:block}.row{display:flex;align-items:center;gap:12px;padding:10px 4px;border-radius:10px}
.row.click{cursor:pointer;margin:0 -8px;padding:10px 12px;transition:background .15s}.row.click:hover{background:var(--surface)}
.ic{flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:10px}
.main{flex:1;min-width:0}.t{font-size:14px;font-weight:500}.s{font-size:12.5px;color:var(--text-2);margin-top:1px}.s:empty{display:none}
::slotted(*){font-size:12.5px;color:var(--text-2);margin:3px 0 0}
.tr{text-align:right;flex:none}.tv{font-size:14px;font-weight:500}.tc{font-size:12px;color:var(--text-3)}.tc:empty,.tv:empty{display:none}
.go{color:var(--text-3);display:flex}.go:empty{display:none}`);

  // ---- <r-action prompt href icon variant="primary|ghost|suggestion">Label</r-action>: sends a follow-up the user
  // chose, or with href opens an https link in the browser.
  define('r-action', class extends KitEl {
    static observedAttributes = ['prompt', 'href', 'icon', 'variant', 'label'];
    build() {
      this.root.innerHTML = '<button><span class="ic"></span><span class="lbl"><slot></slot></span><span class="arrow"></span></button>';
      this.$('button').addEventListener('click', () => { if (follow(this)) return; const p = this.a('prompt') || this.textContent.trim() || this.a('label'); if (p && window.relay?.sendPrompt) window.relay.sendPrompt(p); });
    }
    update() {
      const v = this.a('variant', 'default'), b = this.$('button'), link = this.has('href');
      b.className = v;
      b.disabled = link ? !window.relay?.openLink : !window.relay?.sendPrompt;
      this.$('.ic').innerHTML = icon(this.a('icon'), 14);
      this.$('.arrow').innerHTML = v === 'suggestion' || link ? icon('arrow-up-right', 14) : '';
      if (!this.textContent.trim()) this.$('slot').textContent = this.a('label');
    }
  }, `:host{display:inline-block}:host([block]){display:block}
button{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:34px;padding:0 15px;border-radius:999px;font-size:13.5px;font-weight:500;background:var(--surface-2);box-shadow:inset 0 0 0 1px var(--border);transition:background .15s,transform .1s}
:host([block]) button{width:100%}button:hover:not(:disabled){background:var(--surface-3)}button:active:not(:disabled){transform:scale(.98)}
button.primary{background:var(--text);color:#111;box-shadow:none}button.primary:hover:not(:disabled){background:#fff}
button.ghost{background:transparent}button.ghost:hover:not(:disabled){background:var(--surface)}
button.suggestion{height:auto;min-height:34px;padding:7px 12px 7px 14px;justify-content:space-between;text-align:left;font-weight:400;color:var(--text-2);background:var(--surface);border-radius:12px}
button.suggestion:hover:not(:disabled){color:var(--text);background:var(--surface-2)}:host([block]) button.suggestion{display:flex}
.ic,.arrow{display:inline-flex}.ic:empty,.arrow:empty{display:none}.arrow{color:var(--text-3)}button:disabled{opacity:.6}`);

  // ---- <r-sparkline values color height>
  let sparkId = 0;
  define('r-sparkline', class extends KitEl {
    static observedAttributes = ['values', 'color', 'height', 'width'];
    update() {
      const vals = list(this.a('values')).map(toNum).filter(Number.isFinite), h = this.n('height', 28), w = this.n('width', 96);
      if (vals.length < 2) { this.root.innerHTML = ''; return; }
      const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
      const pts = vals.map((v, i) => [(i / (vals.length - 1)) * w, h - 2 - ((v - min) / span) * (h - 4)]);
      const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
      const c = color(this.a('color') || (vals.at(-1) >= vals[0] ? 'good' : 'bad')), id = 'sp' + ++sparkId;
      this.root.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity=".28"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs><path d="${d}L${w} ${h}L0 ${h}Z" fill="url(#${id})"/><path class="ln" d="${d}" fill="none" stroke="${c}" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" pathLength="1"/></svg>`;
      if (motion()) this.$('.ln').animate([{ strokeDasharray: '1', strokeDashoffset: 1 }, { strokeDasharray: '1', strokeDashoffset: 0 }], { duration: 900, easing: 'cubic-bezier(.22,1,.36,1)' });
    }
  }, ':host{display:inline-flex;vertical-align:middle}');

  // ---- <r-chart type labels series data format height stacked legend center center-label x-label y-label summary>
  let chartLib;
  const loadChart = () => (window.Chart ? Promise.resolve() : (chartLib ??= new Promise((ok, fail) => {
    const s = document.createElement('script'); s.src = 'relay-ui://lib/chart.js'; s.onload = ok; s.onerror = fail; document.head.append(s);
  })));
  let themed = false;
  const theme = C => {
    if (themed) return; themed = true;
    C.defaults.font.family = getComputedStyle(document.body).fontFamily;
    C.defaults.font.size = 12;
    C.defaults.color = cssVar('--text-3');
    C.defaults.borderColor = cssVar('--border');
  };
  // Draws the center text of a donut: the center attribute, or the formatted total.
  const centerText = {
    id: 'relayCenter',
    afterDraw(chart, _args, opts) {
      if (!opts?.text) return;
      const { ctx, chartArea: a } = chart, x = (a.left + a.right) / 2, y = (a.top + a.bottom) / 2;
      ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = cssVar('--text'); ctx.font = `600 ${Math.max(16, Math.min(28, (a.right - a.left) / 7))}px ${getComputedStyle(document.body).fontFamily}`;
      ctx.fillText(opts.text, x, opts.label ? y - 8 : y);
      if (opts.label) { ctx.fillStyle = cssVar('--text-3'); ctx.font = `12px ${getComputedStyle(document.body).fontFamily}`; ctx.fillText(opts.label, x, y + 14); }
      ctx.restore();
    },
  };
  define('r-chart', class extends KitEl {
    static observedAttributes = ['type', 'labels', 'series', 'data', 'format', 'height', 'stacked', 'legend', 'center', 'center-label', 'x-label', 'y-label', 'summary', 'colors', 'min', 'max'];
    build() { this.root.innerHTML = '<div class="wrap"><canvas role="img"></canvas></div><table class="sr"></table>'; }
    // Assigned data replaces labels/series; the type (and everything else) still comes from the attributes.
    get data() { const p = this.parsed(); return this.override ? { ...p, ...this.override, type: this.override.type || p.type, series: Array.isArray(this.override.series) ? this.override.series : p.series, labels: this.override.labels ?? p.labels } : p; }
    set data(d) { this.override = d; this.update(); }
    parsed() {
      const type = this.a('type', 'line');
      let series = json(this.a('series'), null), labels = list(this.a('labels'));
      const data = json(this.a('data'), null);
      if (!series && Array.isArray(data)) {
        // data: [3,5,2] or [{"label":"A","value":3}]
        if (data.length && typeof data[0] === 'object' && !('x' in data[0])) { labels = labels.length ? labels : data.map(d => d.label ?? d.name ?? ''); series = [{ name: this.a('label', ''), data: data.map(d => d.value ?? d.y) }]; }
        else series = [{ name: this.a('label', ''), data }];
      }
      return { type, labels, series: Array.isArray(series) ? series : [] };
    }
    update() { cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(() => this.render()); }
    async render() {
      const { type, labels, series } = this.data;
      const wrap = this.$('.wrap'), round = type === 'donut' || type === 'pie';
      wrap.style.height = this.n('height', round ? 240 : 260) + 'px';
      if (!series.length) return;
      try { await loadChart(); } catch { wrap.textContent = 'The chart library could not load.'; return; }
      const C = window.Chart; theme(C);
      const spec = this.a('format', 'number'), palette = list(this.a('colors'));
      const kind = { area: 'line', hbar: 'bar', stacked: 'bar', donut: 'doughnut' }[type] ?? type;
      const datasets = series.map((s, i) => {
        const c = color(s.color || palette[i], i), own = s.type ? ({ area: 'line' }[s.type] ?? s.type) : kind;
        const base = { label: s.name ?? s.label ?? '', data: s.data ?? [], ...(s.type ? { type: own } : {}) };
        if (round) {
          const cs = (s.data ?? []).map((_, j) => color(palette[j], j));
          return { ...base, backgroundColor: cs, hoverBackgroundColor: cs, borderWidth: 0, spacing: type === 'donut' ? 2 : 0, hoverOffset: 6, borderRadius: type === 'donut' ? 4 : 0 };
        }
        if (own === 'line' || own === 'radar') {
          const fill = type === 'area' || s.type === 'area' || own === 'radar';
          return { ...base, borderColor: c, borderWidth: 2.25, tension: own === 'radar' ? 0.1 : 0.35, pointRadius: own === 'radar' ? 2.5 : 0, pointHitRadius: 12,
            pointHoverRadius: 5, pointBackgroundColor: c, pointHoverBorderWidth: 2, pointHoverBorderColor: cssVar('--bg') || '#121212', fill: fill ? (own === 'radar' ? true : 'origin') : false,
            backgroundColor: own === 'radar' ? alpha(c, 0.18) : ctx => {
              const a = ctx.chart.chartArea; if (!a) return alpha(c, 0.2);
              const g = ctx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom); g.addColorStop(0, alpha(c, series.length > 1 ? 0.2 : 0.32)); g.addColorStop(1, alpha(c, 0)); return g;
            } };
        }
        if (own === 'scatter' || own === 'bubble') return { ...base, backgroundColor: alpha(c, 0.75), borderColor: c, pointRadius: 4, pointHoverRadius: 6 };
        return { ...base, backgroundColor: alpha(c, 0.88), hoverBackgroundColor: c, borderRadius: 6, borderSkipped: type === 'stacked' ? false : 'start', maxBarThickness: 42, categoryPercentage: 0.72, barPercentage: 0.88 };
      });
      const n = Math.max(1, ...datasets.map(d => d.data.length));
      const animate = motion() && !this.chart;
      const legend = this.has('legend') ? this.a('legend') !== 'none' : round || datasets.length > 1;
      const total = round ? (series[0].data ?? []).reduce((s, v) => s + (toNum(v) || 0), 0) : 0;
      const label = ctx => {
        const v = round || kind === 'radar' ? ctx.raw : (type === 'hbar' ? ctx.parsed.x : kind === 'scatter' ? ctx.parsed.y : ctx.parsed.y);
        const name = round ? ctx.label : ctx.dataset.label;
        return ` ${name ? name + ': ' : ''}${fmt(v, spec)}${round && total ? `  (${fmt((toNum(v) / total) * 100, 'percent:0')})` : ''}`;
      };
      const axis = (fmtTicks, title) => ({ grid: { color: cssVar('--border'), drawTicks: false }, border: { display: false }, ticks: { color: cssVar('--text-3'), padding: 8, maxTicksLimit: 6, ...(fmtTicks ? { callback: tickFmt(spec) } : {}) }, title: { display: !!title, text: title, color: cssVar('--text-3') } });
      const cat = title => ({ grid: { display: false }, border: { display: false }, ticks: { color: cssVar('--text-3'), maxRotation: 0, autoSkipPadding: 12, padding: 6 }, title: { display: !!title, text: title, color: cssVar('--text-3') } });
      const options = {
        responsive: true, maintainAspectRatio: false,
        animation: animate ? { duration: 1100, easing: 'easeOutQuart', delay: ctx => (ctx.type === 'data' && ctx.mode === 'default' && !round ? Math.round((ctx.dataIndex * 700) / n) + ctx.datasetIndex * 120 : 0) } : { duration: motion() ? 450 : 0 },
        interaction: round || kind === 'scatter' ? { mode: 'nearest', intersect: true } : { mode: 'index', intersect: false },
        layout: { padding: { top: 4 } },
        plugins: {
          legend: { display: legend, position: round ? 'right' : 'top', align: round ? 'center' : 'start', labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 7, boxHeight: 7, padding: 14, color: cssVar('--text-2') } },
          tooltip: { backgroundColor: '#262626', borderColor: cssVar('--border-strong'), borderWidth: 1, titleColor: cssVar('--text'), bodyColor: cssVar('--text-2'), padding: 10, cornerRadius: 10, boxPadding: 4, usePointStyle: true, titleFont: { weight: '600' }, callbacks: { label } },
          relayCenter: type === 'donut' ? { text: this.has('center') ? this.a('center') : fmt(total, spec), label: this.a('center-label', this.has('center') ? '' : 'Total') } : {},
        },
        ...(round ? { cutout: type === 'donut' ? '70%' : 0 } : kind === 'radar' ? {
          scales: { r: { angleLines: { color: cssVar('--border') }, grid: { color: cssVar('--border') }, pointLabels: { color: cssVar('--text-2'), font: { size: 12 } }, ticks: { display: false }, beginAtZero: true } },
        } : {
          indexAxis: type === 'hbar' ? 'y' : 'x',
          scales: type === 'hbar'
            ? { x: { ...axis(true, this.a('x-label')), beginAtZero: true }, y: cat(this.a('y-label')) }
            : { x: kind === 'scatter' ? axis(false, this.a('x-label')) : { ...cat(this.a('x-label')), stacked: type === 'stacked' || this.has('stacked') },
              y: { ...axis(true, this.a('y-label')), beginAtZero: kind === 'bar' || this.has('stacked') || type === 'area', stacked: type === 'stacked' || this.has('stacked'), ...(this.has('min') ? { min: this.n('min') } : {}), ...(this.has('max') ? { max: this.n('max') } : {}) } },
        }),
      };
      const canvas = this.$('canvas');
      canvas.setAttribute('aria-label', this.a('summary') || `${type} chart${datasets.length ? ': ' + datasets.map(d => d.label).filter(Boolean).join(', ') : ''}`);
      if (this.chart && this.chart.config.type === kind) {
        this.chart.data.labels = labels; this.chart.data.datasets = datasets; this.chart.options = options; this.chart.update();
      } else {
        this.chart?.destroy();
        this.chart = new C(canvas, { type: kind, data: { labels, datasets }, options, plugins: [centerText] });
      }
      // Screen readers get the numbers as a table.
      const t = this.$('.sr'), rows = round ? labels.map((l, i) => [l, fmt(series[0].data?.[i], spec)]) : labels.map((l, i) => [l, ...datasets.map(d => fmt(typeof d.data[i] === 'object' ? d.data[i]?.y : d.data[i], spec))]);
      t.innerHTML = `<tr><th>${round ? '' : esc(this.a('x-label'))}</th>${(round ? ['Value'] : datasets.map(d => d.label || 'Value')).map(h => `<th>${esc(h)}</th>`).join('')}</tr>` + rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
    }
    disconnectedCallback() { this.chart?.destroy(); this.chart = undefined; }
  }, `:host{display:block}.wrap{position:relative;width:100%}canvas{display:block}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}`);

  // ---- Helpers on window.relay (the bridge adds sendPrompt/openLink in finished views)
  const INPUTS = 'r-slider,r-stepper,r-field,r-segmented,r-toggle,r-chips,r-tabs';
  function values(root = document) {
    const out = {};
    for (const el of root.querySelectorAll(`${INPUTS},input[name],select[name],textarea[name]`)) {
      const key = el.getAttribute('name') || el.id;
      if (!key) continue;
      if (el.matches(INPUTS)) out[key] = el.value;
      else if (el.type === 'checkbox') out[key] = el.checked;
      else if (el.type === 'radio') { if (el.checked) out[key] = el.value; }
      else if (el.type === 'number' || el.type === 'range') out[key] = el.value === '' ? null : Number(el.value);
      else out[key] = el.value;
    }
    return out;
  }
  // Runs fn(values) now and after every input, at most once per frame. Errors surface as the view's error banner.
  function react(fn) {
    let queued = false;
    const run = () => { queued = false; try { fn(values()); } catch (e) { setTimeout(() => { throw e; }); } };
    const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(run); } };
    document.addEventListener('input', schedule);
    document.addEventListener('change', schedule);
    run();
    return schedule;
  }
  // Sets an element's text (or a kit element's value) by selector: relay.set('#total', fmt.currency(x)).
  function set(sel, v) {
    for (const el of document.querySelectorAll(sel)) {
      if (el.localName === 'r-stat' || el.localName === 'r-meter') el.setAttribute('value', v);
      else if (el.localName === 'r-chart' && typeof v === 'object') el.data = v;
      else el.textContent = v;
    }
  }
  window.__relayKit = Object.freeze({ fmt, values, react, set, icon, $: s => document.querySelector(s), $$: s => [...document.querySelectorAll(s)] });
}
