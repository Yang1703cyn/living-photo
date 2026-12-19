/*!
 * living-photo.js — one photo, brought to life.
 * Depth parallax camera · lights that switch on block by block · optical bokeh · weather.
 * Zero dependencies, WebGL2 with a plain <img> fallback. MIT License.
 *
 *   <div data-living-photo="./" style="height:100vh"></div>
 *   <script type="module" src="living-photo.js"></script>
 *
 *   import { LivingPhoto } from './living-photo.js';
 *   const lp = await LivingPhoto.create(el, { src: './', weather: 'snow' });
 *   lp.pushIn(0.6, 0.5);  lp.pullOut();  lp.ignite();  lp.extinguish();
 *
 * The assets ({sm,md,lg}-photo.jpg, -base.jpg, -data.webp and scene.json) come from scripts/build.py.
 */

const DEFAULTS = {
  src: './',
  autoplay: true,        // run the intro: dark town -> lights switch on -> idle. 'visible': wait until
                         // the element scrolls into view (lights stay off until then). false: start lit, still
  ignite: { delay: 1.0, duration: 4.2, flash: 0.55 },
  camera: {
    intro: 'crane',      // 'crane' (descend + settle), 'dolly' (slow push), 'none'
    sway: 1,             // idle drift amount (0 = still)
    pointer: 1,          // parallax from mouse / touch (0 = off)
    gyro: true,          // parallax from device tilt (on iOS the first tap asks for permission)
    strength: 1,         // overall parallax strength
    tapToFocus: true,    // click / tap: rack focus and push in to that spot; again: pull out
  },
  focus: 'auto',         // {u, v} in 0..1 or 'auto' (from scene.json)
  bokeh: 1,              // aperture: 0 = no depth of field
  weather: 'none',       // 'none' | 'snow' | 'rain'
  stars: true,
  grade: { exposure: 1, vignette: 0.35, grain: 0.035, glow: 0.55 },
  quality: 'auto',       // 'auto' (adapts to the device) | 'high' (largest tier, full scale) | 'low'
  webgl: true,           // false: always use the <img> fallback (to test it, or to save battery)
  alt: '',               // accessible description; also the <img> alt in the fallback
};

const LIGHT_FIELDS = 9;
// autoplay 'visible': a scene counts as seen once 30% of it, or 30% of the screen's height for an
// element taller than the screen, is in view (a very tall element can never be 30% visible)
const SEEN_STEPS = [0, 0.05, 0.1, 0.2, 0.3, 0.5];
const seenEnough = (e) => e.isIntersecting && e.intersectionRect.height >=
  0.3 * Math.min(e.boundingClientRect.height, e.rootBounds ? e.rootBounds.height : innerHeight);
const MAX_LIGHTS = 420;

// ---------------------------------------------------------------------------------- shaders
const VS_FULL = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const COMMON = `
uniform vec4 uMap;       // screen uv (0..1, y down) -> photo uv: p = (s - 0.5) * uMap.xy + uMap.zw
uniform vec4 uCam;       // x,y: parallax offset (photo uv per unit depth), z: dolly 0..0.9, w: focus depth
uniform vec2 uTarget;    // dolly target (photo uv)
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
// where a point at depth w that we see at photo position q sits in the original photo
// depth range is compressed around the focus plane: a real dolly this close would tear huge holes
// behind near objects that a single photo cannot fill
float gain(float w) { return uCam.w + (w - uCam.w) * 0.55; }
vec2 srcOf(vec2 q, float w0) {
  float w = gain(w0);
  float s = (1.0 - uCam.z * uCam.w) / (1.0 - uCam.z * w);
  vec2 qq = q - uCam.xy * (w - uCam.w);
  return uTarget + (qq - uTarget) / s;
}
// and the other way round (for sprites): original photo position p at depth w -> where we see it
vec2 dstOf(vec2 p, float w0) {
  float w = gain(w0);
  float s = (1.0 - uCam.z * uCam.w) / (1.0 - uCam.z * w);
  return uTarget + (p - uTarget) * s + uCam.xy * (w - uCam.w);
}
`;

// Pass A: the scene, sharp, in linear light. Alpha carries depth for the later passes.
const FS_SCENE = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uPhoto, uBase, uData;
uniform float uT;          // ignite clock in seconds (< 0: before ignition)
uniform float uSpan;       // ignite: seconds from the first block to the last
uniform float uRise;       // ignite: seconds one block takes to come on
uniform float uFlash;      // overshoot of a light as it comes on
uniform float uOn;         // global light level 0..1 (extinguish -> 0)
uniform float uTime;
uniform float uBreath;
uniform float uStars;      // 0..1
uniform int uSteps;
uniform vec2 uRes;
${COMMON}
float depthAt(vec2 p) { return texture(uData, p).b; }
vec2 parallax(vec2 q) {
  if (uCam.z < 1e-4 && dot(uCam.xy, uCam.xy) < 1e-10) return q;
  // march from the nearest layer to the farthest: the first surface that is at least as near as
  // the ray at that depth is the one we see (correct occlusion, no holes, near things win)
  vec2 pp = srcOf(q, 1.0);
  float pd = depthAt(pp) - 1.0;
  if (pd >= 0.0) return pp;
  for (int i = 1; i < 64; i++) {
    if (i >= uSteps) break;
    float w = 1.0 - float(i) / float(uSteps - 1);
    vec2 p = srcOf(q, w);
    float d = depthAt(p) - w;
    if (d >= 0.0) {
      // refine between the last miss and this hit (bisection): no stair steps along near edges
      float wa = w + 1.0 / float(uSteps - 1), wb = w;
      for (int j = 0; j < 5; j++) {
        float wm = 0.5 * (wa + wb);
        vec2 pm = srcOf(q, wm);
        if (depthAt(pm) - wm >= 0.0) { wb = wm; p = pm; } else { wa = wm; }
      }
      return p;
    }
    pp = p; pd = d;
  }
  return pp;
}
vec3 toLin(vec3 c) { return pow(c, vec3(2.2)); }
void main() {
  vec2 s = vec2(vUv.x, 1.0 - vUv.y);
  vec2 q = (s - 0.5) * uMap.xy + uMap.zw;
  vec2 p = clamp(parallax(q), vec2(0.0005), vec2(0.9995));
  vec4 dat = texture(uData, p);
  vec3 lit = toLin(texture(uPhoto, p).rgb);
  vec3 base = toLin(texture(uBase, p).rgb);
  // each block switches on at its own time, overshoots a little, then settles
  float hot = clamp((1.0 - dat.a) * 2.0, 0.0, 1.0);      // the bulb itself (alpha = 1 - bulb/2)
  // a bulb snaps on; the light it throws on the walls arrives a little softer
  float x = (uT - dat.g * uSpan) / (uRise * mix(1.0, 0.28, hot));
  float k = clamp(x, 0.0, 1.0);
  float on = k * k * (3.0 - 2.0 * k) * uOn;
  float flash = x > 0.0 ? uFlash * exp(-pow((x - 1.15) / 0.5, 2.0)) * uOn * hot : 0.0;
  // bulbs breathe very slightly, each with its own phase (from its ignite time) — the walls do not
  float ph = fract(dat.g * 91.7) * 6.2832;
  float br = 1.0 - uBreath * hot * 0.07 * (0.5 + 0.5 * sin(uTime * (0.7 + fract(dat.g * 13.1) * 0.8) + ph));
  vec3 c = mix(base, lit * br, dat.r * on) + lit * (dat.r * flash * hot);
  // stars in the photo's own sky: brighter while the town is dark (no light pollution yet)
  if (uStars > 0.0 && dat.b < 0.08) {
    vec2 g = s * uRes / 3.0;
    vec2 cell = floor(g);
    float h = hash12(cell);
    if (h > 0.985) {
      vec2 f = fract(g) - 0.5 - (vec2(hash12(cell + 7.1), hash12(cell + 3.3)) - 0.5) * 0.6;
      float tw = 0.55 + 0.45 * sin(uTime * (1.0 + h * 3.0) + h * 80.0);
      float st = exp(-dot(f, f) * 26.0) * tw * (h - 0.985) / 0.015;
      float dark = 1.0 - 0.6 * uOn * smoothstep(0.0, 1.0, uT / max(uSpan, 0.1));
      c += vec3(0.85, 0.9, 1.0) * st * 0.22 * uStars * dark * (1.0 - smoothstep(0.03, 0.08, dat.b)) * (1.0 - smoothstep(0.02, 0.12, dot(base, vec3(0.3, 0.59, 0.11))));
    }
  }
  o = vec4(c, dat.b);
}`;

// Pass B: depth of field at half resolution. Golden-angle disc gather (a round aperture, not a
// Gaussian smear), highlights weighted up so lights bloom into discs, and a sample only spreads
// as far as its own circle of confusion (sharp things do not bleed into blurry ones).
const FS_DOF = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uScene;
uniform vec2 uTexel;       // 1 / scene size
uniform float uFocusD, uAperture, uMaxR;   // CoC = (|d - focus| - 0.025) * aperture, in scene pixels, <= maxR:
                           // a real lens has some depth of focus, and the depth map wobbles that much inside one object
uniform int uN;
float coc(float d) { return min(max(abs(d - uFocusD) - 0.025, 0.0) * uAperture, uMaxR); }
void main() {
  vec4 c0 = textureLod(uScene, vUv, 0.0);
  float r0 = coc(c0.a);
  // each sample reads a pre-filtered (mip) texel as wide as the gap between samples, so the disc is
  // a smooth integral instead of a scatter of single pixels (that reads as frosted glass)
  float lod = clamp(log2(max(1.0, uMaxR * 1.9 / sqrt(float(uN)))), 0.0, 4.0);
  // two layers: this pixel's own surface (and what is behind it), and nearer surfaces whose blur disc
  // reaches over it. The near layer is composited on top with the fraction of the aperture it covers,
  // so a blurred foreground fades out over a sharp background like a real lens (no hard silhouette).
  vec3 accS = vec3(0.0), accF = vec3(0.0); float wS = 0.0, wF = 0.0, nF = 0.0, nT = 0.0;
  for (int i = 0; i < 96; i++) {
    if (i >= uN) break;
    float fi = float(i) + 0.5;
    float rr = sqrt(fi / float(uN));
    float a = fi * 2.39996;
    vec2 off = vec2(cos(a), sin(a)) * rr * uMaxR;
    vec2 su = vUv + off * uTexel;
    if (su.x < 0.0 || su.y < 0.0 || su.x > 1.0 || su.y > 1.0) continue;   // off-screen: no edge streaks
    nT += 1.0;
    vec4 sc = textureLod(uScene, su, lod * smoothstep(0.0, 0.4, rr));
    float rs = coc(sc.a);
    float dist = rr * uMaxR;
    float l = min(dot(sc.rgb, vec3(0.3, 0.59, 0.11)), 3.0);   // clamp: one hot texel must not ring
    float hw = 1.0 + 3.0 * l * l;                             // bright areas dominate their disc -> bokeh
    float reach = smoothstep(dist - 1.5, dist + 0.5, rs);
    if (sc.a > c0.a + 0.02) {
      // a nearer surface: it covers us only where its own blur disc reaches this far
      // each sample stands for 1/N of our disc; a near point spreads its light over its own blur disc,
      // so it covers this pixel by (our disc / its disc) per sample: coverage by area, not by count
      accF += sc.rgb * reach * hw; wF += reach * hw; nF += reach * min(4.0, (uMaxR * uMaxR) / max(rs * rs, 1.0));
    } else {
      // our surface or one behind it: gathered within our own disc (or theirs, if larger)
      float w = max(reach * step(r0, rs + 0.5), smoothstep(dist - 1.5, dist + 0.5, r0)) * hw;
      accS += sc.rgb * w; wS += w;
    }
  }
  vec3 self = wS > 0.0 ? accS / wS : c0.rgb;
  float alpha = nT > 0.0 ? clamp(nF / nT, 0.0, 1.0) : 0.0;
  vec3 b = wF > 0.0 ? mix(self, accF / wF, alpha) : self;
  o = vec4(b, max(r0, alpha * 3.0));
}`;

