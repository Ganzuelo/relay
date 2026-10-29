// What a plush character is made of: body shapes, faces, props and personalities, plus the body distance
// functions (mirrored from shader.ts) used to seat eyes, glasses and props on each shape.
import type { AvatarEyes, AvatarGlasses, AvatarProp, AvatarShape, AvatarSpec, AvatarTemperament } from '../../../shared/types';
import { AVATAR_TEMPERAMENTS } from '../../../shared/types';

export interface ShapeDef {
  /** Distance function in the shader: 0 ellipsoid, 1 rounded box, 2 rounded cone, 3 rounded octahedron, 4 heart, 5 cloud. */
  type: number;
  size: [number, number, number];
  round: number;
  taper: number;
  /** Height of the flat seat at the bottom, or -9 for none. */
  seat: number;
  /** Eye x offset, eye height, eye scale. */
  eye: [number, number, number];
}
export const SHAPES: Record<AvatarShape, ShapeDef> = {
  circle: { type: 0, size: [0.6, 0.57, 0.56], round: 0, taper: 0, seat: -0.5, eye: [0.2, 0.07, 1] },
  square: { type: 1, size: [0.5, 0.48, 0.42], round: 0.2, taper: 0, seat: -9, eye: [0.19, 0.07, 1] },
  triangle: { type: 2, size: [0.56, 0.14, 0.8], round: 0, taper: 0, seat: -0.55, eye: [0.165, 0, 0.92] },
  rectangle: { type: 1, size: [0.68, 0.42, 0.42], round: 0.26, taper: 0, seat: -9, eye: [0.22, 0.04, 1] },
  diamond: { type: 3, size: [0.72, 0, 0], round: 0.2, taper: 0, seat: -9, eye: [0.2, 0.03, 0.95] },
  heart: { type: 4, size: [0, 0, 0], round: 0, taper: 0, seat: -9, eye: [0.2, 0.06, 0.95] },
  cloud: { type: 5, size: [0, 0, 0], round: 0, taper: 0, seat: -0.42, eye: [0.19, 0.02, 0.92] },
};

/** id: shader eye style; sink: how deep the eye sits in the face; gz/gr: glasses depth and ring radius. */
export const EYES: Record<AvatarEyes, { label: string; id: number; sink: number; gz: number; gr: number; spread: number }> = {
  beads: { label: 'Beads', id: 0, sink: 0.012, gz: 0.055, gr: 0.11, spread: 1 },
  wide: { label: 'Wide', id: 1, sink: 0.012, gz: 0.068, gr: 0.135, spread: 1.04 },
  sleepy: { label: 'Sleepy', id: 2, sink: 0.012, gz: 0.055, gr: 0.11, spread: 1 },
  googly: { label: 'Googly', id: 3, sink: -0.025, gz: 0.115, gr: 0.16, spread: 1.08 },
};
export const GLASSES: Record<AvatarGlasses, { label: string; id: number }> = {
  none: { label: 'None', id: 0 }, round: { label: 'Round', id: 1 }, square: { label: 'Square', id: 2 },
};
export const PROPS: Record<AvatarProp, { label: string; id: number }> = {
  none: { label: 'None', id: 0 }, beanie: { label: 'Beanie', id: 1 }, tophat: { label: 'Top hat', id: 2 }, cap: { label: 'Cap', id: 3 },
  crown: { label: 'Crown', id: 4 }, sprout: { label: 'Sprout', id: 5 }, headphones: { label: 'Headphones', id: 6 }, antenna: { label: 'Antenna', id: 7 },
};
export const SHAPE_LABELS: Record<AvatarShape, string> = {
  circle: 'Circle', square: 'Square', triangle: 'Triangle', rectangle: 'Rectangle', diamond: 'Diamond', heart: 'Heart', cloud: 'Cloud',
};

export interface Temperament { label: string; blurb: string; energy: number; curiosity: number; confidence: number; blush: boolean }
export const TEMPERAMENTS: Record<AvatarTemperament, Temperament> = {
  curious: { label: 'Curious', blurb: 'Bouncy, and leans in when you come close.', energy: 0.8, curiosity: 0.9, confidence: 0.6, blush: true },
  steady: { label: 'Steady', blurb: 'Holds your gaze and rarely fidgets.', energy: 0.28, curiosity: 0.4, confidence: 0.95, blush: false },
  shy: { label: 'Shy', blurb: 'Gentle, and looks away if you stare.', energy: 0.55, curiosity: 0.7, confidence: 0.22, blush: true },
  calm: { label: 'Calm', blurb: 'Unhurried, with long slow blinks.', energy: 0.18, curiosity: 0.35, confidence: 0.8, blush: false },
  upbeat: { label: 'Upbeat', blurb: 'Hums along while it works.', energy: 0.7, curiosity: 0.5, confidence: 0.7, blush: true },
  dramatic: { label: 'Dramatic', blurb: 'Takes every win personally.', energy: 0.6, curiosity: 0.8, confidence: 1, blush: false },
};

