// Draws every plush avatar in the window through one shared WebGL 2 context: each avatar owns a plain 2D canvas,
// and each frame the character is rendered offscreen and copied into it. One context avoids Chromium's cap on live
// WebGL contexts, however many avatars a view shows.
//
// Size tiers keep the cost down: avatars of 48px and up animate every frame, 24-47px every other frame, and smaller
// ones (sidebar rows, ticket chips) are drawn once and redrawn only when their look or state changes. Off-screen
// avatars and hidden windows don't draw. Without WebGL 2 (GPU disabled), avatars fall back to a flat drawing.
import { createCharacter, poke, step, type Character, type Drive, type Look, type MotionState, type Pose } from './character';
import { EYES, GLASSES, PROPS, propColors, TEMPERAMENTS } from './model';
import { FRAGMENT_SHADER, UNIFORMS, VERTEX_SHADER } from './shader';

const TEXTURE = { len: 0.6, sheen: 0.45, detail: 0.85 };
const FRAME_COLOR: [number, number, number] = [22, 22, 26];

export interface AvatarHandle {
  setLook(look: Look, color: string): void;
  setState(state: MotionState | undefined): void;
  setFollowPointer(v: boolean): void;
  setHovered(v: boolean): void;
  poke(): void;
  detach(): void;
}

interface Instance {
  canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; character: Character;
  look: Look; color: string; state: MotionState | undefined; follow: boolean; hovered: boolean;
  visible: boolean; dirty: boolean; pw: number; ph: number; css: number;
}

const instances = new Set<Instance>();
const reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
let pointer: { x: number; y: number } | null = null, lastMove = -1e9;
let frameNo = 0, running = false;

// ---- WebGL ----
let gl: WebGL2RenderingContext | null = null;
let U: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null> | null = null;
let glCanvas: HTMLCanvasElement | null = null, glFailed = false;

function initGL() {
  if (gl || glFailed) return gl;
  try {
    glCanvas = document.createElement('canvas');
    const g = glCanvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!g) throw new Error('WebGL 2 unavailable');
    const compile = (type: number, src: string) => {
      const s = g.createShader(type)!;
      g.shaderSource(s, src); g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(s) ?? 'shader compile failed');
      return s;
    };
    const prog = g.createProgram()!;
    g.attachShader(prog, compile(g.VERTEX_SHADER, VERTEX_SHADER));
    g.attachShader(prog, compile(g.FRAGMENT_SHADER, FRAGMENT_SHADER));
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(prog) ?? 'shader link failed');
    g.useProgram(prog);
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    const loc = g.getAttribLocation(prog, 'p');
    g.enableVertexAttribArray(loc);
    g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);
    U = Object.fromEntries(UNIFORMS.map(n => [n, g.getUniformLocation(prog, n)])) as typeof U;
    glCanvas.addEventListener('webglcontextlost', () => { gl = null; glFailed = true; markAllDirty(); });
    gl = g;
  } catch (err) {
    console.warn('[avatars] Falling back to flat avatars:', err);
    glFailed = true; gl = null;
  }
  return gl;
}

// ---- Colors: avatar colors may be CSS variables; resolve them to sRGB through a probe element ----
const colorCache = new Map<string, [number, number, number]>();
let probe: HTMLSpanElement | null = null;
function resolveColor(css: string): [number, number, number] {
  const hit = colorCache.get(css);
  if (hit) return hit;
  if (!probe) { probe = document.createElement('span'); probe.style.display = 'none'; document.body.append(probe); }
  probe.style.color = ''; probe.style.color = css;
  const m = getComputedStyle(probe).color.match(/[\d.]+/g)?.map(Number) ?? [128, 128, 128];
  const rgb: [number, number, number] = [m[0], m[1], m[2]];
  colorCache.set(css, rgb);
  return rgb;
}
const lin = (c: [number, number, number]) => c.map(v => Math.pow(v / 255, 2.2)) as [number, number, number];

