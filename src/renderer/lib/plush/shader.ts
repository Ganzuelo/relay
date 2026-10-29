// The plush character shader: one full-screen triangle, ray-marched against the character's distance field
// (body, eyes, glasses, prop), shaded as soft felt with matte props. Uniforms are set per avatar by renderer.ts.

export const VERTEX_SHADER = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform mat3 uRT;
uniform vec3 uOff, uSq;
uniform int uShape;
uniform vec3 uSize;
uniform float uRound, uTaper, uSeat;
uniform vec4 uEL, uER;
uniform vec3 uGL, uGR;
uniform float uOpen, uHappy;
uniform vec2 uLid;
uniform int uEStyle;
uniform vec2 uPupil;
uniform int uHat;
uniform vec4 uHA;
uniform vec2 uHT;
uniform int uGlasses;
uniform float uGR0;
uniform vec3 uFur, uProp, uProp2, uFrame;
uniform vec3 uFurP;
uniform float uBlush;
uniform vec4 uShadow;
uniform vec2 uShadow2;
uniform vec4 uBound;
uniform float uExpo, uGlow;
out vec4 o;

const vec3 RO = vec3(0.0, 0.0, 5.0);
const float FT = 0.235;
const vec3 L = vec3(-0.5145, 0.7016, 0.4930);
const vec3 FILL = vec3(0.8018, 0.1145, 0.5862);
const vec3 RIM = vec3(0.3062, 0.5103, -0.8037);

float hash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x){
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
float sdEll(vec3 p, vec3 r){ float k0 = length(p / r); float k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / k1; }
float sdRBox(vec3 p, vec3 b, float r){ vec3 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r; }
float sdRCone(vec3 p, float r1, float r2, float h){
  float b = (r1 - r2) / h; float a = sqrt(1.0 - b * b);
  vec2 q = vec2(length(p.xz), p.y); float k = dot(q, vec2(-b, a));
  if (k < 0.0) return length(q) - r1;
  if (k > a * h) return length(q - vec2(0.0, h)) - r2;
  return dot(q, vec2(a, b)) - r1;
}
float sdCap(vec3 p, vec3 a, vec3 b, float r){ vec3 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h) - r; }
float sdCylR(vec3 p, float r, float h, float rb){ vec2 d = vec2(length(p.xz) - r + rb, abs(p.y) - h + rb); return min(max(d.x, d.y), 0.0) + length(max(d, 0.0)) - rb; }
float sdCTorus(vec3 p, vec2 sc, float ra, float rb){ p.x = abs(p.x); float k = (sc.y * p.x > sc.x * p.y) ? dot(p.xy, sc) : length(p.xy); return sqrt(max(dot(p, p) + ra * ra - 2.0 * ra * k, 0.0)) - rb; }
float sdOct(vec3 p, float s){
  p = abs(p); float m = p.x + p.y + p.z - s; vec3 q;
  if (3.0 * p.x < m) q = p.xyz; else if (3.0 * p.y < m) q = p.yzx; else if (3.0 * p.z < m) q = p.zxy; else return m * 0.57735027;
  float k = clamp(0.5 * (q.z - q.y + s), 0.0, s); return length(vec3(q.x, q.y - s + k, q.z - k));
}
float dot2(vec2 v){ return dot(v, v); }
float sdHeart2(vec2 p){ p.x = abs(p.x); if (p.y + p.x > 1.0) return sqrt(dot2(p - vec2(0.25, 0.75))) - 0.35355339; return sqrt(min(dot2(p - vec2(0.0, 1.0)), dot2(p - 0.5 * max(p.x + p.y, 0.0)))) * sign(p.x - p.y); }
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float sdHeart3(vec3 q){ q.z /= 0.72; float d = min(length(q - vec3(-0.27, 0.16, 0.0)) - 0.36, length(q - vec3(0.27, 0.16, 0.0)) - 0.36); d = smin(d, sdRCone(vec3(q.x, -0.02 - q.y, q.z), 0.42, 0.07, 0.55), 0.12); return d * 0.72; }
float sdCloud(vec3 q){ q.z /= 0.78; float d = length(q - vec3(-0.44, -0.12, 0.0)) - 0.3; d = smin(d, length(q - vec3(0.46, -0.14, 0.0)) - 0.27, 0.05); d = smin(d, length(q - vec3(-0.12, 0.14, 0.0)) - 0.38, 0.05); d = smin(d, length(q - vec3(0.24, 0.1, 0.0)) - 0.31, 0.05); d = smin(d, sdEll(q - vec3(0.0, -0.2, 0.0), vec3(0.62, 0.24, 0.34)), 0.05); return d * 0.78; }
float smax(float a, float b, float k){ float h = max(k - abs(a - b), 0.0) / k; return max(a, b) + h * h * k * 0.25; }
void U(inout vec2 r, float d, float id){ if (d < r.x) r = vec2(d, id); }

