// Fireworks over a lake (view "Combustion", drawing "Feu d’artifice"). The processor only keeps a list of shells: where,
// when, which kind. Every star is worked out from the age of its shell, so nothing is stored for the sparks and a step
// back is exact. The light is drawn once; the lake, the hills and the smoke take theirs from its blurred copies.
import { copies, mapPoint } from "./strokes.js";

const H = .73, SEGMENTS = 14, SHELLS = 72, SPOTS = 96, LEVELS = 9;
// drag, falling speed, life (s), length of the tail (s), sparks per star, stars
const KINDS = [
  [2.6, .030, 2.1, .16, 0, 230], // 0 peony
  [2.1, .042, 2.6, .70, 5, 190], // 1 chrysanthemum
  [1.5, .072, 4.8, 1.60, 44, 130], // 2 willow
  [1.5, .080, 3.1, 1.3, 90, 26], // 3 palm
  [2.4, .030, 2.2, .20, 0, 128], // 4 ring with a heart of another colour
  [2.3, .036, 2.4, .34, 18, 130], // 5 crackling
  [1.5, .030, 2.4, .42, 0, 136], // 6 stars that split in four
  [2.6, .020, 2.6, .18, 0, 110], // 7 heart
  [1.35, .115, 2.4, .75, 30, 46], // 8 fan from the water
  [1, 0, 1, .30, 70, 1] // 9 the rocket that goes up
];
const shaderCode = `
struct Params {
  step: vec4f, // time, dt of the smoke, number of puffs, solidActive
  view: vec4f, // canvas aspect, part of the domain seen, tunnel shift
  look: vec4f, // exposure, saturation, wind, smoke
  size: vec4f, // height of the light picture, size of the stars, -, -
}
struct Shell { at: vec4f, how: vec4f, c1: vec4f, c2: vec4f } // place, radius, age; kind, seed, life, stars; colours, start of the rocket, its rise
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var smooth_: sampler;
@group(0) @binding(2) var<storage, read> shells: array<Shell>;
@group(0) @binding(3) var<storage, read> puffs: array<vec4f>;
@group(0) @binding(4) var out_: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var velocity: texture_2d<f32>;
@group(0) @binding(6) var smoke: texture_2d<f32>;
@group(0) @binding(7) var lights: texture_2d<f32>;
@group(0) @binding(8) var backdrop: texture_2d<f32>;
@group(0) @binding(9) var solid: texture_2d<f32>;

const ASPECT = vec2f(1.6, 1.0);
const H = ${H}; // where the lake begins
const TAU = 6.2831853;
fn hash(x: u32) -> f32 {
  var h = x * 0x9e3779b9u;
  h = (h ^ (h >> 15u)) * 0x2c1b3c6du;
  h = (h ^ (h >> 12u)) * 0x297a2d39u;
  return f32((h ^ (h >> 15u)) >> 8u) / 16777216.0;
}
fn hash2(p: vec2i) -> f32 { return hash((bitcast<u32>(p.x) * 73856093u) ^ (bitcast<u32>(p.y) * 19349663u)); }
fn noise(p: vec2f) -> f32 {
  let i = vec2i(floor(p));
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2i(1, 0)), w.x), mix(hash2(i + vec2i(0, 1)), hash2(i + vec2i(1, 1)), w.x), w.y);
}
fn fbm(p: vec2f) -> f32 { return 0.55 * noise(p) + 0.30 * noise(p * 2.1 + 7.0) + 0.15 * noise(p * 4.3 + 19.0); }

// ---- Where a star is, at any age.
struct Kind { drag: f32, fall: f32, life: f32, tail: f32, sparks: f32, stars: f32 }
const KINDS = array<Kind, ${KINDS.length}>(${KINDS.map(k => `Kind(${k.map(v => v.toFixed(3)).join(", ")})`).join(", ")});
fn heading(s: Shell, i: u32) -> vec3f { // in radii of the shell
  let kind = u32(s.how.x);
  let salt = u32(s.how.y) + i * 7u;
  let n = s.how.w;
  let turn = hash(u32(s.how.y) + 3u) * TAU;
  let a = hash(salt + 1u);
  var d: vec3f;
  if (kind == 3u) {
    let b = TAU * (f32(i) + 0.7 * a) / n + turn;
    let up = mix(-0.25, 0.95, hash(salt + 2u));
    d = vec3f(cos(b) * sqrt(1.0 - 0.8 * up * up), -up, sin(b)) * (0.75 + 0.35 * a);
  } else if (kind == 4u && i % 4u != 0u) {
    let b = TAU * f32(i) / n;
    let lean = 0.35 + 0.9 * hash(u32(s.how.y) + 5u);
    let q = vec3f(cos(b), sin(b) * cos(lean), sin(b) * sin(lean));
    let c = cos(turn); let e = sin(turn);
    return vec3f(q.x * c - q.y * e, q.x * e + q.y * c, q.z) * (0.98 + 0.04 * a);
  } else if (kind == 7u) {
    let b = TAU * (f32(i) + 0.5) / n;
    let q = vec2f(16.0 * sin(b) * sin(b) * sin(b), -(13.0 * cos(b) - 5.0 * cos(2.0 * b) - 2.0 * cos(3.0 * b) - cos(4.0 * b))) / 16.0;
    let lean = 0.5 * (hash(u32(s.how.y) + 5u) - 0.5);
    return vec3f(q.x * cos(lean) - q.y * sin(lean), q.x * sin(lean) + q.y * cos(lean), 0.0) * (0.98 + 0.04 * a);
  } else if (kind == 8u) {
    let b = (f32(i % 23u) / 22.0 - 0.5) * 1.5 + 0.05 * (a - 0.5);
    d = vec3f(sin(b), -cos(b), 0.0) * (1.0 - 0.28 * f32(i / 23u)) * (0.92 + 0.16 * hash(salt + 2u));
    return d;
  } else {
    // Even directions on a ball, a little shaken.
    let k = select(i, i / 4u, kind == 6u || kind == 4u);
    let m = select(n, n / 4.0, kind == 6u || kind == 4u);
    let z = 1.0 - 2.0 * (f32(k) + 0.5) / m;
    let b = f32(k) * 2.3999632 + turn;
    let side = sqrt(max(1.0 - z * z, 0.0));
    let q = vec3f(side * cos(b), z, side * sin(b));
    let lean = hash(u32(s.how.y) + 9u) * TAU;
    d = vec3f(q.x * cos(lean) - q.y * sin(lean), q.x * sin(lean) + q.y * cos(lean), q.z);
    let shake = hash(u32(s.how.y) * 3u + k * 7u + 1u);
    d *= 0.93 + 0.13 * shake;
    if (kind == 4u) { d *= 0.42; }
    if (kind == 2u) { d *= 0.80 + 0.25 * shake; }
  }
  return d;
}
fn place(s: Shell, i: u32, dir: vec3f, t: f32) -> vec2f {
  let kind = u32(s.how.x);
  if (kind == 9u) {
    let u = clamp(t / s.c2.w, 0.0, 1.0);
    let up = 1.0 - (1.0 - u) * (1.0 - u);
    return vec2f(mix(s.c1.w, s.at.x, u) + 0.0022 * sin(t * 21.0 + s.how.y) * u, mix(H + 0.004, s.at.y, up));
  }
  let k = KINDS[kind];
  let grown = 1.0 - exp(-k.drag * t);
  let late = t - grown / k.drag;
  var q = dir.xy * (1.0 + 0.12 * dir.z) * grown * s.at.z + vec2f(0.040 * cfg.look.z, k.fall) * late;
  if (kind == 6u) {
    let b = TAU * (0.25 * f32(i % 4u) + hash(u32(s.how.y) + i / 4u));
    q += vec2f(cos(b), sin(b)) * 0.36 * s.at.z * (1.0 - exp(-3.4 * max(t - 0.72, 0.0)));
  }
  return s.at.xy + q;
}
fn colourOf(s: Shell, i: u32, t: f32) -> vec3f {
  let kind = u32(s.how.x);
  let u = t / s.how.z;
  var c = mix(s.c1.rgb, s.c2.rgb, smoothstep(0.34, 0.50, u + 0.05 * hash(i + 77u)));
  if (kind == 2u || kind == 3u || kind == 8u) { c = mix(s.c1.rgb, s.c2.rgb, smoothstep(0.55, 0.95, u)); }
  if (kind == 4u || kind == 7u) { c = select(s.c1.rgb, s.c2.rgb, kind == 4u && i % 4u == 0u); }
  return mix(c, vec3f(1.4, 1.25, 1.0), 0.8 * exp(-t * 9.0));
}
fn alight(s: Shell, i: u32, t: f32) -> f32 {
  let end = s.how.z * (0.86 + 0.14 * hash(u32(s.how.y) + i * 13u + 5u));
  let flicker = 1.0 - 0.75 * smoothstep(0.55, 0.9, t / end) * step(0.5, hash(u32(t * 30.0) + i * 131u));
  return step(0.0, t) * (1.0 - smoothstep(0.62, 1.0, t / end)) * flicker;
}

struct Mark { @builtin(position) clipPos: vec4f, @location(0) q: vec2f, @location(1) light: vec3f }
fn clip(p: vec2f) -> vec4f { return vec4f(p.x / 1.6 * 2.0 - 1.0, 1.0 - 2.0 * p.y, 0.0, 1.0); }
const NOTHING = vec4f(-5.0, -5.0, 0.0, 1.0);

// The tail of a star: the way it came, thinner and darker with age.
@vertex fn vsTail(@builtin(vertex_index) v: u32, @builtin(instance_index) n: u32) -> Mark {
  let s = shells[n >> 16u];
  let i = n & 0xffffu;
  let kind = u32(s.how.x);
  let k = KINDS[kind];
  let dir = heading(s, i);
  let t = s.at.w;
  let back = f32(v / 2u) / ${SEGMENTS}.0;
  let tail = k.tail * (0.75 + 0.5 * hash(i * 17u + 3u));
  let then = t - back * min(tail, t);
  let a = place(s, i, dir, max(then - 0.012, 0.0));
  let b = place(s, i, dir, then + 0.012);
  let along = normalize(b - a + vec2f(1e-7, 0.0));
  let side = f32(v & 1u) * 2.0 - 1.0;
  let px = cfg.size.y / cfg.size.x;
  let half_ = px * (2.4 - 1.0 * back) * (1.0 + 0.22 * dir.z);
  // What is left behind sinks a little.
  let p = mix(a, b, 0.5) + vec2f(-along.y, along.x) * side * half_ + vec2f(0.03 * cfg.look.z, 0.022) * (t - then) * min(k.tail, 1.0);
  var light = colourOf(s, i, then) * alight(s, i, t) * pow(1.0 - back, 1.6) * (1.0 + 0.35 * dir.z);
  if (kind == 9u) { light = vec3f(1.0, 0.62, 0.26) * pow(1.0 - back, 2.2) * 0.8 * (1.0 - smoothstep(s.c2.w - 0.12, s.c2.w + 0.06, t)); }
  if (kind == 2u || kind == 3u) { light *= mix(vec3f(1.0), vec3f(1.0, 0.55, 0.22), back) * select(0.75, 1.7, kind == 3u); }
  if (kind == 8u) { light *= 0.12 + 0.88 * smoothstep(0.05, 0.55, then); } // they all leave from one point
  if (t <= 0.0) { return Mark(NOTHING, vec2f(0.0), vec3f(0.0)); }
  return Mark(clip(p), vec2f(side * 1.5, 0.0), light * 2.1);
}
@fragment fn fsTail(v: Mark) -> @location(0) vec4f { return vec4f(v.light * exp(-2.2 * v.q.x * v.q.x), 0.0); }

// The heads of the stars, the sparks they shed, and the flash of the burst.
@vertex fn vsSpark(@builtin(vertex_index) v: u32, @builtin(instance_index) n: u32) -> Mark {
  let s = shells[n >> 16u];
  let kind = u32(s.how.x);
  let k = KINDS[kind];
  let each = u32(k.sparks) + 1u;
  let index = n & 0xffffu;
  let i = index / each;
  let j = index % each;
  let t = s.at.w;
  let px = cfg.size.y / cfg.size.x;
  var p = s.at.xy;
  var r = 0.0;
  var light = vec3f(0.0);
  if (t > 0.0) {
    if (f32(i) >= s.how.w) { // the flash
      if (kind != 9u) {
        r = s.at.z * 0.55 * (1.0 + 2.0 * t);
        light = mix(s.c1.rgb, vec3f(1.0, 0.92, 0.78), 0.65) * 1.5 * exp(-t * 12.0) * select(1.0, 0.06, kind == 8u);
        if (t > 0.6) { r = 0.0; }
      }
    } else {
      let dir = heading(s, i);
      if (j == 0u) {
        p = place(s, i, dir, t);
        r = px * 4.0 * (1.0 + 0.25 * dir.z);
        light = mix(colourOf(s, i, t), vec3f(1.0), 0.14) * alight(s, i, t) * 6.0 * (1.0 + 0.4 * dir.z);
        if (kind == 9u) { light = vec3f(1.0, 0.74, 0.40) * 2.0 * step(t, s.c2.w); }
        if (kind == 2u) { light *= 0.45; }
      } else {
        let salt = u32(s.how.y) * 5u + index * 11u;
        let h1 = hash(salt); let h2 = hash(salt + 1u); let h3 = hash(salt + 2u);
        let b = h2 * TAU;
        if (kind == 5u) { // little cracks at the end of the way
          let born = s.how.z * (0.40 + 0.56 * h1);
          let age = t - born;
          if (age > 0.0 && age < 0.09) {
            p = place(s, i, dir, born) + vec2f(cos(b), sin(b)) * 0.017 * sqrt(h3);
            r = px * (2.4 + 3.4 * h3);
            light = vec3f(1.0, 0.88, 0.62) * 8.0 * (1.0 - age / 0.09);
          }
        } else {
          let whole = select(s.how.z * 0.92, s.c2.w, kind == 9u);
          let born = whole * (f32(j) - 1.0 + h1) / k.sparks;
          let age = t - born;
          let lasts = (0.35 + 0.95 * h3) * select(1.0, 0.55, kind == 9u || kind == 8u) * select(1.0, 1.35, kind == 2u);
          if (age > 0.0 && age < lasts) {
            let loose = 1.0 - exp(-3.0 * age);
            p = place(s, i, dir, born) + vec2f(cos(b), sin(b)) * 0.010 * h3 * loose + vec2f(0.045 * cfg.look.z, 0.050) * (age - loose / 3.0);
            let fade = 1.0 - age / lasts;
            let blink = 0.25 + 1.5 * step(0.62, hash(salt + u32(t * 24.0 + h2 * 9.0) * 7919u));
            r = px * (2.2 + 1.4 * h2);
            light = mix(vec3f(1.0, 0.30, 0.07), mix(s.c1.rgb, vec3f(1.0, 0.72, 0.36), 0.6), fade) * fade * blink * 3.2 * (1.0 - 0.6 * smoothstep(0.6, 1.0, born / whole));
            if (kind == 8u) { light = mix(light, light.ggg * 1.3, 0.35); }
          }
        }
      }
    }
  }
  if (r <= 0.0) { return Mark(NOTHING, vec2f(0.0), vec3f(0.0)); }
  let q = vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0;
  return Mark(clip(p + q * r), q, light);
}
@fragment fn fsSpark(v: Mark) -> @location(0) vec4f {
  let d = dot(v.q, v.q);
  return vec4f(v.light * max(exp(-4.0 * d) - 0.018, 0.0), 0.0);
}
@compute @workgroup_size(8, 8) fn halve(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let e = 0.75 / size;
  textureStore(out_, id.xy, 0.25 * (textureSampleLevel(lights, smooth_, uv + e, 0.0) + textureSampleLevel(lights, smooth_, uv - e, 0.0)
    + textureSampleLevel(lights, smooth_, uv + vec2f(e.x, -e.y), 0.0) + textureSampleLevel(lights, smooth_, uv + vec2f(-e.x, e.y), 0.0)));
}

// ---- The smoke drifts with the wind and with the fluid.
@compute @workgroup_size(8, 8) fn drift(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let p = uv * ASPECT;
  let t = cfg.step.x;
  let q = p * 7.0 + vec2f(-0.08 * t, 0.03 * t);
  let curl = vec2f(noise(q + vec2f(0.0, 0.3)) - noise(q - vec2f(0.0, 0.3)), noise(q - vec2f(0.3, 0.0)) - noise(q + vec2f(0.3, 0.0)));
  let v = textureSampleLevel(velocity, smooth_, uv, 0.0).xy / 200.0 + vec2f(0.030 * cfg.look.z, -0.004) + curl * 0.030;
  let from_ = p - v * cfg.step.y;
  var d = textureSampleLevel(smoke, smooth_, from_ / ASPECT, 0.0).x * step(0.0, from_.x) * step(from_.x, 1.6);
  d *= exp(-cfg.step.y * (0.085 + 0.10 * d));
  for (var k = 0u; k < u32(cfg.step.z); k++) {
    let s = puffs[k];
    let a = p - s.xy;
    if (dot(a, a) > 6.0 * s.z * s.z) { continue; }
    d += s.w * exp(-dot(a, a) / (s.z * s.z)) * (0.35 + 1.3 * noise(p * 34.0 + s.xy * 90.0));
  }
  textureStore(out_, id.xy, vec4f(min(d, 3.0), 0.0, 0.0, 1.0));
}

// ---- The shore, painted once: colour, and how much of the light of the shells it sends back.
// On the lake the fourth value is -1, except on the boats.
fn box(p: vec2f, half_: vec2f) -> f32 { let d = abs(p) - half_; return max(d.x, d.y); }
@compute @workgroup_size(8, 8) fn paint(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / size * ASPECT;
  let px = 1.0 / size.y;
  if (p.y > H) {
    var c = vec4f(0.0, 0.0, 0.0, -1.0);
    // Three boats: a hull, people or a mast, a lantern.
    for (var k = 0; k < 3; k++) {
      var at_ = vec3f(0.47, 0.862, 0.052);
      if (k == 1) { at_ = vec3f(1.17, 0.805, 0.034); }
      if (k == 2) { at_ = vec3f(0.24, 0.775, 0.022); }
      let q = (p - at_.xy) / at_.z;
      let e = px / at_.z;
      let keel = 1.18 - 0.55 * pow(clamp(q.y / 0.30, 0.0, 1.0), 1.6);
      var d = max(max(abs(q.x) - keel, -q.y - 0.02 - 0.13 * q.x * q.x), q.y - 0.28);
      if (k != 1) {
        for (var j = 0; j < 2; j++) {
          let m = q - vec2f(select(-0.26, 0.20, j == 1), 0.0);
          let lean = m - vec2f(select(0.05, -0.05, j == 1) * m.y * -2.0, 0.0);
          d = min(d, min(length((lean - vec2f(0.0, -0.40)) * vec2f(1.1, 0.95)) - 0.092, max(length(lean * vec2f(1.0, 0.62) - vec2f(0.0, 0.02)) - 0.215 - 0.03 * lean.y, m.y - 0.05)));
        }
      } else { d = min(d, min(box(q - vec2f(0.0, -1.1), vec2f(0.022, 1.1)), max(max(abs(q.x - 0.04 - 0.30) - 0.30, abs(q.y + 0.26) - 0.055), -1.0))); }
      let body = 1.0 - smoothstep(-e, e, d);
      let lamp = length(q - select(vec2f(0.95, -0.36), vec2f(0.0, -2.2), k == 1));
      let post = 1.0 - smoothstep(-e, e, box(q - vec2f(0.95, -0.16), vec2f(0.016, 0.18)));
      let dark = max(body, select(post, 0.0, k == 1));
      c = mix(c, vec4f(vec3f(0.0035, 0.0040, 0.0070), 0.035), dark);
      let near = exp(-lamp * lamp * 160.0) * 3.0 + 0.05 * exp(-lamp * 4.0);
      c = vec4f(c.rgb + vec3f(1.0, 0.55, 0.20) * near, max(c.a, -1.0 + clamp(near, 0.0, 1.0)));
    }
    textureStore(out_, id.xy, c);
    return;
  }
  var c = mix(vec3f(0.0080, 0.0150, 0.0520), vec3f(0.0520, 0.0640, 0.1550), smoothstep(0.05, H, p.y));
  c += vec3f(0.150, 0.075, 0.050) * exp(-(H - p.y) * 11.0) * (0.6 + 0.8 * noise(vec2f(p.x * 3.0, 1.0)));
  let cell = vec2i(floor(p * 52.0));
  let star = length(fract(p * 52.0) - 0.2 - 0.6 * vec2f(hash2(cell), hash2(cell + 99)));
  c += vec3f(0.7, 0.8, 1.0) * step(hash2(cell + 501), 0.26) * exp(-star * star * 1100.0) * (0.15 + 0.7 * hash2(cell + 7)) * smoothstep(0.62, 0.25, p.y);
  var a = 0.0;
  for (var k = 0; k < 3; k++) {
    let f = f32(k);
    let top = H - (0.135 - 0.044 * f) * (0.35 + 0.95 * noise(vec2f(p.x * (2.1 + 1.3 * f) + 4.7 * f + 2.0, 5.0))) - 0.008 * noise(vec2f(p.x * (17.0 + 20.0 * f), 3.0 + f)) - 0.004 * f * noise(vec2f(p.x * 90.0, 8.0));
    let inside = smoothstep(-px, px, p.y - top);
    let rough = 0.65 + 0.7 * fbm(vec2f(p.x * 30.0, p.y * 60.0) + 9.0 * f);
    c = mix(c, mix(vec3f(0.0300, 0.0370, 0.0880), vec3f(0.0090, 0.0140, 0.0300), f / 2.0) * rough, inside);
    a = mix(a, (0.030 + 0.012 * f) * rough, inside);
    // Lights of farms on the slopes.
    let farm = vec2i(floor(p * vec2f(60.0, 110.0)));
    let dot_ = length((fract(p * vec2f(60.0, 110.0)) - 0.5) / vec2f(60.0, 110.0));
    c += inside * vec3f(1.0, 0.60, 0.26) * step(hash2(farm + 31 * k), 0.035 * f) * exp(-pow(dot_ / 0.0011, 2.0)) * 0.8;
  }
  // The town along the shore: houses, a church, lamps.
  for (var k = 0; k < 2; k++) {
    let step_ = 0.021 + 0.006 * f32(k);
    let n = floor(p.x / step_ + 0.37 * f32(k));
    let luck = hash(u32(n) + 400u * u32(k) + 21u);
    let town = smoothstep(0.30, 0.62, noise(vec2f(n * step_ * 3.4 + 1.3, 2.0)) + 0.10);
    let x = fract(p.x / step_ + 0.37 * f32(k)) - 0.5;
    let high = (0.010 + 0.024 * luck * luck + 0.006 * hash(u32(n) + 77u)) * town;
    let roof = H - high - 0.007 * town * (1.0 - 2.0 * abs(x));
    if (p.y > roof && town > 0.05) {
      let wall = mix(vec3f(0.030, 0.021, 0.021), vec3f(0.016, 0.017, 0.028), hash(u32(n) + 5u));
      c = wall * (0.6 + 0.8 * smoothstep(H - 0.03, H, p.y));
      a = 0.075;
      let g = vec2f(x * step_, p.y - H) / vec2f(0.0042, 0.0062);
      let w = abs(fract(g) - 0.5);
      let lit = step(0.52, hash2(vec2i(floor(g)) + vec2i(i32(n) * 13, 7 + k)));
      if (p.y > H - high && w.x < 0.24 && w.y < 0.28 && abs(x) < 0.42) { c += mix(vec3f(1.0, 0.56, 0.20), vec3f(1.0, 0.80, 0.52), luck) * lit * 0.75; }
    }
  }
  let church = p - vec2f(1.075, H);
  if (max(abs(church.x) - 0.0075, -church.y - 0.050) < 0.0 || (church.y < -0.050 && abs(church.x) < 0.0075 * (1.0 - (-church.y - 0.050) / 0.034) && church.y > -0.084)) {
    c = vec3f(0.26, 0.155, 0.075) * (0.35 + 0.9 * smoothstep(-0.07, 0.0, church.y)); a = 0.09;
    if (abs(church.x) < 0.0020 && abs(church.y + 0.040) < 0.0045) { c = vec3f(0.9, 0.55, 0.2); }
  }
  let lampAt = vec2f((fract(p.x * 27.0) - 0.5) / 27.0, p.y - H + 0.0065);
  let glow = length(lampAt);
  c += vec3f(1.0, 0.60, 0.25) * (1.7 * exp(-pow(glow / 0.0014, 2.0)) + 0.10 * exp(-glow * 210.0)) * step(0.25, hash(u32(p.x * 27.0) + 900u));
  let quay = smoothstep(H - 0.0035, H - 0.0025, p.y);
  c = mix(c, vec3f(0.006, 0.006, 0.010), quay * 0.8);
  textureStore(out_, id.xy, vec4f(c, a));
}

// ---- The evening as it is seen.
struct Seen { @builtin(position) clipPos: vec4f, @location(0) uv: vec2f }
@vertex fn vsView(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) * cfg.view.yz + 0.5 + vec2f(0.0, cfg.view.w));
}
fn light(uv: vec2f, level: f32) -> vec3f { return textureSampleLevel(lights, smooth_, uv, level).rgb; }
// The same on the smallest copies, a few cells wide: read with a cubic curve, or the cells show as squares in the smoke.
fn glow(uv: vec2f, level: f32) -> vec3f {
  let size = vec2f(textureDimensions(lights, i32(level)));
  let at = uv * size - 0.5;
  let f = fract(at);
  let g = 1.0 - f;
  let w0 = g * g * g / 6.0;
  let w1 = 2.0 / 3.0 - 0.5 * f * f * (2.0 - f);
  let w3 = f * f * f / 6.0;
  let near = w0 + w1;
  let a = (floor(at) - 0.5 + w1 / near) / size;
  let b = (floor(at) + 1.5 + w3 / (1.0 - near)) / size;
  return mix(mix(light(b, level), light(vec2f(a.x, b.y), level), near.x), mix(light(vec2f(b.x, a.y), level), light(a, level), near.x), near.y);
}
fn above(p: vec2f, level: f32, fine: f32) -> vec3f {
  let uv = p / ASPECT;
  let back = textureSampleLevel(backdrop, smooth_, vec2f(uv.x, min(uv.y, H - 0.001)), 0.0);
  var far = glow(uv, 7.0) + 0.6 * light(vec2f(uv.x, 0.35), 8.0);
  far /= 1.0 + 9.0 * max(far.r, max(far.g, far.b));
  var c = back.rgb + max(back.a, 0.0) * far * 60.0 + far * vec3f(0.25, 0.27, 0.36) * step(back.a, 0.002);
  let d = textureSampleLevel(smoke, smooth_, uv, 0.0).x * cfg.look.w * mix(1.0, fine, 0.75);
  let cover = 1.0 - exp(-d * 1.1);
  if (cover > 0.002) {
    // Each size takes over where the smaller one ends: a missing size leaves a straight edge.
    var lit = glow(uv, 4.0) * 0.5 + glow(uv, 5.0) * 0.9 + glow(uv, 6.0) * 0.8 + glow(uv, 7.0) * 0.6 + glow(uv, 8.0) * 0.4;
    lit *= 3.2 / (1.0 + 3.4 * max(lit.r, max(lit.g, lit.b)));
    c = mix(c, c * 0.6 + vec3f(0.020, 0.024, 0.042) + lit, cover);
  }
  let direct = light(uv, level);
  return c + direct / (1.0 + 0.09 * max(direct.r, max(direct.g, direct.b))); // many shells at once do not burn the picture
}
@fragment fn fsView(v: Seen) -> @location(0) vec4f {
  let p = v.uv * ASPECT;
  let t = cfg.step.x;
  let q = p * 9.0 - vec2f(0.27 * cfg.look.z * t, 0.0);
  var col: vec3f;
  let fine = 0.30 + 1.4 * smoothstep(0.15, 0.85, fbm(q + 1.2 * noise(q * 0.8 + 0.06 * t)));
  if (p.y < H) { col = above(p, 0.0, fine); }
  else {
    // The lake: each point mirrors a tall, broken streak of the sky. Heights are squeezed so that the shells fit in.
    let d = p.y - H;
    let depth = 1.0 / (d + 0.016);
    let a = vec2f((p.x - 0.8) * depth * 0.55, depth * 1.6);
    let slope = vec2f(noise(a * vec2f(7.0, 5.0) + vec2f(0.5 * t, 0.9 * t)) - 0.5, noise(a * vec2f(4.0, 9.0) + vec2f(-0.4 * t, 1.3 * t)) - 0.5)
      + 0.6 * vec2f(noise(a * vec2f(19.0, 15.0) - vec2f(0.8 * t, 1.6 * t)) - 0.5, noise(a * vec2f(13.0, 25.0) + vec2f(0.9 * t, 1.9 * t)) - 0.5);
    let ripple = 0.010 + 0.30 * d;
    var sum = vec3f(0.0);
    let start = hash2(vec2i(v.clipPos.xy));
    for (var k = 0; k < 9; k++) {
      let u = (f32(k) + start) / 9.0 * 2.0 - 1.0;
      let y = d * 2.55 + (slope.y * 1.5 + u * 0.42) * ripple;
      sum += above(vec2f(p.x + slope.x * ripple * 0.13 + u * 0.0010, H - abs(y) - 0.0015), 1.2, 1.0);
    }
    let near = d / (1.0 - H);
    var calm = light(vec2f(v.uv.x, 0.45), 7.0) + light(vec2f(0.5, 0.35), 8.0);
    calm /= 1.0 + 5.0 * max(calm.r, max(calm.g, calm.b));
    col = sum / 9.0 * mix(1.0, 0.72, near) * vec3f(0.84, 0.93, 1.0) * (1.0 + 0.55 * slope.y) + vec3f(0.0040, 0.0090, 0.0220) + calm * vec3f(0.16, 0.19, 0.25);
    // The boats, and the dark patch each one leaves on the water.
    let boat = textureSampleLevel(backdrop, smooth_, v.uv, 0.0);
    let shade = textureSampleLevel(backdrop, smooth_, v.uv + vec2f(slope.x * 0.006, -0.020 - 0.03 * near + slope.y * 0.006), 0.0);
    col *= 1.0 - 0.55 * smoothstep(-0.9, 0.0, shade.a) * step(shade.r, 0.02);
    col += shade.rgb * step(0.02, shade.r) * 0.25;
    col = mix(col, boat.rgb + calm * 0.7, smoothstep(-0.95, -0.05, boat.a));
  }
  let corner = length((v.uv - 0.5 - vec2f(0.0, cfg.view.w)) / cfg.view.yz);
  col *= 1.0 - 0.25 * smoothstep(0.45, 0.75, corner);
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3f(luma), col, cfg.look.y), vec3f(0.0)) * cfg.look.x;
  if (cfg.step.w > 0.5) { col *= smoothstep(-0.002, 0.002, textureSampleLevel(solid, smooth_, v.uv, 0.0).g); }
  return vec4f(col, 0.0);
}
`;

