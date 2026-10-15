// Procedural avatar animation: agents wobble and breathe, their eyes wander and blink, they react to their run
// state, and large avatars follow the pointer. One shared rAF loop drives every mounted avatar; off-screen
// avatars and hidden windows don't animate.
//
// Changing state never jumps: each oscillator keeps its own running phase, and the motion profile, expression
// and gaze ease from what is on screen toward the new state using elapsed time, so a state change mid-motion
// (or a rapid series of them) bends the current pose instead of restarting it, at any frame rate or size.

export type MotionState = 'idle' | 'working' | 'streaming' | 'checking' | 'waiting' | 'finished' | 'failed';

export interface Rig {
  body: SVGGElement;
  eyes: SVGGElement;
  /** Center of the body in its own SVG units. */
  cx: number;
  cy: number;
  /** SVG units per "body width" (the shapes are drawn on a 144-unit grid). */
  unit: number;
}

export interface Actor {
  rig: Rig;
  el: Element;
  rand: () => number;
  phase: number;
  state: MotionState;
  stateSince: number;
  visible: boolean;
  followPointer: boolean;
  /** The pointer is over this avatar: its eyes track the cursor closely. */
  hovered: boolean;
  compact: boolean;
  lastDraw: number;
  /** Time of the previous animated frame; elapsed time drives easing so 30fps and 60fps actors move alike. */
  lastStep: number;
  /** The displayed motion profile, easing toward the state's profile. */
  cur: Profile;
  /** Running phase (radians) per oscillator, so speed changes never jump the pose. */
  ph: { wobble: number; wobble2: number; breathe: number; bob: number; sway: number };
  /** Eased expression weights: working sway, failed droop, and the eyelid squint. */
  sway: number; droop: number; squint: number; hop: number; squash: number;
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
  // Turning reduced motion on settles every avatar into its still pose; turning it off resumes the loop.
  if (typeof matchMedia === 'function') matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => {
    if (reducedMotion()) for (const a of actors) draw(a, performance.now() / 1000, true); else start();
  });
}

export function createActor(rig: Rig, el: Element, opts: { seed: string; compact: boolean; followPointer: boolean; state: MotionState }, now: number): Actor {
  const rand = mulberry32(hash(opts.seed));
  const phase = rand() * 100;
  const p = PROFILE[opts.state];
  return {
    rig, el, rand, phase, state: opts.state, stateSince: now, visible: true,
    followPointer: opts.followPointer, hovered: false, compact: opts.compact, lastDraw: 0, lastStep: -1,
    cur: { ...p, glance: [...p.glance] },
    ph: { wobble: phase * p.wobbleSpeed, wobble2: phase * p.wobbleSpeed * 2.3 + 1.7, breathe: phase * p.breatheSpeed, bob: phase * p.bobSpeed, sway: phase * 1.3 },
    sway: opts.state === 'working' ? 1 : 0, droop: opts.state === 'failed' ? 1 : 0, squint: 1,
    hop: 0, squash: 0,
    gx: 0, gy: 0, tx: 0, ty: 0, nextGlance: now + 0.5 + rand() * 2,
    nextBlink: now + 1 + rand() * 4, blinkStart: -1, spinStart: -1,
  };
}

/** Switches the actor's state; the pose eases into it from wherever it is (see draw). */
export function setActorState(a: Actor, s: MotionState, now: number) {
  if (s === a.state) return;
  a.state = s; a.stateSince = now; a.nextGlance = 0;
}