float body(vec3 q){
  float d;
  if (uShape == 0){ float f = max(0.4, 1.0 - uTaper * q.y / uSize.y); d = sdEll(vec3(q.x / f, q.y, q.z / f), uSize) * f; }
  else if (uShape == 1){ d = sdRBox(q, uSize, uRound); }
  else if (uShape == 2){ d = sdRCone(q - vec3(0.0, -0.18, 0.0), uSize.x, uSize.y, uSize.z); }
  else if (uShape == 4){ d = sdHeart3(q); }
  else if (uShape == 5){ d = sdCloud(q); }
  else d = sdOct(q / vec3(1.12, 0.95, 0.6), uSize.x - uRound) * 0.58 - uRound;
  if (uSeat > -5.0) d = smax(d, uSeat - q.y, 0.12);
  d += 0.006 * sin(q.x * 9.0 + 1.0) * sin(q.y * 8.0) * sin(q.z * 9.0 + 2.0);
  return d;
}

void eyeOne(inout vec2 r, vec3 q, vec4 E, float side){
  vec3 e = q - E.xyz; float s = E.w;
  if (uHappy > 0.5){
    U(r, sdCTorus(vec3(e.x, e.y + 0.03 * s, e.z) / s, vec2(0.866, 0.5), 0.062, 0.02) * s, 1.0);
    return;
  }
  float op = max(uOpen, 0.08);
  vec2 ln = normalize(vec2(side * uLid.y, 1.0));
  if (uEStyle == 3){
    vec3 rw = vec3(0.12, 0.13 * op, 0.07) * s;
    float dw = max(sdEll(e, rw), dot(e.xy, ln) - rw.y * uLid.x);
    U(r, dw, 2.0);
    vec3 pc = e - vec3(uPupil * vec2(0.055, 0.06 * op) * s, 0.04 * s);
    U(r, max(sdEll(pc, vec3(0.06, 0.064 * op, 0.04) * s), dot(e.xy, ln) - rw.y * uLid.x), 1.0);
    return;
  }
  vec3 rad = (uEStyle == 1 ? vec3(0.092, 0.118, 0.058) : vec3(0.068, 0.09, 0.048)) * s;
  rad.y *= op;
  float d = sdEll(e, rad);
  d = max(d, dot(e.xy, ln) - rad.y * uLid.x);
  U(r, d, 1.0);
}

void glasses(inout vec2 r, vec3 q){
  float R = uGR0, t = 0.017;
  float ox = uGlasses == 1 ? R : R * 1.08;
  float d = 1e9;
  for (int i = 0; i < 2; i++){
    vec3 c = i == 0 ? uGL : uGR;
    vec3 g = q - c;
    float dd;
    if (uGlasses == 1){ dd = length(vec2(length(g.xy) - R, g.z)) - t; }
    else {
      vec2 b = vec2(R * 1.08, R * 0.8); float rr = R * 0.3;
      vec2 w = abs(g.xy) - b + rr; float s2 = length(max(w, 0.0)) + min(max(w.x, w.y), 0.0) - rr;
      vec2 d2 = vec2(abs(s2) - t, abs(g.z) - t);
      dd = length(max(d2, 0.0)) + min(max(d2.x, d2.y), 0.0);
    }
    d = min(d, dd);
    float sx = i == 0 ? -1.0 : 1.0;
    vec3 a0 = c + vec3(sx * ox, 0.02, 0.0);
    d = min(d, sdCap(q, a0, a0 + vec3(sx * 0.04, 0.01, -0.5), 0.013));
  }
  vec3 bl = uGL + vec3(ox, 0.0, 0.0), br = uGR - vec3(ox, 0.0, 0.0), bm = (bl + br) * 0.5 + vec3(0.0, 0.03, 0.0);
  d = min(d, min(sdCap(q, bl, bm, 0.013), sdCap(q, bm, br, 0.013)));
  U(r, d, 5.0);
}