export const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
/** An agent without a chosen personality gets a stable one from its id, so it never changes between launches. */
export const temperamentOf = (avatar: AvatarSpec, seed: string): AvatarTemperament =>
  avatar.temperament ?? AVATAR_TEMPERAMENTS[hash(seed) % AVATAR_TEMPERAMENTS.length];

// ---- Body distance functions (keep in step with shader.ts) ----
export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
function sdEll(x: number, y: number, z: number, rx: number, ry: number, rz: number) {
  const k0 = Math.hypot(x / rx, y / ry, z / rz), k1 = Math.hypot(x / (rx * rx), y / (ry * ry), z / (rz * rz));
  return k1 ? k0 * (k0 - 1) / k1 : -Math.min(rx, ry, rz);
}
function sdRBox(x: number, y: number, z: number, bx: number, by: number, bz: number, r: number) {
  const qx = Math.abs(x) - bx + r, qy = Math.abs(y) - by + r, qz = Math.abs(z) - bz + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
}
function sdRCone(x: number, y: number, z: number, r1: number, r2: number, h: number) {
  const b = (r1 - r2) / h, a = Math.sqrt(1 - b * b), qx = Math.hypot(x, z), qy = y, k = -b * qx + a * qy;
  if (k < 0) return Math.hypot(qx, qy) - r1;
  if (k > a * h) return Math.hypot(qx, qy - h) - r2;
  return qx * a + qy * b - r1;
}
function sdOct(px: number, py: number, pz: number, s: number) {
  px = Math.abs(px); py = Math.abs(py); pz = Math.abs(pz);
  const m = px + py + pz - s;
  let q: [number, number, number];
  if (3 * px < m) q = [px, py, pz]; else if (3 * py < m) q = [py, pz, px]; else if (3 * pz < m) q = [pz, px, py]; else return m * 0.57735027;
  const k = clamp(0.5 * (q[2] - q[1] + s), 0, s);
  return Math.hypot(q[0], q[1] - s + k, q[2] - k);
}
const smin = (a: number, b: number, k: number) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const smax = (a: number, b: number, k: number) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
function sdHeart(x: number, y: number, z: number) {
  z /= 0.72;
  let d = Math.min(Math.hypot(x + 0.27, y - 0.16, z) - 0.36, Math.hypot(x - 0.27, y - 0.16, z) - 0.36);
  d = smin(d, sdRCone(x, -0.02 - y, z, 0.42, 0.07, 0.55), 0.12);
  return d * 0.72;
}
function sdCloud(x: number, y: number, z: number) {
  z /= 0.78;
  let d = Math.hypot(x + 0.44, y + 0.12, z) - 0.3;
  d = smin(d, Math.hypot(x - 0.46, y + 0.14, z) - 0.27, 0.05);
  d = smin(d, Math.hypot(x + 0.12, y - 0.14, z) - 0.38, 0.05);
  d = smin(d, Math.hypot(x - 0.24, y - 0.1, z) - 0.31, 0.05);
  d = smin(d, sdEll(x, y + 0.2, z, 0.62, 0.24, 0.34), 0.05);
  return d * 0.78;
}
export function bodyDistance(s: ShapeDef, x: number, y: number, z: number) {
  let d: number;
  if (s.type === 0) { const f = Math.max(0.4, 1 - s.taper * y / s.size[1]); d = sdEll(x / f, y, z / f, ...s.size) * f; }
  else if (s.type === 1) d = sdRBox(x, y, z, ...s.size, s.round);
  else if (s.type === 2) d = sdRCone(x, y + 0.18, z, s.size[0], s.size[1], s.size[2]);
  else if (s.type === 4) d = sdHeart(x, y, z);
  else if (s.type === 5) d = sdCloud(x, y, z);
  else d = sdOct(x / 1.12, y / 0.95, z / 0.6, s.size[0] - s.round) * 0.58 - s.round;
  if (s.seat > -5) d = smax(d, s.seat - y, 0.12);
  return d;
}
/** Distance along a ray to the body surface (4+ when it misses). */
export function march(s: ShapeDef, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) {
  let t = 0;
  for (let i = 0; i < 90; i++) {
    const d = bodyDistance(s, ox + dx * t, oy + dy * t, oz + dz * t);
    if (d < 1e-4) return t;
    t += d * 0.9;
    if (t > 4) break;
  }
  return t;
}

export interface Geometry {
  shape: ShapeDef; eyes: (typeof EYES)[AvatarEyes];
  topY: number; bottomY: number; hwMax: number;
  ex: number; ey: number; es: number; glassZ: number;
  /** Scale that fits the character (with its prop) in the frame, and the vertical offset that centers it. */
  fit: number; cy: number; maxR: number;
  hat: { y: number; S: number; k: number };
}

