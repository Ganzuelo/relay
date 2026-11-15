// AgentUI component-tree: agents describe an interface as validated data, Relay renders it natively
// with its shared shadcn/ui components. No agent code runs in the host. Local interaction is driven
// by the small, safe expression language below (no eval, no property access, no assignment).

export type AgentUiValue = string | number | boolean | null;
export type AgentUiState = Record<string, AgentUiValue>;

export type AgentUiNodeType =
  | 'stack' | 'row' | 'grid' | 'card' | 'separator'
  | 'heading' | 'text' | 'stat' | 'badge' | 'alert' | 'progress' | 'empty' | 'skeleton'
  | 'input' | 'textarea' | 'select' | 'checkbox' | 'radio' | 'switch' | 'slider' | 'segmented'
  | 'tabs' | 'tab' | 'accordion' | 'accordion-item' | 'details' | 'dialog' | 'sheet'
  | 'table' | 'chart' | 'list' | 'item' | 'steps' | 'step' | 'sparkline'
  | 'button' | 'link' | 'icon' | 'map' | 'weather';

export interface AgentUiAction { kind: 'prompt' | 'link' | 'submit'; prompt?: string; url?: string }

export interface AgentUiNode {
  type: AgentUiNodeType;
  /** Binding name for input nodes; other nodes read it through expressions. */
  name?: string;
  label?: string;
  text?: string;
  /** Literal value, or an expression when `expr` is set. Inputs: their initial value. */
  value?: AgentUiValue | AgentUiValue[];
  expr?: string;
  /** Show only when this expression is truthy. */
  visibleWhen?: string;
  disabledWhen?: string;
  format?: string;
  variant?: string;
  placeholder?: string;
  help?: string;
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  columns?: string[];
  rows?: (string | number)[][];
  /** Chart data: numbers, or {label,value} points. May be replaced by `expr` returning the same. */
  data?: unknown;
  labels?: string[];
  caption?: string;
  /** Lucide icon name for stat/item/step/icon nodes (see the documented list). */
  icon?: string;
  action?: AgentUiAction;
  children?: AgentUiNode[];
}

export interface AgentUiSpec { root: AgentUiNode; state?: Record<string, AgentUiValue> }

export const AGENT_UI_NODE_TYPES: readonly AgentUiNodeType[] = [
  'stack', 'row', 'grid', 'card', 'separator', 'heading', 'text', 'stat', 'badge', 'alert', 'progress', 'empty', 'skeleton',
  'input', 'textarea', 'select', 'checkbox', 'radio', 'switch', 'slider', 'segmented',
  'tabs', 'tab', 'accordion', 'accordion-item', 'details', 'dialog', 'sheet',
  'table', 'chart', 'list', 'item', 'steps', 'step', 'sparkline', 'button', 'link', 'icon', 'map', 'weather',
];

export const AGENT_UI_INPUT_TYPES: readonly AgentUiNodeType[] = ['input', 'textarea', 'select', 'checkbox', 'radio', 'switch', 'slider', 'segmented'];

/** Initial local state: explicit spec state, then each named input's literal value. */
export function initialAgentUiState(spec: AgentUiSpec): AgentUiState {
  const state: AgentUiState = { ...(spec.state ?? {}) };
  const walk = (n: AgentUiNode) => {
    if (n.name && AGENT_UI_INPUT_TYPES.includes(n.type) && !(n.name in state)) {
      const v = Array.isArray(n.value) ? n.value[0] ?? '' : n.value;
      const numeric = n.type === 'slider' || (n.type === 'input' && n.variant === 'number');
      let initial: AgentUiValue;
      if (n.type === 'checkbox' || n.type === 'switch') initial = v === true;
      else if (numeric) initial = typeof v === 'number' ? v : v == null || v === '' ? (n.type === 'slider' ? n.min ?? 0 : null) : Number(v);
      else initial = v ?? '';
      state[n.name] = typeof initial === 'number' && !Number.isFinite(initial) ? null : initial;
    }
    n.children?.forEach(walk);
  };
  walk(spec.root);
  return state;
}