// Pass C: put it together: sharp/blurred by CoC, glow, tone mapping, vignette, grain.
const FS_COMPOSE = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uScene, uDof, uGlow, uSprites;
uniform float uExposure, uVignette, uGrain, uGlowAmt, uTime, uFade, uHasDof;
uniform vec2 uRes;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec4 sh = texture(uScene, vUv);
  vec3 c = sh.rgb;
  if (uHasDof > 0.5) {
    // the blur is half resolution: upsample it by depth (joint bilateral), so a sharp near edge does
    // not leak its colour into the blurred background right next to it (a bright fringe)
    vec2 ds = vec2(textureSize(uDof, 0)), fp = vUv * ds - 0.5, i0 = floor(fp), fr = fp - i0;
    vec4 bl = vec4(0.0); float bw = 0.0;
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
      vec2 tc = (i0 + vec2(float(i), float(j)) + 0.5) / ds;
      float wb = (i == 0 ? 1.0 - fr.x : fr.x) * (j == 0 ? 1.0 - fr.y : fr.y);
      vec4 dt = texture(uDof, tc);
      float dd = abs(textureLod(uScene, tc, 0.0).a - sh.a);
      // only a sharp texel is kept to its own depth; a blurred one (a defocused foreground spilling
      // over what is behind it) is spread smoothly, else its edge would keep a hard, stair-stepped cut
      float w = wb * mix(exp(-dd * 40.0), 1.0, smoothstep(1.5, 4.0, dt.a)) + 1e-4 * wb;
      bl += dt * w; bw += w;
    }
    bl /= bw;
    float k = smoothstep(0.6, 2.5, bl.a);
    c = mix(c, bl.rgb, k);
  }
  c += texture(uSprites, vUv).rgb;
  c += texture(uGlow, vUv).rgb * uGlowAmt;
  c *= uExposure;
  // gentle shoulder that keeps photo midtones where they were (ACES alone darkens them)
  c = mix(c, aces(c * 1.6), smoothstep(0.55, 1.4, max(c.r, max(c.g, c.b))));
  vec2 d = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  c *= 1.0 - uVignette * smoothstep(0.35, 1.05, length(d));
  c = pow(max(c, 0.0), vec3(1.0 / 2.2));
  c += (hash12(vUv * uRes + fract(uTime * 7.13) * 91.0) - 0.5) * uGrain;
  o = vec4(c * uFade, 1.0);
}`;

// Glow: bright-pass, then two separable blurs at quarter res.
const FS_BRIGHT = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc;
void main() { vec3 c = texture(uSrc, vUv).rgb; float l = max(c.r, max(c.g, c.b)); o = vec4(c * smoothstep(0.55, 1.3, l), 1.0); }`;
const FS_BLUR = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc; uniform vec2 uDir;
void main() {
  vec3 c = texture(uSrc, vUv).rgb * 0.2270;
  c += (texture(uSrc, vUv + uDir * 1.3846).rgb + texture(uSrc, vUv - uDir * 1.3846).rgb) * 0.3162;
  c += (texture(uSrc, vUv + uDir * 3.2308).rgb + texture(uSrc, vUv - uDir * 3.2308).rgb) * 0.0703;
  o = vec4(c, 1.0);
}`;

// Bokeh sprites: every detected bulb drawn as an aperture image (flat disc, thin bright rim,
// slight onion rings and colour fringe) once it is far enough out of focus. Additive, linear light.
const VS_SPRITE = `#version 300 es
in vec2 aCorner;
in vec4 aA;   // u, v, depth, delay
in vec4 aB;   // r, g, b, intensity
in float aSize;
out vec2 vC; out vec3 vCol; out float vRad;
uniform sampler2D uSceneD;   // the scene pass: alpha = depth of what is visible there
uniform vec2 uRes;           // sprite target size in px
uniform float uFocusD, uAperture, uMaxR, uScale;   // CoC in scene px; uScale = target px / scene px
uniform float uT, uSpan, uRise, uOn;
${COMMON}
void main() {
  vec2 q = dstOf(aA.xy, aA.z);
  vec2 s = (q - uMap.zw) / uMap.xy + 0.5;                  // screen uv, y down
  float r = min(abs(aA.z - uFocusD) * uAperture, uMaxR * 1.6) * uScale;
  float x = (uT - aA.w * uSpan) / uRise;
  float on = clamp(x, 0.0, 1.0) * uOn;
  float vis = smoothstep(3.0, 10.0, r) * on;               // in focus the bulb is already in the photo
  // hidden when something nearer covers it on screen (a pillar in front of a far lamp)
  float front = textureLod(uSceneD, vec2(s.x, 1.0 - s.y), 2.0).a;
  vis *= 1.0 - smoothstep(0.05, 0.12, front - aA.z);
  vis *= step(-0.02, s.x) * step(s.x, 1.02) * step(-0.02, s.y) * step(s.y, 1.02);
  vRad = r; vC = aCorner;
  vCol = pow(aB.rgb, vec3(2.2)) * aB.a * vis * (0.55 + 0.45 * aSize) / max(r * r * 0.012, 1.0);
  vec2 px = s * uRes + aCorner * (r + 1.5);
  if (vis < 0.002) px = vec2(-1e4);
  gl_Position = vec4(px / uRes * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;
}`;
const FS_SPRITE = `#version 300 es
precision highp float;
in vec2 vC; in vec3 vCol; in float vRad; out vec4 o;
void main() {
  float d = length(vC) * (vRad + 1.5) / max(vRad, 0.5);
  float edge = 1.0 - smoothstep(0.97, 1.0 + 1.5 / max(vRad, 1.0), d);
  float rim = smoothstep(0.80, 0.97, d) * edge * 0.55;
  float rings = 0.06 * sin(d * 18.0) * edge;
  vec3 fringe = vec3(1.0 + 0.25 * smoothstep(0.85, 1.0, d), 1.0, 1.0 - 0.2 * smoothstep(0.85, 1.0, d));
  o = vec4(vCol * (edge * 0.85 + rim + rings) * fringe, 1.0);
}`;

// Weather: GPU particles, positions are a pure function of time (seekable, no CPU per frame).
// Occluded by nearer scene geometry, warmed by the lights they pass.
const VS_WX = `#version 300 es
in vec2 aCorner;
in vec4 aSeed;
out vec2 vC; out float vA; out float vDepth; out vec2 vS; out float vLen;
uniform float uTime, uKind, uDensity, uWind;
uniform vec2 uRes;
void main() {
  float layer = aSeed.z;                               // 0 far .. 1 near
  float size = mix(1.2, 5.5, layer * layer) * (uKind > 0.5 ? 0.45 : 1.0) * (0.75 + 0.5 * aSeed.w) * uRes.y / 900.0;
  float speed = uKind > 0.5 ? mix(0.9, 2.2, layer) : mix(0.035, 0.14, layer);
  float t = uTime * speed + aSeed.y;
  float y = fract(t) * 1.15 - 0.075;
  float x = fract(aSeed.x + uWind * t * 0.15 + (uKind > 0.5 ? 0.0 : 0.018 * sin(t * 6.2832 * 1.3 + aSeed.w * 40.0)));
  vec2 s = vec2(x, y);
  vS = s; vDepth = layer; vC = aCorner;
  float len = uKind > 0.5 ? mix(10.0, 34.0, layer) * uRes.y / 900.0 : 0.0;
  vLen = len;
  vec2 dir = normalize(vec2(uWind * 0.15, 1.0));
  vec2 px = s * uRes + aCorner * size + (uKind > 0.5 ? dir * aCorner.y * len : vec2(0.0));
  vA = step(aSeed.w, uDensity) * mix(0.35, 0.95, layer);
  gl_Position = vec4(px / uRes * 2.0 - 1.0, 0.0, 1.0); gl_Position.y = -gl_Position.y;
}`;
const FS_WX = `#version 300 es
precision highp float;
in vec2 vC; in float vA; in float vDepth; in vec2 vS; in float vLen; out vec4 o;
uniform sampler2D uScene, uGlow;
uniform float uKind;
void main() {
  vec2 uv = vec2(vS.x, 1.0 - vS.y);
  float sceneD = texture(uScene, uv).a;
  float flakeD = mix(0.05, 1.0, vDepth);
  float vis = smoothstep(sceneD - 0.04, sceneD + 0.02, flakeD);        // behind a nearer wall: hidden
  float m = uKind > 0.5 ? (1.0 - smoothstep(0.2, 1.0, abs(vC.x))) * (1.0 - smoothstep(0.7, 1.0, abs(vC.y)))
                        : exp(-dot(vC, vC) * 3.2);
  vec3 warm = texture(uGlow, uv).rgb;
  vec3 col = vec3(0.80, 0.86, 1.0) * 0.55 + warm * 2.2;                 // moonlit, warmed near lamps
  float a = m * vA * vis * (uKind > 0.5 ? 0.35 : 0.8);
  o = vec4(col * a, a);
}`;

// ---------------------------------------------------------------------------------- helpers
const smooth01 = (x) => { const k = Math.min(1, Math.max(0, x)); return k * k * (3 - 2 * k); };
const easeInOut = (x) => { const k = Math.min(1, Math.max(0, x)); return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; };
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const merge = (a, b) => {
  const o = { ...a };
  for (const k in b || {}) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && typeof a[k] === 'object' ? { ...a[k], ...b[k] } : b[k];
  return o;
};
const loadImage = (url) => new Promise((res, rej) => {
  const im = new Image(); im.decoding = 'async'; im.crossOrigin = 'anonymous';
  im.onload = () => res(im);
  im.onerror = () => rej(new Error('living-photo: could not load ' + url)); im.src = url;
});
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A tween on one numeric property. */
class Anim {
  constructor() { this.v = 0; this.from = 0; this.to = 0; this.t0 = 0; this.dur = 0; this.ease = easeInOut; }
  set(v) { this.v = this.from = this.to = v; this.dur = 0; }
  go(to, dur, now, ease = easeInOut) { this.from = this.v; this.to = to; this.t0 = now; this.dur = Math.max(1e-3, dur); this.ease = ease; }
  tick(now) {
    if (this.dur > 0) {
      const k = (now - this.t0) / this.dur;
      this.v = this.from + (this.to - this.from) * this.ease(k);
      if (k >= 1) { this.v = this.to; this.dur = 0; }
    }
    return this.v;
  }
  get busy() { return this.dur > 0; }
}

// ---------------------------------------------------------------------------------- GL renderer
function createGL(canvas) {
  const gl = canvas.getContext('webgl2', {
    antialias: false, alpha: false, premultipliedAlpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false,
  });
  if (!gl) return null;
  const half = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
  gl.getExtension('KHR_parallel_shader_compile');

  function program(vs, fs, attribs) {
    const p = gl.createProgram();
    for (const [src, type] of [[vs, gl.VERTEX_SHADER], [fs, gl.FRAGMENT_SHADER]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
    }
    attribs.forEach((a, i) => gl.bindAttribLocation(p, i, a));
    gl.linkProgram(p);
    return p;
  }
  const progs = {
    scene: program(VS_FULL, FS_SCENE, ['aPos']),
    dof: program(VS_FULL, FS_DOF, ['aPos']),
    compose: program(VS_FULL, FS_COMPOSE, ['aPos']),
    bright: program(VS_FULL, FS_BRIGHT, ['aPos']),
    blur: program(VS_FULL, FS_BLUR, ['aPos']),
    sprite: program(VS_SPRITE, FS_SPRITE, ['aCorner', 'aA', 'aB', 'aSize']),
    wx: program(VS_WX, FS_WX, ['aCorner', 'aSeed']),
  };
  const uni = {};
  function U(p, name) { const key = p + '.' + name; if (!(key in uni)) uni[key] = gl.getUniformLocation(progs[p], name); return uni[key]; }
  function check() {
    for (const k in progs) {
      if (!gl.getProgramParameter(progs[k], gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(progs[k]);
        const shaders = gl.getAttachedShaders(progs[k]).map((s) => gl.getShaderInfoLog(s)).join('\n');
        throw new Error('living-photo: shader ' + k + ' failed: ' + log + '\n' + shaders);
      }
    }
  }

  // geometry
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const vaoFull = gl.createVertexArray();
  gl.bindVertexArray(vaoFull);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const vaoSprite = gl.createVertexArray();
  const spriteBuf = gl.createBuffer();
  gl.bindVertexArray(vaoSprite);
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuf);
  const SS = 9 * 4;
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, SS, 0); gl.vertexAttribDivisor(1, 1);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, SS, 16); gl.vertexAttribDivisor(2, 1);
  gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, SS, 32); gl.vertexAttribDivisor(3, 1);
  let nSprites = 0;

  const vaoWx = gl.createVertexArray();
  const wxBuf = gl.createBuffer();
  const NWX = 1400;
  {
    let seed = 1234567;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const a = new Float32Array(NWX * 4);
    for (let i = 0; i < NWX; i++) { a[i * 4] = rnd(); a[i * 4 + 1] = rnd(); a[i * 4 + 2] = Math.pow(rnd(), 1.6); a[i * 4 + 3] = rnd(); }
    gl.bindVertexArray(vaoWx);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, wxBuf);
    gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(1, 1);
  }
  gl.bindVertexArray(null);

  // textures & targets
  function tex(img, mip) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    if (mip) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  function target(w, h, mips) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    const levels = mips ? Math.max(1, Math.min(5, Math.floor(Math.log2(Math.min(w, h))) + 1)) : 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, half ? gl.RGBA16F : gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels - 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, fb, w, h };
  }
  let T = {};
  let rt = null;
  function drop(r) { if (r) { gl.deleteTexture(r.t); gl.deleteFramebuffer(r.fb); } }
  function resize(w, h) {
    if (rt && rt.w === w && rt.h === h) return;
    if (rt) for (const k of ['scene', 'dof', 'spr', 'g0', 'g1']) drop(rt[k]);
    const hw = Math.max(2, w >> 1), hh = Math.max(2, h >> 1), qw = Math.max(2, w >> 2), qh = Math.max(2, h >> 2);
    rt = { w, h, scene: target(w, h, true), dof: target(hw, hh), spr: target(hw, hh), g0: target(qw, qh), g1: target(qw, qh) };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function bindTex(unit, t, p, name) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(U(p, name), unit); }
  function full(fb, w, h) { gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, w, h); gl.bindVertexArray(vaoFull); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
  function camUniforms(p, f) { gl.uniform4fv(U(p, 'uMap'), f.map); gl.uniform4fv(U(p, 'uCam'), f.cam); gl.uniform2fv(U(p, 'uTarget'), f.target); }

  return {
    gl, half, check,
    setImages({ photo, base, data }) {
      for (const k in T) gl.deleteTexture(T[k]);
      T = { photo: tex(photo, false), base: tex(base, false), data: tex(data, false) };
    },
    setLights(rows) {
      const n = Math.min(rows.length, MAX_LIGHTS);
      const a = new Float32Array(n * 9);
      for (let i = 0; i < n; i++) {
        const L = rows[i]; // u v r g b intensity size depth delay
        a.set([L[0], L[1], L[7], L[8], L[2], L[3], L[4], L[5], L[6]], i * 9);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuf); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW);
      nSprites = n;
    },
    resize,
    draw(f) {
      const { w, h } = rt;
      // A: scene
      gl.useProgram(progs.scene);
      bindTex(0, T.photo, 'scene', 'uPhoto'); bindTex(1, T.base, 'scene', 'uBase'); bindTex(2, T.data, 'scene', 'uData');
      camUniforms('scene', f);
      gl.uniform1f(U('scene', 'uT'), f.t); gl.uniform1f(U('scene', 'uSpan'), f.span); gl.uniform1f(U('scene', 'uRise'), f.rise);
      gl.uniform1f(U('scene', 'uFlash'), f.flash); gl.uniform1f(U('scene', 'uOn'), f.on); gl.uniform1f(U('scene', 'uTime'), f.time);
      gl.uniform1f(U('scene', 'uBreath'), f.breath); gl.uniform1f(U('scene', 'uStars'), f.stars);
      gl.uniform1i(U('scene', 'uSteps'), f.steps); gl.uniform2f(U('scene', 'uRes'), w, h);
      full(rt.scene.fb, w, h);
      gl.bindTexture(gl.TEXTURE_2D, rt.scene.t); gl.generateMipmap(gl.TEXTURE_2D);
      // B: depth of field (half res)
      const dofOn = f.aperture > 0.5;
      if (dofOn) {
        gl.useProgram(progs.dof);
        bindTex(0, rt.scene.t, 'dof', 'uScene');
        gl.uniform2f(U('dof', 'uTexel'), 1 / w, 1 / h);
        gl.uniform1f(U('dof', 'uFocusD'), f.focusD); gl.uniform1f(U('dof', 'uAperture'), f.aperture); gl.uniform1f(U('dof', 'uMaxR'), f.maxR);
        gl.uniform1i(U('dof', 'uN'), f.dofN);
        full(rt.dof.fb, rt.dof.w, rt.dof.h);
      }
      // sprites (half res, additive)
      gl.bindFramebuffer(gl.FRAMEBUFFER, rt.spr.fb); gl.viewport(0, 0, rt.spr.w, rt.spr.h);
      gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      if (dofOn && nSprites) {
        gl.useProgram(progs.sprite);
        camUniforms('sprite', f);
        bindTex(0, rt.scene.t, 'sprite', 'uSceneD');
        gl.uniform2f(U('sprite', 'uRes'), rt.spr.w, rt.spr.h);
        gl.uniform1f(U('sprite', 'uFocusD'), f.focusD); gl.uniform1f(U('sprite', 'uAperture'), f.aperture); gl.uniform1f(U('sprite', 'uMaxR'), f.maxR);
        gl.uniform1f(U('sprite', 'uScale'), rt.spr.w / w);
        gl.uniform1f(U('sprite', 'uT'), f.t); gl.uniform1f(U('sprite', 'uSpan'), f.span);
        gl.uniform1f(U('sprite', 'uRise'), f.rise); gl.uniform1f(U('sprite', 'uOn'), f.on);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        gl.bindVertexArray(vaoSprite); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nSprites);
        gl.disable(gl.BLEND);
      }
      // glow (quarter res)
      gl.useProgram(progs.bright); bindTex(0, dofOn ? rt.dof.t : rt.scene.t, 'bright', 'uSrc'); full(rt.g0.fb, rt.g0.w, rt.g0.h);
      gl.useProgram(progs.blur);
      for (let i = 0; i < 2; i++) {
        bindTex(0, rt.g0.t, 'blur', 'uSrc'); gl.uniform2f(U('blur', 'uDir'), (1.5 + i) / rt.g0.w, 0); full(rt.g1.fb, rt.g1.w, rt.g1.h);
        bindTex(0, rt.g1.t, 'blur', 'uSrc'); gl.uniform2f(U('blur', 'uDir'), 0, (1.5 + i) / rt.g0.h); full(rt.g0.fb, rt.g0.w, rt.g0.h);
      }
      // C: compose to screen
      gl.useProgram(progs.compose);
      bindTex(0, rt.scene.t, 'compose', 'uScene'); bindTex(1, rt.dof.t, 'compose', 'uDof');
      bindTex(2, rt.g0.t, 'compose', 'uGlow'); bindTex(3, rt.spr.t, 'compose', 'uSprites');
      gl.uniform1f(U('compose', 'uExposure'), f.exposure); gl.uniform1f(U('compose', 'uVignette'), f.vignette); gl.uniform1f(U('compose', 'uGrain'), f.grain);
      gl.uniform1f(U('compose', 'uGlowAmt'), f.glow); gl.uniform1f(U('compose', 'uTime'), f.time); gl.uniform1f(U('compose', 'uFade'), f.fade);
      gl.uniform1f(U('compose', 'uHasDof'), dofOn ? 1 : 0); gl.uniform2f(U('compose', 'uRes'), canvas.width, canvas.height);
      full(null, canvas.width, canvas.height);
      // weather on top, occluded by the scene's depth
      if (f.wxKind >= 0 && f.wxDensity > 0) {
        gl.useProgram(progs.wx);
        bindTex(0, rt.scene.t, 'wx', 'uScene'); bindTex(1, rt.g0.t, 'wx', 'uGlow');
        gl.uniform1f(U('wx', 'uTime'), f.time); gl.uniform1f(U('wx', 'uKind'), f.wxKind); gl.uniform1f(U('wx', 'uDensity'), f.wxDensity);
        gl.uniform1f(U('wx', 'uWind'), f.wind); gl.uniform2f(U('wx', 'uRes'), canvas.width, canvas.height);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(vaoWx); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, NWX);
        gl.disable(gl.BLEND);
      }
      gl.bindVertexArray(null);
    },
    /** Render `n` frames back to back and wait for the GPU: real cost per frame in ms. */
    bench(f, n) {
      const px = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < n; i++) this.draw(f);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);   // blocks until all of it is done
      return (performance.now() - t0) / n;
    },
    destroy() {
      for (const k in T) gl.deleteTexture(T[k]);
      if (rt) for (const k of ['scene', 'dof', 'spr', 'g0', 'g1']) drop(rt[k]);
      for (const k in progs) gl.deleteProgram(progs[k]);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}

// ---------------------------------------------------------------------------------- the component
export class LivingPhoto extends EventTarget {
  /** Build a living photo inside `el`. Resolves once the first frame is on screen (or the fallback is up). */
  static async create(el, options = {}) { const lp = new LivingPhoto(el, options); await lp.ready; return lp; }
  /** Mount every [data-living-photo] element under `root` that is not mounted yet. Returns the new instances. */
  static mountAll(root = document) { return mountAll(root); }

  constructor(el, options = {}) {
    super();
    this.el = el;
    this.o = merge(DEFAULTS, options);
    this.o.src = this.o.src.endsWith('/') ? this.o.src : this.o.src + '/';
    this.reduced = reducedMotion();
    this._clock = null;          // manual clock for seek() (captures, tests)
    this._t0 = performance.now() / 1000;
    this._frames = [];
    this._timers = new Set();
    this._pending = new Set();   // resolvers of promises handed out; destroy() settles them
    this._litWaiters = [];
    this._still = 0;
    this._pausedAt = 0;
    this._own = [];              // the nodes we added (destroy removes only these)
    this.failed = null;          // the reason, once the <img> fallback is in use
    this.gl = undefined;         // the WebGL2 context once running; null in the fallback
    this._scale = this.o.quality === 'low' ? 0.6 : 1;
    this.anim = { on: new Anim(), dolly: new Anim(), zoom: new Anim(), lift: new Anim(), aperture: new Anim(), fade: new Anim(), wx: new Anim(), focus: new Anim() };
    this.anim.on.set(1); this.anim.fade.set(0);
    this.anim.zoom.set(1);   // zoom is a factor: 0 would divide the framing by zero (a black frame)
    this.pointer = { x: 0, y: 0, tx: 0, ty: 0 };
    this.target = { u: 0.5, v: 0.5 };
    this.pushed = false;
    this.ready = this._init().catch((e) => { this._fallback(String(e && e.message || e)); }).then(() => this);
  }

  // ---- public API -----------------------------------------------------------------------
  /** Switch the lights on, block by block, after `delay` seconds (default 0). Resolves, and fires
   *  `lit`, when the last block is fully on (measured on the player's clock, so seek/pause agree).
   *  If every light is already on, it resolves at once; after extinguish() it plays again from dark. */
  ignite({ delay = 0, ...opts } = {}) {
    if (this._dead) return Promise.resolve();
    if (this._litSent && this.anim.on.v > 0.99 && !this.anim.on.busy) return Promise.resolve();
    const ig = { ...this.o.ignite, ...opts, delay };
    const gen = this._igGen = (this._igGen || 0) + 1;   // a later ignite() or extinguish() takes over
    this._dark = false;
    // autoplay 'visible' and not seen yet: an explicit ignite() starts now, and the intro is dropped
    if (this._waitView) this._waitView = false;
    if (this.gl && !this._litSent && this._igStart != null && this._igStart < 1e8) {   // 1e8+: still waiting to be seen
      // an ignition is already running (the intro, or a double click): join it, and if it was being
      // dimmed meanwhile, bring the level back up; restarting it would cut every lit block to black
      if (this.anim.on.v < 0.99) { this.anim.on.go(1, 0.6, this.now); this._kick(); }
      this._igQuiet = false;
      return this._promise((res) => this._litWaiters.push(res));
    }
    if (this._litSent && this.anim.on.v > 0.01) {
      // part-way through extinguish(): every block is still on, only dimmed, so bring them all back
      // up together from where they are (replaying from dark would cut to black first)
      const d = Math.max(0.4, ig.duration * 0.35 * (1 - this.anim.on.v));
      if (this.gl === null) return this._fallbackIgnite(ig) || Promise.resolve();
      this._later(() => { if (gen === this._igGen) { this.anim.on.go(1, d, this.now); this._kick(); } }, delay * 1000);
      return this._promise((res) => {
        this._litWaiters.push(res);   // extinguish() releases it early
        this._later(() => { if (gen === this._igGen) { this.dispatchEvent(new Event('lit')); this._release(); } }, (delay + d) * 1000);
      });
    }
    this._ig = ig;
    this._igQuiet = false;
    this._igStart = this.now + delay;
    this.anim.on.set(1);
    this._litSent = false;
    this._kick();
    if (this.gl === null) return this._fallbackIgnite(ig) || Promise.resolve();
    return this._promise((res) => this._litWaiters.push(res));
  }
  /** All lights fade out together over `dur` seconds. */
  extinguish(dur = 1.6) {
    this._igGen = (this._igGen || 0) + 1;
    this._dark = true;          // asked for before the scene is ready: it then starts dark
    this._waitView = false;     // ...and before a 'visible' scene is seen: no intro later
    if (dur <= 0) this.anim.on.set(0); else this.anim.on.go(0, dur, this.now);
    this._kick();
    this._igQuiet = true;       // an ignition this interrupts does not fire 'lit'...
    this._release();            // ...and whoever waits for it is released now
    if (this.gl === null) this._fallbackIgnite(null, dur);
    return this._wait(dur);
  }
  /** Rack focus to a point of the photo (u, v in 0..1) and push the camera in towards it.
   *  `amount` 0..1 is how far (0.35 default); most of it is zoom, a little is a real dolly (parallax). */
  pushIn(u = this.focus?.u ?? 0.5, v = this.focus?.v ?? 0.5, { duration = 3.4, amount = 0.35 } = {}) {
    if (!this.scene || !this.r) return Promise.resolve();   // also in the <img> fallback: nothing to move
    const now = this.now;
    this.target = { u, v };
    this.anim.focus.go(this._depthAt(u, v), duration * 0.55, now);
    this.anim.dolly.go(amount * 0.4, duration, now);   // mostly a zoom: a real push-in, little to reveal behind edges
    this.anim.zoom.go(1 + amount, duration, now);
    this.anim.aperture.go(1, duration * 0.8, now);
    this.pushed = true; this._kick();
    if (this.o.camera.tapToFocus) this.canvas?.setAttribute('aria-pressed', 'true');
    this.dispatchEvent(new CustomEvent('push', { detail: { u, v } }));
    return this._wait(duration);
  }
  /** Back to the wide shot. */
  pullOut({ duration = 2.6 } = {}) {
    if (!this.r) return Promise.resolve();
    const now = this.now;
    this.anim.dolly.go(0, duration, now);
    this.anim.zoom.go(1, duration, now);
    this.anim.aperture.go(this._restAperture(), duration * 0.8, now);
    if (this.focus) this.anim.focus.go(this.focus.depth, duration, now);
    this.pushed = false; this._kick();
    if (this.o.camera.tapToFocus) this.canvas?.setAttribute('aria-pressed', 'false');
    this.dispatchEvent(new CustomEvent('pull'));
    return this._wait(duration);
  }
  /** Rack focus to a point (u, v) without moving the camera: the focus plane travels there over `dur` s. */
  focusAt(u, v, dur = 1.2) {
    if (!this.scene || !this.r) return Promise.resolve();
    this.anim.focus.go(this._depthAt(u, v), dur, this.now);
    this.anim.aperture.go(1, dur, this.now); this._kick();
    return this._wait(dur);
  }
  /** 'snow' | 'rain' | 'none', faded in or out over `dur` seconds. */
  setWeather(kind = 'none', dur = 1.5) {
    if (kind !== 'none') this._wxKind = kind;
    this.o.weather = kind;
    this.anim.wx.go(kind === 'none' ? 0 : 1, dur, this.now); this._kick();
    return this._wait(dur);
  }
  /** Deterministic time for screenshots/recording: freeze the clock at `seconds` since start. */
  seek(seconds) { this._clock = seconds; this._frame(); }
  play() { const t = this.now; this._clock = null; this._t0 = performance.now() / 1000 - t; this._loop(); }   // resume from where it is
  pause() { this._clock = this.now; }
  get now() { return this._clock ?? (performance.now() / 1000 - this._t0); }
  /** Median time between frames (ms) over the last ~2 s. This is capped by the display's refresh
   *  rate; for the real cost of a frame use benchmark(). */
  get frameMs() { const a = [...this._frames].sort((x, y) => x - y); return a.length ? a[a.length >> 1] : 0; }
  /** Real CPU + GPU cost of one frame (ms), measured by rendering `n` frames and waiting for the GPU. */
  benchmark(n = 30) { if (!this.r) return NaN; this._frame(); return this.r.bench(this._lastF, n); }
  destroy() {
    this._dead = true; cancelAnimationFrame(this._raf); this._ro?.disconnect(); this._io?.disconnect(); this._mo?.disconnect();
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear(); clearTimeout(this._upT);
    for (const res of this._pending) res();   // nothing hangs on a destroyed scene
    this._pending.clear(); this._litWaiters = [];
    this._unbind?.(); this.r?.destroy(); this.r = null;
    for (const n of this._own) n.remove();
    this._own = [];
    this.el.classList.remove('living-photo');
    if (this.el.livingPhoto === this) { delete this.el.livingPhoto; delete this.el._livingPhoto; }
  }

  // ---- internals ------------------------------------------------------------------------
  async _init() {
    const el = this.el;
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
    el.style.overflow = 'hidden';
    el.classList.add('living-photo');
    let scene;
    try {
      const res = await fetch(this.o.src + 'scene.json');
      if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
      scene = await res.json();
    } catch (e) {
      if (this._dead) throw new Error('destroyed');
      this._noScene = true;
      throw new Error(`no scene at ${this.o.src}scene.json (${e.message}) — 'src' must be the folder build.py wrote`);
    }
    if (this._dead) throw new Error('destroyed');   // destroy() during loading: build nothing
    if (scene.lightFields && scene.lightFields.length !== LIGHT_FIELDS) {
      throw new Error(`scene.json has ${scene.lightFields.length} fields per light, this player reads ${LIGHT_FIELDS}: rebuild it with the matching build.py`);
    }
    this.scene = scene;
    this.focus = this.o.focus === 'auto' ? { ...scene.focus } : { ...this.o.focus, depth: null };
    this.target = { u: this.focus.u, v: this.focus.v };

    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', this.o.camera.tapToFocus ? 'button' : 'img');
    canvas.setAttribute('aria-label', this.o.alt || 'Living photo');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:pan-y;outline-offset:-3px;';
    if (this.o.camera.tapToFocus) {
      canvas.tabIndex = 0;
      canvas.setAttribute('aria-roledescription', 'interactive photo');
      canvas.setAttribute('aria-keyshortcuts', 'Enter Escape');
      canvas.setAttribute('aria-pressed', 'false');   // pressed = pushed in
    }
    el.appendChild(canvas); this._own.push(canvas);
    this.canvas = canvas;

    if (!this.o.webgl) throw new Error('webgl: false');
    const r = createGL(canvas);
    if (!r) throw new Error('WebGL2 unavailable');
    this.r = r;
    const tier = this._tier();
    const [photo, base, data] = await Promise.all(['photo.jpg', 'base.jpg', 'data.webp'].map((f) => loadImage(this.o.src + tier + '-' + f)));
    if (this._dead) throw new Error('destroyed');
    this._tierNow = tier;
    this._imgs = { photo, base, data };
    this._dataPx = this._readData(data);
    if (this.focus.depth == null) this.focus.depth = this._depthAt(this.focus.u, this.focus.v);
    this.anim.focus.set(this.focus.depth);
    r.check();
    r.setImages(this._imgs); r.setLights(scene.lights || []);

    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); cancelAnimationFrame(this._raf); this._rafOn = false; this._lost = true; }, false);
    canvas.addEventListener('webglcontextrestored', () => {
      this._lost = false; this.r = createGL(canvas); this.gl = this.r.gl; this.r.setImages(this._imgs); this.r.setLights(scene.lights || []);
      this.r.resize(canvas.width, canvas.height); this._frame(); this._loop(); this._maybeUpgrade();
    }, false);

    this._bind();
    this._size(true);
    this._ro = new ResizeObserver(() => this._size());
    this._ro.observe(el);
    this._io = new IntersectionObserver((es) => {
      const e = es[es.length - 1];
      this._visible = e.isIntersecting;
      if (this._visible && this._waitView && seenEnough(e)) { this._waitView = false; this._intro(); }
      if (this._visible) this._loop();
    }, { threshold: SEEN_STEPS });
    this._io.observe(el);
    this._visible = true;

    // initial state
    const A = this.anim, now = this.now;
    A.aperture.set(this._restAperture());
    if (this.o.weather !== 'none') this._wxKind = this.o.weather;
    A.wx.set(this.o.weather === 'none' ? 0 : 1);
    A.fade.go(1, this.reduced ? 0.4 : 1.4, now);
    if (this._dark) { this._igStart = 1e9; this._ig = this.o.ignite; }   // extinguish() was called before the scene was ready
    else if (this._igStart != null && this._igStart < 1e8) { /* ignite() was called before the scene was ready: keep it */ }
    else if (this.o.autoplay === 'visible') { this._waitView = true; this._igStart = 1e9; this._ig = this.o.ignite; }
    else if (this.o.autoplay) this._intro(); else { this._igStart = -1e9; this._ig = this.o.ignite; this._litSent = true; }
    this._frame();
    this._loop();
    this.gl = r.gl;
    // events go out after create() has handed the instance over, so listeners added right after it hear them
    this._later(() => this.dispatchEvent(new Event('ready')));
  }

  // resolve every ignite() promise that is still waiting
  _release() { const ws = this._litWaiters; this._litWaiters = []; ws.forEach((r) => r()); }
  _promise(fn) {
    return new Promise((res) => {
      const done = () => { this._pending.delete(done); res(); };
      this._pending.add(done); fn(done);
    });
  }
  _later(fn, ms = 0) { const t = setTimeout(() => { this._timers.delete(t); if (!this._dead) fn(); }, ms); this._timers.add(t); }
  // wake the render loop (it sleeps when nothing moves)
  _kick() { if (this.gl === null || this._dead || !this.r) return; this._still = 0; this._loop(); }   // the <img> fallback has no loop

  _restAperture() { return this.o.bokeh > 0 ? 0.0001 : 0; }

  _intro() {
    const A = this.anim, now = this.now, ig = this.o.ignite;
    if (this.reduced) { this.ignite({ delay: 0.4, duration: 1.2, flash: 0 }); return; }
    if (this.o.camera.intro === 'crane') { A.lift.set(1); A.lift.go(0, 7.5, now, (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3)); A.zoom.set(1.08); A.zoom.go(1, 8, now); }
    else if (this.o.camera.intro === 'dolly') { A.zoom.set(1); A.zoom.go(1.12, 14, now); }
    else { A.zoom.set(1); }
    this.ignite({ delay: ig.delay });
  }

  // Which resolution to download. The photo is cover-fitted, so the long side it needs is the
  // element's size in device pixels projected onto the photo. Phones are capped at the middle tier
  // (data and battery), and a 1.3x upscale is accepted there: grain and glow hide it.
  // the element grew (a window maximised, a card opened full screen): fetch the next resolution in
  // the background and swap it in once it has loaded. Never steps down (nothing to gain).
  _maybeUpgrade() {
    if (!this.r || this._upgrading || !this._tierNow || this.o.quality !== 'auto' && this.o.quality != null) return;
    const order = ['sm', 'md', 'lg'], want = this._tier();
    if (order.indexOf(want) <= order.indexOf(this._tierNow)) return;
    this._upgrading = true;
    clearTimeout(this._upT);
    this._upT = setTimeout(async () => {   // wait for the resize to settle
      let done = false;
      try {
        const t = this._tier();
        if (order.indexOf(t) <= order.indexOf(this._tierNow)) return;
        const [photo, base, data] = await Promise.all(['photo.jpg', 'base.jpg', 'data.webp'].map((f) => loadImage(this.o.src + t + '-' + f)));
        // decode off the main thread first, so the swap does not cost a visible hitch
        await Promise.all([photo, base, data].map((i) => i.decode?.()));
        if (this._dead || this._lost || !this.r) return;   // lost: tried again once the GPU is back
        done = true;
        this._imgs = { photo, base, data }; this._tierNow = t;
        this.r.setImages(this._imgs); this._kick(); if (this._clock != null) this._frame(true);
      } catch (e) { /* keep the current tier */ } finally { this._upgrading = false; }
      if (done) this._maybeUpgrade();   // it may have grown again while this was loading
    }, 400);
  }
  _tier() {
    const tiers = this.scene.tiers, names = ['sm', 'md', 'lg'].filter((t) => tiers[t]);
    if (this.o.quality === 'high') return names[names.length - 1];
    if (this.o.quality === 'low') return names[0];
    const dpr = Math.min(2, devicePixelRatio || 1);
    // created hidden (display: none, a closed tab panel): no size yet, so size for the window it
    // will most likely fill rather than for zero (that would lock in the smallest tier)
    const cw = this.el.clientWidth || innerWidth, ch = this.el.clientHeight || innerHeight;
    const w = cw * dpr, h = ch * dpr, a = this.scene.aspect;
    const need = Math.max(w / Math.min(1, a), h * Math.max(1, a)) * 1.06;     // long side of the photo, px
    const phone = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
    const pool = phone ? names.filter((t) => t !== 'lg') : names;
    const long = (t) => Math.max(...tiers[t]);
    return pool.find((t) => long(t) * (phone ? 1.3 : 1.1) >= need) || pool[pool.length - 1];
  }

  _readData(img) {
    const c = document.createElement('canvas');
    c.width = 160; c.height = Math.max(2, Math.round(160 / this.scene.aspect));
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0, c.width, c.height);
    return { w: c.width, h: c.height, d: x.getImageData(0, 0, c.width, c.height).data };
  }
  _depthAt(u, v) {
    const D = this._dataPx; if (!D) return 0.3;
    let best = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = clamp(Math.round(u * (D.w - 1)) + dx, 0, D.w - 1), y = clamp(Math.round(v * (D.h - 1)) + dy, 0, D.h - 1);
      best = Math.max(best, D.d[(y * D.w + x) * 4 + 2] / 255);
    }
    return best;
  }

  _size(force) {
    const dpr = Math.min(2, window.devicePixelRatio || 1) * this._scale;
    // hidden (display: none) after it had a size: keep the last size until it is shown again
    if ((!this.el.clientWidth || !this.el.clientHeight) && this._sized) return;
    this._sized = true;
    const w = Math.max(2, Math.round(this.el.clientWidth * dpr)), h = Math.max(2, Math.round(this.el.clientHeight * dpr));
    if (!force && w === this.canvas.width && h === this.canvas.height) return;
    this.canvas.width = w; this.canvas.height = h;
    this.r?.resize(w, h);
    this._maybeUpgrade();
    if (this._clock != null) this._frame(true);
  }

  _bind() {
    const c = this.canvas, P = this.pointer;
    const move = (e) => {
      const b = c.getBoundingClientRect();
      P.tx = clamp((e.clientX - b.left) / b.width * 2 - 1, -1, 1); P.ty = clamp((e.clientY - b.top) / b.height * 2 - 1, -1, 1);
      this._lastInput = this.now; this._kick();
    };
    const leave = () => { P.tx = 0; P.ty = 0; this._kick(); };
    const tap = (e) => {
      askGyro();
      if (!this.o.camera.tapToFocus || this.gl === null) return;
      if (this.pushed) { this.pullOut(); return; }
      const b = c.getBoundingClientRect();
      const [u, v] = this._screenToPhoto((e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height);
      this.pushIn(clamp(u, 0.05, 0.95), clamp(v, 0.05, 0.95));
    };
    const orient = (e) => {
      if (!this.o.camera.gyro || e.gamma == null) return;
      // map tilt to screen axes for the current orientation (portrait, landscape left/right, upside down)
      const ang = (screen.orientation?.angle ?? window.orientation ?? 0) % 360;
      let gx = e.gamma, gy = e.beta - 45;
      if (ang === 90) { gx = e.beta; gy = -e.gamma - 45; }
      else if (ang === 270 || ang === -90) { gx = -e.beta; gy = e.gamma - 45; }
      else if (ang === 180) { gx = -e.gamma; gy = -e.beta - 45; }
      P.tx = clamp(gx / 25, -1, 1); P.ty = clamp(gy / 25, -1, 1); this._lastInput = this.now; this._kick();
    };
    // iOS 13+: motion needs a permission prompt, which may only be asked from a user gesture
    const askGyro = () => {
      const D = window.DeviceOrientationEvent;
      if (this.o.camera.gyro && D && typeof D.requestPermission === 'function' && !this._gyroAsked) {
        this._gyroAsked = true; D.requestPermission().catch(() => {});
      }
    };
    const key = (e) => {
      if (!this.o.camera.tapToFocus) return;
      if ((e.key === 'Enter' || e.key === ' ') && !this.pushed) { e.preventDefault(); this.pushIn(); }
      else if ((e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') && this.pushed) { e.preventDefault(); this.pullOut(); }
    };
    // a hidden tab freezes the clock (the film resumes where it was); _pausedAt starts at 0 so a page
    // opened in a background tab starts from the beginning when it is first shown
    const vis = () => {
      if (document.hidden) { if (this._clock == null) this._pausedAt = this.now; return; }
      if (this._clock == null) this._t0 = performance.now() / 1000 - (this._pausedAt || 0);
      this._kick();
    };
    if (document.hidden) this._pausedAt = 0;
    c.addEventListener('pointermove', move); c.addEventListener('pointerleave', leave); c.addEventListener('click', tap);
    c.addEventListener('keydown', key);
    window.addEventListener('deviceorientation', orient);
    document.addEventListener('visibilitychange', vis);
    this._unbind = () => {
      c.removeEventListener('pointermove', move); c.removeEventListener('pointerleave', leave); c.removeEventListener('click', tap);
      c.removeEventListener('keydown', key); window.removeEventListener('deviceorientation', orient); document.removeEventListener('visibilitychange', vis);
    };
  }

  // screen uv (0..1, y down) -> photo uv, ignoring parallax (good enough for picking)
  _screenToPhoto(sx, sy) { const m = this._map || [1, 1, 0.5, 0.5]; return [(sx - 0.5) * m[0] + m[2], (sy - 0.5) * m[1] + m[3]]; }

  _wait(sec, ev) {
    return this._promise((res) => this._later(() => { if (ev) this.dispatchEvent(new Event(ev)); res(); }, Math.max(0, sec) * 1000));
  }

  _loop() {
    if (this._dead || this._lost || this._rafOn || this._clock != null) return;
    this._rafOn = true;
    let last = performance.now();
    const step = (ts) => {
      this._rafOn = false;
      if (this._dead || this._lost || document.hidden || this._visible === false || this._clock != null) return;
      const dt = ts - last; last = ts;
      this._frames.push(dt); if (this._frames.length > 120) this._frames.shift();
      this._adapt();
      this._frame();
      // under reduced motion, once every tween and the ignition are done, nothing changes: sleep until
      // kicked (input, resize, an API call). Otherwise the scene always breathes, so it keeps running.
      if (this._isStill()) { if (++this._still > 3) return; } else this._still = 0;
      this._rafOn = true;
      this._raf = requestAnimationFrame(step);
    };
    this._raf = requestAnimationFrame(step);
  }

  _isStill() {
    const A = this.anim, o = this.o;
    if (Object.values(A).some((a) => a.busy)) return false;
    if (this._ig && this.now - this._igStart < this._ig.duration + 0.3 && this._igStart < 1e8) return false;
    if (this.reduced) return true;   // no sway, no breathing, frozen weather and stars
    return false;                    // otherwise the scene always breathes
  }

  // Render scale follows the device: down when frames run long, back up (at most twice, never sooner
  // than 10 s after a step down) when they are comfortably fast again. Never below 0.55. frameMs is
  // the time between frames, which a 30 Hz display also makes long, so a step down is only taken
  // after a direct measurement (benchmark: CPU + GPU, a few frames) says the frames really are slow.
  _adapt() {
    if (this.o.quality !== 'auto' || this._frames.length < 90) return;
    const ms = this.frameMs, now = performance.now();
    if (ms > 24 && this._scale > 0.56 && now - (this._lastBench ?? -1e9) > 10000) {
      this._lastBench = now;
      if (this.benchmark(4) < 14) { this._frames.length = 0; return; }   // the display is slow, not us
      this._scale = Math.max(0.55, this._scale - 0.15); this._frames.length = 0; this._lastDown = now; this._size(true);
    } else if (ms < 18 && this._scale < 1 && (this._ups ?? 0) < 2 && now - (this._lastDown ?? 0) > 10000) {
      this._scale = Math.min(1, this._scale + 0.15); this._ups = (this._ups ?? 0) + 1; this._frames.length = 0; this._size(true);
    }
  }

  _frame() {
    if (!this.r || this._lost) return;
    const now = this.now, A = this.anim, o = this.o, cam = o.camera;
    for (const k in A) A[k].tick(now);
    const W = this.canvas.width, H = this.canvas.height, aspect = this.scene.aspect;
    // pointer smoothing: exponential, frame-rate independent (same feel at 60 and 120 Hz)
    const dt = clamp(now - (this._lastNow ?? now), 0, 0.1); this._lastNow = now;
    const P = this.pointer, k = 1 - Math.exp(-dt * 4.5);
    P.x += (P.tx * cam.pointer - P.x) * k; P.y += (P.ty * cam.pointer - P.y) * k;
    const motion = this.reduced ? 0 : 1;
    // idle sway: two slow incommensurate sines, fades out while the user is steering
    const idle = motion * cam.sway * (1 - smooth01((2.5 - (now - (this._lastInput ?? -99))) / 2.5));
    const sx = (Math.sin(now * 0.13) * 0.7 + Math.sin(now * 0.071 + 1.3) * 0.3) * idle;
    const sy = (Math.sin(now * 0.097 + 0.4) * 0.6) * idle * 0.6;
    const px = (P.x + sx) * motion, py = (P.y + sy) * motion;
    const dolly = A.dolly.v * motion, zoomv = A.zoom.v, lift = A.lift.v;
    // camera: cover-fit the photo, plus margin for parallax, plus zoom
    const viewA = W / H;
    let mw, mh;
    if (viewA > aspect) { mw = 1; mh = aspect / viewA; } else { mh = 1; mw = viewA / aspect; }
    const margin = 1.06;
    mw /= margin * zoomv; mh /= margin * zoomv;
    // centre moves towards the push target while pushing in
    const pt = smooth01((zoomv - 1) / 0.3);
    // when the screen shows only part of the photo (a phone in portrait), frame the subject, not the middle
    // decided at the resting zoom, so the frame never hops while the intro zoom settles
    const rw = mw * zoomv, rh = mh * zoomv;
    const rest = { u: rw < 0.92 ? this._bestCrop('x', rw) : 0.5, v: rh < 0.92 ? this._bestCrop('y', rh) : 0.5 };
    let cu = rest.u + (this.target.u - rest.u) * pt, cv = rest.v + (this.target.v - rest.v) * pt - lift * 0.035;
    cu = clamp(cu, mw / 2, 1 - mw / 2); cv = clamp(cv, mh / 2, 1 - mh / 2);
    this._map = [mw, mh, cu, cv];
    const str = 0.022 * cam.strength * motion;
    const fd = A.focus.v;
    const camv = [-px * str, -py * str * 0.6 - lift * 0.06, dolly, fd];
    // ignite clock
    const ig = this._ig || o.ignite;
    const t = now - (this._igStart ?? -1e9);
    const igSpan = ig.duration * 0.62, rise = Math.max(0.3, ig.duration * 0.38);
    // depth of field: aperture in scene px per unit depth
    const apt = A.aperture.v * o.bokeh;
    const maxR = Math.round(Math.min(W, H) * 0.035);
    const wx = this._wxKind;
    const f = {
      map: this._map, cam: camv, target: [this.target.u, this.target.v],
      t, span: igSpan, rise, flash: ig.flash ?? 0.55, on: A.on.v,
      time: this.reduced ? 0 : now,   // reduced motion: weather, stars and grain hold still
      breath: motion, stars: o.stars ? 1 : 0,
      steps: this._scale < 0.8 ? 14 : 20,
      focusD: fd, aperture: apt * maxR * 3.2, maxR, dofN: this._scale < 0.8 ? 32 : 48,
      exposure: o.grade.exposure, vignette: o.grade.vignette, grain: o.grade.grain, glow: o.grade.glow, fade: A.fade.v,
      wxKind: wx === 'rain' ? 1 : wx === 'snow' ? 0 : -1, wxDensity: A.wx.v, wind: 0.35,
    };
    this._lastF = f;
    this.r.draw(f);
    // 'lit' on the player's own clock: right with seek(), pause() and background tabs
    if (!this._litSent && this._igStart < 1e8 && t >= ig.duration) {
      this._litSent = true;
      const ws = this._litWaiters, quiet = this._igQuiet; this._litWaiters = [];
      // an ignition put out by extinguish() before it finished ends without 'lit' (the lights are off)
      this._later(() => { if (!quiet) this.dispatchEvent(new Event('lit')); ws.forEach((r) => r()); });
    }
  }

  // centre of the crop window (width `size` in photo units) holding the most of the scene's saliency
  _bestCrop(axis, size) {
    const key = axis + size.toFixed(3);
    if (this._crop?.key === key) return this._crop.c;
    // the window always holds the subject (with a fifth of the window to spare on each side), and
    // among those windows takes the one with the most light in it
    const p = this.scene.saliency?.[axis];
    const f = axis === 'x' ? this.focus.u : this.focus.v;
    let c = Math.min(1 - size / 2, Math.max(size / 2, f));
    if (p && p.length) {
      const n = p.length, win = Math.max(1, Math.round(size * n));
      let best = -1;
      for (let i = 0; i + win <= n; i++) {
        const a = i / n, b = (i + win) / n, pad = 0.2 * (b - a);
        if (f < a + pad || f > b - pad) continue;
        let sum = 0; for (let j = i; j < i + win; j++) sum += p[j];
        const mid = (i + win / 2) / n, s2 = sum * (1 - 0.25 * Math.abs(mid - 0.5));   // slight pull to the middle
        if (s2 > best) { best = s2; c = mid; }
      }
    }
    this._crop = { key, c };
    return c;
  }

  // ---- no-WebGL fallback: two <img>, CSS cross-fade and a slow Ken Burns. Same API, fewer tricks.
  _fallback(reason) {
    if (this._fb || this._dead) return;
    console.warn('living-photo: fallback (' + reason + ')');
    this.gl = null; this.failed = reason;
    this.r?.destroy?.(); this.r = null;
    this._unbind?.(); this._ro?.disconnect(); this._io?.disconnect();
    for (const n of this._own) n.remove();
    this._own = [];
    const el = this.el;
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
    el.style.overflow = 'hidden';
    this._later(() => this.dispatchEvent(new CustomEvent('fallback', { detail: { reason } })));
    if (this._noScene) {   // nothing to show: the folder is wrong (see the console); release any waiter
      this._release();
      return;
    }
    const src = this.o.src, tier = this.scene ? this._tier() : 'sm';
    const mk = (f, alt) => {
      const i = new Image(); i.src = src + tier + '-' + f; i.alt = alt; i.decoding = 'async';
      i.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:opacity 2.4s ease;will-change:opacity,transform;';
      return i;
    };
    const base = mk('base.jpg', ''), photo = mk('photo.jpg', this.o.alt || '');
    photo.style.opacity = '0';
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:absolute;inset:0;transform:scale(1.06);transition:transform 14s cubic-bezier(.2,.6,.2,1);';
    wrap.append(base, photo); el.append(wrap); this._own.push(wrap);
    this._fb = { base, photo, wrap };
    requestAnimationFrame(() => { if (!this.reduced) wrap.style.transform = 'scale(1.0)'; });
    if (this._dark) { /* extinguish() was called before the scene was ready */ }
    else if (this.o.autoplay === 'visible') {
      const io = new IntersectionObserver((es) => {
        if (!seenEnough(es[es.length - 1])) return;
        io.disconnect();
        // ignite() / extinguish() already called by the page: it is in charge, no second intro
        if (!this._litSent && !this._fbIgnition && !this._dark) this._fallbackIgnite(this.o.ignite);
      }, { threshold: SEEN_STEPS });
      io.observe(el); this._io = io;
    } else if (this.o.autoplay) this._fallbackIgnite(this.o.ignite);
    else photo.style.opacity = '1';   // not animating: show the lit photo
    // ignite() was called before the fallback was up: honour it (its waiters settle on 'lit')
    if (this._litWaiters.length && !this._fbIgnition) this._fallbackIgnite(this._ig || this.o.ignite);
  }
  _fallbackIgnite(ig, outDur = 1.6) {
    if (!this._fb) return;
    const p = this._fb.photo;
    if (!ig) {
      p.style.transitionDelay = '0s'; p.style.transitionDuration = Math.max(0, outDur) + 's'; p.style.opacity = '0';
      this._litSent = false; this._fbIgnition = null;
      return;
    }
    if (this._fbIgnition) return this._fbIgnition;   // already lighting up: join it
    p.style.transitionDuration = (ig.duration * 0.8) + 's';
    p.style.transitionDelay = (ig.delay ?? 0) + 's';
    requestAnimationFrame(() => { if (!this._dark) p.style.opacity = '1'; });
    // 'lit' fires, and every waiting ignite() resolves, when the photo is fully shown, as in WebGL
    const run = this._fbIgnition = this._promise((res) => {
      this._litWaiters.push(res);
      this._later(() => {
        if (this._fbIgnition !== run) return;   // put out before it finished
        this._litSent = true; this._fbIgnition = null;
        this.dispatchEvent(new Event('lit')); this._release();
      }, ((ig.delay ?? 0) + ig.duration) * 1000);
    });
    return run;
  }
}

// ---------------------------------------------------------------------------------- auto-mount
// <div data-living-photo="path/to/scene/" data-weather="snow" data-autoplay="visible"
//      data-focus="0.6,0.45" data-strength="0.7" data-bokeh="1" data-quality="auto" data-tap="false"
//      data-stars="false" data-glow="0.8" data-exposure="1.1" data-sway="0.5" data-intro="dolly"
//      data-webgl="false" data-alt="..."></div>          The instance is on el.livingPhoto.
function optionsFromData(d) {
  const o = { src: d.livingPhoto || './' }, cam = {}, grade = {}, num = (x) => parseFloat(x);
  if (d.weather) o.weather = d.weather;
  if (d.autoplay) o.autoplay = d.autoplay === 'visible' ? 'visible' : d.autoplay !== 'false';
  if (d.focus) { const [u, v] = d.focus.split(',').map(num); if (u >= 0 && v >= 0) o.focus = { u, v }; }
  if (d.bokeh) o.bokeh = num(d.bokeh);
  if (d.quality) o.quality = d.quality;
  if (d.stars) o.stars = d.stars !== 'false';
  if (d.webgl) o.webgl = d.webgl !== 'false';
  if (d.alt) o.alt = d.alt;
  if (d.intro) cam.intro = d.intro;
  if (d.strength) cam.strength = num(d.strength);
  if (d.sway) cam.sway = num(d.sway);
  if (d.tap) cam.tapToFocus = d.tap !== 'false';
  if (d.gyro) cam.gyro = d.gyro !== 'false';
  if (d.glow) grade.glow = num(d.glow);
  if (d.exposure) grade.exposure = num(d.exposure);
  if (Object.keys(cam).length) o.camera = cam;
  if (Object.keys(grade).length) o.grade = grade;
  return o;
}
function mountAll(root = document) {
  const out = [];
  const els = [...(root.matches?.('[data-living-photo]') ? [root] : []), ...root.querySelectorAll('[data-living-photo]')];
  for (const el of els) {
    if (el.livingPhoto) continue;
    el.livingPhoto = el._livingPhoto = new LivingPhoto(el, optionsFromData(el.dataset));
    out.push(el.livingPhoto);
  }
  return out;
}
if (typeof document !== 'undefined') {
  const start = () => {
    mountAll();
    // elements added later (single-page apps) mount themselves too
    // ...and auto-mounted scenes that leave the page free their GPU memory (a node that is only
    // being moved is back in the document by the next task, and is left alone)
    new MutationObserver((ms) => {
      for (const m of ms) {
        for (const n of m.addedNodes) if (n.nodeType === 1) mountAll(n);
        for (const n of m.removedNodes) {
          if (n.nodeType !== 1) continue;
          const els = [...(n.livingPhoto ? [n] : []), ...n.querySelectorAll('.living-photo')];
          if (els.length) setTimeout(() => { for (const el of els) if (!el.isConnected) el.livingPhoto?.destroy(); }, 0);
        }
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
}
export default LivingPhoto;