export function attach(rig: Rig, el: Element, opts: { seed: string; compact: boolean; followPointer: boolean; state: MotionState }) {
  const now = performance.now() / 1000;
  const a = createActor(rig, el, opts, now);
  actors.add(a);
  io?.observe(el);
  if (reducedMotion()) draw(a, now, true); else start();
  return {
    setState(s: MotionState) {
      const t = performance.now() / 1000;
      setActorState(a, s, t);
      if (reducedMotion()) draw(a, t, true); else start();
    },
    setFollowPointer(v: boolean) { a.followPointer = v; },
    setHovered(v: boolean) { a.hovered = v; if (!v) a.nextGlance = 0; start(); },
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
interface Profile { wobble: number; wobbleSpeed: number; breathe: number; breatheSpeed: number; bob: number; bobSpeed: number; glance: [number, number]; gaze: number; lookUp: number }
const PROFILE: Record<MotionState, Profile> = {
  idle:      { wobble: 3,   wobbleSpeed: 0.9, breathe: 0.018, breatheSpeed: 1.5, bob: 0.008, bobSpeed: 1.2, glance: [1.6, 4.5], gaze: 0.05, lookUp: 0 },
  working:   { wobble: 5,   wobbleSpeed: 2.2, breathe: 0.03,  breatheSpeed: 4.0, bob: 0.02,  bobSpeed: 4.4, glance: [0.35, 1.1], gaze: 0.07, lookUp: 0 },
  streaming: { wobble: 4,   wobbleSpeed: 1.6, breathe: 0.045, breatheSpeed: 9.0, bob: 0.018, bobSpeed: 9.0, glance: [0.9, 2.2], gaze: 0.045, lookUp: 0 },
  // Checking with another agent: calm and attentive, glancing aside now and then as if listening.
  checking:  { wobble: 2.5, wobbleSpeed: 1.1, breathe: 0.022, breatheSpeed: 2.2, bob: 0.012, bobSpeed: 1.6, glance: [1.2, 2.6], gaze: 0.075, lookUp: -0.015 },
  waiting:   { wobble: 2,   wobbleSpeed: 0.7, breathe: 0.025, breatheSpeed: 2.6, bob: 0.01,  bobSpeed: 1.3, glance: [2.5, 5], gaze: 0.03, lookUp: -0.045 },
  finished:  { wobble: 6,   wobbleSpeed: 3.0, breathe: 0.02,  breatheSpeed: 2.0, bob: 0.0,   bobSpeed: 1.0, glance: [3, 6], gaze: 0.02, lookUp: -0.02 },
  failed:    { wobble: 1.5, wobbleSpeed: 0.6, breathe: 0.01,  breatheSpeed: 1.0, bob: 0.0,   bobSpeed: 1.0, glance: [3, 6], gaze: 0.02, lookUp: 0.05 },
};

/** Easing time constants (seconds): profile blend, expression morph, and gaze (fast saccade vs. drift). */
const PROFILE_TAU = 0.35, EXPRESSION_TAU = 0.14, SACCADE_RATE = 26, DRIFT_RATE = 7.7;
/** Fraction of the way to a target to move after `dt` seconds with time constant `tau`. */
const approach = (dt: number, tau: number) => 1 - Math.exp(-dt / tau);
const NUMERIC: (keyof Omit<Profile, 'glance'>)[] = ['wobble', 'wobbleSpeed', 'breathe', 'breatheSpeed', 'bob', 'bobSpeed', 'gaze', 'lookUp'];

/** Advances the eased profile, oscillator phases and expression weights by the time since the last frame. */
function step(a: Actor, now: number) {
  // Clamp: after a hidden/off-screen pause, continue smoothly instead of leaping ahead.
  const dt = a.lastStep < 0 ? 0 : Math.min(0.1, Math.max(0, now - a.lastStep));
  a.lastStep = now;
  const p = PROFILE[a.state], k = approach(dt, PROFILE_TAU);
  for (const key of NUMERIC) a.cur[key] += (p[key] - a.cur[key]) * k;
  a.cur.glance = p.glance;
  a.ph.wobble += a.cur.wobbleSpeed * dt;
  a.ph.wobble2 += a.cur.wobbleSpeed * 2.3 * dt;
  a.ph.breathe += a.cur.breatheSpeed * dt;
  a.ph.bob += a.cur.bobSpeed * dt;
  a.ph.sway += 1.3 * dt;
  const e = approach(dt, EXPRESSION_TAU);
  a.sway += ((a.state === 'working' ? 1 : 0) - a.sway) * approach(dt, PROFILE_TAU);
  a.droop += ((a.state === 'failed' ? 1 : 0) - a.droop) * approach(dt, 0.25);
  const since = now - a.stateSince;
  const squint = a.state === 'finished' && since < 2.2 ? 0.35 : a.state === 'failed' ? 0.6 : 1;
  a.squint += (squint - a.squint) * e;
  return dt;
}

export function draw(a: Actor, now: number, still: boolean) {
  const { rig } = a;
  const since = now - a.stateSince;
  const U = rig.unit;
  const dt = still ? 0 : step(a, now);
  if (still) a.lastStep = -1;
  const p = still ? PROFILE[a.state] : a.cur;

  let rot = 0, sx = 1, sy = 1, ty = 0, dx = 0;
  if (!still) {
    rot = p.wobble * Math.sin(a.ph.wobble) + 0.4 * p.wobble * Math.sin(a.ph.wobble2);
    const br = p.breathe * Math.sin(a.ph.breathe);
    sx = 1 - br * 0.6; sy = 1 + br;
    ty = p.bob * U * Math.sin(a.ph.bob);
    dx = 0.012 * U * a.sway * Math.sin(a.ph.sway);
    const celebrating = a.state === 'finished' && since < 1.2;
    const hop = celebrating ? Math.abs(Math.sin(since * Math.PI * 1.65)) * (1 - since / 1.2) : 0;
    const squash = celebrating ? 0.06 * (1 - hop) * (1 - since / 1.2) * ease(since / 0.12) : 0;
    a.hop += (hop - a.hop) * approach(dt, 0.06);
    a.squash += (squash - a.squash) * approach(dt, 0.06);
    ty -= 0.09 * U * a.hop;
    sx += a.squash; sy -= a.squash;
    const droop = ease(a.droop);
    ty += 0.03 * U * droop; sy -= 0.04 * droop; sx += 0.03 * droop; rot += -6 * droop;
    if (a.spinStart >= 0) {
      const k = (now - a.spinStart) / 0.7;
      if (k >= 1) a.spinStart = -1; else rot += 360 * (1 - Math.pow(1 - k, 3));
    }
  }

  // ---- Gaze ----
  if (a.hovered && pointer && !still) {
    // Under the cursor: look right at it, reaching full range at the avatar's edge.
    const r = a.el.getBoundingClientRect();
    const vx = pointer.x - (r.left + r.width / 2), vy = pointer.y - (r.top + r.height / 2);
    const reach = Math.max(1e-6, r.width / 2);
    a.tx = Math.max(-1, Math.min(1, vx / reach)) * p.gaze * 2; a.ty = Math.max(-1, Math.min(1, vy / reach)) * p.gaze * 1.3;
  } else if (a.followPointer && pointer && !still) {
    const r = a.el.getBoundingClientRect();
    const vx = pointer.x - (r.left + r.width / 2), vy = pointer.y - (r.top + r.height / 2);
    const d = Math.hypot(vx, vy) || 1;
    const reach = Math.min(1, d / (r.width * 3));
    a.tx = (vx / d) * p.gaze * 1.4 * reach; a.ty = (vy / d) * p.gaze * 1.4 * reach;
  } else if (now >= a.nextGlance && !still) {
    // Look somewhere new; sometimes return to center.
    // Mostly clear looks to the left or right, sometimes back to center; little vertical drift.
    const center = a.rand() < 0.3;
    const side = a.rand() < 0.5 ? -1 : 1;
    a.tx = center ? 0 : side * (0.9 + a.rand() * 0.9) * p.gaze;
    a.ty = center ? 0 : (a.rand() * 2 - 1) * p.gaze * 0.35;
    a.nextGlance = now + p.glance[0] + a.rand() * (p.glance[1] - p.glance[0]);
  }
  // Saccade speed, from elapsed time so compact (30fps) and large (60fps) avatars look around alike.
  const k = still ? 1 : 1 - Math.exp(-dt * (a.hovered || a.state === 'working' ? SACCADE_RATE : DRIFT_RATE));
  if (still) { a.tx = 0; a.ty = 0; }
  a.gx += (a.tx - a.gx) * k; a.gy += (a.ty + p.lookUp - a.gy) * k;

  // ---- Blink (and expression squint) ----
  if (!still && now >= a.nextBlink && a.blinkStart < 0) {
    a.blinkStart = now;
    const double = a.rand() < 0.15;
    a.nextBlink = now + (double ? 0.35 : 2.5 + a.rand() * 4.5);
  }
  let lid = 1;
  if (!still && a.blinkStart >= 0) {
    const b = (now - a.blinkStart) / 0.18;
    if (b >= 1) a.blinkStart = -1; else lid = 1 - Math.sin(b * Math.PI) * 0.92;
  }
  // Happy squint / failed half-lids, morphed in and out (still frames show the target expression).
  lid = Math.min(lid, still ? (a.state === 'failed' ? 0.6 : 1) : a.squint);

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
 * mask group <g data-eyes>.
 */
export function rigSvg(svg: string): { html: string; cx: number; cy: number; unit: number } {
  const html = svg
    .replace(/(<use [^>]*><\/use>)/, '<g data-body>$1</g>')
    .replace(/(<rect width="144" height="144" fill="#fff"><\/rect>)([\s\S]*?)(<\/mask>)/, '$1<g data-eyes>$2</g>$3');
  return { html, cx: 72, cy: 72, unit: 144 };
}