// ---- Safe expressions -------------------------------------------------------
// Grammar: literals (number, 'string'/"string", true/false/null), identifiers (state names),
// + - * / % , == != < <= > >= , && || ! , ternary ?:, parentheses, and the functions
// round floor ceil abs min max clamp pow sqrt len. Anything else is an error, never a fallback to eval.

type Tok = { k: 'num' | 'str' | 'id' | 'op'; v: string };

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      let j = i; while (j < src.length && /[0-9.]/.test(src[j])) j++;
      toks.push({ k: 'num', v: src.slice(i, j) }); i = j; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, out = '';
      while (j < src.length && src[j] !== c) { if (src[j] === '\\' && j + 1 < src.length) { out += src[j + 1]; j += 2; } else { out += src[j]; j++; } }
      if (j >= src.length) throw new Error('Unterminated string in expression');
      toks.push({ k: 'str', v: out }); i = j + 1; continue;
    }
    if (/[A-Za-z_$]/.test(c)) { let j = i; while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++; toks.push({ k: 'id', v: src.slice(i, j) }); i = j; continue; }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) { toks.push({ k: 'op', v: two }); i += 2; continue; }
    if ('+-*/%<>!?:(),'.includes(c)) { toks.push({ k: 'op', v: c }); i++; continue; }
    throw new Error(`Unexpected character "${c}" in expression`);
  }
  return toks;
}

const FUNCS: Record<string, (a: number[]) => number> = {
  round: (a) => Math.round(a[0] ?? 0), floor: (a) => Math.floor(a[0] ?? 0), ceil: (a) => Math.ceil(a[0] ?? 0),
  abs: (a) => Math.abs(a[0] ?? 0), sqrt: (a) => Math.sqrt(a[0] ?? 0), pow: (a) => Math.pow(a[0] ?? 0, a[1] ?? 0),
  min: (a) => Math.min(...a), max: (a) => Math.max(...a),
  clamp: (a) => Math.min(a[2] ?? Infinity, Math.max(a[1] ?? -Infinity, a[0] ?? 0)),
};

const truthy = (v: unknown) => v !== false && v !== null && v !== undefined && v !== '' && v !== 0 && !(typeof v === 'number' && !Number.isFinite(v));
const num = (v: unknown): number => (typeof v === 'number' ? v : v === true ? 1 : v === false || v == null || v === '' ? NaN : Number(String(v).replace(/[,\s]/g, '')));

