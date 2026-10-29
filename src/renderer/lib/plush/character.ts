// How a plush character moves. Its personality (energy, curiosity, confidence) shapes everything: how much it
// bounces, how closely it watches the pointer, how often it blinks, and how it takes good and bad news.
//
// Pure and DOM-free: the renderer feeds it the run state and pointer, and turns the returned pose into uniforms.
// Every drive eases toward its target using elapsed time, so state changes bend the current pose instead of
// jumping, and 30fps and 60fps look alike.
import type { AvatarEyes, AvatarGlasses, AvatarProp, AvatarShape, AvatarTemperament } from '../../../shared/types';
import { clamp, geometry, hash, march, TEMPERAMENTS, type Geometry } from './model';

export type MotionState = 'idle' | 'working' | 'streaming' | 'checking' | 'waiting' | 'finished' | 'failed';

export interface Look {
  shape: AvatarShape; eyes: AvatarEyes; glasses: AvatarGlasses; prop: AvatarProp; temperament: AvatarTemperament;
  /** The prop's accent as a CSS color; unset picks one that suits the fur. */
  accent?: string;
}
export interface Drive {
  state: MotionState;
  hovered: boolean;
  /** Pointer direction from the avatar, each axis in -1..1 (up is +y), already scaled by follow strength; null when not following. */
  pointer: { x: number; y: number } | null;
  /** 0..1, how close the pointer is (1 when hovering). */
  near: number;
}

export interface Pose {
  geo: Geometry;
  rotation: Float32Array; offset: [number, number, number]; scale: [number, number, number];
  eyeL: [number, number, number, number]; eyeR: [number, number, number, number];
  open: number; happy: number; lid: [number, number]; pupil: [number, number];
  hatTilt: number; lift: number; sad: number; doneGlow: number; wait: number;
}

const BASE_ENERGY: Record<string, number> = { idle: 0.2, working: 0.9, streaming: 0.6, checking: 0.5, waiting: 0.08, finished: 0.2, failed: 0.2 };

function mulberry32(a: number) {
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const ease = (cur: number, target: number, rate: number, dt: number) => cur + (target - cur) * (1 - Math.exp(-dt * rate));

export interface Character {
  rand: () => number; off: number; rollDir: number;
  last: number; prevState: MotionState;
  E: number; t: number; ph: number; talk: number; scanA: number; wait: number; work: number; av: number; near: number;
  lx: number; ly: number; ex: number; ey: number; px: number; py: number; pvx: number; pvy: number; roll: number;
  sq: number; sqv: number; hs: number; hsv: number; yPrev: number; vPrev: number; yawPrev: number;
  gx: number; gy: number; glanceT: number; nextBlink: number; blinkT0: number; blink2: boolean;
  doneT0: number; failT0: number; pokeT0: number; pokeMood: number;
}

/** A character seeded by the agent's id, so each agent has its own rhythm, glances and blinks, consistently. */
export function createCharacter(seed: string, now: number): Character {
  const rand = mulberry32(hash(seed));
  const off = rand() * 10;
  return {
    rand, off, rollDir: rand() < 0.5 ? -1 : 1, last: -1, prevState: 'idle',
    E: 0.2, t: off * 5, ph: off, talk: 0, scanA: 0, wait: 0, work: 0, av: 0, near: 0,
    lx: 0, ly: 0, ex: 0, ey: 0, px: 0, py: 0, pvx: 0, pvy: 0, roll: 0,
    sq: 0, sqv: 0, hs: 0, hsv: 0, yPrev: 0, vPrev: 0, yawPrev: 0,
    gx: 0, gy: 0, glanceT: now + rand() * 2, nextBlink: now + 1 + rand() * 3, blinkT0: -99, blink2: false,
    doneT0: -99, failT0: -99, pokeT0: -99, pokeMood: 0,
  };
}

/** A poke from the user (or a look change): a squash, a wobble of the prop, and a reaction that suits the personality. */
export function poke(c: Character, temperament: AvatarTemperament, now: number) {
  const T = TEMPERAMENTS[temperament];
  c.pokeT0 = now; c.sqv -= 3.2; c.hsv += 5 * c.rollDir;
  c.pokeMood = (T.curiosity + T.confidence) / 2 > 0.45 ? 1 : -1;
}

function rotation(yaw: number, pitch: number, roll: number) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
  // Ry · Rx · Rz, row-major. Uploaded as-is to a column-major uniform, the shader receives its transpose (world → body).
  const a = [cy, 0, sy, 0, 1, 0, -sy, 0, cy], b = [1, 0, 0, 0, cp, -sp, 0, sp, cp], z = [cr, -sr, 0, sr, cr, 0, 0, 0, 1];
  const mul = (m: number[], n: number[]) => m.map((_, i) => m[i - (i % 3)] * n[i % 3] + m[i - (i % 3) + 1] * n[3 + (i % 3)] + m[i - (i % 3) + 2] * n[6 + (i % 3)]);
  return new Float32Array(mul(mul(a, b), z));
}

