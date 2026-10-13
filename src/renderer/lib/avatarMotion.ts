// Procedural avatar animation, modeled on Grok Bot's behavior: Bots wobble and breathe, their eyes wander
// and blink, they react to their run state, and large avatars follow the pointer. One shared rAF loop
// drives every mounted avatar; off-screen avatars and hidden windows don't animate.

export type MotionState = 'idle' | 'working' | 'streaming' | 'waiting' | 'finished' | 'failed';

export interface Rig {
  body: SVGGElement;
  eyes: SVGGElement;
  /** Center of the body in its own SVG units. */
  cx: number;
  cy: number;
  /** SVG units per "body width": 144 for masked shapes, 33 for the blob circle. */
  unit: number;
}

interface Actor {
  rig: Rig;
  el: Element;
  rand: () => number;
  phase: number;
  state: MotionState;
  stateSince: number;
  visible: boolean;
  followPointer: boolean;
  compact: boolean;
  lastDraw: number;
  // Gaze (fractions of unit), eased toward a target.
  gx: number; gy: number; tx: number; ty: number; nextGlance: number;
  // Blink progress: 0 open .. 1 closed.
  nextBlink: number; blinkStart: number;
  spinStart: number;
}

const actors = new Set<Actor>();
let raf = 0;
let pointer: { x: number; y: number } | null = null;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
const ease = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t));

const io = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver(entries => { for (const e of entries) for (const a of actors) if (a.el === e.target) a.visible = e.isIntersecting; })
  : null;

if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', e => { pointer = { x: e.clientX, y: e.clientY }; }, { passive: true });
  document.addEventListener('pointerleave', () => { pointer = null; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) start(); });
}

export function attach(rig: Rig, el: Element, opts: { seed: string; compact: boolean; followPointer: boolean; state: MotionState }) {
  const rand = mulberry32(hash(opts.seed));
  const now = performance.now() / 1000;
  const a: Actor = {
    rig, el, rand, phase: rand() * 100, state: opts.state, stateSince: now, visible: true,
    followPointer: opts.followPointer, compact: opts.compact, lastDraw: 0,
    gx: 0, gy: 0, tx: 0, ty: 0, nextGlance: now + 0.5 + rand() * 2,
    nextBlink: now + 1 + rand() * 4, blinkStart: -1, spinStart: -1,
  };
  actors.add(a);
  io?.observe(el);
  if (reducedMotion()) draw(a, now, true); else start();
  return {
    setState(s: MotionState) { if (s !== a.state) { a.state = s; a.stateSince = performance.now() / 1000; a.nextGlance = 0; } },
    setFollowPointer(v: boolean) { a.followPointer = v; },
    poke(kind: 'spin' | 'blink') { const t = performance.now() / 1000; if (kind === 'spin') a.spinStart = t; else a.blinkStart = t; start(); },
    detach() { actors.delete(a); io?.unobserve(el); },
  };
}

function start() {
  if (!raf && actors.size && !reducedMotion()) raf = requestAnimationFrame(tick);
}

function tick(ms: number) {
  raf = 0;
  if (document.hidden) return; // resumes on visibilitychange
  const now = ms / 1000;
  for (const a of actors) {
    if (!a.visible) continue;
    // Small avatars don't need 60fps; cap them to keep a long Bot list cheap.
    if (a.compact && now - a.lastDraw < 1 / 30) continue;
    draw(a, now, false);
    a.lastDraw = now;
  }
  start();
}

/** Per-state motion profile. Amplitudes are fractions of the body unit; speeds are radians/sec. */
const PROFILE: Record<MotionState, { wobble: number; wobbleSpeed: number; breathe: number; breatheSpeed: number; bob: number; bobSpeed: number; glance: [number, number]; gaze: number; lookUp: number }> = {
  idle:      { wobble: 3,   wobbleSpeed: 0.9, breathe: 0.018, breatheSpeed: 1.5, bob: 0.008, bobSpeed: 1.2, glance: [1.6, 4.5], gaze: 0.05, lookUp: 0 },
  working:   { wobble: 5,   wobbleSpeed: 2.2, breathe: 0.03,  breatheSpeed: 4.0, bob: 0.02,  bobSpeed: 4.4, glance: [0.35, 1.1], gaze: 0.07, lookUp: 0 },
  streaming: { wobble: 4,   wobbleSpeed: 1.6, breathe: 0.045, breatheSpeed: 9.0, bob: 0.018, bobSpeed: 9.0, glance: [0.9, 2.2], gaze: 0.045, lookUp: 0 },
  waiting:   { wobble: 2,   wobbleSpeed: 0.7, breathe: 0.025, breatheSpeed: 2.6, bob: 0.01,  bobSpeed: 1.3, glance: [2.5, 5], gaze: 0.03, lookUp: -0.045 },
  finished:  { wobble: 6,   wobbleSpeed: 3.0, breathe: 0.02,  breatheSpeed: 2.0, bob: 0.0,   bobSpeed: 1.0, glance: [3, 6], gaze: 0.02, lookUp: -0.02 },
  failed:    { wobble: 1.5, wobbleSpeed: 0.6, breathe: 0.01,  breatheSpeed: 1.0, bob: 0.0,   bobSpeed: 1.0, glance: [3, 6], gaze: 0.02, lookUp: 0.05 },
};