/** Evaluates an expression against state. Throws on unknown names/functions or bad syntax. */
export function evalAgentUiExpr(src: string, state: AgentUiState): unknown {
  const toks = tokenize(src.slice(0, 500));
  let p = 0;
  const peek = () => toks[p]?.v, kind = () => toks[p]?.k;
  const eat = (v?: string) => { if (v !== undefined && toks[p]?.v !== v) throw new Error(`Expected "${v}" in expression`); return toks[p++]; };

  function primary(): unknown {
    const t = toks[p];
    if (!t) throw new Error('Unexpected end of expression');
    if (t.v === '(') { eat('('); const v = ternary(); eat(')'); return v; }
    if (t.v === '-') { eat('-'); return -num(primary()); }
    if (t.v === '!') { eat('!'); return !truthy(primary()); }
    p++;
    if (t.k === 'num') return Number(t.v);
    if (t.k === 'str') return t.v;
    if (t.k === 'id') {
      if (t.v === 'true') return true; if (t.v === 'false') return false; if (t.v === 'null') return null;
      if (peek() === '(') {
        eat('('); const raw: unknown[] = [];
        if (peek() !== ')') { raw.push(ternary()); while (peek() === ',') { eat(','); raw.push(ternary()); } }
        eat(')');
        if (t.v === 'len') return raw.length ? String(raw[0] ?? '').length : 0;
        const fn = FUNCS[t.v]; if (!fn) throw new Error(`Unknown function "${t.v}"`);
        return fn(raw.map(num));
      }
      if (!(t.v in state)) throw new Error(`Unknown name "${t.v}"`);
      return state[t.v];
    }
    throw new Error(`Unexpected "${t.v}" in expression`);
  }
  function binary(next: () => unknown, ops: string[]): unknown {
    let l = next();
    while (peek() && ops.includes(peek()!)) {
      const op = eat()!.v, r = next();
      if (op === '+') l = typeof l === 'string' || typeof r === 'string' ? String(l ?? '') + String(r ?? '') : num(l) + num(r);
      else if (op === '-') l = num(l) - num(r);
      else if (op === '*') l = num(l) * num(r);
      else if (op === '/') l = num(l) / num(r);
      else if (op === '%') l = num(l) % num(r);
      else if (op === '==') l = l === r || num(l) === num(r) && l !== '' && r !== '';
      else if (op === '!=') l = !(l === r || num(l) === num(r) && l !== '' && r !== '');
      else if (op === '<') l = num(l) < num(r); else if (op === '<=') l = num(l) <= num(r);
      else if (op === '>') l = num(l) > num(r); else if (op === '>=') l = num(l) >= num(r);
      else if (op === '&&') l = truthy(l) && truthy(r); else if (op === '||') l = truthy(l) || truthy(r);
    }
    return l;
  }
  const mul = () => binary(primary, ['*', '/', '%']);
  const add = () => binary(mul, ['+', '-']);
  const cmp = () => binary(add, ['==', '!=', '<', '<=', '>', '>=']);
  const logic = () => binary(cmp, ['&&', '||']);
  function ternary(): unknown {
    const c = logic();
    if (peek() === '?') { eat('?'); const a = ternary(); eat(':'); const b = ternary(); return truthy(c) ? a : b; }
    return c;
  }
  const out = ternary();
  if (p < toks.length) throw new Error('Trailing characters in expression');
  return typeof out === 'number' && !Number.isFinite(out) ? null : out;
}

/** Like evalAgentUiExpr, but returns undefined instead of throwing (for rendering). */
export function tryEvalAgentUiExpr(src: string | undefined, state: AgentUiState): unknown {
  if (!src) return undefined;
  try { return evalAgentUiExpr(src, state); } catch { return undefined; }
}

export const agentUiVisible = (n: AgentUiNode, s: AgentUiState) => !n.visibleWhen || truthy(tryEvalAgentUiExpr(n.visibleWhen, s));
export const agentUiDisabled = (n: AgentUiNode, s: AgentUiState) => !!n.disabledWhen && truthy(tryEvalAgentUiExpr(n.disabledWhen, s));

/** Formats a value like the iframe kit: number, number:1, currency:USD:0, percent:1, compact; leading + shows the sign. */
export function formatAgentUiValue(v: unknown, spec = 'number'): string {
  if (v == null || v === '') return '';
  const n = num(v);
  if (!Number.isFinite(n)) return String(v);
  let s = String(spec || 'number'), signed = false;
  if (s[0] === '+') { signed = true; s = s.slice(1); }
  const [kind, a, b] = s.split(':');
  const digits = (d?: string) => (d !== undefined && d !== '' && !Number.isNaN(+d) ? { minimumFractionDigits: +d, maximumFractionDigits: +d } : null);
  try {
    if (kind === 'currency') {
      const code = a && Number.isNaN(+a) ? a.toUpperCase() : 'USD';
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: code, ...(digits(a && !Number.isNaN(+a) ? a : b) ?? {}), ...(signed ? { signDisplay: 'exceptZero' as const } : {}) }).format(n);
    }
    if (kind === 'percent') return new Intl.NumberFormat(undefined, { ...(digits(a) ?? { maximumFractionDigits: 1 }), ...(signed ? { signDisplay: 'exceptZero' as const } : {}) }).format(n) + '%';
    if (kind === 'compact') return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: a !== undefined ? +a : 1, ...(signed ? { signDisplay: 'exceptZero' as const } : {}) }).format(n);
    return new Intl.NumberFormat(undefined, { ...(digits(a) ?? { maximumFractionDigits: 2 }), ...(signed ? { signDisplay: 'exceptZero' as const } : {}) }).format(n);
  } catch { return String(n); }
}
