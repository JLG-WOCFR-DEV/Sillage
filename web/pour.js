// Phase 5 — Cellular Acrylic Pouring, 2.5D PBR Surfaces, Diffusion-Free Ebru Reference Map & Glossy Turing Ink Bridge (WebGPU).
// Naga 30 / wgpu 30 & Dawn WGSL compatible:
//   - Zero WGSL reserved keywords (target, meta, active, self, in, out, type, ref, filter, move, set, mod, shared, smooth, pass, static)
//   - Zero textureSample inside non-uniform control flow (always textureSampleLevel(..., 0.0))
//   - Strict 16-byte uniform alignment (PourParams = 384 bytes, 24 vec4f)
//   - Strictly lazy allocation (0 ms / 0 MB when pourEnabled is false)

import { fixedSteps } from "./contracts.js";

const qualitySpecs = {
  eco:      { size: [512, 320], ebruSize: [512, 320], substeps: 2 },
  standard: { size: [960, 600], ebruSize: [640, 400], substeps: 2 },
  ultra:    { size: [1280, 800], ebruSize: [960, 600], substeps: 2 }
};

const MAX_EBRU_DROPS = 128;
const FORCE_W = 320;
const FORCE_H = 200;

const defaultPalette = new Float32Array([
  0.02, 0.03, 0.09, 0,
  0.05, 0.16, 0.52, 0,
  0.04, 0.56, 0.84, 0,
  0.42, 0.92, 0.86, 0,
  0.96, 0.78, 0.28, 0,
  0.95, 0.36, 0.14, 0,
  0.62, 0.08, 0.22, 0,
  0.10, 0.04, 0.16, 0
]);