function draw(a: Actor, now: number, still: boolean) {
  const { rig } = a;
  const p = PROFILE[a.state];
  const t = now + a.phase;
  const since = now - a.stateSince;
  const U = rig.unit;

  let rot = 0, sx = 1, sy = 1, ty = 0, dx = 0;
  if (!still) {
    rot = p.wobble * Math.sin(t * p.wobbleSpeed) + 0.4 * p.wobble * Math.sin(t * p.wobbleSpeed * 2.3 + 1.7);
    const br = p.breathe * Math.sin(t * p.breatheSpeed);
    sx = 1 - br * 0.6; sy = 1 + br;
    ty = p.bob * U * Math.sin(t * p.bobSpeed);
    if (a.state === 'working') dx = 0.012 * U * Math.sin(t * 1.3);
    if (a.state === 'finished') {
      // Two happy hops with squash on landing, then settle.
      const hop = since < 1.2 ? Math.abs(Math.sin(since * Math.PI * 1.65)) * (1 - since / 1.2) : 0;
      ty -= 0.09 * U * hop;
      const squash = since < 1.2 ? 0.06 * (1 - hop) * (1 - since / 1.2) : 0;
      sx += squash; sy -= squash;
    }
    if (a.state === 'failed') {
      const droop = ease(Math.min(1, since / 0.5));
      ty += 0.03 * U * droop; sy -= 0.04 * droop; sx += 0.03 * droop; rot += -6 * droop;
    }
    if (a.spinStart >= 0) {
      const k = (now - a.spinStart) / 0.7;
      if (k >= 1) a.spinStart = -1; else rot += 360 * (1 - Math.pow(1 - k, 3));
    }
  }

  // ---- Gaze ----
  if (a.followPointer && pointer && !still) {
    const r = a.el.getBoundingClientRect();
    const vx = pointer.x - (r.left + r.width / 2), vy = pointer.y - (r.top + r.height / 2);
    const d = Math.hypot(vx, vy) || 1;
    const reach = Math.min(1, d / (r.width * 3));
    a.tx = (vx / d) * p.gaze * 1.4 * reach; a.ty = (vy / d) * p.gaze * 1.4 * reach;
  } else if (now >= a.nextGlance && !still) {
    // Look somewhere new; sometimes return to center.
    const center = a.rand() < 0.3;
    a.tx = center ? 0 : (a.rand() * 2 - 1) * p.gaze;
    a.ty = center ? 0 : (a.rand() * 2 - 1) * p.gaze * 0.6;
    a.nextGlance = now + p.glance[0] + a.rand() * (p.glance[1] - p.glance[0]);
  }
  const k = still ? 1 : a.state === 'working' ? 0.35 : 0.12; // saccade speed
  a.gx += (a.tx - a.gx) * k; a.gy += (a.ty + p.lookUp - a.gy) * k;

  // ---- Blink (and expression squint) ----
  if (!still && now >= a.nextBlink && a.blinkStart < 0) {
    a.blinkStart = now;
    const double = a.rand() < 0.15;
    a.nextBlink = now + (double ? 0.35 : 2.5 + a.rand() * 4.5);
  }
  let lid = 1;
  if (a.blinkStart >= 0) {
    const b = (now - a.blinkStart) / 0.18;
    if (b >= 1) a.blinkStart = -1; else lid = 1 - Math.sin(b * Math.PI) * 0.92;
  }
  if (a.state === 'finished' && since < 2.2) lid = Math.min(lid, 0.35); // happy squint
  if (a.state === 'failed') lid = Math.min(lid, 0.6);

  // ---- Apply ----
  const { cx, cy } = rig;
  rig.body.setAttribute('transform',
    `translate(${(cx + dx).toFixed(2)} ${(cy + ty).toFixed(2)}) rotate(${rot.toFixed(2)}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(${-cx} ${-cy})`);
  const ex = cx + a.gx * U, ey = cy + a.gy * U;
  rig.eyes.setAttribute('transform',
    `translate(${(a.gx * U).toFixed(2)} ${(a.gy * U).toFixed(2)}) translate(${ex.toFixed(2)} ${ey.toFixed(2)}) scale(1 ${lid.toFixed(3)}) translate(${(-ex).toFixed(2)} ${(-ey).toFixed(2)})`);
}

/**
 * Rewrites a static avatar SVG into an animatable one: the body in <g data-body> and the eye holes in a
 * mask group <g data-eyes>. Handles both the masked shapes and the single evenodd-path blob.
 */
export function rigSvg(svg: string, uid: string): { html: string; cx: number; cy: number; unit: number } {
  if (svg.includes('<mask')) {
    const html = svg
      .replace(/(<use [^>]*><\/use>)/, '<g data-body>$1</g>')
      .replace(/(<rect width="144" height="144" fill="#fff"><\/rect>)([\s\S]*?)(<\/mask>)/, '$1<g data-eyes>$2</g>$3');
    return { html, cx: 72, cy: 72, unit: 144 };
  }
  // Blob: first subpath is the body circle, the rest are the eyes.
  const d = (svg.match(/ d="([^"]+)"/) ?? [])[1] ?? '';
  const cut = d.indexOf('Z') + 1;
  const bodyD = d.slice(0, cut), eyesD = d.slice(cut);
  const id = `av-blob-holes-${uid}`;
  const html = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 55.2 55.2" overflow="visible"><defs><mask id="${id}" maskUnits="userSpaceOnUse" x="-10" y="-10" width="75.2" height="75.2"><rect x="-10" y="-10" width="75.2" height="75.2" fill="#fff"></rect><g data-eyes><path d="${eyesD}" fill="#000"></path></g></mask></defs><g data-body><path d="${bodyD}" fill="var(--grok-bot-ink)" mask="url(#${id})"></path></g></svg>`;
  return { html, cx: 27.6, cy: 27.6, unit: 33.12 };
}