void hat(inout vec2 r, vec3 q){
  float S = uHA.w;
  vec3 h = q - uHA.xyz; h.xy = rot(uHT.x) * h.xy; h /= S;
  float bb = (length(h - vec3(0.0, 0.3, 0.0)) - 1.5 * uHT.y) * S;
  if (bb > r.x) return;
  if (uHat == 1){
    float dome = max(sdEll(h, vec3(1.0, 0.86, 1.0)), -h.y);
    dome += 0.01 * sin(atan(h.z, h.x) * 26.0) * smoothstep(0.05, 0.25, h.y);
    U(r, dome * S, 3.0);
    U(r, sdCylR(h - vec3(0.0, 0.06, 0.0), 1.05, 0.13, 0.07) * S, 3.0);
    U(r, (length(h - vec3(0.0, 0.98, 0.0)) - 0.25) * S, 9.0);
  } else if (uHat == 2){
    U(r, sdCylR(h - vec3(0.0, 0.58, 0.0), 0.66, 0.5, 0.06) * S, 3.0);
    U(r, sdCylR(h - vec3(0.0, 0.06, 0.0), 1.08, 0.04, 0.035) * S, 3.0);
    U(r, sdCylR(h - vec3(0.0, 0.2, 0.0), 0.675, 0.1, 0.02) * S, 4.0);
  } else if (uHat == 3){
    U(r, max(sdEll(h, vec3(1.0, 0.74, 1.0)), -h.y) * S, 3.0);
    U(r, max(sdEll(h - vec3(0.0, 0.08, 0.78), vec3(0.62, 0.05, 0.62)), 0.3 - h.z) * S, 4.0);
    U(r, (length(h - vec3(0.0, 0.74, 0.0)) - 0.08) * S, 4.0);
  } else if (uHat == 4){
    float rr = length(h.xz); float an = atan(h.z, h.x);
    float top = 0.5 + 0.38 * abs(fract(an * 5.0 / 6.2831853 - 0.25) - 0.5) * 2.0;
    U(r, max(abs(rr - 1.0) - 0.06, max(-h.y, h.y - top)) * S * 0.7, 6.0);
    U(r, (length(h - vec3(0.0, 0.25, 1.06)) - 0.12) * S, 10.0);
  } else if (uHat == 5){
    U(r, sdCap(h, vec3(0.0), vec3(0.06, 0.55, 0.0), 0.08) * S, 7.0);
    vec3 l1 = h - vec3(0.3, 0.66, 0.0); l1.xy = rot(-0.5) * l1.xy;
    vec3 l2 = h - vec3(-0.2, 0.6, 0.0); l2.xy = rot(0.6) * l2.xy;
    U(r, sdEll(l1, vec3(0.3, 0.06, 0.16)) * S, 7.0);
    U(r, sdEll(l2, vec3(0.24, 0.055, 0.13)) * S, 7.0);
  } else if (uHat == 6){
    vec3 hb = vec3(h.x, h.y / uHT.y, h.z);
    U(r, sdCTorus(hb, vec2(0.9988, -0.049), 1.08, 0.09) * S / uHT.y, 3.0);
    U(r, sdCylR(vec3(h.y, abs(h.x) - 1.04, h.z), 0.36, 0.13, 0.07) * S, 4.0);
  } else if (uHat == 7){
    U(r, sdCap(h, vec3(0.0), vec3(0.0, 0.68, 0.0), 0.075) * S, 3.0);
    U(r, (length(h - vec3(0.0, 0.8, 0.0)) - 0.2) * S, 8.0);
  }
}

vec3 toLocal(vec3 p){ return (uRT * (p - uOff)) / uSq; }
vec2 map(vec3 p){
  vec3 q = toLocal(p);
  vec2 r = vec2(body(q), 0.0);
  eyeOne(r, q, uEL, -1.0); eyeOne(r, q, uER, 1.0);
  if (uGlasses > 0) glasses(r, q);
  if (uHat > 0) hat(r, q);
  r.x *= min(uSq.x, min(uSq.y, uSq.z));
  return r;
}
vec3 nrm(vec3 p){ const vec2 e = vec2(0.0008, -0.0008); return normalize(e.xyy * map(p + e.xyy).x + e.yyx * map(p + e.yyx).x + e.yxy * map(p + e.yxy).x + e.xxx * map(p + e.xxx).x); }
float ao(vec3 p, vec3 n){ float o = 0.0, s = 1.0; for (int i = 1; i <= 5; i++){ float h = 0.015 + 0.045 * float(i); o += (h - map(p + n * h).x) * s; s *= 0.75; } return clamp(1.0 - 2.2 * o, 0.0, 1.0); }
float shadow(vec3 p, vec3 l){ float res = 1.0, t = 0.02; for (int i = 0; i < 16; i++){ float h = map(p + l * t).x; res = min(res, 9.0 * h / t); t += clamp(h, 0.02, 0.15); if (res < 0.02 || t > 1.4) break; } return clamp(res, 0.0, 1.0); }