const pourShader = `
struct PourParams {
  gridCfg: vec4f,   // dt, time, pourMode (0=cell,1=ebru,2=turing,3=flowing paint), pourFinish (0=resin,1=metalGel,2=clay)
  cahnCfg: vec4f,   // mobility, eps2, tension, siliconeGain
  buoyCfg: vec4f,   // tiltX, tiltY, spinRate, pourTool (0=flip,1=swipe,2=torch,3=dutch,4=spin,5=tilt)
  optCfg:  vec4f,   // sunX, sunY, reliefScale, micaGain
  viewCfg: vec4f,   // canvasAspect, tunnelShift, exposure, saturation
  ctrlCfg: vec4f,   // strokeCount, solidEnabled, dropCount, seedVariant
  ebruCfg: vec4f,   // length of flowing paint already down, bubbleGain, veilDarkness, substepDt
  extraCfg: vec4f,  // phaseShift, reserve1, reserve2, reserve3
  colors: array<vec4f, 8>,
  paintCfg: vec4f,  // the brush pours a chosen colour, there is some on the canvas, this step lays the first of it, reserve
}

struct Stroke {
  seg: vec4f,
  force: vec4f,
  style: vec4f,
  tint: vec4f,
}

@group(0) @binding(0) var<uniform> cfg: PourParams;
@group(0) @binding(1) var velTex: texture_2d<f32>;
@group(0) @binding(2) var solidTex: texture_2d<f32>;
@group(0) @binding(3) var linSampler: sampler;
@group(0) @binding(4) var<storage, read> strokes: array<Stroke>;
@group(0) @binding(5) var phaseSrc: texture_2d<f32>;
@group(0) @binding(6) var baseSrc: texture_2d<f32>;
@group(0) @binding(7) var veilSrc: texture_2d<f32>;
@group(0) @binding(8) var phaseDst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var baseDst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(10) var veilDst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(11) var heightTex: texture_2d<f32>;
@group(0) @binding(12) var psiSrc: texture_2d<f32>;
@group(0) @binding(13) var psiDst: texture_storage_2d<rg32float, write>;
@group(0) @binding(14) var<storage, read> ebruDrops: array<vec4f>;
@group(0) @binding(15) var rdTex: texture_2d<f32>;
@group(0) @binding(16) var<storage, read_write> veilShare: array<f32, 2>; // share of the canvas the veil must cover, and covers now

const ASPECT: vec2f = vec2f(1.6, 1.0);
const TAU: f32 = 6.28318530718;

fn hash21(p: vec2f) -> f32 {
  var q = fract(p * vec2f(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn hash22(p: vec2f) -> vec2f {
  let a = hash21(p);
  let b = hash21(p + vec2f(17.13, 31.71));
  return vec2f(a, b);
}

fn valueNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0));
  let d = hash21(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn fbm(p: vec2f) -> f32 {
  var sum = 0.0;
  var amp = 0.5;
  var q = p;
  for (var k = 0; k < 4; k++) {
    sum += amp * valueNoise(q);
    q = q * 2.04 + vec2f(13.7, 7.3);
    amp *= 0.5;
  }
  return sum;
}

fn samplePalette(phaseVal: f32) -> vec3f {
  let u = fract(phaseVal) * 8.0;
  let i0 = u32(u) & 7u;
  let i1 = (i0 + 1u) & 7u;
  let frac = fract(u);
  let w = frac * frac * (3.0 - 2.0 * frac);
  return mix(cfg.colors[i0].rgb, cfg.colors[i1].rgb, w);
}

// Kubelka-Munk opaque pigment mixing: prevents muddy gray when blending complementary paints.
fn rgbToKS(rgb: vec3f) -> vec3f {
  let r = clamp(rgb, vec3f(0.015), vec3f(0.992));
  let omr = 1.0 - r;
  return (omr * omr) / (2.0 * r);
}

fn ksToRgb(ks: vec3f) -> vec3f {
  let k = max(ks, vec3f(0.0));
  return clamp(1.0 + k - sqrt(k * k + 2.0 * k), vec3f(0.0), vec3f(1.0));
}

fn mixKubelkaMunk(c0: vec3f, c1: vec3f, t: f32) -> vec3f {
  let ks = mix(rgbToKS(c0), rgbToKS(c1), clamp(t, 0.0, 1.0));
  return ksToRgb(ks);
}

// Reads a grid through a cubic curve (B-spline, four bilinear readings). A cell of paint covers several pixels of the screen:
// straight lines from cell to cell drew steps along every oblique edge.
fn sampleSmooth(tex: texture_2d<f32>, uv: vec2f) -> vec4f {
  let dims = vec2f(textureDimensions(tex));
  let at = clamp(uv, vec2f(0.0), vec2f(1.0)) * dims - 0.5;
  let f = fract(at);
  let home = floor(at) + 0.5;
  let w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  let w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  let w3 = f * f * f / 6.0;
  let near = w0 + w1;
  let a = (home - 1.0 + w1 / near) / dims;
  let b = (home + 1.0 + w3 / (1.0 - near)) / dims;
  return mix(
    mix(textureSampleLevel(tex, linSampler, b, 0.0), textureSampleLevel(tex, linSampler, vec2f(a.x, b.y), 0.0), near.x),
    mix(textureSampleLevel(tex, linSampler, vec2f(b.x, a.y), 0.0), textureSampleLevel(tex, linSampler, a, 0.0), near.x),
    near.y);
}
fn sampleVel(uv: vec2f) -> vec2f {
  let dims = vec2f(textureDimensions(velTex));
  let halfCell = 0.5 / dims;
  let q = clamp(uv, vec2f(0.0), vec2f(1.0));
  return vec2f(
    textureSampleLevel(velTex, linSampler, q - vec2f(halfCell.x, 0.0), 0.0).x,
    textureSampleLevel(velTex, linSampler, q - vec2f(0.0, halfCell.y), 0.0).y
  ) / vec2f(320.0, 200.0);
}

// Catmull-Rom, held between the four nearest texels: a pattern carried for minutes stays sharp. "back" is the
// way back from the texel, in texels. The weights are computed here because the sampler only knows 256 positions
// between two texels: rounded at every image, slow drifts tore the pattern into blocks.
fn sampleSharp(tex: texture_2d<f32>, texel: vec2u, back: vec2f) -> vec4f {
  let last = vec2i(textureDimensions(tex)) - vec2i(1);
  let i = vec2i(texel) + vec2i(floor(back));
  let f = back - floor(back);
  let w = array<vec2f, 4>(
    f * (-0.5 + f * (1.0 - 0.5 * f)),
    1.0 + f * f * (-2.5 + 1.5 * f),
    f * (0.5 + f * (2.0 - 1.5 * f)),
    f * f * (-0.5 + 0.5 * f)
  );
  var sum = vec4f(0.0);
  var low = vec4f(1e5);
  var high = vec4f(-1e5);
  for (var y = 0; y < 4; y++) {
    for (var x = 0; x < 4; x++) {
      let c = textureLoad(tex, clamp(i + vec2i(x - 1, y - 1), vec2i(0), last), 0);
      sum += c * (w[x].x * w[y].y);
      if ((x == 1 || x == 2) && (y == 1 || y == 2)) {
        low = min(low, c);
        high = max(high, c);
      }
    }
  }
  return clamp(sum, low, high);
}

// The value itself in half precision, to the nearest: the texture may cut the extra digits instead, and a colour
// written thousands of times then fades to black.
fn toHalf(v: vec4f) -> vec4f {
  let unit = exp2(floor(log2(max(abs(v), vec4f(6.2e-5)))) - 10.0);
  return round(v / unit) * unit;
}

// Paint that hardly moves has set: it stops, instead of being resampled in place again and again.
fn paintVel(uv: vec2f) -> vec2f {
  let v = sampleVel(uv);
  return v * smoothstep(0.0012, 0.0045, length(v));
}

fn isSolidAt(uv: vec2f) -> bool {
  if (cfg.ctrlCfg.y < 0.5) { return false; }
  return textureSampleLevel(solidTex, linSampler, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0).x > 0.5;
}

fn distToSegment(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = (p - a) * ASPECT;
  let ba = (b - a) * ASPECT;
  let denom = max(dot(ba, ba), 1e-6);
  let h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
  return length(pa - ba * h);
}

fn mapViewUv(screenUv: vec2f) -> vec2f {
  let aspect = cfg.viewCfg.x;
  let sx = min(1.0, aspect / 1.6);
  let sy = min(1.0, 1.6 / aspect);
  return vec2f((screenUv.x - 0.5) * sx + 0.5, (screenUv.y - 0.5) * sy + 0.5 + cfg.viewCfg.y);
}

// Voronoi cellular distance (f1, edgeDist) for multi-scale clay micro-crackle.
fn voronoiEdge(p: vec2f) -> vec2f {
  let n = floor(p);
  let f = fract(p);
  var md1 = 8.0;
  var md2 = 8.0;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let g = vec2f(f32(dx), f32(dy));
      let o = hash22(n + g);
      let r = g + o - f;
      let d = dot(r, r);
      if (d < md1) {
        md2 = md1;
        md1 = d;
      } else if (d < md2) {
        md2 = d;
      }
    }
  }
  let d1 = sqrt(md1);
  let d2 = sqrt(md2);
  return vec2f(d1, d2 - d1);
}

// Rich Voronoi cell descriptor: (f1 radial dist, edgeDist, cellId hash in [0,1], radial angle in [0,1])
fn voronoiCell(p: vec2f) -> vec4f {
  let n = floor(p);
  let f = fract(p);
  var md1 = 8.0;
  var md2 = 8.0;
  var bestId = vec2f(0.0);
  var bestR = vec2f(0.0);
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let g = vec2f(f32(dx), f32(dy));
      let cellCoord = n + g;
      let o = hash22(cellCoord);
      let r = g + o - f;
      let d = dot(r, r);
      if (d < md1) {
        md2 = md1;
        md1 = d;
        bestId = cellCoord;
        bestR = r;
      } else if (d < md2) {
        md2 = d;
      }
    }
  }
  let d1 = sqrt(md1);
  let d2 = sqrt(md2);
  let cid = hash21(bestId * vec2f(1.37, 2.13) + vec2f(5.1, 9.7));
  let ang = fract(atan2(bestR.y, bestR.x) / TAU);
  return vec4f(d1, d2 - d1, cid, ang);
}

fn vividPrism(tIn: f32) -> vec3f {
  let t = fract(tIn) * 6.0;
  let c0 = vec3f(0.98, 0.16, 0.08); // vermilion red
  let c1 = vec3f(1.00, 0.56, 0.04); // vivid orange
  let c2 = vec3f(0.98, 0.88, 0.08); // solar yellow
  let c3 = vec3f(0.05, 0.78, 0.48); // emerald aqua
  let c4 = vec3f(0.04, 0.54, 0.98); // electric cobalt
  let c5 = vec3f(0.96, 0.18, 0.52); // hot magenta
  if (t < 1.0) { return mix(c0, c1, t); }
  if (t < 2.0) { return mix(c1, c2, t - 1.0); }
  if (t < 3.0) { return mix(c2, c3, t - 2.0); }
  if (t < 4.0) { return mix(c3, c4, t - 3.0); }
  if (t < 5.0) { return mix(c4, c5, t - 4.0); }
  return mix(c5, c0, t - 5.0);
}

// Paint stirred by slow whirls: each turn bends the next one, and no fold is ever sharp.
fn marble(q: vec2f, seed: f32) -> vec2f {
  var p = q;
  var wave = 2.1;
  for (var k = 1; k <= 5; k++) {
    p += (0.62 / wave) * sin(p.yx * wave + seed * vec2f(1.7, 2.9) * f32(k));
    wave *= 1.62;
  }
  return p;
}

// Layers of paint poured one over the other: uneven stripes along u, each of one colour taken around a place of the palette.
fn layered(u: f32, seed: f32, place: f32, spread: f32) -> vec3f {
  let k = u + 0.9 * valueNoise(vec2f(u * 0.8, seed));
  let i = floor(k);
  let a = samplePalette(place + spread * (hash21(vec2f(i, seed)) - 0.5));
  let b = samplePalette(place + spread * (hash21(vec2f(i + 1.0, seed)) - 0.5));
  return mix(a, b, smoothstep(0.72, 1.0, fract(k)));
}

// ============================================================================
// 1. SEED CELLULAR POUR (5.1)
// ============================================================================
@compute @workgroup_size(8, 8)
fn seedPour(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(phaseDst);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let variant = u32(cfg.ctrlCfg.w + 0.5);
  var q = (uv - 0.5) * ASPECT;
  let plainVeil = mix(samplePalette(0.02), vec3f(0.04, 0.04, 0.06), cfg.ebruCfg.z);
  var baseCol = vec3f(0.0);
  var veilCol = plainVeil;
  var open = 0.0; // distance into the nearest opening of the veil, in heights of the canvas: negative under the veil
  var thick = 0.6;
  var silRaw = 0.0;
  var mica = clamp(smoothstep(0.48, 0.82, fbm(q * 9.0 + vec2f(4.5, 6.2))) * (0.4 + 0.9 * cfg.optCfg.w), 0.0, 1.0);

  if (variant == 0u) {
    // Lacing Néon: round cells of two sizes, swept aside by the card. The veil only stays between them.
    let p = marble(q, 1.3);
    let s = vec2f(0.94 * p.x - 0.34 * p.y, 0.34 * p.x + 0.94 * p.y) * vec2f(0.72, 1.18);
    let big = voronoiCell(s * 5.4 + 3.1);
    let small = voronoiCell(s * 15.0 + 8.7);
    let room = mix(0.34, 0.60, big.z);
    let wide = min(room - big.x, 0.55 * big.y - 0.045) / 5.4;
    let tiny = min(min(mix(0.26, 0.44, small.z) - small.x, 0.5 * small.y - 0.05) / 15.0, -wide - 0.010);
    open = max(wide, tiny);
    let away = select(small.x / 0.44, big.x / room, wide > tiny);
    let ring = 0.10 * smoothstep(0.34, 0.42, away) + 0.12 * smoothstep(0.68, 0.76, away);
    // Back and forth between the two dark ends of the palette: a black cell would look like a hole.
    let hue = 0.30 + 0.62 * s.x + 0.38 * s.y + 0.16 * valueNoise(s * 4.0) + 0.07 * big.z;
    baseCol = samplePalette(0.52 - 0.34 * cos(3.4 * hue) + 0.6 * ring);
    baseCol *= 0.80 + 0.45 * smoothstep(0.55, 0.05, away);
    thick = 0.35 + 0.75 * smoothstep(0.9, 0.0, away);
  } else if (variant == 1u) {
    // Swipe Nacré: a card drawn in a wide arc leaves long thin layers, and a veil of pearl torn in the same direction.
    let p = marble(q, 4.2) * 0.55 + q * 0.45 - vec2f(-0.35, 1.45);
    let across = length(p);
    let along = atan2(p.x, -p.y) * 1.5;
    let hair = valueNoise(vec2f(across * 46.0, along * 3.0));
    baseCol = layered(across * 17.0 + 2.2 * valueNoise(vec2f(across * 6.0, along * 2.2)), 2.0, 0.22 + 0.5 * across, 0.36) * (0.82 + 0.36 * hair);
    let sheet = valueNoise(vec2f(across * 7.0, along * 1.5 + 5.0)) * 0.62 + valueNoise(vec2f(across * 19.0, along * 2.6 + 9.0)) * 0.38;
    let cell = voronoiCell(vec2f(along * 6.5, across * 15.0) + 2.6);
    let torn = (sheet - 0.50) * 0.16;
    let holes = min(min(mix(0.16, 0.44, cell.z) - cell.x, 0.5 * cell.y - 0.06) / 15.0, 0.05 + torn);
    open = max(torn, holes);
    veilCol = mix(vec3f(0.93, 0.89, 0.90), samplePalette(0.62), 0.10 + 0.22 * hair);
    thick = 0.45 + 0.5 * hair;
    mica = 0.55 + 0.45 * hair;
  } else if (variant == 2u) {
    // Nervures Or & Cobalt: veins of gold that swell, thin out and fork over layers of cobalt.
    let p = marble(q, 7.9);
    let bed = p.y * 1.9 + 0.55 * p.x + 0.9 * valueNoise(p * 2.1 + 3.0);
    let shade = layered(bed * 5.5, 5.0, 0.18, 0.34);
    baseCol = mixKubelkaMunk(mix(vec3f(0.015, 0.06, 0.30), vec3f(0.03, 0.20, 0.62), valueNoise(vec2f(bed * 9.0, 2.0))), shade, 0.34);
    veilCol = vec3f(0.95, 0.70, 0.22) * (0.86 + 0.24 * valueNoise(vec2f(bed * 40.0, p.x * 3.0)));
    let swell = valueNoise(p * 2.6 + 11.0);
    let trunk = abs(fract(bed * 1.75) - 0.5) / 3.9 - 0.034 * swell * swell - 0.005;
    let twig = abs(valueNoise(p * 5.5 + 21.0) - 0.5) / 7.0 - 0.014 * smoothstep(0.25, 0.7, valueNoise(p * 2.2 + 31.0));
    let drop = voronoiCell(q * 17.0 + 4.0);
    let fleck = (drop.x - 0.30 * smoothstep(0.55, 0.95, drop.z)) / 17.0 + 0.10 * smoothstep(0.02, 0.10, trunk);
    open = min(min(trunk, twig), fleck);
    thick = 0.55 + 0.45 * swell;
    mica = 0.9 * smoothstep(0.012, -0.004, open) + 0.25;
  } else if (variant == 3u) {
    // Digitations Émeraude (Saffman-Taylor): the thin liquid enters the thick one from a few points, in fingers that split in two.
    let wells = array<vec2f, 4>(vec2f(-0.40, 0.08), vec2f(0.40, -0.20), vec2f(0.30, 0.52), vec2f(-0.16, -0.62));
    let p = q + 0.045 * vec2f(sin(q.y * 11.0 + 1.0), sin(q.x * 9.0 + 2.0)) + 0.05 * (vec2f(valueNoise(q * 7.0), valueNoise(q * 7.0 + 19.0)) - 0.5);
    var near = 9.0;
    var next = 9.0;
    var well = 0u;
    for (var k = 0u; k < 4u; k++) {
      let d = length(p - wells[k]);
      if (d < near) { next = near; near = d; well = k; } else if (d < next) { next = d; }
    }
    let v = p - wells[well];
    let turn = (4.0 + f32(well % 2u)) * (atan2(v.y, v.x) + 0.9 * f32(well)) + 0.5 * TAU;
    let level = max(log2(max(near, 0.03) / 0.065), 0.0);
    let step0 = floor(level);
    let fork = smoothstep(0.25, 0.80, level - step0);
    let wave = mix(-cos(exp2(step0) * turn), -cos(exp2(step0 + 1.0) * turn), fork);
    let span = max(near, 0.065) / (4.5 * exp2(step0)); // half a finger, in heights of the canvas
    let sides = (wave + mix(1.6, 0.12, smoothstep(0.03, 0.13, near))) * span * 0.55;
    open = min(sides, 0.5 * (next - near) - 0.010);
    let heart = smoothstep(0.03, 0.16, near);
    baseCol = layered(near * 26.0 - 2.4 * wave * heart, f32(well) + 3.0, 0.25 + 0.55 * near, 0.36) * (0.45 + 0.65 * max(smoothstep(0.0, 0.016, open), 1.0 - heart));
    baseCol = mix(samplePalette(0.44), baseCol, smoothstep(0.04, 0.13, near));
    thick = 0.45 + 0.5 * clamp(open * 30.0, 0.0, 1.0);
  } else if (variant == 4u) {
    // Lave Noire: plates of crust adrift on the melt. It glows in the cracks between them, and through the holes of its gas.
    let p = marble(q, 2.6) * 0.6 + q * 0.4;
    let plate = voronoiCell(p * 3.3 + 6.2);
    let gas = voronoiCell(p * 12.0 + 1.7);
    let pull = valueNoise(p * 2.4 + 4.0);
    let crack = (0.03 + 0.30 * smoothstep(0.40, 0.85, pull) - plate.y) * 0.5 / 3.3;
    let holes = min(mix(0.10, 0.46, gas.z) - gas.x, 0.5 * gas.y - 0.05) / 12.0 - 0.10 * smoothstep(0.55, 0.30, valueNoise(p * 3.1 + 15.0));
    open = max(crack, holes);
    let heat = smoothstep(0.0, 0.034, open);
    let crease = valueNoise(vec2f(plate.x * 13.0 + 2.5 * valueNoise(p * 5.0), plate.z * 40.0));
    baseCol = samplePalette(mix(0.38, 0.59, heat) + 0.06 * crease);
    veilCol = vec3f(0.050, 0.041, 0.042) * (0.35 + 2.0 * crease * crease);
    thick = 0.25 + 0.9 * crease;
    mica = 0.25 * crease;
  } else if (variant == 5u) {
    // Gel & Chrome 3D: strands of liquid metal over a clear gel, which swells through them in lenses.
    let p = marble(q, 9.4);
    let lane = p.y * 3.0 - 1.1 * p.x + 0.8 * valueNoise(p * 1.9 + 8.0);
    let strand = (abs(fract(lane) - 0.5) - mix(0.10, 0.30, valueNoise(p * 2.2 + 2.0))) / 4.4;
    let lens = voronoiCell(p * 7.5 + 5.1);
    let holes = min(mix(0.12, 0.42, lens.z) - lens.x, 0.5 * lens.y - 0.06) / 7.5;
    open = max(strand, holes);
    baseCol = samplePalette(0.24 + 0.58 * fract(0.5 * lane + 0.2 * valueNoise(p * 4.0)));
    veilCol = vec3f(0.86, 0.90, 0.96);
    thick = 0.30 + 0.9 * valueNoise(vec2f(lane * 7.0, p.x * 2.4)) + 0.4 * smoothstep(0.0, 0.05, open);
  } else if (variant == 6u) {
    // Cracked Clay: terracotta / ochre mineral tones.
    let warp = vec2f(fbm(q * 3.8 + vec2f(23.4, 15.5)), fbm(q * 3.8 + vec2f(29.6, 13.7))) - 0.5;
    let qw = q + warp * 0.22;
    let band = fract(length(qw) * 3.6 + 0.25 * fbm(qw * 5.2));
    baseCol = mixKubelkaMunk(vec3f(0.58, 0.24, 0.13), vec3f(0.84, 0.56, 0.34), band);
    veilCol = vec3f(0.26, 0.14, 0.09);
    open = smoothstep(0.12, 0.36, voronoiEdge(qw * 7.5).y);
    let grit = fbm(qw * 11.5 + vec2f(25.3, 20.1));
    silRaw = clamp((grit * 0.65 + fbm(qw * 24.0 + vec2f(31.4, 12.9)) * 0.35 - 0.34) * 2.4 * cfg.cahnCfg.w, 0.0, 1.0);
    thick = clamp(0.45 + 0.45 * (1.0 - smoothstep(0.1, 0.85, length(q))) + 0.25 * grit, 0.15, 1.25);
  }

  // phi = 0 inside open cells (showing vivid base), phi = 1 on the veil. The edge takes about four cells of the grid.
  var phi = select(1.0 - smoothstep(-0.0035, 0.0035, open), 1.0 - open, variant == 6u);
  if (variant < 6u) { silRaw = 0.35 * (1.0 - phi); }
  var veilAlpha = select(0.96, 0.85, variant == 6u);

  // --- VARIANT 7: Ruban Néon & Noir (vivid rainbow cellular ribbon + punched glossy black bubbles on jet-black negative space) ---
  if (variant == 7u) {
    let w1 = vec2f(fbm(q * 2.8 + vec2f(2.1, 5.4)), fbm(q * 2.8 + vec2f(8.2, 1.7))) - 0.5;
    let qr = q + w1 * 0.28;
    let ribA = abs(qr.y + 0.24 * sin(qr.x * 4.2 + 0.7) + 0.10 * cos(qr.x * 8.1));
    let ribB = abs(qr.y - 0.30 + 0.18 * cos(qr.x * 3.8 - 1.2));
    let ribMask = max(1.0 - smoothstep(0.14, 0.27, ribA), 1.0 - smoothstep(0.10, 0.21, ribB));
    let vBig = voronoiCell(qr * 6.8 + vec2f(1.3, 4.7));
    let vMed = voronoiCell(qr * 13.5 + vec2f(7.2, 2.9));
    let useMed = fbm(qr * 4.5 + vec2f(5.1, 3.3)) > 0.52;
    let vc = select(vBig, vMed, useMed);
    let huePos = fract(qr.x * 0.58 + qr.y * 0.42 + 0.16 * fbm(qr * 5.0) + 0.08 * vc.z);
    let cellCol = vividPrism(huePos);
    let coreGloss = smoothstep(0.45, 0.05, vc.x);
    baseCol = mix(cellCol * 0.82, min(cellCol * 1.18 + vec3f(0.08), vec3f(1.0)), coreGloss);
    veilCol = vec3f(0.02, 0.02, 0.026);
    veilAlpha = 0.98;
    // Punch crisp black negative-space holes through ~36% of cells inside the ribbon!
    let isBlackHole = vc.z > 0.62 && vc.x < 0.38;
    let cellWall = 1.0 - smoothstep(0.035, 0.105, vc.y);
    let insideRibbonPhi = select(cellWall, 0.97, isBlackHole);
    phi = mix(0.98, insideRibbonPhi, ribMask);
    silRaw = ribMask * (1.0 - cellWall) * 0.45;
    thick = mix(0.28, 0.45 + 0.85 * coreGloss * (1.0 - insideRibbonPhi), ribMask);
    mica = 0.12 * ribMask;
  } else if (variant == 8u) {
    // --- VARIANT 8: Vitrail Opale (wall-to-wall Voronoi cells with glowing radial iris/halo gradients & crisp black veining) ---
    let w2 = vec2f(fbm(q * 3.1 + vec2f(4.3, 1.9)), fbm(q * 3.1 + vec2f(9.1, 6.2))) - 0.5;
    let qo = q + w2 * 0.18;
    let zone = fbm(qo * 3.4 + vec2f(2.7, 7.5));
    let vLarge = voronoiCell(qo * 4.8 + vec2f(1.1, 2.3));
    let vMid = voronoiCell(qo * 10.2 + vec2f(6.4, 3.8));
    let vSmall = voronoiCell(qo * 19.5 + vec2f(3.2, 8.9));
    var vc = vLarge;
    if (zone > 0.56) { vc = vMid; }
    if (zone > 0.72) { vc = vSmall; }
    let cid = vc.z;
    // Curated opalescent iris color pairs: glowing core -> contrasting saturated rim!
    let cCore = select(
      select(
        select(vec3f(1.0, 0.96, 0.88), vec3f(0.98, 0.18, 0.58), cid > 0.25),
        vec3f(0.12, 0.92, 0.78),
        cid > 0.50
      ),
      vec3f(0.58, 0.18, 0.86),
      cid > 0.74
    );
    let cMid = select(
      select(
        select(vec3f(1.0, 0.46, 0.08), vec3f(0.68, 0.12, 0.68), cid > 0.25),
        vec3f(0.06, 0.62, 0.68),
        cid > 0.50
      ),
      vec3f(0.14, 0.76, 0.42),
      cid > 0.74
    );
    let cRim = select(
      select(
        select(vec3f(0.16, 0.58, 0.66), vec3f(0.10, 0.72, 0.82), cid > 0.25),
        vec3f(0.86, 0.22, 0.42),
        cid > 0.50
      ),
      vec3f(0.18, 0.36, 0.78),
      cid > 0.74
    );
    let radN = clamp(vc.x / max(vc.x + vc.y * 0.85, 0.01), 0.0, 1.0);
    let irisA = mix(cCore, cMid, smoothstep(0.05, 0.52, radN));
    let irisB = mix(irisA, cRim, smoothstep(0.48, 0.92, radN));
    // Subtle dark iris ring right before the black vein
    baseCol = irisB * (0.82 + 0.28 * (1.0 - radN));
    veilCol = vec3f(0.018, 0.016, 0.024);
    veilAlpha = 0.98;
    let vein = 1.0 - smoothstep(0.022, 0.072, vc.y);
    phi = clamp(vein * 0.96 + 0.02, 0.02, 0.98);
    silRaw = (1.0 - vein) * 0.35;
    thick = 0.35 + 0.88 * pow(1.0 - radN, 0.7);
    mica = 0.22 * (1.0 - vein);
  } else if (variant == 9u) {
    // --- VARIANT 9: Écume & Galets (creamy ivory micro-bubble lace foam + glossy turquoise/amber/obsidian agate pebbles) ---
    let w3 = vec2f(fbm(q * 3.4 + vec2f(1.8, 6.1)), fbm(q * 3.4 + vec2f(5.5, 2.7))) - 0.5;
    let qp = q + w3 * 0.22;
    let vPeb = voronoiCell(qp * 5.0 + vec2f(2.4, 3.1));
    let vMed = voronoiCell(qp * 11.0 + vec2f(8.1, 4.4));
    let vMic = voronoiCell(qp * 32.0 + vec2f(3.7, 9.2));
    let cid = vPeb.z;
    // Glossy jewel pebbles: turquoise, aqua, golden-amber, crimson, deep obsidian
    var pebCol = vec3f(0.06, 0.74, 0.86);
    if (cid > 0.78) { pebCol = vec3f(0.08, 0.07, 0.08); }
    else if (cid > 0.58) { pebCol = vec3f(0.92, 0.24, 0.12); }
    else if (cid > 0.36) { pebCol = vec3f(0.94, 0.64, 0.14); }
    else if (cid > 0.18) { pebCol = vec3f(0.14, 0.78, 0.46); }
    let agateRing = 0.5 + 0.5 * sin(vPeb.x * 16.0 + cid * 9.0);
    let pebbleBody = mix(pebCol * 0.72, mix(pebCol, vec3f(0.98, 0.95, 0.86), 0.22), agateRing * 0.55);
    // Warm amber-sienna marbled patch in upper-right corner!
    let cornerWarm = smoothstep(0.15, 0.72, qp.x * 0.7 - qp.y * 0.8);
    let siennaSwirl = mix(vec3f(0.76, 0.22, 0.08), vec3f(0.98, 0.68, 0.14), fbm(qp * 9.0));
    let isBigPebble = smoothstep(0.42, 0.22, vPeb.x) * step(0.24, fract(cid * 7.3));
    let isMedPebble = smoothstep(0.36, 0.18, vMed.x) * (1.0 - isBigPebble) * step(0.42, vMed.z);
    let isMicroHole = smoothstep(0.32, 0.14, vMic.x) * (1.0 - max(isBigPebble, isMedPebble)) * smoothstep(0.25, 0.72, fbm(qp * 5.2));
    let medCol = mix(vec3f(0.08, 0.68, 0.78), vec3f(0.84, 0.36, 0.12), vMed.z);
    let micCol = mix(vec3f(0.14, 0.10, 0.08), vec3f(0.68, 0.38, 0.16), vMic.z);
    baseCol = mix(mix(micCol, medCol, isMedPebble), pebbleBody, isBigPebble);
    baseCol = mix(baseCol, siennaSwirl, cornerWarm * (1.0 - isBigPebble * 0.7));
    veilCol = mix(vec3f(0.96, 0.93, 0.87), vec3f(0.88, 0.80, 0.68), cornerWarm * 0.45);
    veilAlpha = 0.96;
    let openCell = clamp(max(max(isBigPebble, isMedPebble), isMicroHole * 0.88), 0.0, 1.0);
    phi = clamp(1.0 - openCell * 0.94, 0.03, 0.97);
    silRaw = openCell * 0.40;
    thick = 0.35 + 0.85 * isBigPebble * (1.0 - vPeb.x * 1.4) + 0.30 * isMedPebble;
    mica = 0.28;
  } else if (variant == 10u) {
    // --- VARIANT 10: Vortex Solaire (electric solar yellow-orange web over deep cobalt/cyan turbulent cells) ---
    let wA = vec2f(fbm(q * 3.2 + vec2f(1.5, 4.2)), fbm(q * 3.2 + vec2f(6.8, 2.1))) - 0.5;
    let wB = vec2f(fbm((q + wA * 0.38) * 5.4 + vec2f(3.3, 8.1)), fbm((q + wA * 0.38) * 5.4 + vec2f(9.2, 1.4))) - 0.5;
    let qs = q + wA * 0.32 + wB * 0.18;
    let vCell = voronoiCell(qs * 7.8 + vec2f(2.1, 5.3));
    let vSub = voronoiCell(qs * 15.5 + vec2f(7.4, 3.2));
    let mixSub = smoothstep(0.42, 0.68, fbm(qs * 4.0));
    let vc = select(vCell, vSub, mixSub > 0.5);
    // Deep electric blue / cobalt / bright cyan / violet cells
    let blueCore = mix(vec3f(0.02, 0.22, 0.76), vec3f(0.02, 0.88, 0.98), smoothstep(0.46, 0.06, vc.x));
    let tealAccent = mix(blueCore, vec3f(0.18, 0.96, 0.48), step(0.76, vc.z) * smoothstep(0.35, 0.05, vc.x) * 0.75);
    baseCol = mix(vec3f(0.03, 0.05, 0.22), tealAccent, smoothstep(0.04, 0.22, vc.y));
    // Fiery solar yellow -> luminous orange lacing web!
    let webHeat = fbm(qs * 3.8 + vec2f(0.4, 2.9));
    veilCol = mix(vec3f(1.0, 0.42, 0.02), vec3f(1.0, 0.90, 0.08), smoothstep(0.28, 0.72, webHeat));
    veilAlpha = 0.98;
    let webBand = 1.0 - smoothstep(0.055, 0.16, vc.y);
    let solarFlood = smoothstep(0.56, 0.80, fbm(qs * 2.6 + vec2f(4.2, 1.1)));
    phi = clamp(max(webBand, solarFlood * 0.86), 0.03, 0.97);
    silRaw = (1.0 - phi) * 0.45;
    thick = 0.38 + 0.72 * (1.0 - vc.x) + 0.25 * webBand;
    mica = 0.32;
  } else if (variant == 11u) {
    // --- VARIANT 11: Géode & Porcelaine (crisp white porcelain crackle banks + black/turquoise/coral geode river) ---
    let wG = vec2f(fbm(q * 3.0 + vec2f(2.4, 6.7)), fbm(q * 3.0 + vec2f(8.1, 1.5))) - 0.5;
    let qg = q + wG * 0.20;
    let diag = qg.x * 0.74 - qg.y * 0.67 + 0.16 * sin(qg.y * 5.2 + 0.6) + 0.10 * (fbm(qg * 6.0) - 0.5);
    let rAbs = abs(diag);
    let inHeart = 1.0 - smoothstep(0.06, 0.15, rAbs);
    let inBank = (1.0 - smoothstep(0.13, 0.24, rAbs)) * (1.0 - inHeart * 0.85);
    let coralRim = exp(-pow((rAbs - 0.255) * 24.0, 2.0)) * smoothstep(0.25, 0.75, fbm(qg * 8.5));
    let heartNoise = fbm(qg * 9.5 + vec2f(1.2, 3.8));
    let turqHeart = mix(vec3f(0.02, 0.34, 0.68), vec3f(0.06, 0.82, 0.84), smoothstep(0.28, 0.74, heartNoise));
    let porcelain = vec3f(0.96, 0.95, 0.92);
    let coralCol = mix(vec3f(0.92, 0.30, 0.20), vec3f(0.96, 0.68, 0.24), fbm(qg * 14.0));
    var riverCol = mix(porcelain, coralCol, coralRim * 0.88);
    riverCol = mix(riverCol, vec3f(0.03, 0.04, 0.05), inBank);
    riverCol = mix(riverCol, turqHeart, inHeart);
    baseCol = riverCol;
    veilCol = vec3f(0.05, 0.05, 0.06);
    veilAlpha = 0.95;
    // Branching dark capillary veins along river edge & gentle phase field
    let vCrack = voronoiEdge(qg * 11.5 + vec2f(1.7, 4.3));
    let mainCrack = 1.0 - smoothstep(0.008, 0.036, vCrack.y);
    phi = clamp(select(mainCrack * 0.75, 0.12 + 0.68 * inBank, rAbs < 0.24), 0.02, 0.96);
    silRaw = 0.18 * (1.0 - phi);
    thick = 0.30 + 0.65 * inHeart + 0.45 * inBank;
    // Encode riverbank caviar-bead zone in mica channel!
    mica = clamp(inBank * 1.1 + coralRim * 0.5 + inHeart * 0.35, 0.0, 1.0);
  }

  textureStore(phaseDst, id.xy, vec4f(phi, silRaw, thick, 0.0));
  textureStore(baseDst, id.xy, vec4f(baseCol, mica));
  textureStore(veilDst, id.xy, vec4f(veilCol, veilAlpha));
}

// What a tool leaves in one frame, from its effect in a 60 Hz frame: the same time under the hand
// must leave the same trace at any frame rate.
fn dose(share: f32) -> f32 { return 1.0 - pow(1.0 - clamp(share, 0.0, 1.0), cfg.gridCfg.x * 60.0); }
fn dosed(amount: f32) -> f32 { return amount * cfg.gridCfg.x * 60.0; }

// ============================================================================
// 2. ADVECT POUR & APPLY 6 POURING TOOLS (5.1)
// ============================================================================
@compute @workgroup_size(8, 8)
fn advectPour(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(phaseDst);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let dt = cfg.gridCfg.x;
  let t = cfg.gridCfg.y;

  // RK2 semi-Lagrangian advection by Sillage MAC velocity field.
  let v0 = paintVel(uv);
  let midUv = clamp(uv - 0.5 * dt * v0, vec2f(0.001), vec2f(0.999));
  let vMid = paintVel(midUv);
  let back = select(-dt * vMid * vec2f(dims), vec2f(0.0), isSolidAt(uv));

  var ph = sampleSharp(phaseSrc, id.xy, back);
  var bs = sampleSharp(baseSrc, id.xy, back);
  var vl = sampleSharp(veilSrc, id.xy, back);

  let toolKind = u32(cfg.buoyCfg.w + 0.5);
  let strokeCount = u32(cfg.ctrlCfg.x);
  for (var i = 0u; i < strokeCount; i++) {
    let st = strokes[i];
    let skind = u32(st.style.x + 0.5);
    let rad = max(0.018, st.force.w * 0.042);
    let d = distToSegment(uv, st.seg.xy, st.seg.zw);
    if (d < rad * 2.6) {
      let fall = exp(-(d * d) / max(rad * rad * 0.55, 1e-5));
      let str = clamp(st.style.w, 0.2, 3.0);
      if (skind == 5u) {
        // Eraser clears veil back to deep base.
        ph.x = mix(ph.x, 0.05, dose(fall * 0.6));
      } else if (toolKind == 0u) {
        // Flip Cup / Verser: concentric pigment rings + silicone oil + activator veil rim.
        let ring = 0.5 + 0.5 * sin(d / max(rad * 0.26, 1e-4) - t * 4.0);
        let paintCol = mixKubelkaMunk(st.tint.rgb, samplePalette(st.style.z / TAU + 0.25 * ring), 0.45);
        bs = vec4f(mixKubelkaMunk(bs.rgb, paintCol, dose(fall * 0.65)), max(bs.a, fall * cfg.optCfg.w));
        ph.y = clamp(ph.y + dosed(fall * (0.45 * ring) * cfg.cahnCfg.w), 0.0, 1.0);
        ph.z = clamp(ph.z + dosed(fall * 0.28 * str), 0.15, 1.5);
        ph.x = mix(ph.x, select(0.15, 0.88, ring > 0.55), dose(fall * 0.55));
      } else if (toolKind == 1u) {
        // Swipe Card / Raclette: stretches thin activator veil across deep pigments -> triggers lacing!
        let swipeFall = exp(-(d * d) / max(rad * rad * 1.4, 1e-5));
        ph.x = mix(ph.x, 0.68, dose(swipeFall * 0.48));
        ph.y = clamp(ph.y + dosed(swipeFall * 0.35 * cfg.cahnCfg.w), 0.0, 1.0);
        vl = vec4f(mix(vl.rgb, st.tint.rgb, dose(swipeFall * 0.25)), clamp(vl.a + dosed(swipeFall * 0.2), 0.0, 1.0));
        bs.a = clamp(bs.a + dosed(swipeFall * 0.35 * cfg.optCfg.w), 0.0, 1.0);
      } else if (toolKind == 2u) {
        // Torch / Chalumeau: thermal pulse bursts silicone oil into crisp micro-cells!
        let nCell = hash21(floor(uv * 110.0) + vec2f(floor(t * 4.0), 1.0));
        let pop = smoothstep(0.55, 0.92, nCell) * fall;
        ph.y = clamp(ph.y + dosed(fall * 0.55 * cfg.cahnCfg.w), 0.0, 1.0);
        ph.x = mix(ph.x, 0.02, dose(pop * 0.85));
        // A chosen colour waits under the veil: the cells that the flame opens show it.
        if (cfg.paintCfg.x > 0.5) { bs = vec4f(mixKubelkaMunk(bs.rgb, st.tint.rgb, dose(fall * 0.30)), bs.a); }
        vl.a = clamp(vl.a - dosed(pop * 0.35), 0.1, 1.0);
      } else if (toolKind == 3u) {
        // Dutch Pour / Souffle: thins veil & exposes vivid base petals outward.
        ph.z = max(0.12, ph.z - dosed(fall * 0.18));
        ph.x = mix(ph.x, 0.12, dose(fall * 0.42));
        bs = vec4f(mixKubelkaMunk(bs.rgb, st.tint.rgb, dose(fall * 0.25)), bs.a);
      } else {
        // Spin Table / Tilt: subtle pigment refresh on touch.
        bs = vec4f(mixKubelkaMunk(bs.rgb, st.tint.rgb, dose(fall * 0.30)), bs.a);
        ph.z = clamp(ph.z + dosed(fall * 0.12), 0.15, 1.5);
      }
    }
  }

  textureStore(phaseDst, id.xy, toHalf(ph));
  textureStore(baseDst, id.xy, toHalf(bs));
  textureStore(veilDst, id.xy, toHalf(vl));
}

// ============================================================================
// 3. CAHN-HILLIARD CHEMICAL POTENTIAL & CONSERVATIVE PHASE STEP (5.1)
// ============================================================================
// How much of the canvas the veil covers (80 x 50 readings). Pouring or erasing changes what it must cover.
@compute @workgroup_size(1)
fn measureVeil() {
  var sum = 0.0;
  for (var y = 0; y < 50; y++) {
    for (var x = 0; x < 80; x++) {
      sum += textureSampleLevel(phaseSrc, linSampler, (vec2f(f32(x), f32(y)) + 0.5) / vec2f(80.0, 50.0), 0.0).x;
    }
  }
  let covered = sum / 4000.0;
  if (veilShare[0] < 0.0 || cfg.ctrlCfg.x > 0.5) { veilShare[0] = covered; }
  veilShare[1] = covered;
}

@compute @workgroup_size(8, 8)
fn computeChemPot(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(phaseDst);
  if (any(id.xy >= dims)) { return; }
  let p = vec2i(id.xy);
  let maxP = vec2i(dims) - vec2i(1);
  let c = textureLoad(phaseSrc, p, 0);
  let l = textureLoad(phaseSrc, clamp(p + vec2i(-1, 0), vec2i(0), maxP), 0).x;
  let r = textureLoad(phaseSrc, clamp(p + vec2i( 1, 0), vec2i(0), maxP), 0).x;
  let t = textureLoad(phaseSrc, clamp(p + vec2i( 0,-1), vec2i(0), maxP), 0).x;
  let b = textureLoad(phaseSrc, clamp(p + vec2i( 0, 1), vec2i(0), maxP), 0).x;
  let lapPhi = (l + r + t + b - 4.0 * c.x);

  let phi = clamp(c.x, 0.0, 1.0);
  let sil = clamp(c.y, 0.0, 1.0);
  // Double-well derivative f'(phi) = phi*(phi - 1)*(2*phi - 1)
  let df = phi * (phi - 1.0) * (2.0 * phi - 1.0);
  let eps2 = cfg.cahnCfg.y;
  let mu = df - eps2 * lapPhi - 0.18 * sil * cfg.cahnCfg.w;
  textureStore(phaseDst, id.xy, vec4f(phi, sil, c.z, mu));
}

@compute @workgroup_size(8, 8)
fn stepCahnHilliard(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(phaseDst);
  if (any(id.xy >= dims)) { return; }
  let p = vec2i(id.xy);
  let maxP = vec2i(dims) - vec2i(1);
  let c = textureLoad(phaseSrc, p, 0);
  let l = textureLoad(phaseSrc, clamp(p + vec2i(-1, 0), vec2i(0), maxP), 0);
  let r = textureLoad(phaseSrc, clamp(p + vec2i( 1, 0), vec2i(0), maxP), 0);
  let t = textureLoad(phaseSrc, clamp(p + vec2i( 0,-1), vec2i(0), maxP), 0);
  let b = textureLoad(phaseSrc, clamp(p + vec2i( 0, 1), vec2i(0), maxP), 0);

  let lapMu = (l.a + r.a + t.a + b.a - 4.0 * c.a);
  let mob = cfg.cahnCfg.x * (0.45 + 1.35 * c.y);
  let dtSub = cfg.ebruCfg.w;
  // Surface tension rounds the edges and keeps them crisp; what it or the transport takes from the veil comes back
  // along the same edges, so the cells move and merge but neither side ever swallows the other.
  let edge = c.x * (1.0 - c.x);
  let tension = 0.22 * cfg.cahnCfg.z * (0.5 * (l.x + r.x + t.x + b.x - 4.0 * c.x) - 2.0 * edge * (1.0 - 2.0 * c.x));
  let refill = edge * clamp((veilShare[0] - veilShare[1]) * 60.0, -1.0, 1.0);
  let nextPhi = clamp(c.x + clamp(dtSub * (mob * lapMu + tension + refill), -0.08, 0.08), 0.0, 1.0);
  let nextSil = clamp(c.y + dtSub * 0.18 * (l.y + r.y + t.y + b.y - 4.0 * c.y), 0.0, 1.0);
  // The film of the first recipes levels itself; the crust of the lava and the skin of chrome hold their folds.
  let holds = abs(cfg.ctrlCfg.w - 4.5) < 1.0 && c.x > 0.5;
  let level = select(select(0.08, 0.32, cfg.ctrlCfg.w < 5.5), 0.02, holds);
  let nextThick = clamp(c.z + dtSub * level * (l.z + r.z + t.z + b.z - 4.0 * c.z), 0.12, 1.5);
  textureStore(phaseDst, id.xy, toHalf(vec4f(nextPhi, nextSil, nextThick, c.a)));
}

// ============================================================================
// 4. SWAY + RAYLEIGH-TAYLOR + SPIN FORCE (320x200) (5.1)
// ============================================================================
@compute @workgroup_size(8, 8)
fn computePourForce(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(phaseDst);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  if (isSolidAt(uv)) {
    textureStore(phaseDst, id.xy, vec4f(0.0));
    return;
  }

  var forceVec = vec2f(0.0);
  let pourMode = u32(cfg.gridCfg.z + 0.5);

  // Spin Table centrifugal + Coriolis force (active in both cellular & Ebru modes!).
  let omega = cfg.buoyCfg.z;
  if (abs(omega) > 0.01) {
    let q = (uv - 0.5) * ASPECT;
    let tang = vec2f(-q.y, q.x);
    forceVec += q * (omega * omega * 0.45) + tang * (omega * 0.85);
  }

  // The tray sways: slow whirls come and go, so the paint lives without ever being stirred to mud.
  // Surface tension is not a force here: it acts on the edges themselves (stepCahnHilliard).
  let q = uv * TAU;
  let t = cfg.gridCfg.y;
  forceVec += 0.10 * sin(t * 0.42) * vec2f(sin(q.x * 0.5) * cos(q.y * 0.5), -cos(q.x * 0.5) * sin(q.y * 0.5) * 1.6);
  forceVec += 0.075 * sin(t * 0.31 + 1.7) * vec2f(sin(q.x + 0.6) * cos(q.y * 0.5), -cos(q.x + 0.6) * sin(q.y * 0.5) * 3.2);

  // Gravity Tilt buoyancy (Rayleigh-Taylor density contrast between veil & base).
  let tilt = cfg.buoyCfg.xy;
  if (pourMode == 0u) {
    let c = textureSampleLevel(phaseSrc, linSampler, uv, 0.0);
    let densityContrast = (c.x - 0.5) * 1.4 + 0.6 * c.y;
    forceVec += tilt * (0.9 + densityContrast) * 1.8;
  } else {
    forceVec += tilt * 1.4;
  }

  // Dutch Pour radial blow from active strokes when toolKind == 3
  let toolKind = u32(cfg.buoyCfg.w + 0.5);
  if (toolKind == 3u) {
    let strokeCount = u32(cfg.ctrlCfg.x);
    for (var i = 0u; i < strokeCount; i++) {
      let st = strokes[i];
      let dVec = (uv - st.seg.zw) * ASPECT;
      let dist = length(dVec);
      let rad = max(0.04, st.force.w * 0.075);
      if (dist > 1e-4 && dist < rad * 3.0) {
        let w = exp(-(dist * dist) / (rad * rad)) * clamp(st.style.w, 0.3, 3.0);
        forceVec += (dVec / dist) * (w * 2.4);
      }
    }
  }

  // Soft radial tanh saturation guarantees bounded kinetic energy.
  let mag = length(forceVec);
  let clamped = select(vec2f(0.0), forceVec * (tanh(mag * 0.55) / max(mag * 0.55, 1e-5)), mag > 1e-5);
  textureStore(phaseDst, id.xy, vec4f(clamped, 0.0, 0.0));
}

// ============================================================================
// 5. 2.5D PHYSICAL HEIGHT & 8-DIR AO RECONSTRUCTION (5.2)
// ============================================================================
fn evalPourHeightAt(uv: vec2f, texel: vec2f) -> f32 {
  // Four readings between the cells: their mean and their slope do not depend on the direction of the edge.
  let o = 0.5 * texel;
  let a = textureSampleLevel(phaseSrc, linSampler, uv - o, 0.0);
  let b = textureSampleLevel(phaseSrc, linSampler, uv + vec2f(o.x, -o.y), 0.0);
  let d = textureSampleLevel(phaseSrc, linSampler, uv + vec2f(-o.x, o.y), 0.0);
  let e = textureSampleLevel(phaseSrc, linSampler, uv + o, 0.0);
  let c = 0.25 * (a + b + d + e);
  let gradMag = length(vec2f(b.x + e.x - a.x - d.x, d.x + e.x - a.x - b.x));
  // Capillary ridge crest on phase walls + domed meniscus inside open cells + film thickness.
  let ridge = smoothstep(0.03, 0.35, gradMag) * 0.42;
  let wall = smoothstep(0.25, 0.78, c.x) * 0.48;
  let meniscus = (1.0 - c.x) * (0.18 + 0.22 * smoothstep(0.0, 0.65, c.z));
  return wall + ridge + meniscus;
}

@compute @workgroup_size(8, 8)
fn buildPourHeight(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(phaseDst);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let texel = 1.0 / vec2f(dims);

  let hC = evalPourHeightAt(uv, texel);
  let hA = evalPourHeightAt(uv - texel, texel);
  let hB = evalPourHeightAt(uv + vec2f(texel.x, -texel.y), texel);
  let hD = evalPourHeightAt(uv + vec2f(-texel.x, texel.y), texel);
  let hE = evalPourHeightAt(uv + texel, texel);

  let slope = 7.5 * max(cfg.optCfg.z, 0.05);
  let gx = 0.5 * (hB + hE - hA - hD) * slope;
  let gy = 0.5 * (hD + hE - hA - hB) * slope;

  // 8-direction radial local ambient occlusion around alveoli crests.
  var occ = 0.0;
  var tilt = vec2f(0.0); // slope of the film itself, read on a wide ring: the grain of the grid must not show in the varnish
  for (var k = 0; k < 8; k++) {
    let a = f32(k) * (TAU / 8.0);
    let off = vec2f(cos(a), sin(a)) * texel * 3.5;
    let hN = evalPourHeightAt(clamp(uv + off, vec2f(0.0), vec2f(1.0)), texel);
    occ += clamp((hN - hC) * 2.4, 0.0, 1.0);
    tilt += vec2f(cos(a), sin(a)) * (textureSampleLevel(phaseSrc, linSampler, uv + off, 0.0).z + textureSampleLevel(phaseSrc, linSampler, uv + 2.0 * off, 0.0).z);
  }
  let ao = clamp(1.0 - (occ / 8.0) * 1.45, 0.18, 1.0);
  // The first six recipes show how thick the film is, on the veil too: a sheet of paint is never flat.
  let film = select(0.0, 0.016 * slope, cfg.ctrlCfg.w < 5.5) * tilt;
  textureStore(phaseDst, id.xy, vec4f(hC, gx + film.x, gy + film.y, ao));
}

// ============================================================================
// 6. EBRU DIFFUSION-FREE REFERENCE MAP (rg32float) (5.3)
// ============================================================================
@compute @workgroup_size(8, 8)
fn seedEbruPsi(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(psiDst);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  if (cfg.gridCfg.z > 2.5) { textureStore(psiDst, id.xy, vec4f(0.0)); return; }
  // Apply pre-seeded analytical area-preserving marbling drops onto identity coordinates!
  var psi = uv;
  let nDrops = min(u32(cfg.ctrlCfg.z + 0.5), 128u);
  for (var k = 0u; k < nDrops; k++) {
    let dr = ebruDrops[k];
    let diff = (psi - dr.xy) * ASPECT;
    let d2 = dot(diff, diff);
    let r2 = dr.z * dr.z;
    if (d2 > r2) {
      let scale = sqrt(max(1.0 - r2 / d2, 0.0));
      psi = dr.xy + (diff * scale) / ASPECT;
    }
  }
  textureStore(psiDst, id.xy, vec4f(psi, 0.0, 0.0));
}

// Slow fall of a thick paint: each column has its own speed and wide eddies bend them. Every term is a wave that runs
// across its own direction, so the paint is never squeezed.
const SHEET: f32 = 1.16; // the map goes past the canvas, so that its borders are never seen
fn creepSpeed() -> f32 { return 0.050 * max(1.0 + cfg.buoyCfg.y, 0.0); }
fn creep(uv: vec2f) -> vec2f {
  let p = uv * ASPECT;
  let t = cfg.gridCfg.y;
  let waves = array<vec4f, 5>( // direction and fineness, strength, pace
    vec4f(5.3, 0.4, 0.36, 0.05), vec4f(11.7, 1.9, 0.10, -0.09), vec4f(3.3, 4.6, 0.24, 0.11),
    vec4f(-4.9, 3.7, 0.21, -0.13), vec4f(8.3, 6.9, 0.06, 0.17));
  var v = vec2f(cfg.buoyCfg.x * 0.8, 1.0);
  for (var i = 0; i < 5; i++) {
    let w = waves[i];
    v += w.z * vec2f(-w.y, w.x) / length(w.xy) * cos(dot(w.xy, p) + f32(i) * 2.4 + w.w * t);
  }
  return v * creepSpeed() / vec2f(1.6, 1.0) + sampleVel(uv);
}
fn slideAt(uv: vec2f) -> vec2f {
  let last = vec2i(textureDimensions(psiSrc)) - vec2i(1);
  let at = clamp((uv - 0.5) / SHEET + 0.5, vec2f(0.0), vec2f(1.0)) * vec2f(textureDimensions(psiSrc)) - 0.5;
  let i = clamp(vec2i(floor(at)), vec2i(0), last);
  let j = min(i + vec2i(1), last);
  let f = clamp(at - vec2f(i), vec2f(0.0), vec2f(1.0));
  let slid = mix(mix(textureLoad(psiSrc, i, 0).xy, textureLoad(psiSrc, vec2i(j.x, i.y), 0).xy, f.x),
                 mix(textureLoad(psiSrc, vec2i(i.x, j.y), 0).xy, textureLoad(psiSrc, j, 0).xy, f.x), f.y);
  // No shift on the edge where the paint enters: without this the first row, crossed in many small steps, drifts for ever.
  return slid * clamp(at.y * 2.0 + 1.0, 0.0, 1.0);
}

// A chosen colour (modes 1 to 3). The brush lays it as a marbler does: the drop grows while the hand stays, and pushes
// the other colours aside without covering them. Gives where the paint of this point was before, and the colour laid on it.
struct Laid { uv: vec2f, tint: vec4f }
fn layColour(uv: vec2f) -> Laid {
  var out = Laid(uv, vec4f(0.0));
  if (cfg.paintCfg.x < 0.5) { return out; }
  for (var i = 0u; i < u32(cfg.ctrlCfg.x); i++) {
    let st = strokes[i];
    if (st.style.x > 0.5) { continue; }
    let grown = st.force.w * 0.042 * sqrt(0.055 * cfg.gridCfg.x * 60.0);
    let ba = (st.seg.zw - st.seg.xy) * ASPECT;
    let along = clamp(dot((out.uv - st.seg.xy) * ASPECT, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
    let heart = mix(st.seg.xy, st.seg.zw, along);
    let away = (out.uv - heart) * ASPECT;
    let far = dot(away, away);
    if (far <= grown * grown) { out.tint = vec4f(st.tint.rgb, 1.0); }
    else { out.uv = heart + away * sqrt(1.0 - grown * grown / far) / ASPECT; }
  }
  return out;
}

// The chosen colour, carried by the same flow as the paint around it: colour times cover, cover.
@compute @workgroup_size(8, 8)
fn carryColour(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(baseDst);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let dt = cfg.gridCfg.x;
  let flowing = cfg.gridCfg.z > 2.5;
  let soaks = cfg.gridCfg.z > 1.5 && !flowing; // Turing ink: the colour goes into the ink, it pushes nothing
  var laid = Laid(uv, vec4f(0.0));
  if (!soaks) { laid = layColour(uv); }
  let here = laid.uv;
  var back = here;
  if (!isSolidAt(uv)) {
    if (flowing) { back = here - dt * creep(here - 0.5 * dt * creep(here)); }
    else { back = here - dt * sampleVel(here - 0.5 * dt * sampleVel(here)); }
  }
  var paint = sampleSharp(baseSrc, id.xy, (back - uv) * vec2f(dims));
  if (cfg.paintCfg.z > 0.5 || (flowing && back.y < 0.0)) { paint = vec4f(0.0); }
  if (laid.tint.a > 0.0) {
    paint = laid.tint;
    // Thick paint is never even: its shades stretch into streaks with the flow.
    if (flowing) { paint = vec4f(paint.rgb * (0.50 + 0.92 * fbm(uv * ASPECT * 34.0 + vec2f(0.0, cfg.gridCfg.y * 2.6))), 1.0); }
  }
  for (var i = 0u; i < u32(cfg.ctrlCfg.x); i++) {
    let st = strokes[i];
    let rubs = u32(st.style.x + 0.5) == 5u;
    if (!rubs && !(soaks && cfg.paintCfg.x > 0.5 && st.style.x < 0.5)) { continue; }
    let rad = max(0.018, st.force.w * 0.042);
    let d = distToSegment(uv, st.seg.xy, st.seg.zw);
    let fall = exp(-(d * d) / (rad * rad * 0.55));
    if (rubs) { paint *= 1.0 - dose(fall * 0.6); }
    else { paint = mix(paint, vec4f(st.tint.rgb, 1.0), dose(fall * 0.5)); }
  }
  textureStore(baseDst, id.xy, toHalf(paint));
}

@compute @workgroup_size(8, 8)
fn advectEbruPsi(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(psiDst);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let dt = cfg.gridCfg.x;

  if (cfg.gridCfg.z > 2.5) {
    // Flowing paint: the map holds how far the paint has slid from a sheet that comes down at an even speed. Fresh
    // paint enters by the top without any shift, so the streaks never wear out.
    let laid = layColour((uv - 0.5) * SHEET + 0.5);
    let here = laid.uv;
    // Paint that has just been laid is new: its flakes and its bubbles too, instead of being drawn out from one point.
    if (laid.tint.a > 0.0) { textureStore(psiDst, id.xy, vec4f(0.0)); return; }
    let half = here - 0.5 * dt * creep(here);
    let back = select(here - dt * creep(half), here, isSolidAt(here));
    let slid = select(slideAt(back), vec2f(0.0), back.y < 0.5 - 0.5 * SHEET);
    textureStore(psiDst, id.xy, vec4f(slid + back - ((uv - 0.5) * SHEET + 0.5) + vec2f(0.0, dt * creepSpeed()), 0.0, 0.0));
    return;
  }

  // RK2 advection of 32-bit material coordinates psi(x, t) -> zero color diffusion!
  let here = layColour(uv).uv;
  let v0 = sampleVel(here);
  let midUv = clamp(here - 0.5 * dt * v0, vec2f(0.001), vec2f(0.999));
  let vMid = sampleVel(midUv);
  let backUv = select(clamp(here - dt * vMid, vec2f(0.001), vec2f(0.999)), here, isSolidAt(uv));

  // Manual bilinear fetch on non-filterable rg32float texture!
  let fPos = backUv * vec2f(dims) - 0.5;
  let i0 = clamp(vec2i(floor(fPos)), vec2i(0), vec2i(dims) - vec2i(1));
  let i1 = min(i0 + vec2i(1), vec2i(dims) - vec2i(1));
  let fr = clamp(fPos - vec2f(i0), vec2f(0.0), vec2f(1.0));
  let p00 = textureLoad(psiSrc, i0, 0).xy;
  let p10 = textureLoad(psiSrc, vec2i(i1.x, i0.y), 0).xy;
  let p01 = textureLoad(psiSrc, vec2i(i0.x, i1.y), 0).xy;
  let p11 = textureLoad(psiSrc, i1, 0).xy;
  let psi = mix(mix(p00, p10, fr.x), mix(p01, p11, fr.x), fr.y);

  textureStore(psiDst, id.xy, vec4f(psi, 0.0, 0.0));
}

// ============================================================================
// 7. FULLSCREEN 2.5D PBR RENDER (Cellular / Ebru / Turing Ink Bridge) (5.2–5.4)
// ============================================================================
// Four places of a pixel, on a turned grid: no two of them share a row or a column.
const SPOTS = array<vec2f, 4>(vec2f(-0.125, -0.375), vec2f(0.375, -0.125), vec2f(0.125, 0.375), vec2f(-0.375, 0.125));

struct VSOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn vertPour(@builtin(vertex_index) idx: u32) -> VSOut {
  let pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  let p = pts[idx];
  return VSOut(vec4f(p, 0.0, 1.0), vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5));
}

fn syntheticStudioEnv(rDir: vec3f) -> vec3f {
  let up = clamp(rDir.z * 0.5 + 0.5, 0.0, 1.0);
  let softbox = smoothstep(0.58, 0.96, rDir.z) * 1.45;
  let horizon = exp(-abs(rDir.y) * 5.0) * 0.55;
  let rimL = pow(max(dot(rDir, normalize(vec3f(-0.75, -0.35, 0.55))), 0.0), 6.0) * 0.85;
  let rimR = pow(max(dot(rDir, normalize(vec3f( 0.72,  0.42, 0.55))), 0.0), 6.0) * 0.85;
  let colA = samplePalette(0.28);
  let colB = samplePalette(0.68);
  return vec3f(0.10, 0.11, 0.14) * up + vec3f(1.0, 0.98, 0.95) * (softbox + horizon) + colA * rimL + colB * rimR;
}

fn ggxSpec(n: vec3f, l: vec3f, v: vec3f, rough: f32) -> f32 {
  let h = normalize(l + v);
  let ndh = max(dot(n, h), 0.0);
  let a = max(rough * rough, 0.002);
  let a2 = a * a;
  let denom = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * denom * denom + 1e-5);
}

// The lamp seen in the varnish: a soft studio light, brighter at its heart, and the faint halo of a varnish that is never perfect.
// turn: how much the surface turns across one pixel. The image of the lamp then spreads, and fades as much.
fn lampImage(n: vec3f, l: vec3f, uv: vec2f, turn: f32) -> f32 {
  let h = normalize(l + vec3f(0.0, 0.0, 1.0));
  // A liquid at rest still breathes: slow swells of a few hundredths bend the lamp, which would otherwise be a white label.
  let q = uv * ASPECT;
  let t = cfg.gridCfg.y;
  let swell = 0.013 * vec2f(sin(q.y * 31.0 + 2.0 * sin(q.x * 9.0) + t * 0.5) + sin(q.x * 47.0 + q.y * 19.0 - t * 0.37), sin(q.x * 27.0 + 2.0 * sin(q.y * 11.0) - t * 0.43) + sin(q.y * 53.0 - q.x * 23.0 + t * 0.31));
  let off = h.xy / h.z - n.xy / max(n.z, 0.2) + swell;
  let side = length(vec2f(off.x * 0.94 + off.y * 0.34, (off.y * 0.94 - off.x * 0.34) * 1.5));
  let size = 0.032;
  let share = size / (size + turn);
  let heart = 1.0 - smoothstep(size * 0.45 - turn, size * 1.35 + turn, side);
  return heart * share * share + 0.06 / (1.0 + dot(off, off) * 260.0);
}

// Where the paint of this point comes from, through a cubic curve (B-spline): the map cannot be filtered by the sampler.
fn curvePsi(uv: vec2f) -> vec2f {
  let last = vec2i(textureDimensions(psiSrc)) - vec2i(1);
  let at = clamp(uv, vec2f(0.0), vec2f(1.0)) * vec2f(last + vec2i(1)) - 0.5;
  let f = fract(at);
  let home = vec2i(floor(at));
  let g = 1.0 - f;
  let w = array<vec2f, 4>(g * g * g / 6.0, (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0, (4.0 - 6.0 * g * g + 3.0 * g * g * g) / 6.0, f * f * f / 6.0);
  var sum = vec2f(0.0);
  for (var y = 0; y < 4; y++) {
    for (var x = 0; x < 4; x++) {
      sum += w[x].x * w[y].y * textureLoad(psiSrc, clamp(home + vec2i(x - 1, y - 1), vec2i(0), last), 0).xy;
    }
  }
  return sum;
}

fn evalEbruStrata(psi: vec2f, aaBase: f32) -> vec3f {
  // Concentric high-frequency Turkish marbling rings evaluated analytically in material space!
  let nDrops = min(u32(cfg.ctrlCfg.z + 0.5), 128u);
  let q = (psi - 0.5) * ASPECT;
  let baseWave = fract(length(q) * 4.5 + 0.35 * sin(q.x * 9.0) * cos(q.y * 9.0));
  var col = samplePalette(baseWave);
  // Evaluate sharp analytical concentric bands around each drop center.
  let aa = max(aaBase * 1.25, 0.0014);
  for (var k = 0u; k < nDrops; k++) {
    let dr = ebruDrops[k];
    let dist = length((psi - dr.xy) * ASPECT);
    let inside = 1.0 - smoothstep(dr.z - aa, dr.z + aa, dist);
    // Each ring ends on a clear edge, one pixel wide.
    let turn = fract((dist / max(dr.z, 0.01)) * 3.0);
    let ringBand = turn - smoothstep(1.0 - min(6.0 * aa / max(dr.z, 0.01), 0.9), 1.0, turn);
    let dropCol = samplePalette(dr.w + 0.12 * ringBand);
    col = mix(col, dropCol, inside);
  }
  return col;
}

// Flowing paint, filmed from very close (mode 3). Where the paint of this point was poured, in heights of the canvas.
fn pouredAt(uv: vec2f) -> vec2f {
  return (uv + slideAt(uv) - vec2f(0.0, cfg.ebruCfg.x)) * ASPECT;
}
// The colour laid by the brush at this point, and how much of the point it covers. Its edge is one pixel wide.
fn colourAt(uv: vec2f) -> vec4f {
  let paint = sampleSmooth(baseSrc, uv);
  return vec4f(paint.rgb / max(paint.a, 1e-3), paint.a);
}
// Layers of paint: long streaks, bent twice, from the darkest colour (0) to the brightest (1).
// The two bends (layerBend) change slowly; the streaks along them (layerAt) are fine.
fn layerBend(q: vec2f) -> vec2f {
  let wide = vec2f(fbm(q * vec2f(1.7, 0.6) + 11.3), fbm(q * vec2f(1.7, 0.6) + 47.9)) - 0.5;
  let a = q + wide * vec2f(0.62, 1.1);
  let fine = vec2f(fbm(a * vec2f(6.0, 1.9) + 5.1), fbm(a * vec2f(6.0, 1.9) + 83.7)) - 0.5;
  return wide * vec2f(0.62, 1.1) + fine * vec2f(0.13, 0.42);
}
fn layerBody(b: vec2f) -> f32 {
  return fbm(vec2f(b.x * 3.4, b.y * 0.62) + 29.0);
}
fn layerAtFine(b: vec2f, body: f32) -> f32 {
  let hairs = fbm(vec2f(b.x * 21.0, b.y * 1.9) + 61.0);
  let frayed = fbm(vec2f(b.x * 64.0, b.y * 9.0) + 17.0);
  // Black paint that seeps between the layers in thin torn threads.
  let seep = smoothstep(0.53, 0.66, fbm(vec2f(b.x * 11.0, b.y * 2.1) + 133.0) + 0.16 * (frayed - 0.5));
  let layer = (body - 0.47) * 2.1 + 0.44 + (hairs - 0.47) * 0.52 + (frayed - 0.47) * 0.15;
  return clamp(layer, 0.0, 1.0) * (1.0 - 0.72 * seep);
}
// Nearest speck of a loose grid carried by the paint. xy: way to its centre on the canvas (heights), z: its number, w: its size.
fn nearestSpeck(uv: vec2f, q: vec2f, inverse: mat2x2f, pitch: f32, share: f32, smallest: f32, largest: f32) -> vec4f {
  var best = vec4f(1.0, 1.0, 0.0, 0.0);
  if (share <= 0.0) { return best; }
  var closest2 = 1e6;
  let home = floor(q / pitch);
  let maxShare = share * 1.85;
  let minShare = share * 0.25;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let c = home + vec2f(f32(x), f32(y));
      let luck = hash21(c * 1.31 + 17.0);
      if (luck > maxShare) { continue; }
      // Bubbles and flakes gather along a few streaks.
      if (luck > minShare) {
        let crowd = smoothstep(0.42, 0.68, valueNoise(vec2f(c.x * pitch * 5.5, c.y * pitch * 1.1) + 7.0));
        if (luck > share * (0.25 + 1.6 * crowd)) { continue; }
      }
      let r = hash22(c + 3.7);
      let spot = (c + 0.5 + 0.7 * (r - 0.5)) * pitch;
      var way = inverse * (spot - q);
      // The paint around is bent: aim twice again, so that a bubble stays round.
      let size = mix(smallest, largest, pow(hash21(c + 91.0), 3.0));
      let size2 = size * size;
      if (largest > 0.004) {
        if (dot(way, way) > 16.0 * size2) { continue; }
        for (var k = 0; k < 3; k++) { way += clamp(inverse * (spot - pouredAt(uv + way / ASPECT)), vec2f(-0.03), vec2f(0.03)); }
        let err = inverse * (spot - pouredAt(uv + way / ASPECT));
        if (dot(err, err) > 0.0036 * size2) { continue; }
      }
      let d2 = dot(way, way) / size2;
      if (d2 < closest2) { closest2 = d2; best = vec4f(way, luck / max(share, 0.01), size); }
    }
  }
  return best;
}
// Two even random numbers for a cell, without the rows that a sine or a fraction leaves on a fine grain.
fn cellRandom(c: vec2f) -> vec2f {
  var h = vec2u(bitcast<u32>(i32(c.x)), bitcast<u32>(i32(c.y)));
  h = h * 1664525u + 1013904223u;
  h.x += h.y * 1664525u; h.y += h.x * 1664525u;
  h = h ^ (h >> vec2u(16u));
  h.x += h.y * 1664525u; h.y += h.x * 1664525u;
  h = h ^ (h >> vec2u(16u));
  return vec2f(h & vec2u(65535u)) / 65535.0;
}
// Copper, bronze and slate in streaks, with veins of the two last colours of the palette.
fn metalVeins(q: vec2f) -> vec2f {
  let bend = fbm(q * vec2f(3.0, 1.0) + 90.0) - 0.47;
  let torn = fbm(q * vec2f(46.0, 9.0) + 23.0) - 0.47;
  return vec2f(fbm(vec2f(q.x * 5.2 + 3.4 * bend, q.y * 0.55) + 151.0) + 0.16 * torn,
    fbm(vec2f(q.x * 2.7 + 2.0 * bend, q.y * 0.8) + 307.0) + 0.22 * torn);
}
fn metalPaint(q: vec2f, layer: f32, veins: vec2f) -> vec3f {
  var paint = samplePalette(clamp(layer, 0.0, 1.0) * 0.64);
  let worn = 0.55 + 0.75 * valueNoise(q * vec2f(75.0, 5.0) + 8.0);
  paint = mix(paint, cfg.colors[7].rgb * worn, 0.80 * smoothstep(0.615, 0.640, veins.y));
  return mix(paint, cfg.colors[6].rgb * worn, 0.90 * smoothstep(0.024, 0.014, abs(veins.x - 0.575)));
}
// Change of a value across the pixel, from its four readings.
fn acrossPixel(read: vec4f) -> vec2f {
  return (read.x * SPOTS[0] + read.y * SPOTS[1] + read.z * SPOTS[2] + read.w * SPOTS[3]) / 0.3125;
}
// Streaks and folds pack tighter than the pixels, and one reading of them leaves dots: the paint is read four times in each
// one, and its relief comes from these readings. Bubbles and flakes are looked for once.
@fragment
fn fragFlow(s: VSOut) -> @location(0) vec4f {
  let uv = clamp(mapViewUv(s.uv), vec2f(0.0), vec2f(1.0));
  let light = normalize(vec3f((mapViewUv(cfg.optCfg.xy) - uv) * ASPECT + vec2f(-0.2, -0.45), 0.7));
  let q = pouredAt(uv);
  let e = 0.004;
  let qx = (pouredAt(uv + vec2f(e / 1.6, 0.0)) - pouredAt(uv - vec2f(e / 1.6, 0.0))) / (2.0 * e);
  let qy = (pouredAt(uv + vec2f(0.0, e)) - pouredAt(uv - vec2f(0.0, e))) / (2.0 * e);
  let there = mat2x2f(qx, qy);
  let det = max(abs(determinant(there)), 0.15) * select(-1.0, 1.0, determinant(there) >= 0.0);
  let inverse = mat2x2f(vec2f(qy.y, -qx.y), vec2f(-qy.x, qx.x)) * (1.0 / det);
  let pixel = length(dpdy(s.uv * vec2f(cfg.viewCfg.x, 1.0))) * 1.0;

  // Air bubbles: glass beads that show the paint upside down.
  let gain = cfg.ebruCfg.y;
  let big = nearestSpeck(uv, q, inverse, 0.17, 0.36 * gain, 0.006, 0.027);
  let useBig = big.w > 0.0 && dot(big.xy, big.xy) < 1.8225 * big.w * big.w;
  var bead = big;
  if (!useBig) {
    bead = nearestSpeck(uv, q, inverse, 0.042, 0.42 * gain, 0.0016, 0.0066);
  }
  let away = -bead.xy / max(bead.w, 1e-4);
  let radius = select(9.0, length(away), bead.w > 0.0);
  let inside = 1.0 - smoothstep(1.0 - 1.5 * pixel / max(bead.w, 1e-4), 1.0, radius);

  // The chosen colour, with the streaks that it carries. A bead shows it upside down too.
  let own = colourAt(uv + inside * (bead.xy - away * bead.w * (0.9 + 1.4 * radius * radius)) / ASPECT);
  let ownEdge = clamp(fwidth(own.a) * 0.7, 0.02, 0.5);
  let covered = cfg.paintCfg.y * smoothstep(0.5 - ownEdge, 0.5 + ownEdge, own.a);
  // No relief on the seam between the laid colour and the rest, where the streaks jump, nor under a bead.
  let seam = 1.0 - cfg.paintCfg.y * smoothstep(0.02, 0.25, own.a * (1.0 - own.a));
  let streak = 0.55 * log(dot(own.rgb, vec3f(0.24, 0.57, 0.19)) + 0.02);
  let ownSlope = vec2f(dpdx(streak), dpdy(streak));
  let still = (1.0 - inside) * seam;
  let metal = cfg.gridCfg.w > 0.5 && cfg.gridCfg.w < 1.5;
  let across = mat2x2f(dpdx(q), dpdy(q));
  let tight = max(max(length(there[0]), length(there[1])) * pixel, max(length(across[0]), length(across[1])));
  var at: array<vec2f, 4>;
  var layer: vec4f;
  var hairs: vec4f;
  var folds: vec4f;
  // What changes slowly is computed once, in the middle of the pixel, and prolonged in a straight line to the four places.
  // Not across the rim of a bead, where the paint jumps. High-frequency waves and threads stay at all four sub-pixel spots.
  let whole = select(0.0, 1.0, fwidth(inside) == 0.0);
  let packed = clamp(length(there[1]) - 1.0, 0.0, 2.0);
  let shape = select(vec4f(1.0, 1.0, 0.0, 0.0), vec4f(1.5, 1.25, 40.0, 40.0), metal);
  let middle = q + inside * (there * bead.xy) * (1.9 + 1.4 * radius * radius);
  let middleLayer = middle * shape.xy + shape.zw;
  let layerWarp = layerBend(middleLayer);
  let warpX = dpdx(layerWarp) * whole;
  let warpY = dpdy(layerWarp) * whole;
  let bodyMid = layerBody(middleLayer + layerWarp);
  let bodyX = dpdx(bodyMid) * whole;
  let bodyY = dpdy(bodyMid) * whole;
  var veins = vec2f(0.0);
  var foldZone = 0.0;
  var foldBend = vec2f(0.0);
  var foldMix = 0.0;
  var foldAmp = 0.0;
  if (metal) {
    veins = metalVeins(middle);
    foldZone = smoothstep(0.47, 0.62, fbm(middle * vec2f(1.35, 0.95) + 211.0) + 0.10 * packed);
    if (foldZone > 0.0) {
      foldBend = vec2f(fbm(middle * vec2f(2.6, 2.2) + 7.0), fbm(middle * vec2f(2.6, 2.2) + 57.0)) - 0.47;
      foldMix = smoothstep(0.40, 0.58, valueNoise(middle * vec2f(3.7, 3.1) + 19.0));
      foldAmp = 0.55 + 0.6 * valueNoise(middle * 9.0 + 3.0);
    }
  }
  let veinX = dpdx(veins) * whole;
  let veinY = dpdy(veins) * whole;
  let foldZoneX = dpdx(foldZone) * whole;
  let foldZoneY = dpdy(foldZone) * whole;
  let foldWhole = whole * select(0.0, 1.0, fwidth(step(1e-5, foldZone)) == 0.0);
  let foldBendX = dpdx(foldBend) * foldWhole;
  let foldBendY = dpdy(foldBend) * foldWhole;
  // Their own slope counts too: the relief is the change of the folds across the pixel.
  let foldShape = vec2f(foldMix, foldAmp);
  let foldShapeX = dpdx(foldShape) * foldWhole;
  let foldShapeY = dpdy(foldShape) * foldWhole;
  let foldSoft = 0.018 + pow(tight * 70.0, 2.0);
  let foldSoftOff = 0.75 * sqrt(foldSoft);
  for (var k = 0; k < 4; k++) {
    at[k] = q + across * SPOTS[k];
    if (inside > 0.0) {
      let way = bead.xy - SPOTS[k] * pixel;
      at[k] += there * way * (1.9 + 1.4 * dot(way, way) / (bead.w * bead.w));
    }
    let bodyK = bodyMid + SPOTS[k].x * bodyX + SPOTS[k].y * bodyY;
    layer[k] = layerAtFine(at[k] * shape.xy + shape.zw + layerWarp + SPOTS[k].x * warpX + SPOTS[k].y * warpY, bodyK);
    if (metal) {
      hairs[k] = valueNoise(at[k] * vec2f(170.0, 34.0));
      let fz = max(foldZone + SPOTS[k].x * foldZoneX + SPOTS[k].y * foldZoneY, 0.0);
      if (fz > 0.0) {
        let fb = foldBend + SPOTS[k].x * foldBendX + SPOTS[k].y * foldBendY;
        let fw = at[k] + fb * vec2f(0.30, 0.24);
        let waves = sin(vec2f(fw.y * 44.0 + 9.0 * fb.x + 2.4 * sin(fw.x * 5.0), fw.y * 33.0 + fw.x * 23.0 + 7.0 * fb.y));
        let ridges = sqrt(waves * waves + foldSoft) - foldSoftOff;
        let fs = foldShape + SPOTS[k].x * foldShapeX + SPOTS[k].y * foldShapeY;
        folds[k] = fz * mix(ridges.x, ridges.y, fs.x) * fs.y;
      } else {
        folds[k] = 0.0;
      }
    }
  }
  // The surface is wet and almost flat.
  let layerSlope = acrossPixel(layer);
  let slope = mix(layerSlope, ownSlope, covered) / max(pixel, 1e-5) * still;
  let bend = mat2x2f(dpdx(slope), dpdy(slope)) * 2.0;
  // A metal has more relief: its folds, then its layers and streaks, which lose theirs where the flow packs them below the size of a pixel.
  let crowd = 6.0 * (abs(layerSlope.x) + abs(layerSlope.y));
  let keep = 1.0 - smoothstep(vec2f(0.25), vec2f(1.0), vec2f(crowd * 2.0, (abs(across[0].x) + abs(across[1].x)) * 170.0));
  let climb = mix(acrossPixel(folds * 0.0105 + layer * (0.0045 * keep.x) + hairs * (0.0009 * keep.y)), ownSlope * 0.011, covered);
  let rise = clamp(climb / max(pixel, 1e-5) * cfg.optCfg.z, vec2f(-2.2), vec2f(2.2)) * still;
  // On a fold thinner than a pixel, the slope turns from one pixel to the next: each reading takes its share of the turn.
  let turning = mat2x2f(dpdx(rise), dpdy(rise)) * 2.0;
  let between = normalize(light + vec3f(0.0, 0.0, 1.0));
  let edge = clamp(crowd * 0.8, 0.03, 0.5);
  var col = vec3f(0.0);
  var paint = vec3f(0.0);
  for (var k = 0; k < 4; k++) {
    // Flat layers with a clear edge, over a slow change of shade.
    let p = at[k];
    let steps = layer[k] * 6.0;
    let flat = (floor(steps) + smoothstep(0.5 - edge, 0.5 + edge, fract(steps))) / 6.0;
    if (!metal) {
      let plain = samplePalette(clamp(mix(layer[k], flat, 0.72), 0.0, 1.0) * 0.67) * (0.80 + 0.40 * valueNoise(p * vec2f(90.0, 11.0)));
      let n = normalize(vec3f(-(slope + bend * SPOTS[k]) * 0.028 * cfg.optCfg.z, 1.0));
      let shine = pow(max(dot(reflect(vec3f(0.0, 0.0, -1.0), n), light), 0.0), 34.0);
      let seen = mix(plain, own.rgb, covered);
      paint += 0.25 * seen;
      col += 0.25 * (seen * (0.62 + 0.52 * max(dot(n, light), 0.0)) + vec3f(1.0, 0.95, 0.92) * shine * 0.10);
      continue;
    }
    let shade = mix(layer[k], flat, 0.62 * (1.0 - smoothstep(0.25, 0.8, crowd))) + 0.16 * (valueNoise(p * vec2f(130.0, 7.0)) - 0.5);
    let plain = mix(metalPaint(p, shade, veins + SPOTS[k].x * veinX + SPOTS[k].y * veinY), own.rgb, covered);
    paint += 0.25 * plain;
    // Mica: a grain of tiny mirrors, each a little tilted, that shimmer when the light comes over them.
    let leaf = mat2x2f(0.8, 0.6, -0.6, 0.8) * p * 520.0;
    let grain = mix(cellRandom(floor(leaf)), cellRandom(floor(leaf * 0.41 + 0.3)), 0.35);
    let skin = normalize(vec3f(-rise - turning * SPOTS[k], 1.0));
    let sheen = pow(max(dot(skin, between), 0.0), 9.0);
    let mirror = normalize(skin + vec3f(grain - 0.5, 0.0) * 0.85);
    let spark = pow(max(dot(mirror, between), 0.0), 42.0);
    let valley = mix(1.0, 0.45 + 0.55 * smoothstep(0.0, 0.30, folds[k]), smoothstep(0.02, 0.10, folds[k]) * (1.0 - covered));
    col += 0.25 * (plain * (0.20 + 0.55 * max(dot(skin, light), 0.0) + 0.55 * sheen) * valley
        + mix(plain, vec3f(1.0, 0.90, 0.78), 0.45) * spark * 0.62 * min(cfg.optCfg.w, 1.0) * (1.0 - 0.7 * covered));
  }

  // Silver flakes, each turned its own way: they light up one after the other as the paint slides.
  let glitterMask = (1.0 - inside) * cfg.optCfg.w * seam * (1.0 - covered);
  if (glitterMask > 1e-4) {
    let dust = nearestSpeck(uv, q, inverse, 0.0105, 0.30, 0.0005, 0.0011);
    let flake = nearestSpeck(uv, q, inverse, 0.034, 0.32, 0.0009, 0.0026);
    let turn = pow(0.5 + 0.5 * cos(vec2f(dust.z, flake.z) * 40.0 + cfg.gridCfg.y * vec2f(0.9, 0.6) + uv.y * 9.0), vec2f(5.0));
    // Where the flow crushes them, their edge widens and they fade, or they would show as dots.
    let crushed = max(pixel, max(length(inverse * across[0]), length(inverse * across[1])));
    let covers = vec2f(1.0) - smoothstep(vec2f(-crushed), vec2f(crushed), vec2f(length(dust.xy) - dust.w, length(flake.xy) - flake.w));
    let drift = 0.55 + 1.3 * smoothstep(0.45, 0.7, valueNoise(q * vec2f(6.0, 1.4) + 31.0));
    let glitter = drift * dot(covers * (vec2f(0.16, 0.34) + turn * vec2f(0.9, 1.5)), vec2f(1.0)) * glitterMask * pixel / crushed;
    col += vec3f(1.0, 0.93, 0.88) * glitter;
  }

  if (bead.w > 0.0) {
    // Soft shadow on the paint, away from the light, then the bead itself.
    let shadow = length(away + light.xy * 0.35);
    col *= 1.0 - 0.55 * (1.0 - smoothstep(0.75, 1.5, shadow)) * (1.0 - inside);
    let ball = vec3f(away, sqrt(max(1.0 - radius * radius, 0.0)));
    let rim = pow(1.0 - ball.z, 1.6);
    let glint = smoothstep(0.90, 0.97, dot(ball, normalize(vec3f(light.xy * 1.1, 0.75))));
    let bounce = smoothstep(0.35, 1.0, dot(ball, normalize(vec3f(-light.xy, 0.25)))) * (1.0 - smoothstep(0.86, 0.98, radius));
    let glass = col * (0.42 + 0.35 * bounce) * (1.0 - 0.92 * rim) + paint * bounce * 0.55 + vec3f(1.0, 0.97, 0.95) * glint * 1.15;
    col = mix(col, glass, inside);
  }
  let luma = dot(col, vec3f(0.24, 0.57, 0.19));
  return vec4f(max(mix(vec3f(luma), col, cfg.viewCfg.w) * cfg.viewCfg.z, vec3f(0.0)), 1.0);
}

// Threads of light and cracks are thinner than a pixel: one reading of them leaves rows of dots. So the picture is read
// four times in each pixel. The marbling (mode 1) has edges of its own that are one pixel wide.
@fragment
@diagnostic(off, derivative_uniformity) // the pixels that leave early are the empty ones outside the canvas
fn fragPour(s: VSOut) -> @location(0) vec4f {
  let uv = mapViewUv(s.uv);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) {
    return vec4f(0.0);
  }
  if (u32(cfg.gridCfg.z + 0.5) == 1u) { return vec4f(pourLook(uv), 1.0); }
  let right = dpdx(uv);
  let down = dpdy(uv);
  var sum = vec3f(0.0);
  for (var k = 0; k < 4; k++) {
    let seen = pourLook(clamp(uv + SPOTS[k].x * right + SPOTS[k].y * down, vec2f(0.0), vec2f(1.0)));
    // A lamp must not outweigh the three other readings.
    sum += 0.25 * seen / (1.0 + 2.0 * seen);
  }
  return vec4f(sum / (1.0 - 2.0 * sum), 1.0);
}

@diagnostic(off, derivative_uniformity)
fn pourLook(uv: vec2f) -> vec3f {
  let pourMode = u32(cfg.gridCfg.z + 0.5);
  let finish = u32(cfg.gridCfg.w + 0.5);

  let sunUv = mapViewUv(cfg.optCfg.xy);
  let lightDir = normalize(vec3f((sunUv - uv) * ASPECT, 0.58));
  let viewDir = vec3f(0.0, 0.0, 1.0);

  // --- MODE 1: DIFFUSION-FREE EBRU MARBLING (REFERENCE MAP) ---
  if (pourMode == 1u) {
    let psi = curvePsi(uv);
    let aaBase = 0.7 * max(length(dpdx(psi) * ASPECT), length(dpdy(psi) * ASPECT));
    var col = evalEbruStrata(psi, aaBase);
    let own = colourAt(uv);
    let ownEdge = clamp(fwidth(own.a) * 0.7, 0.02, 0.5);
    col = mix(col, own.rgb, cfg.paintCfg.y * smoothstep(0.5 - ownEdge, 0.5 + ownEdge, own.a));
    // Subtle liquid surface sheen from velocity gradient.
    let vLocal = sampleVel(uv);
    let nEbru = normalize(vec3f(-vLocal.x * 2.2 * cfg.optCfg.z, -vLocal.y * 2.2 * cfg.optCfg.z, 1.0));
    let spec = ggxSpec(nEbru, lightDir, viewDir, 0.36) * 0.018;
    let ndl = clamp(dot(nEbru, lightDir) * 0.4 + 0.6, 0.0, 1.0);
    col = col * (0.85 + 0.25 * ndl) + vec3f(1.0, 0.98, 0.95) * spec;
    let luma = dot(col, vec3f(0.24, 0.57, 0.19));
    col = max(mix(vec3f(luma), col, cfg.viewCfg.w) * cfg.viewCfg.z, vec3f(0.0));
    return col;
  }

  // --- MODE 2: GLOSSY TURING INK BRIDGE (REUSES PHASE 3.1 rdTex!) ---
  if (pourMode == 2u) {
    let rdDims = vec2f(textureDimensions(rdTex));
    let stepUv = 1.0 / max(rdDims, vec2f(1.0));
    let rdC = sampleSmooth(rdTex, uv);
    let vL = sampleSmooth(rdTex, clamp(uv - vec2f(stepUv.x, 0.0), vec2f(0.0), vec2f(1.0))).z;
    let vR = sampleSmooth(rdTex, clamp(uv + vec2f(stepUv.x, 0.0), vec2f(0.0), vec2f(1.0))).z;
    let vT = sampleSmooth(rdTex, clamp(uv - vec2f(0.0, stepUv.y), vec2f(0.0), vec2f(1.0))).z;
    let vB = sampleSmooth(rdTex, clamp(uv + vec2f(0.0, stepUv.y), vec2f(0.0), vec2f(1.0))).z;
    let vs = rdC.z;
    let inkMask = smoothstep(0.04, 0.22, vs);

    let slope = 12.0 * max(cfg.optCfg.z, 0.2);
    var nTuring = normalize(vec3f(-(vR - vL) * slope, -(vB - vT) * slope, 1.0));
    // Interstitial micro-bubbles along V ~ 0.22 isocontour!
    let isoBand = exp(-pow((vs - 0.22) * 14.0, 2.0));
    let bubCell = voronoiEdge(uv * vec2f(95.0, 60.0));
    let bubble = smoothstep(0.28, 0.06, bubCell.x) * isoBand * cfg.ebruCfg.y;
    nTuring = normalize(nTuring + vec3f(sin(bubCell.x * 20.0) * bubble * 0.45, cos(bubCell.x * 20.0) * bubble * 0.45, 0.0));

    // Thick varnished ink on pale paper: the drops throw their shadow, and a little of their colour, on the sheet.
    let shadowStep = lightDir.xy / max(length(lightDir.xy), 0.05) / ASPECT * 0.0036;
    var shadow = 0.0;
    for (var k = 1; k <= 6; k++) {
      shadow = max(shadow, textureSampleLevel(rdTex, linSampler, uv + shadowStep * f32(k), 0.0).z * (1.1 - 0.13 * f32(k)));
    }
    let grain = 0.965 + 0.05 * valueNoise(uv * vec2f(900.0, 560.0)) + 0.02 * valueNoise(uv * vec2f(60.0, 300.0));
    let hue = 0.20 + 0.62 * valueNoise(uv * vec2f(2.6, 1.7) + vec2f(0.03 * cfg.gridCfg.y, 4.0));
    let own = colourAt(uv);
    let soaked = cfg.paintCfg.y * clamp(own.a, 0.0, 1.0);
    let ink = mix(samplePalette(hue), own.rgb, soaked);
    let bgPaper = mix(vec3f(1.12, 1.07, 0.98) * grain, ink * 0.55, 0.62 * smoothstep(0.03, 0.26, shadow));
    let inkDeep = ink * 0.80;
    let inkCrest = mix(mix(samplePalette(hue + 0.10), own.rgb, soaked), vec3f(1.0), 0.10);
    var albedo = mix(bgPaper, mix(inkDeep, inkCrest, smoothstep(0.12, 0.36, vs) * 0.8), inkMask);
    albedo = mix(albedo, vec3f(0.95, 0.97, 1.0), bubble * 0.35);

    let refl = reflect(-viewDir, nTuring);
    let env = syntheticStudioEnv(refl);
    let ndv = max(dot(nTuring, viewDir), 0.0);
    let fres = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
    let ndl = clamp(dot(nTuring, lightDir) * 0.65 + 0.35, 0.0, 1.0);
    let spec = ggxSpec(nTuring, lightDir, viewDir, 0.06) * (inkMask + 0.6 * bubble);
    var col = albedo * (0.28 + 0.82 * ndl) + env * (fres * (0.35 + 0.65 * inkMask)) + vec3f(1.0, 0.97, 0.92) * (spec * 0.42);
    let luma = dot(col, vec3f(0.24, 0.57, 0.19));
    col = max(mix(vec3f(luma), col, cfg.viewCfg.w) * cfg.viewCfg.z, vec3f(0.0));
    return col;
  }

  // --- MODE 0: CELLULAR ACRYLIC POURING + 3 PBR FINISHES (5.1 + 5.2) ---
  // Optional Volume 2.5D: 10-step Parallax Occlusion Mapping (POM) + 6-step cast shadow on heightTex!
  var pUv = uv;
  var pomShadow = 1.0;
  let volDepth = cfg.extraCfg.y;
  if (volDepth > 0.001) {
    let edgeFade = smoothstep(0.0, 0.06, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
    let viewTilt = vec2f(sin(cfg.extraCfg.z), sin(cfg.extraCfg.w)) + (uv - 0.5) * 0.42;
    let raySpan = (viewTilt / ASPECT) * (0.042 * volDepth * edgeFade);
    var layerZ = 1.0;
    let stepZ = 1.0 / 10.0;
    var curUv = clamp(uv - raySpan * 0.5, vec2f(0.001), vec2f(0.999));
    let deltaUv = raySpan * stepZ;
    var prevH = 0.0;
    var prevZ = 1.0;
    var curH = clamp(textureSampleLevel(heightTex, linSampler, curUv, 0.0).r * 0.85, 0.0, 1.0);
    for (var s = 0; s < 10; s++) {
      if (layerZ <= curH) { break; }
      prevH = curH;
      prevZ = layerZ;
      curUv = clamp(curUv + deltaUv, vec2f(0.001), vec2f(0.999));
      layerZ -= stepZ;
      curH = clamp(textureSampleLevel(heightTex, linSampler, curUv, 0.0).r * 0.85, 0.0, 1.0);
    }
    let afterD = curH - layerZ;
    let beforeD = prevH - prevZ;
    let interpW = clamp(afterD / max(afterD - beforeD, 1e-4), 0.0, 1.0);
    pUv = clamp(curUv - deltaUv * interpW, vec2f(0.001), vec2f(0.999));

    // 6-step heightfield soft cast shadow toward the sun!
    let baseH = clamp(textureSampleLevel(heightTex, linSampler, pUv, 0.0).r * 0.85, 0.0, 1.0);
    let sDir = (lightDir.xy / ASPECT) * (0.036 * volDepth);
    var shOcc = 0.0;
    for (var k = 1; k <= 6; k++) {
      let fk = f32(k) / 6.0;
      let shH = clamp(textureSampleLevel(heightTex, linSampler, clamp(pUv + sDir * fk, vec2f(0.001), vec2f(0.999)), 0.0).r * 0.85, 0.0, 1.0);
      let rayH = baseH + fk * 0.42;
      shOcc = max(shOcc, (shH - rayH) * (1.15 - 0.55 * fk));
    }
    pomShadow = clamp(1.0 - shOcc * 2.2, 0.36, 1.0);
  }

  let hData = sampleSmooth(heightTex, pUv);
  let ph = sampleSmooth(phaseSrc, pUv);
  let vl = sampleSmooth(veilSrc, pUv);

  // 2-layer optical parallax offset between pierced veil and deep pigment underlayer!
  let parallaxOff = -vec2f(hData.y, hData.z) * (0.0022 * (1.0 - ph.x) * cfg.optCfg.z);
  let bs = sampleSmooth(baseSrc, pUv + parallaxOff);

  var nSurf = normalize(vec3f(-hData.y, -hData.z, 1.0));
  // How much the surface turns within one pixel, read on the grid itself: differences between pixels drew steps of two pixels.
  let cell = 1.0 / vec2f(textureDimensions(heightTex));
  let bendX = textureSampleLevel(heightTex, linSampler, pUv + vec2f(cell.x, 0.0), 0.0).yz - textureSampleLevel(heightTex, linSampler, pUv - vec2f(cell.x, 0.0), 0.0).yz;
  let bendY = textureSampleLevel(heightTex, linSampler, pUv + vec2f(0.0, cell.y), 0.0).yz - textureSampleLevel(heightTex, linSampler, pUv - vec2f(0.0, cell.y), 0.0).yz;
  let turn = 0.5 * length(vec4f(bendX, bendY)) * fwidth(uv.y) / cell.y;
  var ao = hData.a * mix(1.0, pomShadow, 0.72);
  let veilMask = smoothstep(0.38, 0.62, ph.x);
  let variant = u32(cfg.ctrlCfg.w + 0.5);
  let useDirectMix = variant == 2u || variant >= 7u;
  // A little dark paint darkens a light one at once: the edge is thinner than a pixel. Mean of two points across this reading.
  let across = fwidth(ph.x);
  var albedo = vec3f(0.0);
  for (var k = 0; k < 2; k++) {
    let share = smoothstep(0.38, 0.62, ph.x + (f32(k) * 0.25 - 0.125) * across) * clamp(vl.a, 0.0, 1.0);
    if (useDirectMix) { albedo += 0.5 * mix(bs.rgb, vl.rgb, share); } else { albedo += 0.5 * mixKubelkaMunk(bs.rgb, vl.rgb, share); }
  }
  // Variant 10 (Vortex Solaire): crisp midnight-black outline right between cobalt cells & fiery yellow web!
  if (variant == 10u) {
    let rimDark = exp(-pow((ph.x - 0.50) * 7.2, 2.0));
    albedo = mix(albedo, vec3f(0.015, 0.02, 0.06), rimDark * 0.85);
  }
  // Variant 11 (Géode & Porcelaine): fine multi-scale ceramic crazing on white banks + metallic pearl caviar stippling!
  var pearlSparkle = 0.0;
  if (variant == 11u) {
    let bankWhite = smoothstep(0.76, 0.90, dot(bs.rgb, vec3f(0.333)));
    let craqA = voronoiEdge(uv * ASPECT * 18.0 + vec2f(ph.x * 0.6, ph.z * 0.4));
    let craqB = voronoiEdge(uv * ASPECT * 46.0 + vec2f(5.3, 2.1));
    let lineA = 1.0 - smoothstep(0.008, 0.042, craqA.y);
    let lineB = (1.0 - smoothstep(0.006, 0.036, craqB.y)) * 0.65;
    let crazing = clamp(max(lineA, lineB), 0.0, 1.0) * bankWhite;
    albedo = mix(albedo, vec3f(0.08, 0.075, 0.07), crazing * 0.78);
    // Shimmering stippled caviar micro-beads along the obsidian/turquoise riverbanks!
    let beadZone = smoothstep(0.35, 0.95, bs.a) * (1.0 - bankWhite);
    let beadCell = voronoiCell(uv * ASPECT * 105.0);
    let beadDot = smoothstep(0.34, 0.14, beadCell.x) * beadZone;
    let beadCol = mix(vec3f(0.92, 0.86, 0.68), vec3f(0.45, 0.95, 0.98), beadCell.z);
    albedo = mix(albedo, beadCol, beadDot * 0.75);
    pearlSparkle = beadDot * (0.65 + 0.65 * beadCell.z);
  }

  // Mica: a pearly sheen around the light and on the slopes that face it. It comes from the paint alone, so it moves with it.
  let halfway = normalize(lightDir + viewDir);
  let facing = pow(max(dot(nSurf, halfway), 0.0), 7.0) - pow(max(halfway.z, 0.0), 7.0);
  let lustre = 0.26 * pow(max(dot(nSurf, halfway), 0.0), 16.0) * smoothstep(0.1, 1.1, ph.z);
  let micaMask = (max(facing, 0.0) + lustre) * (0.35 + 0.65 * bs.a) * cfg.optCfg.w;

  var col = vec3f(0.0);
  if (finish == 0u) {
    // Finish 0: Thick Glossy Resin Clearcoat (mirror wet-epoxy dome highlights!)
    let refl = reflect(-viewDir, nSurf);
    let env = syntheticStudioEnv(refl);
    let ndv = max(dot(nSurf, viewDir), 0.0);
    let fres = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
    let ndl = clamp(dot(nSurf, lightDir) * 0.62 + 0.38, 0.0, 1.0);
    let clearSpec = lampImage(nSurf, lightDir, pUv, turn);
    col = albedo * (0.28 + 0.84 * ndl) * ao
        + env * (fres * 0.72) * ao
        + vec3f(1.0, 0.98, 0.95) * (clearSpec * 0.85 + pearlSparkle * 0.45)
        + mix(albedo, vec3f(1.0, 0.92, 0.75), 0.65) * (micaMask * 1.45);
  } else if (finish == 1u) {
    // Finish 1: 3D Metallic Membrane / Translucent Gel
    // Seen from close by, so that a flat sheet of chrome mirrors the whole studio instead of one white lamp.
    let eye = normalize(vec3f((0.5 - uv) * ASPECT * 1.9 + vec2f(0.55, 0.42), 1.0));
    let refl = reflect(-eye, nSurf);
    let env = syntheticStudioEnv(refl);
    let ndv = max(dot(nSurf, viewDir), 0.0);
    let ndl = clamp(dot(nSurf, lightDir) * 0.65 + 0.35, 0.0, 1.0);
    let metalF0 = mix(vec3f(0.06), clamp(vl.rgb * 1.15 + vec3f(0.12), vec3f(0.45), vec3f(0.98)), veilMask);
    let fres = metalF0 + (1.0 - metalF0) * pow(1.0 - ndv, 5.0);
    let spec = lampImage(nSurf, lightDir, pUv, turn + 0.03 * (1.0 - veilMask)) * 2.4;
    let gelCol = bs.rgb * (0.35 + 0.85 * ndl) * (0.4 + 0.6 * ao) + env * 0.25;
    let metalCol = env * fres * (0.55 + 0.45 * ao) + metalF0 * (spec * 0.42);
    col = mix(gelCol, metalCol, veilMask) + vec3f(1.0, 0.96, 0.90) * (micaMask * 1.2);
  } else {
    // Finish 2: Matte Cracked Clay / Terracotta with Multi-Scale Voronoi Micro-Crackle!
    let vor1 = voronoiEdge(uv * ASPECT * 18.0 + vec2f(ph.x * 1.5, ph.z));
    let vor2 = voronoiEdge(uv * ASPECT * 44.0 + vec2f(3.7, 8.2));
    let crack1 = 1.0 - smoothstep(0.015, 0.075, vor1.y);
    let crack2 = (1.0 - smoothstep(0.01, 0.055, vor2.y)) * 0.55;
    let crack = clamp(max(crack1, crack2) * (0.55 + 0.55 * ph.x), 0.0, 1.0);
    ao = ao * (1.0 - 0.72 * crack);
    nSurf = normalize(nSurf + vec3f((vor1.x - 0.5) * crack * 2.2, (vor2.x - 0.5) * crack * 2.2, 0.0));
    let ndl = clamp(dot(nSurf, lightDir) * 0.72 + 0.28, 0.0, 1.0);
    let matteSpec = ggxSpec(nSurf, lightDir, viewDir, 0.78) * 0.08;
    let clayAlbedo = mix(albedo, albedo * 0.22, crack);
    col = clayAlbedo * (0.28 + 0.92 * ndl) * ao + vec3f(1.0, 0.92, 0.84) * matteSpec + vec3f(0.95, 0.82, 0.65) * (micaMask * 0.55);
  }

  let luma = dot(col, vec3f(0.24, 0.57, 0.19));
  col = max(mix(vec3f(luma), col, cfg.viewCfg.w) * cfg.viewCfg.z, vec3f(0.0));
  return col;
}
`;

