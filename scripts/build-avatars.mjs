// Generates the avatar shapes in src/renderer/assets/avatars/: a solid body with two pill-shaped eye holes,
// drawn on a 144-unit grid centered at (72, 72) (the animator's pivot; blinks squash the eyes around it).
// Run: node scripts/build-avatars.mjs
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('src/renderer/assets/avatars');
const r2 = n => +n.toFixed(2);

/** A polygon with rounded corners: each corner is a quadratic curve that starts `radius` along both edges. */
function roundedPolygon(points, radius) {
  const n = points.length;
  let d = '';
  for (let i = 0; i < n; i++) {
    const [px, py] = points[(i - 1 + n) % n], [cx, cy] = points[i], [nx, ny] = points[(i + 1) % n];
    const toward = (ax, ay, len) => { const l = Math.hypot(ax - cx, ay - cy); const k = Math.min(radius, l / 2) / l; return [cx + (ax - cx) * k, cy + (ay - cy) * k]; };
    const [sx, sy] = toward(px, py), [ex, ey] = toward(nx, ny);
    d += `${i ? 'L' : 'M'}${r2(sx)} ${r2(sy)}Q${r2(cx)} ${r2(cy)} ${r2(ex)} ${r2(ey)}`;
  }
  return d + 'Z';
}
const ellipse = (cx, cy, rx, ry) => `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
const rect = (w, h, r, cy = 72) => roundedPolygon([[72 - w / 2, cy - h / 2], [72 + w / 2, cy - h / 2], [72 + w / 2, cy + h / 2], [72 - w / 2, cy + h / 2]], r);

/** A pill (stadium) of the given size centered at (cx, cy), tilted by `deg`. */
function pill(cx, cy, w, h, deg) {
  const r = w / 2, a = (deg * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const p = (x, y) => `${r2(cx + x * cos - y * sin)} ${r2(cy + x * sin + y * cos)}`;
  const top = -h / 2 + r, bot = h / 2 - r;
  return `M${p(-r, top)}A${r} ${r} 0 0 1 ${p(r, top)}L${p(r, bot)}A${r} ${r} 0 0 1 ${p(-r, bot)}Z`;
}
/** Two upright pill eyes, level with each other. */
const eyes = (cy = 72, gap = 13, size = 1) => [pill(72 - gap, cy, 10 * size, 24 * size, 0), pill(72 + gap, cy, 10 * size, 24 * size, 0)];

// Each shape is scaled so its longer side fills the avatar slot, so eyes are sized by the shape's span
// (relative to the circle's 108) to look the same size on every shape.
const SHAPES = {
  circle: { body: ellipse(72, 72, 54, 54), eyes: eyes() },
  square: { body: rect(100, 100, 26), eyes: eyes(72, 12, 0.95) },
  triangle: { body: roundedPolygon([[72, 10], [133, 116], [11, 116]], 20), eyes: eyes(84, 13, 1) },
  diamond: { body: roundedPolygon([[72, 6], [138, 72], [72, 138], [6, 72]], 22), eyes: eyes(72, 14, 1.15) },
  rectangle: { body: rect(120, 80, 22), eyes: eyes(72, 14, 1.1) },
  oval: { body: ellipse(72, 72, 44, 58), eyes: eyes(72, 12, 1.05) },
};

const svg = (name, { body, eyes: holes }) =>
  `<svg xmlns="http://www.w3.org/2000/svg" id="av-${name}" width="100%" height="100%" viewBox="0 0 55.2 55.2"><defs><g id="av-${name}-body"><path d="${body}"></path></g>` +
  `<mask id="av-${name}-holes" maskUnits="userSpaceOnUse" x="0" y="0" width="144" height="144"><rect width="144" height="144" fill="#fff"></rect>` +
  holes.map(d => `<path d="${d}" fill="#000"></path>`).join('') +
  `</mask></defs><g transform="matrix(0.319444 0 0 0.319444 4.6 4.6)"><use href="#av-${name}-body" fill="var(--grok-bot-ink)" mask="url(#av-${name}-holes)"></use></g></svg>\n`;

for (const f of fs.readdirSync(OUT)) if (f.endsWith('.svg') && !(f.slice(0, -4) in SHAPES)) fs.rmSync(path.join(OUT, f));
for (const [name, shape] of Object.entries(SHAPES)) fs.writeFileSync(path.join(OUT, `${name}.svg`), svg(name, shape));
console.log('Wrote', Object.keys(SHAPES).join(', '));