function markAllDirty() { for (const i of instances) i.dirty = true; kick(); }

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  addEventListener('pointermove', e => { pointer = { x: e.clientX, y: e.clientY }; lastMove = performance.now() / 1000; }, { passive: true });
  document.addEventListener('pointerleave', () => { pointer = null; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
  reducedMotion?.addEventListener('change', markAllDirty);
  // A theme change can change what the color variables resolve to.
  new MutationObserver(() => { colorCache.clear(); markAllDirty(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
}

const io = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver(entries => {
    for (const e of entries) for (const i of instances) if (i.canvas === e.target) { i.visible = e.isIntersecting; if (i.visible) { i.dirty = true; kick(); } }
  })
  : null;

const animates = (i: Instance) => i.state !== undefined && i.css >= 24 && !reducedMotion?.matches;
// Supersampling: each avatar renders at several samples per pixel and is filtered down, so edges, eyes and felt stay
// clean at icon sizes. Stills render once and can afford more; animated avatars pay this every frame.
const supersample = (i: Instance) => animates(i) ? (i.pw < 200 ? 2 : 1) : Math.min(4, Math.max(2, Math.ceil(256 / i.pw)));

function kick() {
  if (running || document.hidden) return;
  running = true;
  requestAnimationFrame(frame);
}

function frame(ms: number) {
  running = false;
  if (document.hidden) return;
  const now = ms / 1000;
  frameNo++;
  let more = false;
  const due: Instance[] = [];
  for (const i of instances) {
    if (!i.visible || !i.pw) continue;
    const live = animates(i);
    if (live) more = true;
    if (i.dirty || (live && (i.css >= 48 || frameNo % 2 === 0))) due.push(i);
  }
  if (due.length) {
    const g = initGL();
    if (g && glCanvas) {
      const w = Math.max(...due.map(i => i.pw * supersample(i))), h = Math.max(...due.map(i => i.ph * supersample(i)));
      if (glCanvas.width < w || glCanvas.height < h) { glCanvas.width = Math.max(glCanvas.width, w); glCanvas.height = Math.max(glCanvas.height, h); }
    }
    for (const i of due) {
      i.dirty = false;
      const pose = step(i.character, i.look, driveFor(i, now), now, !animates(i));
      if (gl && glCanvas) drawGL(gl, glCanvas, i, pose);
      else drawFlat(i, pose);
    }
  }
  if (more) kick();
}

function driveFor(i: Instance, now: number): Drive {
  let p: Drive['pointer'] = null, near = 0;
  if (i.follow && pointer && now - lastMove < 3.5) {
    const r = i.canvas.getBoundingClientRect();
    const dx = pointer.x - (r.left + r.width / 2), dy = pointer.y - (r.top + r.height / 2);
    const sc = Math.max(r.width * 1.1, 160);
    p = { x: Math.tanh(dx / sc), y: Math.tanh(-dy / sc) };
    near = i.hovered ? 1 : Math.max(0, Math.min(1, 1.6 - Math.hypot(dx, dy) / (r.width * 0.9)));
  }
  return { state: i.state ?? 'idle', hovered: i.hovered, pointer: p, near };
}

function drawGL(g: WebGL2RenderingContext, canvas: HTMLCanvasElement, i: Instance, P: Pose) {
  const u = U!, G = P.geo, T = TEMPERAMENTS[i.look.temperament];
  const furRGB = resolveColor(i.color);
  let fur = lin(furRGB);
  if (P.sad > 0) { const l = 0.3 * fur[0] + 0.6 * fur[1] + 0.1 * fur[2], k = P.sad * 0.25; fur = fur.map(v => v + (l - v) * k) as typeof fur; }
  const [propA, propB] = propColors(i.look.prop, furRGB, i.look.accent ? resolveColor(i.look.accent) : undefined);
  // Fill the slot: still avatars can sit closer than animated ones, which need headroom to hop.
  const z = animates(i) ? 1.1 : 1.22;
  const off = P.offset.map(v => v * z) as [number, number, number], sc = P.scale.map(v => v * z) as [number, number, number];
  // Small avatars get bigger eyes, the way an icon exaggerates its key feature, so the face still reads at 24px.
  const eyeK = 1 + 0.3 * Math.min(1, Math.max(0, (56 - i.css) / 32));
  const ss = supersample(i), rw = i.pw * ss, rh = i.ph * ss;

  g.viewport(0, 0, rw, rh);
  g.uniform2f(u.uRes, rw, rh);
  g.uniformMatrix3fv(u.uRT, false, P.rotation);
  g.uniform3f(u.uOff, ...off);
  g.uniform3f(u.uSq, ...sc);
  g.uniform1i(u.uShape, G.shape.type);
  g.uniform3f(u.uSize, ...G.shape.size);
  g.uniform1f(u.uRound, G.shape.round);
  g.uniform1f(u.uTaper, G.shape.taper);
  g.uniform1f(u.uSeat, G.shape.seat);
  g.uniform4f(u.uEL, P.eyeL[0], P.eyeL[1], P.eyeL[2], P.eyeL[3] * eyeK);
  g.uniform4f(u.uER, P.eyeR[0], P.eyeR[1], P.eyeR[2], P.eyeR[3] * eyeK);
  g.uniform3f(u.uGL, -G.ex, G.ey, G.glassZ);
  g.uniform3f(u.uGR, G.ex, G.ey, G.glassZ);
  g.uniform1f(u.uOpen, P.open);
  g.uniform1f(u.uHappy, P.happy);
  g.uniform2f(u.uLid, ...P.lid);
  g.uniform1i(u.uEStyle, EYES[i.look.eyes].id);
  g.uniform2f(u.uPupil, ...P.pupil);
  g.uniform1i(u.uHat, PROPS[i.look.prop].id);
  g.uniform4f(u.uHA, 0, G.hat.y, 0, G.hat.S);
  g.uniform2f(u.uHT, P.hatTilt, G.hat.k);
  g.uniform1i(u.uGlasses, GLASSES[i.look.glasses].id);
  g.uniform1f(u.uGR0, G.eyes.gr * G.es * Math.min(eyeK, 1.15));
  g.uniform3f(u.uFur, ...fur);
  g.uniform3f(u.uProp, ...lin(propA));
  g.uniform3f(u.uProp2, ...lin(propB));
  g.uniform3f(u.uFrame, ...lin(FRAME_COLOR));
  g.uniform3f(u.uFurP, TEXTURE.len, TEXTURE.sheen, TEXTURE.detail);
  g.uniform1f(u.uBlush, T.blush ? 1 : 0);
  g.uniform4f(u.uShadow, off[0], (G.cy + G.bottomY * G.fit - 0.01) * z, 0, G.hwMax * G.fit * 0.95 * z);
  g.uniform2f(u.uShadow2, 0, P.lift * 1.5);
  g.uniform4f(u.uBound, off[0], off[1], 0, G.maxR * Math.max(sc[0], sc[1]) * 1.08);
  g.uniform1f(u.uExpo, 1 - 0.12 * P.wait + 0.1 * P.doneGlow);
  g.uniform1f(u.uGlow, P.doneGlow);
  g.drawArrays(g.TRIANGLES, 0, 3);

  i.ctx.clearRect(0, 0, i.pw, i.ph);
  i.ctx.imageSmoothingEnabled = true;
  i.ctx.imageSmoothingQuality = 'high';
  i.ctx.drawImage(canvas, 0, canvas.height - rh, rw, rh, 0, 0, i.pw, i.ph);
}

/** Without WebGL: a flat body in the agent's color with two eyes, so an agent never shows a blank avatar. */
function drawFlat(i: Instance, P: Pose) {
  const { ctx, pw, ph } = i, s = Math.min(pw, ph);
  ctx.clearRect(0, 0, pw, ph);
  ctx.fillStyle = `rgb(${resolveColor(i.color).join(',')})`;
  ctx.beginPath();
  if (i.look.shape === 'square' || i.look.shape === 'rectangle') ctx.roundRect(s * 0.14, s * 0.18, s * 0.72, s * 0.64, s * 0.18);
  else ctx.arc(pw / 2, ph / 2, s * 0.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#111';
  for (const dx of [-0.13, 0.13]) { ctx.beginPath(); ctx.ellipse(pw / 2 + dx * s, ph * 0.47, s * 0.045, s * 0.06 * Math.max(P.open, 0.15), 0, 0, Math.PI * 2); ctx.fill(); }
}

/** Starts drawing an avatar into `canvas`. The canvas is sized by CSS; the backing store follows it. */
export function attachAvatar(canvas: HTMLCanvasElement, opts: { seed: string; look: Look; color: string; state?: MotionState; followPointer: boolean }): AvatarHandle {
  listen();
  const now = performance.now() / 1000;
  const inst: Instance = {
    canvas, ctx: canvas.getContext('2d')!, character: createCharacter(opts.seed, now),
    look: opts.look, color: opts.color, state: opts.state, follow: opts.followPointer, hovered: false,
    visible: true, dirty: true, pw: 0, ph: 0, css: 0,
  };
  const resize = () => {
    const dpr = Math.min(2, devicePixelRatio || 1);
    inst.css = canvas.parentElement?.clientWidth ?? canvas.clientWidth; // the slot; the canvas bleeds past it (app.css)
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (w !== inst.pw || h !== inst.ph) { inst.pw = canvas.width = w; inst.ph = canvas.height = h; inst.dirty = true; kick(); }
  };
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  ro?.observe(canvas);
  io?.observe(canvas);
  resize();
  instances.add(inst);
  kick();
  return {
    setLook(look, color) {
      if (look === inst.look && color === inst.color) return;
      inst.look = look; inst.color = color; inst.dirty = true; kick();
    },
    setState(state) { if (state !== inst.state) { inst.state = state; inst.dirty = true; kick(); } },
    setFollowPointer(v) { inst.follow = v; },
    setHovered(v) { inst.hovered = v; },
    poke() { poke(inst.character, inst.look.temperament, performance.now() / 1000); inst.dirty = true; kick(); },
    detach() { instances.delete(inst); ro?.disconnect(); io?.unobserve(canvas); },
  };
}