function writeShiftedPalette(dst, offset, src, phaseTurns) {
  const palette = (src && src.length >= 32) ? src : defaultPalette;
  const shift = ((phaseTurns % 1) + 1) % 1;
  if (shift < 1e-5 || shift > 1 - 1e-5) {
    for (let i = 0; i < 32; i++) dst[offset + i] = palette[i];
    return;
  }
  for (let k = 0; k < 8; k++) {
    const pos = ((k / 8 + shift) % 1) * 8;
    const i0 = Math.floor(pos) & 7;
    const i1 = (i0 + 1) & 7;
    const t = pos - Math.floor(pos);
    const s = t * t * (3 - 2 * t);
    const o0 = i0 * 4, o1 = i1 * 4, d = offset + k * 4;
    dst[d]     = palette[o0]     + (palette[o1]     - palette[o0])     * s;
    dst[d + 1] = palette[o0 + 1] + (palette[o1 + 1] - palette[o0 + 1]) * s;
    dst[d + 2] = palette[o0 + 2] + (palette[o1 + 2] - palette[o0 + 2]) * s;
    dst[d + 3] = 0;
  }
}

function buildInitialEbruDrops() {
  const drops = new Float32Array(MAX_EBRU_DROPS * 4);
  const count = 24;
  for (let i = 0; i < count; i++) {
    const t = i / count;
    const ang = i * 2.3999632; // golden angle
    const rad = 0.04 + 0.34 * Math.sqrt(t);
    drops[i * 4 + 0] = 0.5 + (Math.cos(ang) * rad) / 1.6;
    drops[i * 4 + 1] = 0.5 + Math.sin(ang) * rad;
    drops[i * 4 + 2] = 0.055 + 0.065 * (1 - t);
    drops[i * 4 + 3] = (i * 0.17) % 1;
  }
  return { drops, count };
}