// Colours of the salts that burn: strontium, barium, copper, sodium, magnesium…
const RED = [1, .10, .06], GREEN = [.16, 1, .22], BLUE = [.13, .30, 1], GOLD = [1, .60, .20], SILVER = [.86, .92, 1], VIOLET = [.62, .16, 1], PINK = [1, .22, .52], AQUA = [.10, .85, .92], ORANGE = [1, .34, .06], LEMON = [1, .88, .26];
const PAIRS = [[RED, GOLD], [BLUE, SILVER], [GREEN, VIOLET], [VIOLET, AQUA], [PINK, LEMON], [AQUA, PINK], [ORANGE, BLUE], [GOLD, RED], [LEMON, GREEN], [SILVER, RED], [BLUE, ORANGE], [PINK, BLUE]];
const EMBER = [1, .34, .08];
const newWorld = () => ({ seed: 20261224, time: 0, next: .3, act: 0, quiet: 0, cue: [], shells: [], last: [] });

export async function makeFireworks(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Feu d’artifice", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("fireworks.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const add = { srcFactor: "one", dstFactor: "one" };
  const raster = (name, target, topology) => device.createRenderPipelineAsync({ label: "fireworks " + name, layout: "auto", primitive: { topology },
    vertex: { module: shader, entryPoint: "vs" + name }, fragment: { module: shader, entryPoint: "fs" + name, targets: [{ format: target, blend: { color: add, alpha: add } }] } });
  const [paint, halve, drift, tails, sparks, view] = await Promise.all([kernel("paint"), kernel("halve"), kernel("drift"),
    raster("Tail", "rgba16float", "triangle-strip"), raster("Spark", "rgba16float", "triangle-strip"), raster("View", format, "triangle-list")]);

  const buffer = (label, size, usage) => device.createBuffer({ label: "fireworks " + label, size, usage: usage | GPUBufferUsage.COPY_DST });
  const data = new Float32Array(16), shellData = new Float32Array(SHELLS * 16), puffData = new Float32Array(SPOTS * 4);
  const params = buffer("params", data.byteLength, GPUBufferUsage.UNIFORM), shellBuf = buffer("shells", shellData.byteLength, GPUBufferUsage.STORAGE), puffBuf = buffer("puffs", puffData.byteLength, GPUBufferUsage.STORAGE);
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST;
  const texture = (label, size, mipLevelCount = 1) => device.createTexture({ label: "fireworks " + label, size, mipLevelCount, format: "rgba16float", usage });
  const airs = [texture("smoke 0", [480, 300]), texture("smoke 1", [480, 300])];
  let lights = null, levels = [], backdrop = null, columns = 0, now = 0, late = 0, enabled = false, wipe = false, solidSeen = null;
  let world = null, puffs = 0, seen = [1, 1], size = 1, shift = 0, rate = 1, big = 1, chosen = 0, tints = null, density = 1;

  const random = () => { world.seed = world.seed * 16807 % 2147483647; return world.seed / 2147483647; };
  const pick = list => list[Math.floor(random() * list.length)];
  const puff = (x, y, r, amount) => { if (puffs < SPOTS) puffData.set([x, y, r, amount], puffs++ * 4); };
  function colours(kind) {
    if (tints) { const a = pick(tints); return [a, kind === 2 || kind === 3 ? EMBER : pick(tints)]; }
    if (kind === 2) return [random() < .75 ? GOLD : SILVER, EMBER];
    if (kind === 3) return [pick([GOLD, GOLD, GREEN, SILVER]), EMBER];
    if (kind === 8) return [pick([SILVER, GOLD, AQUA]), GOLD];
    if (kind === 7) return [random() < .7 ? RED : PINK, RED];
    return pick(PAIRS);
  }
  // A shell bursts at (x, y); the rocket that carries it leaves the barge now.
  function fire({ x, y, kind, pair, rise = 1.25, r = 1, from, auto }) {
    if (world.shells.length > SHELLS - 2) return;
    const [c1, c2] = pair ?? colours(kind), wet = kind === 8;
    const radius = [.215, .245, .275, .265, .215, .225, .230, .150, .40][kind] * (.86 + .28 * random()) * r * size * big;
    if (auto) y = Math.max(y, .5 + shift - .5 * seen[1] + radius * .92);
    const start = from ?? .8 + (x - .8) * .35 + (random() - .5) * .04;
    if (!wet) world.shells.push({ x, y, r: radius, kind: 9, seed: 1 + Math.floor(random() * 60000), life: rise + .7, stars: 1, c1, c2, from: start, rise, born: world.time });
    world.shells.push({ x, y: wet ? H + .004 : y, r: radius, kind, seed: 1 + Math.floor(random() * 60000), life: KINDS[kind][2], stars: KINDS[kind][5], c1, c2, from: start, rise, born: world.time + (wet ? 0 : rise), smoke: true });
  }
  const anyKind = () => chosen ? chosen - 1 : pick([0, 0, 1, 1, 1, 2, 2, 3, 4, 5, 5, 6, 6, 7]);
  const later = (wait, shell) => world.cue.push({ at: world.time + wait, shell });
  // The show: one figure after another, and a bouquet now and then.
  function direct() {
    const wide = .8 * seen[0], roof = .5 + shift - .5 * seen[1], high = u => roof + (H - roof) * (.20 + .30 * u), x = u => .8 + wide * u;
    const act = world.act++ % 9, kind = anyKind();
    let rest = 1.5;
    if (act === 8) { // bouquet
      for (let k = 0; k < 13; k++) later(.16 * k, { x: x(1.5 * random() - .75), y: high(random()), kind: k % 3 ? anyKind() : chosen ? kind : 1, r: .95 });
      for (let k = 0; k < 4; k++) later(2.3 + .12 * k, { x: x(-.6 + .4 * k), y: high(.1 + .2 * random()), kind: chosen ? kind : 2, r: 1.15 });
      rest = 6.2;
    } else if (act === 3) { // a wave of fans on the water
      const pair = colours(8);
      for (let k = 0; k < 6; k++) later(.17 * k, { x: x(-.72 + .288 * k), y: H, kind: 8, pair, r: .85 });
      later(.9, { x: x(0), y: high(.1), kind, r: 1.2 }); rest = 2.6;
    } else if (act === 1 || act === 6) { // the same shell on both sides, then one between
      const pair = colours(kind), y = high(.3 + .5 * random()), gap = .42 + .2 * random();
      later(0, { x: x(-gap), y, kind, pair }); later(0, { x: x(gap), y, kind, pair }); later(.7, { x: x(.1 * (random() - .5)), y: high(0), kind: anyKind(), r: 1.15 }); rest = 2.5;
    } else if (act === 5) { // five in a row
      const pair = colours(kind);
      for (let k = 0; k < 5; k++) later(.2 * k, { x: x(-.68 + .34 * k), y: high(.75 - .3 * Math.sin(k * Math.PI / 4)), kind, pair, r: .72 }); rest = 2.7;
    } else {
      later(0, { x: x(1.2 * random() - .6), y: high(random()), kind, r: 1.1 });
      if (random() < .6) later(.45 + .4 * random(), { x: x(1.3 * random() - .65), y: high(random()), kind: anyKind(), r: .85 });
    }
    world.next = world.time + rest / Math.max(rate, .05);
  }
  function step(playEffect) {
    world.time += 1 / 60;
    if (rate > 0 && world.time >= world.next && world.time > world.quiet) direct();
    if (world.cue.length) { const due = world.cue.filter(c => c.at <= world.time); world.cue = world.cue.filter(c => c.at > world.time); for (const c of due) fire({ ...c.shell, auto: true }); }
    for (const s of world.shells) {
      const age = world.time - s.born;
      if (s.kind !== 9 && !s.sounded && age >= 0) {
        s.sounded = true;
        const x = .5 + (s.x - .8) / (1.6 * seen[0]);
        if (s.kind === 8) playEffect?.("water", .45, x, .82);
        else playEffect?.("shell", .26 + .72 * s.r, x, 1.36 - s.r, .09);
      }
      if (s.kind === 9) { // a thin trail of smoke
        const u = age / s.rise;
        if (u < 1 && random() < .35) puff(s.from + (s.x - s.from) * u, H + (s.y - H) * (1 - (1 - u) ** 2), .009, .10);
      } else if (s.smoke && age >= .12) {
        s.smoke = false;
        const wet = s.kind === 8;
        for (let k = 0; k < 7; k++) { const a = random() * 6.28, d = s.r * .62 * Math.sqrt(random()); puff(s.x + d * Math.cos(a), wet ? H - .02 - .1 * random() * s.r : s.y + d * Math.sin(a), s.r * (.20 + .18 * random()), wet ? .06 : .24); }
      }
    }
    world.shells = world.shells.filter(s => world.time - s.born < s.life);
  }
  // A touch sends a rocket to the finger; a drag sends one after another.
  function fingers(config) {
    const held = [];
    if (config.drawing) held.push({ id: "mouse", from: config.brushStart ?? config.brush, to: config.brush });
    (config.contacts ?? []).forEach((c, i) => { if (!c.released) held.push({ id: c.id ?? i, from: c.start ?? c.end, to: c.end }); });
    const next = [];
    for (const { id, from, to } of held) {
      const old = world.last.find(f => f.id === id), way = old ? Math.hypot((to[0] - old.x) * 1.6, to[1] - old.y) : 1;
      if (old && (way < (to[1] > H - .03 ? .26 : .10) || world.time - old.at < .09)) { next.push(old); continue; }
      const at = old ? to : from, kind = anyKind(), pair = colours(kind);
      for (const t of copies(config.symmetry)) {
        const q = t ? mapPoint(at, t) : at, x = q[0] * 1.6;
        fire(q[1] > H - .03 ? { x, y: H, kind: 8 } : { x, y: q[1], kind, pair, rise: .55 + .55 * (H - q[1]), r: old ? .75 : 1.1 });
      }
      next.push({ id, x: to[0], y: to[1], at: world.time });
      world.quiet = world.time + 3.5;
    }
    world.last = next;
  }

  function update(pass, velocityView, solidView, config, dt, reset, canvas, palette, solidActive, playEffect) {
    const was = enabled;
    enabled = config.mode === 16 && config.combLava === 2;
    if (!enabled) return;
    const dispatch = (pipeline, entries, w, h) => { pass.setPipeline(pipeline); pass.setBindGroup(0, bind(pipeline, entries)); pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8)); };
    const wanted = config.quality === "eco" ? 1152 : 1920, aspect = canvas.width / canvas.height;
    seen = [Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect)];
    shift = config.tunnel ? (1 - seen[1]) / 2 : 0;
    size = Math.min(1, .25 + 1.2 * seen[0], .25 + .75 * seen[1]);
    rate = config.fireRate ?? 1; big = config.fireSize ?? 1; chosen = config.fireShell ?? 0; density = config.fireSmoke ?? 1;
    tints = (config.palette ?? "scene") === "scene" ? null : Array.from({ length: 8 }, (_, k) => [0, 1, 2].map(c => palette[k * 4 + c])).filter(c => Math.max(...c) > .12)
      .map(c => { const top = Math.max(...c), low = Math.min(...c) * .75; return c.map(v => (v - low) / (top - low)); });
    if (tints && !tints.length) tints = [SILVER];
    let again = reset || !was || !world;
    if (wanted !== columns) {
      lights?.destroy(); backdrop?.destroy();
      columns = wanted;
      const area = [columns, columns / 1.6];
      lights = texture("lights", area, LEVELS); backdrop = texture("backdrop", area);
      levels = Array.from({ length: LEVELS }, (_, baseMipLevel) => lights.createView({ baseMipLevel, mipLevelCount: 1 }));
      dispatch(paint, [[4, backdrop.createView()]], ...area);
    }
    if (again) { world = newWorld(); late = 0; wipe = true; }
    late += dt;
    const steps = again ? 0 : Math.min(3, Math.floor(late * 60 + 1e-3));
    if (!again) late = steps === 3 ? 0 : Math.max(0, late - steps / 60);
    puffs = 0;
    if (steps) fingers(config); else if (!config.drawing && !config.contacts?.length) world.last = [];
    for (let i = 0; i < steps; i++) step(playEffect);
    data.set([(world.time + late) % 3600, steps / 60, puffs, solidActive ? 1 : 0, aspect, ...seen, shift, config.exposure ?? 1, config.saturation ?? 1, config.fireWind ?? .3, density, columns / 1.6, Math.max(size, .7), 0, 0]);
    device.queue.writeBuffer(params, 0, data);
    solidSeen = solidView;
    if (!steps || wipe) return;
    if (puffs) device.queue.writeBuffer(puffBuf, 0, puffData, 0, puffs * 4);
    dispatch(drift, [[0, params], [1, sampler], [3, puffBuf], [4, airs[1 - now].createView()], [5, velocityView], [6, airs[now].createView()]], 480, 300);
    now = 1 - now;
  }
  // All the light of the shells, then its blurred copies.
  function prepareDraw(encoder) {
    if (!enabled) return;
    if (wipe) for (const t of airs) encoder.beginRenderPass({ colorAttachments: [{ view: t.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }] }).end();
    wipe = false;
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: levels[0], clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }] });
    const live = world.shells.map(s => ({ ...s, age: world.time + late - s.born })).filter(s => s.age > 0);
    if (live.length) {
      live.forEach((s, i) => shellData.set([s.x, s.y, s.r, s.age, s.kind, s.seed, s.life, s.stars, ...s.c1, s.from, ...s.c2, s.rise], i * 16));
      device.queue.writeBuffer(shellBuf, 0, shellData, 0, live.length * 16);
      pass.setPipeline(tails); pass.setBindGroup(0, bind(tails, [[0, params], [2, shellBuf]]));
      live.forEach((s, i) => pass.draw((SEGMENTS + 1) * 2, s.stars, 0, i * 65536));
      pass.setPipeline(sparks); pass.setBindGroup(0, bind(sparks, [[0, params], [2, shellBuf]]));
      live.forEach((s, i) => pass.draw(4, s.stars * (KINDS[s.kind][4] + 1) + 1, 0, i * 65536));
    }
    pass.end();
    const blur = encoder.beginComputePass();
    blur.setPipeline(halve);
    for (let k = 1; k < LEVELS; k++) {
      blur.setBindGroup(0, bind(halve, [[1, sampler], [4, levels[k]], [7, levels[k - 1]]]));
      blur.dispatchWorkgroups(Math.ceil((columns >> k) / 8), Math.ceil((columns / 1.6 >> k) / 8));
    }
    blur.end();
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(view);
    pass.setBindGroup(0, bind(view, [[0, params], [1, sampler], [6, airs[now].createView()], [7, lights.createView()], [8, backdrop.createView()], [9, solidSeen]]));
    pass.draw(3);
  }
  const keep = () => enabled && world ? { gpu: [airs[now]], get memo() { return { now, late, world: structuredClone(world) }; } } : null;
  function recall(memo) { ({ now, late } = memo); world = structuredClone(memo.world); wipe = false; }
  return { update, prepareDraw, draw, isActive: () => enabled, keep, recall };
}