/**
 * Advances the character to `now` (seconds) and returns its pose. `still` freezes motion (reduced motion, tiny
 * sizes): the character holds a calm resting pose facing the viewer.
 */
export function step(c: Character, look: Look, drive: Drive, now: number, still = false): Pose {
  const G = geometry(look.shape, look.eyes, look.prop);
  const { energy: en, curiosity: cu, confidence: co } = TEMPERAMENTS[look.temperament];
  // Clamp: after a pause (hidden window, off screen) continue smoothly instead of leaping ahead.
  const dt = still || c.last < 0 ? 0 : Math.min(0.05, Math.max(0, now - c.last));
  c.last = now;

  if (drive.state !== c.prevState) {
    if (drive.state === 'finished') c.doneT0 = now;
    if (drive.state === 'failed') c.failT0 = now;
    c.prevState = drive.state;
  }
  const state = drive.state === 'finished' || drive.state === 'failed' ? 'idle' : drive.state;

  // Drives
  c.E = ease(c.E, BASE_ENERGY[state] * (0.55 + 0.9 * en) + (drive.hovered ? 0.15 * cu : 0), 2.2, dt);
  c.t += dt * (0.55 + 0.7 * en);
  c.ph += dt * (0.25 + c.E * 1.6);
  const t = c.t;
  const talkT = state === 'streaming'
    ? clamp(0.45 + 0.45 * Math.sin(t * 7.1 + c.off) * Math.sin(t * 2.3 + c.off * 1.7) + 0.25 * Math.sin(t * 12.7), 0, 1) * (Math.sin(t * 0.8 + c.off) > -0.55 ? 1 : 0.15)
    : 0;
  c.talk = ease(c.talk, talkT, 16, dt);
  c.scanA = ease(c.scanA, state === 'checking' ? 1 : 0, 3, dt);
  c.wait = ease(c.wait, state === 'waiting' ? 1 : 0, 2, dt);
  c.work = ease(c.work, state === 'working' ? 1 : 0, 4, dt);
  const scan = c.scanA * Math.sin(t * 1.5);
  const pokeAge = now - c.pokeT0, doneAge = now - c.doneT0, failAge = now - c.failT0;
  const sad = failAge >= 0 && failAge < 2.1 ? Math.min(1, failAge * 6) * Math.min(1, (2.1 - failAge) * 3) : 0;

  // Where it wants to look. Curious characters track you; shy ones glance away when you get close.
  if (!still && now > c.glanceT) {
    c.glanceT = now + (1.0 + 3.2 * (1 - cu)) * (0.5 + c.rand());
    if (c.rand() < 0.25 + 0.5 * co) { c.gx = 0; c.gy = 0.05; } else { c.gx = (c.rand() * 2 - 1) * 0.7; c.gy = (c.rand() * 2 - 1) * 0.4; }
  }
  let tx = still ? 0 : c.gx, ty = still ? 0 : c.gy;
  if (drive.pointer && !still) {
    const attn = 0.35 + 0.65 * cu;
    tx = tx * (1 - attn) + drive.pointer.x * attn; ty = ty * (1 - attn) + drive.pointer.y * attn;
  }
  c.near = ease(c.near, drive.pointer ? drive.near : 0, 4, dt);
  const avT = co < 0.5 ? (0.5 - co) * 2 * c.near : 0;
  c.av = ease(c.av, Math.max(avT, pokeAge >= 0 && pokeAge < 1.6 && c.pokeMood < 0 ? 1 : 0), 4, dt);
  tx = tx * (1 - c.av) + (-tx * 0.8 + 0.25 * c.rollDir) * c.av; ty = ty * (1 - c.av) - 0.45 * c.av;
  const wE = clamp((c.E - 0.45) / 0.5, 0, 1) * c.work;
  tx = tx * (1 - 0.7 * wE) + (0.25 * Math.sin(t * 0.9) + 0.12 * Math.sign(Math.sin(t * 2.3))) * 0.7 * wE;
  ty = ty * (1 - 0.7 * wE) - 0.45 * 0.7 * wE;
  tx = tx * (1 - 0.85 * c.scanA) + scan * 0.95;
  ty = ty * (1 - c.wait * 0.5) + 0.12 * c.wait - 0.35 * sad;
  tx = clamp(tx, -1, 1); ty = clamp(ty, -1, 1);

  if (still) { c.ex = c.ey = c.lx = c.ly = c.px = c.py = 0; }
  c.ex = ease(c.ex, tx, 14, dt); c.ey = ease(c.ey, ty, 14, dt);
  c.lx = ease(c.lx, tx, 2 + 3 * en, dt); c.ly = ease(c.ly, ty, 2 + 3 * en, dt);
  // Googly pupils lag on a loose spring.
  c.pvx += ((c.ex - c.px) * 160 - c.pvx * 7) * dt; c.pvy += ((c.ey - c.py) * 160 - c.pvy * 7) * dt;
  c.px += c.pvx * dt; c.py += c.pvy * dt;
  const rollT = c.wait * 0.17 * c.rollDir + c.near * 0.1 * cu * c.rollDir * (1 - c.av) + (still ? 0 : Math.sin(t * 0.5 + c.off) * 0.035 * (0.4 + en));
  c.roll = ease(c.roll, rollT, 3, dt);

  // Blinks: confident characters blink slowly and steadily, shy ones blink often.
  if (!still && now > c.nextBlink) {
    c.blinkT0 = now;
    c.blink2 = c.rand() < 0.18;
    c.nextBlink = now + (1.4 + 4.2 * co) * (0.55 + c.rand() * 0.9) * (1 + c.wait * 0.6);
  }
  let bt = (now - c.blinkT0) / (0.15 + 0.12 * (1 - en) + c.wait * 0.15);
  if (c.blink2 && bt >= 1 && bt < 2.2) bt -= 1.2;
  // A still is drawn once and kept, so it never catches a blink or a reaction mid-way.
  let open = still ? 1 : bt >= 0 && bt < 1 ? 1 - Math.sin(Math.PI * bt) : 1;
  if (!still && pokeAge >= 0 && pokeAge < 0.3) open = 0.05;
  const happy = !still && ((doneAge >= 0 && doneAge < 1.7) || (pokeAge >= 0.3 && pokeAge < 1.0 && c.pokeMood > 0)) ? 1 : 0;
  let lidY = look.eyes === 'sleepy' ? 0.15 : 1, lidTilt = 0;
  lidY = Math.min(lidY, 1 - 0.45 * wE, 1 - 0.25 * c.wait);
  if (sad > 0) { lidY = Math.min(lidY, 1 - 0.65 * sad); lidTilt = 0.75 * sad; }

  // Body: bob, work bounce, the finished hop, the failed shake, and the poke squash spring.
  const bob = still ? 0 : Math.sin(t * (1.3 + 1.6 * en)) * (0.006 + 0.02 * en);
  const workBounce = Math.abs(Math.sin(c.ph * 3.2)) * 0.032 * (0.3 + en) * wE;
  let hop = 0, kSq = 0;
  const hopTau = doneAge / (0.85 + 0.25 * (1 - en));
  if (!still && hopTau >= 0 && hopTau < 1) {
    const h = 0.12 + 0.12 * en + 0.06 * co;
    if (hopTau < 0.15) kSq -= Math.sin(Math.PI * hopTau / 0.15) * 0.12;
    else if (hopTau < 0.85) { const u = (hopTau - 0.15) / 0.7; hop = Math.sin(Math.PI * u) * h; kSq += Math.sin(Math.PI * u) * 0.06; }
    else kSq -= Math.sin(Math.PI * (hopTau - 0.85) / 0.15) * 0.1;
  }
  const shake = !still && failAge >= 0 && failAge < 0.6 ? Math.sin(Math.PI * failAge / 0.6) * (0.4 + 0.6 * en) : 0;
  c.sqv += (-130 * c.sq - (6 + 6 * co) * c.sqv) * dt; c.sq += c.sqv * dt;
  if (still) c.sq = c.sqv = 0;
  const breath = still ? 0 : Math.sin(t * 1.3);
  const ky = 1 + 0.012 * breath + c.sq + kSq + c.talk * 0.045 - 0.04 * sad - 0.01 * (1 - co);
  const kx = 1 - 0.006 * breath - c.sq * 0.5 - kSq * 0.5 - c.talk * 0.02;
  const scale = G.fit * (1 - 0.05 * c.av + 0.03 * cu * c.near * (1 - c.av));
  const lift = bob + workBounce + hop + c.talk * 0.022;
  const yaw = c.lx * (0.22 + 0.38 * cu) + shake * Math.sin(now * 38) * 0.3;
  const pitch = -c.ly * 0.28 + 0.12 * sad + 0.05 * (1 - co) + 0.05 * c.av;

  // The prop follows the body on a spring, so it lags and wobbles.
  const vy = dt ? (lift - c.yPrev) / dt : 0, ay = dt ? (vy - c.vPrev) / dt : 0, yawV = dt ? (yaw - c.yawPrev) / dt : 0;
  c.yPrev = lift; c.vPrev = vy; c.yawPrev = yaw;
  c.hsv += (-110 * c.hs - 6 * c.hsv - clamp(ay, -60, 60) * 0.02 * c.rollDir - clamp(yawV, -8, 8) * 0.5) * dt;
  c.hs = clamp(c.hs + c.hsv * dt, -0.35, 0.35);
  const baseTilt = look.prop === 'beanie' ? -0.12 : look.prop === 'tophat' ? 0.1 : look.prop === 'crown' ? -0.06 : 0;

  // Eyes sit on the face and slide with the gaze.
  const es = G.es, dX = c.ex * 0.035 * es, eyY = G.ey + c.ey * 0.03 * es - 0.025 * sad;
  const zAt = (x: number) => 1.8 - march(G.shape, x, eyY, 1.8, 0, 0, -1) - G.eyes.sink * es;

  return {
    geo: G,
    rotation: rotation(yaw, pitch, c.roll),
    offset: [shake ? shake * Math.sin(now * 45) * 0.05 : 0, G.cy + lift + G.bottomY * G.fit * (1 - ky), 0],
    scale: [kx * scale, ky * scale, kx * scale],
    eyeL: [-G.ex + dX, eyY, zAt(-G.ex + dX), es], eyeR: [G.ex + dX, eyY, zAt(G.ex + dX), es],
    open, happy, lid: [lidY, lidTilt], pupil: [clamp(c.px, -1, 1), clamp(c.py, -1, 1)],
    hatTilt: baseTilt * c.rollDir + c.hs, lift: Math.max(0, lift), sad,
    doneGlow: doneAge >= 0 && !still ? Math.exp(-doneAge / 0.6) * 0.25 : 0, wait: c.wait,
  };
}