export async function makePour(device, format = "rgba16float") {
  const module = device.createShaderModule({ label: "Coulée 2.5D & Marbrure Ebru", code: pourShader });
  const diag = await module.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) throw Error("pour.wgsl: " + errs.map(e => `${e.lineNum} · ${e.message}`).join("\n"));

  const [
    seedPipe, advectPipe, measurePipe, chemPotPipe, cahnPipe, forcePipe, heightPipe,
    seedPsiPipe, advectPsiPipe, colourPipe, drawPipe, flowPipe
  ] = await Promise.all([
    device.createComputePipelineAsync({ label: "seedPour", layout: "auto", compute: { module, entryPoint: "seedPour" } }),
    device.createComputePipelineAsync({ label: "advectPour", layout: "auto", compute: { module, entryPoint: "advectPour" } }),
    device.createComputePipelineAsync({ label: "measureVeil", layout: "auto", compute: { module, entryPoint: "measureVeil" } }),
    device.createComputePipelineAsync({ label: "computeChemPot", layout: "auto", compute: { module, entryPoint: "computeChemPot" } }),
    device.createComputePipelineAsync({ label: "stepCahnHilliard", layout: "auto", compute: { module, entryPoint: "stepCahnHilliard" } }),
    device.createComputePipelineAsync({ label: "computePourForce", layout: "auto", compute: { module, entryPoint: "computePourForce" } }),
    device.createComputePipelineAsync({ label: "buildPourHeight", layout: "auto", compute: { module, entryPoint: "buildPourHeight" } }),
    device.createComputePipelineAsync({ label: "seedEbruPsi", layout: "auto", compute: { module, entryPoint: "seedEbruPsi" } }),
    device.createComputePipelineAsync({ label: "advectEbruPsi", layout: "auto", compute: { module, entryPoint: "advectEbruPsi" } }),
    device.createComputePipelineAsync({ label: "carryColour", layout: "auto", compute: { module, entryPoint: "carryColour" } }),
    ...["fragPour", "fragFlow"].map(entryPoint => device.createRenderPipelineAsync({
      label: entryPoint === "fragPour" ? "drawPour" : "drawFlowingPaint",
      layout: "auto",
      vertex: { module, entryPoint: "vertPour" },
      fragment: {
        module,
        entryPoint,
        targets: [{
          format,
          blend: {
            color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
            alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }
          }
        }]
      },
      primitive: { topology: "triangle-list" }
    }))
  ]);

  const sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const paramBuf = device.createBuffer({ size: 384, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paramData = new Float32Array(96);
  const shareBuf = device.createBuffer({ label: "pourVeilShare", size: 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });

  // Lazy resources
  let allocated = false;
  let curSize = [0, 0];
  let phaseTex = [], baseTex = [], veilTex = [], heightTex = null, forceTex = null, psiTex = [], dummyTex = null;
  let phaseViews = [], baseViews = [], veilViews = [], heightView = null, forceView = null, psiViews = [], dummyView = null;
  let dropBuf = null;
  let dropCount = 0;
  let idx = 0, psiIdx = 0;
  let active = false;
  let needSeed = true;
  let laid = false, colourIdx = 0; // is a colour chosen for the brush on the canvas? (modes 1 to 3, in the base textures)
  let owedSteps = 0;
  let poured = 0; // flowing paint: length of the sheet that has come down, in heights of the canvas
  let lastMode = -1;
  let lastVariant = -1;
  let lastRdView = null;
  let lastVelView = null;

  let seedBg = null, heightBgs = [], measureBgs = [], chemBgs = [], cahnBgs = [], seedPsiBg = null;
  let advectBgCache = new Map(), forceBgCache = new Map(), advectPsiCache = new Map(), drawBgCache = new Map(), colourBgCache = new Map();

  function allocTex(label, size, texFormat) {
    return device.createTexture({
      label,
      size,
      format: texFormat,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
    });
  }

  function forgetBindings() {
    for (const cache of [advectBgCache, forceBgCache, advectPsiCache, drawBgCache, colourBgCache]) cache.clear();
  }

  function destroyResources() {
    for (const t of [...phaseTex, ...baseTex, ...veilTex, ...psiTex, heightTex, forceTex, dummyTex]) t?.destroy();
    phaseTex = []; baseTex = []; veilTex = []; psiTex = [];
    heightTex = null; forceTex = null; dummyTex = null;
    forgetBindings();
    allocated = false;
  }

  function ensureResources(size) {
    if (allocated && curSize[0] === size[0] && curSize[1] === size[1]) return false;
    destroyResources();
    curSize = [...size];
    phaseTex = [allocTex("pourPhase0", size, "rgba16float"), allocTex("pourPhase1", size, "rgba16float")];
    baseTex  = [allocTex("pourBase0",  size, "rgba16float"), allocTex("pourBase1",  size, "rgba16float")];
    veilTex  = [allocTex("pourVeil0",  size, "rgba16float"), allocTex("pourVeil1",  size, "rgba16float")];
    heightTex = allocTex("pourHeight", size, "rgba16float");
    forceTex  = allocTex("pourForce",  [FORCE_W, FORCE_H], "rgba16float");
    psiTex   = [allocTex("ebruPsi0",   size, "rg32float"), allocTex("ebruPsi1", size, "rg32float")];
    dummyTex = allocTex("pourDummy",   [1, 1], "rgba16float");

    phaseViews = phaseTex.map(t => t.createView());
    baseViews  = baseTex.map(t => t.createView());
    veilViews  = veilTex.map(t => t.createView());
    heightView = heightTex.createView();
    forceView  = forceTex.createView();
    psiViews   = psiTex.map(t => t.createView());
    dummyView  = dummyTex.createView();

    if (!dropBuf) {
      dropBuf = device.createBuffer({ label: "ebruDrops", size: MAX_EBRU_DROPS * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const init = buildInitialEbruDrops();
      dropCount = init.count;
      device.queue.writeBuffer(dropBuf, 0, init.drops);
    }

    seedBg = device.createBindGroup({
      layout: seedPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 8, resource: phaseViews[0] },
        { binding: 9, resource: baseViews[0] },
        { binding: 10, resource: veilViews[0] }
      ]
    });
    chemBgs = [0, 1].map(i => device.createBindGroup({
      layout: chemPotPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 5, resource: phaseViews[i] },
        { binding: 8, resource: phaseViews[1 - i] }
      ]
    }));
    measureBgs = [0, 1].map(i => device.createBindGroup({
      layout: measurePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 3, resource: sampler },
        { binding: 5, resource: phaseViews[i] },
        { binding: 16, resource: { buffer: shareBuf } }
      ]
    }));
    cahnBgs = [0, 1].map(i => device.createBindGroup({
      layout: cahnPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 5, resource: phaseViews[i] },
        { binding: 8, resource: phaseViews[1 - i] },
        { binding: 16, resource: { buffer: shareBuf } }
      ]
    }));
    heightBgs = [0, 1].map(i => device.createBindGroup({
      layout: heightPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 3, resource: sampler },
        { binding: 5, resource: phaseViews[i] },
        { binding: 8, resource: heightView }
      ]
    }));
    seedPsiBg = device.createBindGroup({
      layout: seedPsiPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 13, resource: psiViews[0] },
        { binding: 14, resource: { buffer: dropBuf } }
      ]
    });

    idx = 0; psiIdx = 0; needSeed = true;
    allocated = true;
    return true;
  }

  function resetPour() { needSeed = true; poured += 23.7; } // another part of the sheet

  function update(pass, velocityView, solidView, strokesBuffer, strokeCount, rdView, config, dt, time, reset, canvas, colors, solidActive) {
    if (!config.pourEnabled) {
      active = false;
      return;
    }
    const qSpec = qualitySpecs[config.quality] ?? qualitySpecs.standard;
    ensureResources(qSpec.size);
    active = true;
    if (lastVelView !== velocityView) {
      forgetBindings();
      lastVelView = velocityView;
    }

    const pourMode = Math.max(0, Math.min(3, Math.trunc(config.pourMode ?? 0)));
    const pourFinish = Math.max(0, Math.min(2, Math.trunc(config.pourFinish ?? 0)));
    const pourTool = Math.max(0, Math.min(5, Math.trunc(config.pourTool ?? 0)));
    const variant = Math.max(0, Math.min(11, Math.trunc(config.pourVariant ?? 0)));
    if (reset || pourMode !== lastMode || variant !== lastVariant) {
      poured = 0;
      needSeed = true;
      lastMode = pourMode;
      lastVariant = variant;
    }

    const aspect = canvas.width / Math.max(1, canvas.height);
    const sy = Math.min(1, 1.6 / aspect);
    const tunnelShift = config.tunnel ? (1 - sy) / 2 : 0;
    const substeps = qSpec.substeps;
    const dtClamped = Math.min(Math.max(dt, 0), 1 / 30);
    const subDt = Math.min(0.18, 9.0 / 60 / substeps); // fixed: the frame rate only changes how many substeps run

    if (pourMode === 3 && !needSeed) poured += dtClamped * .05 * Math.max(1 + (config.pourTiltY ?? 0), 0); // creepSpeed()

    const volOn = !!config.volume25d;
    const volDepth = volOn ? Math.max(0.2, Math.min(2.4, config.volumeDepth ?? 1.0)) : 0;
    const camYaw = volOn ? ((config._camYaw ?? (config.volumeTiltX ?? 0)) * Math.PI) / 180 : 0;
    const camPitch = volOn ? ((config._camPitch ?? (config.volumeTiltY ?? 0)) * Math.PI) / 180 : 0;

    const chosen = config.inkCycle === false && !(config.tool === "comb" && pourMode % 2 === 1); // there the comb only stirs (combsPour)
    const lays = chosen && !needSeed && dtClamped > 0 && pourMode > 0 && (!!config.drawing || !!config.contacts?.length);
    const first = lays && !laid;
    laid = (laid && !needSeed) || lays;

    paramData.set([
      dtClamped, time, pourMode, pourFinish,
      0.24, 0.28, config.pourTension ?? 1.0, config.pourSilicone ?? 0.7,
      config.pourTiltX ?? 0.0, config.pourTiltY ?? 0.0, config.pourSpin ?? 0.0, pourTool,
      config.sunX ?? 0.72, config.sunY ?? 0.24, config.pourRelief ?? 1.2, config.pourMica ?? 0.35,
      aspect, tunnelShift, config.exposure ?? 1.0, config.saturation ?? 1.0,
      strokeCount ?? 0, solidActive ? 1 : 0, dropCount, variant,
      poured, config.pourBubbles ?? 0.85, config.pourVeilDark ?? 0.85, subDt,
      (config.phase ?? 0) / 360, volDepth, camYaw, camPitch
    ]);
    writeShiftedPalette(paramData, 32, colors, (config.phase ?? 0) / 360);
    paramData.set([chosen ? 1 : 0, laid ? 1 : 0, first ? 1 : 0], 64);
    device.queue.writeBuffer(paramBuf, 0, paramData);

    const [w, h] = curSize;
    const wgX = Math.ceil(w / 8), wgY = Math.ceil(h / 8);

    if (pourMode === 0) {
      if (needSeed) {
        idx = 0;
        owedSteps = 0;
        device.queue.writeBuffer(shareBuf, 0, new Float32Array([-1, 0])); // measured at the next image
        pass.setPipeline(seedPipe);
        pass.setBindGroup(0, seedBg);
        pass.dispatchWorkgroups(wgX, wgY);
        needSeed = false;
      } else if (dtClamped > 0) {
        const aKey = `${idx}`;
        let advBg = advectBgCache.get(aKey);
        if (!advBg) {
          advBg = device.createBindGroup({
            layout: advectPipe.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: paramBuf } },
              { binding: 1, resource: velocityView },
              { binding: 2, resource: solidView },
              { binding: 3, resource: sampler },
              { binding: 4, resource: { buffer: strokesBuffer } },
              { binding: 5, resource: phaseViews[idx] },
              { binding: 6, resource: baseViews[idx] },
              { binding: 7, resource: veilViews[idx] },
              { binding: 8, resource: phaseViews[1 - idx] },
              { binding: 9, resource: baseViews[1 - idx] },
              { binding: 10, resource: veilViews[1 - idx] }
            ]
          });
          advectBgCache.set(aKey, advBg);
        }
        pass.setPipeline(advectPipe);
        pass.setBindGroup(0, advBg);
        pass.dispatchWorkgroups(wgX, wgY);
        idx = 1 - idx;
        pass.setPipeline(measurePipe);
        pass.setBindGroup(0, measureBgs[idx]);
        pass.dispatchWorkgroups(1);

        // Stabilized Cahn-Hilliard substeps (ping-pong phaseTex): the quality's count per 60 Hz frame.
        const due = fixedSteps(owedSteps, dtClamped, substeps * 60, substeps * 2);
        owedSteps = due.owed;
        for (let s = 0; s < due.steps; s++) {
          pass.setPipeline(chemPotPipe);
          pass.setBindGroup(0, chemBgs[idx]);
          pass.dispatchWorkgroups(wgX, wgY);
          idx = 1 - idx;

          pass.setPipeline(cahnPipe);
          pass.setBindGroup(0, cahnBgs[idx]);
          pass.dispatchWorkgroups(wgX, wgY);
          idx = 1 - idx;
        }
      }

      // Reconstruct 2.5D height + 8-dir AO
      pass.setPipeline(heightPipe);
      pass.setBindGroup(0, heightBgs[idx]);
      pass.dispatchWorkgroups(wgX, wgY);
    } else if (pourMode === 1 || pourMode === 3) {
      if (needSeed) {
        psiIdx = 0;
        pass.setPipeline(seedPsiPipe);
        pass.setBindGroup(0, seedPsiBg);
        pass.dispatchWorkgroups(wgX, wgY);
        needSeed = false;
      } else if (dtClamped > 0) {
        const pKey = `${psiIdx}`;
        let pBg = advectPsiCache.get(pKey);
        if (!pBg) {
          pBg = device.createBindGroup({
            layout: advectPsiPipe.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: paramBuf } },
              { binding: 1, resource: velocityView },
              { binding: 2, resource: solidView },
              { binding: 3, resource: sampler },
              { binding: 4, resource: { buffer: strokesBuffer } },
              { binding: 12, resource: psiViews[psiIdx] },
              { binding: 13, resource: psiViews[1 - psiIdx] }
            ]
          });
          advectPsiCache.set(pKey, pBg);
        }
        pass.setPipeline(advectPsiPipe);
        pass.setBindGroup(0, pBg);
        pass.dispatchWorkgroups(wgX, wgY);
        psiIdx = 1 - psiIdx;
      }
    } else {
      // Mode 2: Glossy Turing Ink Bridge (reads rdView directly!)
      needSeed = false;
    }

    // Same step for the chosen colour, once there is some: until then these scenes pay nothing.
    if (laid && pourMode > 0 && dtClamped > 0) {
      let cBg = colourBgCache.get(colourIdx);
      if (!cBg) {
        cBg = device.createBindGroup({
          layout: colourPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: paramBuf } },
            { binding: 1, resource: velocityView },
            { binding: 2, resource: solidView },
            { binding: 3, resource: sampler },
            { binding: 4, resource: { buffer: strokesBuffer } },
            { binding: 6, resource: baseViews[colourIdx] },
            { binding: 9, resource: baseViews[1 - colourIdx] }
          ]
        });
        colourBgCache.set(colourIdx, cBg);
      }
      pass.setPipeline(colourPipe);
      pass.setBindGroup(0, cBg);
      pass.dispatchWorkgroups(wgX, wgY);
      colourIdx = 1 - colourIdx;
    }

    if (pourMode < 2) {
      // Compute sway + RT + spin + Dutch Pour force grid (320x200)
      const fKey = `${idx}`;
      let fBg = forceBgCache.get(fKey);
      if (!fBg) {
        fBg = device.createBindGroup({
          layout: forcePipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: paramBuf } },
            { binding: 2, resource: solidView },
            { binding: 3, resource: sampler },
            { binding: 4, resource: { buffer: strokesBuffer } },
            { binding: 5, resource: phaseViews[idx] },
            { binding: 8, resource: forceView }
          ]
        });
        forceBgCache.set(fKey, fBg);
      }
      pass.setPipeline(forcePipe);
      pass.setBindGroup(0, fBg);
      pass.dispatchWorkgroups(Math.ceil(FORCE_W / 8), Math.ceil(FORCE_H / 8));
    }

    const effRdView = rdView || dummyView;
    if (lastRdView !== effRdView) { drawBgCache.clear(); lastRdView = effRdView; }
  }

  function draw(pass) {
    if (!active || !allocated) return;
    const flowing = lastMode === 3;
    const base = baseViews[lastMode === 0 ? idx : colourIdx];
    const dKey = `${idx}:${psiIdx}:${colourIdx}:${lastMode}`;
    let bg = drawBgCache.get(dKey);
    if (!bg) {
      bg = flowing ? device.createBindGroup({
        layout: flowPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 3, resource: sampler },
          { binding: 6, resource: base },
          { binding: 12, resource: psiViews[psiIdx] }
        ]
      }) : device.createBindGroup({
        layout: drawPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 1, resource: lastVelView },
          { binding: 3, resource: sampler },
          { binding: 5, resource: phaseViews[idx] },
          { binding: 6, resource: base },
          { binding: 7, resource: veilViews[idx] },
          { binding: 11, resource: heightView },
          { binding: 12, resource: psiViews[psiIdx] },
          { binding: 14, resource: { buffer: dropBuf } },
          { binding: 15, resource: lastRdView || dummyView }
        ]
      });
      drawBgCache.set(dKey, bg);
    }
    pass.setPipeline(flowing ? flowPipe : drawPipe);
    pass.setBindGroup(0, bg);
    pass.draw(3);
  }

  // What a kept instant needs from this engine (see keepState in solver.js).
  // Turing ink (mode 2) has no state of its own but the colour laid on it: it reads the reaction-diffusion field.
  const keep = () => active && allocated && !needSeed ? {
    gpu: lastMode === 0 ? [phaseTex[idx], baseTex[idx], veilTex[idx], forceTex, shareBuf]
      : [...(lastMode !== 2 ? [psiTex[psiIdx]] : []), baseTex[colourIdx]],
    memo: { owedSteps, poured, lastMode, lastVariant, laid }
  } : null;
  function recall(memo) { ({ owedSteps, poured, lastMode, lastVariant, laid } = memo); }

  return {
    update,
    draw,
    keep,
    recall,
    resetPour,
    getForceView: () => (active && allocated && lastMode < 2 ? forceView : null),
    isActive: () => active
  };
}