vec3 env(vec3 r){
  vec3 c = mix(vec3(0.03, 0.03, 0.035), vec3(0.42, 0.44, 0.5), smoothstep(-0.35, 0.8, r.y));
  c += vec3(2.6) * smoothstep(0.9, 0.96, dot(r, vec3(-0.5345, 0.6949, 0.4811)));
  c += vec3(0.7, 0.75, 0.85) * smoothstep(0.95, 0.985, dot(r, vec3(0.7, 0.35, 0.62)));
  return c;
}

void main(){
  vec2 uv = (gl_FragCoord.xy * 2.0 - uRes) / uRes.y;
  vec3 rd = normalize(vec3(uv * FT, -1.0));
  float pix = 2.0 * FT * 5.0 / uRes.y;
  float detail = smoothstep(0.03, 0.009, pix);
  float alpha = 0.0, catchK = 0.0; vec3 col = vec3(0.0);

  vec3 oc = RO - uBound.xyz; float b = dot(oc, rd); float c = dot(oc, oc) - uBound.w * uBound.w; float hh = b * b - c;
  if (hh > 0.0){
    float t = max(-b - sqrt(hh), 0.0), tf = -b + sqrt(hh);
    float dmin = 1e9, tm = t; bool hit = false;
    for (int i = 0; i < 120; i++){
      float d = map(RO + rd * t).x;
      if (d < dmin){ dmin = d; tm = t; }
      if (d < 0.0004){ hit = true; break; }
      t += d * 0.8;
      if (t > tf) break;
    }
    vec3 p = RO + rd * (hit ? t : tm);
    vec2 hm = map(p);
    int mid = int(hm.y + 0.5);
    vec3 q = toLocal(p);
    float fz = noise(q * 85.0);
    float fl = 0.0;
    if (mid == 0) fl = 0.004 + 0.009 * uFurP.x;
    else if (mid == 9) fl = 0.016;
    else if (mid == 3 && uHat == 1) fl = 0.005;
    alpha = hit ? 1.0 : clamp((fl * fz * detail - dmin) / pix + 0.5, 0.0, 1.0);

    if (alpha > 0.0){
      vec3 n = nrm(p);
      float occ = ao(p, n);
      float sh = shadow(p + n * 0.004, L);
      vec3 base = uFur; float rough = 0.9, spec = 0.01, envK = 0.012, metal = 0.0, fur = 0.0, sheen = 0.0, emis = 0.0;
      if (mid == 0){
        fur = 1.0; sheen = uFurP.y;
        float bd = min(length(q.xy - uGL.xy - vec2(-0.05, -0.13)), length(q.xy - uGR.xy - vec2(0.05, -0.13)));
        base = mix(base, vec3(1.0, 0.32, 0.38), smoothstep(0.1, 0.02, bd) * step(0.0, q.z) * uBlush * 0.55);
      }
      else if (mid == 9){ base = uProp2; fur = 1.4; sheen = 0.8; }
      else if (mid == 3){ base = uProp; fur = uHat == 1 ? 0.8 : 0.35; sheen = 0.4; rough = 0.8; }
      else if (mid == 4){ base = uProp2; fur = 0.25; sheen = 0.3; rough = 0.7; spec = 0.08; envK = 0.03; }
      else if (mid == 1){
        base = vec3(0.012); rough = 0.12; spec = 0.7; envK = 0.6;
        // A painted catchlight (not a reflection), so the eyes sparkle from any angle and at any size.
        if (uHappy < 0.5 && uOpen > 0.35){
          vec4 E = length(q - uEL.xyz) < length(q - uER.xyz) ? uEL : uER;
          float s = E.w, op = uOpen;
          vec2 e = q.xy - E.xy;
          if (uEStyle == 3) e -= uPupil * vec2(0.055, 0.06 * op) * s;
          float big = uEStyle == 1 ? 0.034 : uEStyle == 3 ? 0.024 : 0.026;
          float d1 = length((e - vec2(-0.3, 0.36) * big * 2.4 * s) / vec2(1.0, op)) / (big * s);
          float d2 = length((e - vec2(0.36, -0.34) * big * 2.4 * s) / vec2(1.0, op)) / (big * 0.45 * s);
          catchK = max(1.0 - smoothstep(0.75, 1.0, d1), 0.8 * (1.0 - smoothstep(0.7, 1.0, d2)));
        }
      }
      else if (mid == 2){ base = vec3(0.88); rough = 0.3; spec = 0.35; envK = 0.15; }
      else if (mid == 5){ base = uFrame; rough = 0.45; spec = 0.25; envK = 0.12; }
      else if (mid == 6){ base = vec3(1.0, 0.7, 0.26); metal = 0.45; rough = 0.4; spec = 0.5; envK = 0.6; }
      else if (mid == 7){ base = uProp; rough = 0.7; spec = 0.08; envK = 0.04; }
      else if (mid == 8){ base = uProp2; rough = 0.4; spec = 0.3; envK = 0.1; emis = 0.9; }
      else if (mid == 10){ base = uProp2; rough = 0.25; spec = 0.5; envK = 0.35; }

      if (fur > 0.0){
        float k = fur * uFurP.z * detail;
        float fn = noise(q * 55.0) * 0.4 + noise(q * 18.0) * 0.6;
        base *= mix(1.0, 0.9 + 0.18 * fn, min(k, 1.0));
        float n0 = noise(q * 45.0), e = 0.006;
        vec3 gr = vec3(noise((q + vec3(e, 0, 0)) * 45.0) - n0, noise((q + vec3(0, e, 0)) * 45.0) - n0, noise((q + vec3(0, 0, e)) * 45.0) - n0) / e;
        n = normalize(n - (gr * uRT) * 0.0016 * k * (0.5 + uFurP.x));
      }

      vec3 V = -rd; float ndv = clamp(dot(n, V), 0.0, 1.0); float ndl = dot(n, L);
      float dif = clamp((ndl + 0.6) / 1.6, 0.0, 1.0);
      dif = mix(dif, smoothstep(0.25, 0.6, dif), 0.4) * mix(1.0, sh, 0.55);
      float fill = clamp(dot(n, FILL) * 0.5 + 0.5, 0.0, 1.0);
      vec3 dc = base * (1.0 - metal);
      col = dc * (0.78 * dif * vec3(1.0, 0.97, 0.93) + 0.3 * fill * occ * vec3(0.9, 0.93, 1.0) + 0.38 * occ * (0.6 + 0.4 * n.y));
      col += dc * 0.08 * clamp(-n.y, 0.0, 1.0) * occ;
      col += mix(base, vec3(1.0), 0.25) * sheen * pow(1.0 - ndv, 2.5) * occ * 0.22;
      float rim = pow(clamp(dot(n, RIM) + 0.35, 0.0, 1.0), 1.5) * pow(1.0 - ndv, 2.0);
      col += mix(base, vec3(1.0), 0.3) * rim * (0.15 + sheen * 0.12);
      vec3 H = normalize(L + V); float pw = mix(500.0, 8.0, rough);
      col += pow(clamp(dot(n, H), 0.0, 1.0), pw) * (pw + 2.0) / 8.0 * spec * sh * mix(vec3(1.0), base, metal);
      vec3 F0 = mix(vec3(0.04), base, metal);
      col += env(reflect(rd, n)) * (F0 + (1.0 - F0) * pow(1.0 - ndv, 5.0)) * envK * mix(0.4, 1.0, occ);
      col += base * emis;
      if (mid == 0) col += base * uGlow;
    }
  }

  float ga = 0.0;
  if (uShadow2.x > 0.0 && rd.y < 0.0){
    vec3 g = RO + rd * ((uShadow.y - RO.y) / rd.y);
    float lift = uShadow2.y;
    float rr = length(vec2(g.x - uShadow.x, g.z * 1.5)) / (uShadow.w * (1.0 + lift * 2.0));
    ga = uShadow2.x * ((1.0 - smoothstep(0.1, 1.0, rr)) * 0.75 / (1.0 + lift * 5.0) + (1.0 - smoothstep(0.0, 0.5, rr)) * 0.45 / (1.0 + lift * 25.0));
    ga = clamp(ga, 0.0, 0.9);
  }
  col *= uExpo;
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
  col = mix(col, vec3(0.97), catchK);
  o =vec4(col * alpha, alpha + ga * (1.0 - alpha));
}`;

export const UNIFORMS = ['uRes', 'uRT', 'uOff', 'uSq', 'uShape', 'uSize', 'uRound', 'uTaper', 'uSeat', 'uEL', 'uER', 'uGL', 'uGR', 'uOpen', 'uHappy', 'uLid',
  'uEStyle', 'uPupil', 'uHat', 'uHA', 'uHT', 'uGlasses', 'uGR0', 'uFur', 'uProp', 'uProp2', 'uFrame', 'uFurP', 'uBlush', 'uShadow', 'uShadow2', 'uBound',
  'uExpo', 'uGlow'] as const;