const geoCache = new Map<string, Geometry>();
/** Where everything sits on this body. Cached: it only depends on shape, eyes and prop. */
export function geometry(shape: AvatarShape, eyes: AvatarEyes, prop: AvatarProp): Geometry {
  const key = `${shape}|${eyes}|${prop}`;
  const hit = geoCache.get(key);
  if (hit) return hit;
  const s = SHAPES[shape], E = EYES[eyes];
  const topY = Math.max(...[-0.36, -0.24, -0.12, 0, 0.12, 0.24, 0.36].map(x => 1.8 - march(s, x, 1.8, 0, 0, -1, 0)));
  const bottomY = -1.8 + march(s, 0, -1.8, 0, 0, 1, 0);
  const hwAt = (y: number) => Math.max(0, 1.8 - march(s, 1.8, y, 0, -1, 0, 0));
  let hwMax = 0;
  for (let i = 0; i <= 20; i++) hwMax = Math.max(hwMax, hwAt(bottomY + (topY - bottomY) * i / 20));
  const [ex0, ey, es] = s.eye, ex = ex0 * E.spread;

  // Prop placement in body space: anchor height, scale, height above the anchor, and half-width.
  let ya = topY, S = 0.3, up = 0, k = 1, side = 0;
  switch (prop) {
    case 'beanie': ya = topY - 0.3 * hwMax; S = Math.max(0.16, hwAt(ya) * 1.04); up = 1.23; side = 1.05; break;
    case 'tophat': ya = topY - 0.05; S = Math.max(0.34, hwAt(topY - 0.15) * 0.85); up = 1.08; side = 1.08; break;
    case 'cap': ya = topY - 0.28 * hwMax; S = Math.max(0.16, hwAt(ya) * 1.04); up = 0.82; side = 1; break;
    case 'crown': ya = topY - 0.08; S = Math.max(0.3, hwAt(topY - 0.12) * 0.6); up = 0.9; side = 1.06; break;
    case 'sprout': ya = topY - 0.03; S = 0.38; up = 0.8; side = 0.6; break;
    case 'antenna': ya = topY - 0.03; S = 0.34; up = 1.0; side = 0.25; break;
    case 'headphones': ya = (topY + bottomY) / 2 + 0.08; S = hwAt(ya); k = Math.max(1, (topY + 0.07 - ya) / (1.08 * S)); up = 1.17 * k; side = 1.25; break;
  }
  const top = prop === 'none' ? topY : Math.max(topY, ya + up * S);
  const halfW = Math.max(hwMax, side * S);
  const fit = Math.min(1, 1.74 / (top - bottomY), 1.7 / (2 * halfW));
  const g: Geometry = {
    shape: s, eyes: E, topY, bottomY, hwMax, ex, ey, es, fit,
    cy: -(top + bottomY) / 2 * fit,
    maxR: Math.hypot(halfW, Math.max(top, -bottomY)) * 1.06,
    hat: { y: ya, S, k },
    glassZ: 1.8 - march(s, ex, ey, 1.8, 0, 0, -1) + E.gz * es,
  };
  geoCache.set(key, g);
  return g;
}

// ---- Prop colors, picked to suit the fur ----
type RGB = [number, number, number];
const PROP_SWATCHES: Record<string, RGB> = {
  mustard: [242, 177, 52], cream: [246, 234, 216], charcoal: [43, 43, 48], red: [196, 65, 58], white: [241, 241, 243],
  coral: [255, 107, 91], leaf: [92, 196, 107], sky: [63, 184, 255], gold: [224, 178, 74],
};
function hue([r, g, b]: RGB) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return -1;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
/** The swatch whose hue sits furthest from the fur's (a gray fur takes the first). */
function contrast(fur: RGB, names: string[]) {
  const h = hue(fur);
  if (h < 0) return PROP_SWATCHES[names[0]];
  let best = names[0], bestD = -1;
  for (const n of names) {
    const d = Math.abs(((hue(PROP_SWATCHES[n]) - h + 540) % 360) - 180);
    if (d > bestD) { bestD = d; best = n; }
  }
  return PROP_SWATCHES[best];
}
/** The prop's main and trim colors (sRGB 0-255) for a fur color. `accent` is the user's pick for the part that
 * carries the prop's color (a beanie's knit, a top hat's band, a crown's gem); without it one is chosen to suit the fur. */
export function propColors(prop: AvatarProp, fur: RGB, accent?: RGB): [RGB, RGB] {
  const P = PROP_SWATCHES, pick = (names: string[]) => accent ?? contrast(fur, names);
  switch (prop) {
    case 'beanie': return [pick(['mustard', 'sky', 'coral', 'leaf']), P.cream];
    case 'tophat': return [P.charcoal, pick(['red', 'mustard', 'sky'])];
    case 'cap': return [pick(['sky', 'coral', 'mustard', 'leaf']), P.cream];
    case 'crown': return [P.gold, pick(['sky', 'red', 'leaf'])];
    case 'sprout': { const c = accent ?? P.leaf; return [c, c]; }
    case 'headphones': return [P.white, pick(['coral', 'sky', 'mustard'])];
    case 'antenna': return [P.charcoal, pick(['mustard', 'sky', 'coral', 'leaf'])];
    default: return [P.charcoal, P.cream];
  }
}
