// Frost on a window (view "Caustiques", drawing "Vitre givrée"). Ferns of ice grow here, on the processor: a stem throws
// barbs on both sides, each barb throws finer ones, and a tip stops at the first ice it meets. The graphics card keeps the
// ice they lay, melts it where a finger or a drop passes, and shows the winter evening behind the glass.
import { copies, mapPoint } from "./strokes.js";

const GX = 800, GY = 500, CELL = 1 / GY; // where there is ice: number of the branch that laid it
const WX = 160, WY = 100; // until when the glass stays too warm to freeze
const TIPS = 6000, TIP = 10, DROPS = 420, DROP = 6, LINES = 14000, SPOTS = 64;
const shaderCode = `
struct Params {
  step: vec4f, // dt of all the steps, time, number of warm spots, solidActive
  view: vec4f, // canvas aspect, part of the domain seen, tunnel shift
  look: vec4f, // exposure, saturation, lines or drops drawn at the size of the picture (height), -
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var smooth_: sampler;
@group(0) @binding(2) var<storage, read> spots: array<vec4f, ${SPOTS}>; // place, radius, heat
@group(0) @binding(3) var pane: texture_2d<f32>; // ice, rime around it, heat, film of water
@group(0) @binding(4) var out_: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var<storage, read> marks: array<vec4f>;
@group(0) @binding(6) var evening: texture_2d<f32>;
@group(0) @binding(7) var water: texture_2d<f32>;
@group(0) @binding(8) var solid: texture_2d<f32>;

const ASPECT = vec2f(1.6, 1.0);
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

// ---- The glass: heat melts the ice into a film of water, rime creeps out from the ferns.
fn at(p: vec2i) -> vec4f { return textureLoad(pane, clamp(p, vec2i(0), vec2i(textureDimensions(pane)) - 1), 0); }
@compute @workgroup_size(8, 8) fn weather(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let h = cfg.step.x;
  let i = vec2i(id.xy);
  let p = (vec2f(id.xy) + 0.5) / vec2f(size) * ASPECT;
  var c = at(i);
  let around = at(i + vec2i(2, 0)) + at(i - vec2i(2, 0)) + at(i + vec2i(0, 2)) + at(i - vec2i(0, 2));
  let near = max(max(at(i + vec2i(1, 0)).x, at(i - vec2i(1, 0)).x), max(at(i + vec2i(0, 1)).x, at(i - vec2i(0, 1)).x));
  var heat = c.z + (0.25 * around.z - c.z) * min(6.0 * h, 0.6);
  for (var k = 0u; k < u32(cfg.step.z); k++) {
    let s = spots[k];
    let q = p - s.xy;
    if (dot(q, q) > s.z * s.z * 2.0) { continue; }
    heat = max(heat, s.w * (1.0 - smoothstep(0.55 * s.z, 1.15 * s.z, length(q) * (0.92 + 0.16 * noise(p * 60.0)))));
  }
  let gone = 1.0 - exp(-h * 9.0 * max(heat - 0.08, 0.0));
  let melted = c.x * gone;
  let rimeMelted = c.y * (1.0 - exp(-h * 14.0 * max(heat - 0.04, 0.0)));
  let feeds = select(0.0, 1.0, max(c.x, near) > 0.15);
  var rime = c.y - rimeMelted + h * (0.75 * feeds * (1.0 - c.y) + 14.0 * (0.25 * around.y - c.y) * step(heat, 0.05));
  let film = (c.w + 0.8 * melted + 0.5 * rimeMelted) * exp(-h * 0.13);
  textureStore(out_, id.xy, vec4f(c.x - melted, clamp(rime, 0.0, 1.0), heat * exp(-h * 0.9), min(film, 1.0)));
}

// ---- Branches of ice, one short line per step, kept where they are the thickest.
struct Line { @builtin(position) clipPos: vec4f, @location(0) side: vec2f, @location(1) @interpolate(flat) thick: f32 }
@vertex fn vsLine(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Line {
  let seg = marks[2u * i];
  let how = marks[2u * i + 1u]; // half width, thickness
  let along = seg.zw - seg.xy;
  let n = along / max(length(along), 1e-6);
  let grow = how.x + 1.0 / cfg.look.z;
  let corner = vec2f(f32(v & 1u), f32(v >> 1u) * 2.0 - 1.0);
  let p = mix(seg.xy - n * grow * 0.6, seg.zw + n * grow * 0.6, corner.x) + vec2f(-n.y, n.x) * corner.y * grow;
  return Line(vec4f(p.x / 1.6 * 2.0 - 1.0, 1.0 - 2.0 * p.y, 0.0, 1.0), vec2f(corner.y * grow / how.x, 0.0), how.y);
}
@fragment fn fsLine(v: Line) -> @location(0) vec4f {
  let d = abs(v.side.x);
  return vec4f(v.thick * (1.0 - 0.55 * min(d, 1.0)) * (1.0 - smoothstep(0.7, 1.35, d)), 0.0, 0.0, 0.0);
}

// ---- Drops: round hills that melt into one another.
struct Drop { @builtin(position) clipPos: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) size: f32 }
@vertex fn vsDrop(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Drop {
  let d = marks[i]; // place, radius, speed
  let corner = vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0;
  let long = 1.0 + min(d.w * 1.3, 0.9);
  let q = corner * 1.7;
  let p = d.xy + vec2f(q.x, q.y * long - select(0.0, 0.5 * (long - 1.0), q.y < 0.0)) * d.z;
  return Drop(vec4f(p.x / 1.6 * 2.0 - 1.0, 1.0 - 2.0 * p.y, 0.0, 1.0), q, d.z);
}
@fragment fn fsDrop(v: Drop) -> @location(0) vec4f {
  let f = max(1.0 - dot(v.q, v.q) / 2.89, 0.0);
  return vec4f(f * f * 1.0, f * f * v.size * 60.0, 0.0, 0.0);
}

// ---- Outside: a winter evening, painted once.
fn fir(p: vec2f, foot: vec2f, high: f32) -> vec2f { // how far inside, and how much snow
  let t = (p.y - foot.y + high) / high;
  if (t < -0.02 || t > 1.0) { return vec2f(-1.0, 0.0); }
  let tier = t * 6.0 + 0.25 * noise(p * 60.0);
  let half_ = high * 0.24 * (0.04 + t) * (0.55 + 0.45 * fract(tier)) * (0.85 + 0.3 * noise(vec2f(p.x * 90.0, p.y * 30.0)));
  return vec2f((half_ - abs(p.x - foot.x)) / high, smoothstep(0.55, 0.15, fract(tier)) * step(0.06, t));
}
@compute @workgroup_size(8, 8) fn paint(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / size * ASPECT;
  // Sky, moon and stars.
  var c = mix(vec3f(0.012, 0.022, 0.085), vec3f(0.060, 0.105, 0.300), smoothstep(0.0, 0.42, p.y));
  c = mix(c, vec3f(0.62, 0.30, 0.22), 0.85 * smoothstep(0.34, 0.63, p.y + 0.03 * fbm(vec2f(p.x * 3.0, p.y * 12.0))));
  let cloud = smoothstep(0.45, 0.75, fbm(vec2f(p.x * 2.6, p.y * 9.0) + 3.0));
  c += cloud * vec3f(0.050, 0.045, 0.085) * smoothstep(0.02, 0.3, p.y);
  let moon = length(p - vec2f(0.65, 0.19));
  c += vec3f(0.22, 0.27, 0.40) * exp(-moon * 9.0) + vec3f(0.35, 0.36, 0.40) * exp(-moon * 34.0);
  c = mix(c, vec3f(1.02, 0.98, 0.86) * (0.62 + 0.55 * fbm(p * 38.0)), smoothstep(0.047, 0.044, moon));
  let cell = vec2i(floor(p * 46.0));
  let star = length(fract(p * 46.0) - 0.2 - 0.6 * vec2f(hash2(cell), hash2(cell + 99)));
  c += vec3f(0.9, 0.95, 1.1) * step(hash2(cell + 501), 0.20) * exp(-star * star * 900.0) * smoothstep(0.42, 0.1, p.y) * smoothstep(0.06, 0.10, moon);
  // Two ranges of snowy mountains.
  for (var k = 0; k < 2; k++) {
    let f = f32(k);
    let top = 0.475 + 0.075 * f - 0.20 * (1.0 - 0.35 * f) * pow(abs(noise(vec2f(p.x * (2.3 + 1.4 * f) + 5.0 * f + 1.7, 3.0)) - 0.12), 1.2) - 0.035 * noise(vec2f(p.x * 11.0, 7.0 + f)) - 0.012 * noise(vec2f(p.x * 37.0, 2.0));
    if (p.y > top) {
      let face = noise(vec2f(p.x * 26.0 + (p.y - top) * 34.0, (p.y - top) * 14.0 + 9.0 * f));
      let snow = mix(vec3f(0.075, 0.115, 0.260), vec3f(0.33, 0.33, 0.48), smoothstep(0.42, 0.62, face)) * (1.0 - 0.32 * f);
      c = mix(snow, vec3f(0.42, 0.24, 0.25), (0.50 - 0.22 * f) * smoothstep(0.0, 0.16, p.y - top));
    }
  }
  // Woods at the foot of the mountains, then fields of snow.
  for (var k = 0; k < 46; k++) {
    let x = 1.6 * (f32(k) + 0.8 * hash(u32(k) + 11u)) / 46.0;
    let t = fir(p, vec2f(x, 0.640 + 0.012 * hash(u32(k) + 61u)), 0.075 + 0.055 * hash(u32(k) + 31u));
    if (t.x > 0.0) { c = mix(vec3f(0.016, 0.034, 0.075), vec3f(0.12, 0.17, 0.30), 0.55 * t.y); }
  }
  let land = 0.625 + 0.022 * sin(p.x * 4.1 + 0.6) + 0.008 * sin(p.x * 11.0);
  let lamp = vec2f(0.92, 0.700);
  if (p.y > land) {
    let deep = (p.y - land) / (1.0 - land);
    let drift = fbm(vec2f(p.x * 5.0 + 6.0 * deep, deep * 16.0));
    c = mix(vec3f(0.17, 0.215, 0.41), vec3f(0.075, 0.110, 0.260), smoothstep(0.0, 1.0, deep)) * (0.70 + 0.62 * drift);
    let pool = (p - lamp - vec2f(0.0, 0.055)) * vec2f(1.0, 3.3);
    c += vec3f(1.0, 0.46, 0.13) * (0.52 * exp(-dot(pool, pool) * 60.0) + 0.16 * exp(-length(pool) * 6.0)) * (0.75 + 0.5 * drift);
  }
  // The house, with its light on.
  let h = p - lamp;
  let roof = -0.052 - 0.082 * (1.0 - abs(h.x) / 0.098);
  if (abs(h.x) < 0.080 && h.y < 0.036 && h.y > roof) {
    let board = 0.75 + 0.25 * smoothstep(0.1, 0.25, fract(h.y * 95.0));
    c = vec3f(0.060, 0.032, 0.026) * board;
    for (var k = 0; k < 3; k++) {
      let w = abs(h - vec2f(-0.048 + 0.048 * f32(k), select(-0.018, -0.006, k == 1)));
      let half_ = select(vec2f(0.0135, 0.0155), vec2f(0.0125, 0.0400), k == 1);
      if (w.x < half_.x && w.y < half_.y && k != 1) { c = vec3f(2.6, 1.30, 0.38) * step(0.0014, w.x) * step(0.0014, w.y) + 0.02; }
      if (k == 1 && w.x < half_.x && h.y > -0.022) { c = vec3f(0.17, 0.060, 0.026); }
    }
    let attic = length(h - vec2f(0.0, -0.078));
    if (attic < 0.0125) { c = vec3f(2.3, 1.1, 0.3); }
  }
  if (abs(h.x - 0.050) < 0.0095 && h.y > -0.150 && h.y < roof + 0.02) { c = vec3f(0.055, 0.040, 0.045); }
  if (abs(h.x) < 0.098 && h.y > roof - 0.020 && h.y < roof + 0.004) { c = mix(vec3f(0.42, 0.47, 0.68), vec3f(0.20, 0.25, 0.45), smoothstep(-0.02, 0.004, h.y - roof)); }
  let up = max(-0.150 - h.y, 0.0);
  let plume = h.x - 0.050 - 0.16 * up - 0.020 * sin(up * 26.0) * up * 5.0;
  if (h.y < -0.150) { c = mix(c, vec3f(0.46, 0.42, 0.52), 0.75 * exp(-pow(plume / (0.008 + 0.09 * up), 2.0)) * exp(-up * 6.5) * (0.5 + fbm(p * 24.0))); }
  // Large firs close by, with small lights on one of them.
  for (var k = 0; k < 9; k++) {
    let u = u32(k);
    var foot = vec2f(1.6 * (f32(k) + 0.5 * hash(u + 5u)) / 8.6, 0.735 + 0.11 * hash(u + 15u));
    let high = 0.20 + 0.16 * hash(u + 25u);
    if (abs(foot.x - lamp.x) < 0.17) { foot.x = lamp.x + sign(foot.x - lamp.x + 0.001) * (0.17 + 0.03 * hash(u)); }
    let t = fir(p, foot, high);
    if (t.x > 0.0) {
      c = mix(vec3f(0.010, 0.026, 0.050), vec3f(0.27, 0.33, 0.53), 0.80 * t.y) * (0.75 + 0.5 * noise(p * 130.0));
      c += vec3f(0.30, 0.13, 0.03) * exp(-distance(p, lamp) * 9.0);
    }
    if (k == 6) {
      for (var j = 0; j < 26; j++) {
        let v = (f32(j) + 0.7) / 26.0;
        let q = foot + vec2f(high * 0.19 * v * sin(f32(j) * 2.4), -high * (1.0 - v));
        let tint = 0.5 + 0.5 * cos(f32(j) * 2.1 + vec3f(0.0, 2.1, 4.2));
        c += mix(vec3f(1.0, 0.62, 0.22), tint * tint, 0.45) * 2.6 * exp(-pow(distance(p, q) / 0.0036, 2.0));
      }
    }
  }
  textureStore(out_, id.xy, vec4f(c, 1.0));
}
@compute @workgroup_size(8, 8) fn halve(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let e = 0.5 / size;
  textureStore(out_, id.xy, 0.25 * (textureSampleLevel(evening, smooth_, uv + e, 0.0) + textureSampleLevel(evening, smooth_, uv - e, 0.0)
    + textureSampleLevel(evening, smooth_, uv + vec2f(e.x, -e.y), 0.0) + textureSampleLevel(evening, smooth_, uv + vec2f(-e.x, e.y), 0.0)));
}

// ---- The window as it is seen.
struct Seen { @builtin(position) clipPos: vec4f, @location(0) uv: vec2f }
@vertex fn vsView(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) * cfg.view.yz + 0.5 + vec2f(0.0, cfg.view.w));
}
fn behind(uv: vec2f, level: f32) -> vec3f {
  let e = 0.5 * exp2(level) / vec2f(textureDimensions(evening));
  if (level < 0.5) { return textureSampleLevel(evening, smooth_, uv, level).rgb; }
  return 0.25 * (textureSampleLevel(evening, smooth_, uv + e, level).rgb + textureSampleLevel(evening, smooth_, uv - e, level).rgb
    + textureSampleLevel(evening, smooth_, uv + vec2f(e.x, -e.y), level).rgb + textureSampleLevel(evening, smooth_, uv + vec2f(-e.x, e.y), level).rgb);
}
fn flakes(uv: vec2f, blur: f32) -> f32 { // snow that falls outside, in four depths
  var sum = 0.0;
  let t = cfg.step.y;
  for (var k = 0; k < 4; k++) {
    let f = f32(k);
    let scale = 30.0 - 6.5 * f;
    let q = uv * ASPECT * scale + vec2f(-t * (0.35 + 0.22 * f) + 0.5 * sin(t * 0.4 + f * 2.0) + 7.0 * f, -t * (1.1 + 0.42 * f));
    let cell = vec2i(floor(q));
    let luck = hash2(cell + 131 * k);
    let at_ = vec2f(0.25) + 0.5 * vec2f(hash2(cell + 17 + k), hash2(cell + 57 + k)) + 0.14 * vec2f(sin(t * 1.4 + luck * 50.0), 0.0);
    let r = 0.045 + 0.055 * fract(luck * 13.0) + 0.02 * f + blur;
    let d = length(fract(q) - at_) / r;
    sum += step(luck, 0.30) * exp(-d * d * 1.6) * (0.42 + 0.06 * f) * pow((r - blur) / r, 2.0);
  }
  return sum;
}
@fragment fn fsView(v: Seen) -> @location(0) vec4f {
  let p = v.uv * ASPECT;
  let e = 1.0 / vec2f(textureDimensions(pane));
  let c = textureSampleLevel(pane, smooth_, v.uv, 0.0);
  let l = textureSampleLevel(pane, smooth_, v.uv - vec2f(e.x, 0.0), 0.0); let r = textureSampleLevel(pane, smooth_, v.uv + vec2f(e.x, 0.0), 0.0);
  let u = textureSampleLevel(pane, smooth_, v.uv - vec2f(0.0, e.y), 0.0); let d = textureSampleLevel(pane, smooth_, v.uv + vec2f(0.0, e.y), 0.0);
  let ice = 0.4 * c.x + 0.15 * (l.x + r.x + u.x + d.x);
  let crumbs = noise(p * 330.0) * 0.6 + noise(p * 150.0) * 0.4;
  let rime = c.y * (0.45 + 0.75 * crumbs);
  let slope = vec2f(l.x - r.x, u.x - d.x);
  let n = normalize(vec3f(slope * 1.5 + (vec2f(noise(p * 260.0), noise(p * 260.0 + 40.0)) - 0.5) * 0.7 * c.y, 1.0));
  let cover = clamp(1.0 - exp(-(2.4 * ice + 1.5 * rime)), 0.0, 1.0);
  // Clear glass shows the evening; a film of water makes it wave; ice and rime blur it and scatter its light.
  let wave = (vec2f(noise(p * vec2f(42.0, 17.0)), noise(p * vec2f(42.0, 17.0) + 9.0)) - 0.5) * 0.010 * c.w;
  let shift = v.uv + wave - n.xy * 0.012 * cover;
  let level = clamp(cover * 5.6 + 1.3 * smoothstep(0.1, 0.8, c.w) * (1.0 - cover), 0.0, 6.0);
  let falling = flakes(shift, 0.05 * level);
  var col = behind(shift, level) + vec3f(0.80, 0.86, 1.0) * falling * 0.60;
  var glow = behind(v.uv, 6.0);
  glow = mix(vec3f(dot(glow, vec3f(0.3, 0.5, 0.2))), glow, 0.75);
  glow /= 1.0 + 0.9 * max(glow.r, max(glow.g, glow.b));
  let lit = glow * 1.5 + vec3f(0.300, 0.335, 0.405);
  let towards = normalize(vec3f(-0.45, -0.62, 0.62));
  let shade = 0.55 + 0.75 * max(dot(n, towards), 0.0);
  col = mix(col, lit * shade * (0.36 + 0.42 * rime + 1.70 * ice), 0.90 * cover);
  let edge = pow(max(dot(n, normalize(vec3f(-0.50, -0.70, 0.75))), 0.0), 14.0);
  col += (vec3f(0.72, 0.78, 0.90) + glow) * edge * smoothstep(0.10, 0.50, ice) * 0.75;
  // Facets that catch the moon, one here and there; they blink as the light shimmers.
  let facet = vec2i(floor(p * 420.0));
  let luck = hash2(facet);
  let blink = pow(0.5 + 0.5 * sin(cfg.step.y * (0.5 + 1.3 * fract(luck * 31.0)) + luck * 300.0), 7.0);
  let spot = length(fract(p * 420.0) - 0.5);
  col += vec3f(0.85, 0.95, 1.15) * step(0.962, luck) * blink * smoothstep(0.5, 0.05, spot) * smoothstep(0.15, 0.5, ice + 0.35 * rime) * 1.7;
  // Drops: small lenses that show the evening upside down.
  let w = textureSampleLevel(water, smooth_, v.uv, 0.0);
  if (w.x > 0.12) {
    let g = 1.5 / vec2f(textureDimensions(water));
    let hill = vec2f(textureSampleLevel(water, smooth_, v.uv + vec2f(g.x, 0.0), 0.0).x - textureSampleLevel(water, smooth_, v.uv - vec2f(g.x, 0.0), 0.0).x,
      textureSampleLevel(water, smooth_, v.uv + vec2f(0.0, g.y), 0.0).x - textureSampleLevel(water, smooth_, v.uv - vec2f(0.0, g.y), 0.0).x);
    let big = clamp(w.y / w.x, 0.15, 1.2); // about 60 radii
    let steep = hill * big * 3.4;
    let inside = smoothstep(0.20, 0.30, w.x);
    let m = normalize(vec3f(-steep, 1.0));
    let through = behind(clamp(v.uv + hill * big * vec2f(0.45, 0.65), vec2f(0.01), vec2f(0.99)), 1.2);
    var drop = through * (1.15 - 0.75 * smoothstep(0.55, 1.6, length(steep))) + glow * 0.10;
    drop += vec3f(1.0, 1.05, 1.15) * pow(max(dot(m, normalize(vec3f(-0.42, -0.55, 0.75))), 0.0), 46.0) * 0.95;
    drop += (vec3f(0.9, 0.55, 0.28) * glow * 3.0 + 0.03) * pow(max(dot(m, normalize(vec3f(0.35, 0.65, 0.70))), 0.0), 12.0);
    col = mix(col * (1.0 - 0.35 * smoothstep(0.12, 0.2, w.x)), drop, inside);
  }
  let corner = length((v.uv - 0.5 - vec2f(0.0, cfg.view.w)) / cfg.view.yz);
  col *= 1.0 - 0.30 * smoothstep(0.42, 0.75, corner);
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3f(luma), col, cfg.look.y), vec3f(0.0)) * cfg.look.x;
  if (cfg.step.w > 0.5) { col *= smoothstep(-0.002, 0.002, textureSampleLevel(solid, smooth_, v.uv, 0.0).g); }
  return vec4f(col, 0.0);
}
`;

// ---- The ferns and the drops, in heights of the domain.
const SPEED = [.105, .075, .055], WIDTH = [.0019, .00115, .0008], THICK = [1, .72, .5], EVERY = [.0088, .0056];
const newWorld = () => ({ seed: 20261224, time: 0, uid: 0, tips: 0, drops: 0, pool: 0, last: [], grid: new Uint16Array(GX * GY), warm: new Float32Array(WX * WY),
  tip: new Float32Array(TIPS * TIP), drop: new Float32Array(DROPS * DROP) });

export async function makeFrost(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Givre", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("frost.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const blend = operation => ({ color: { srcFactor: "one", dstFactor: "one", operation }, alpha: { srcFactor: "one", dstFactor: "one", operation } });
  const raster = (name, target, operation, topology) => device.createRenderPipelineAsync({ label: "frost " + name, layout: "auto", primitive: { topology },
    vertex: { module: shader, entryPoint: "vs" + name }, fragment: { module: shader, entryPoint: "fs" + name, targets: [{ format: target, blend: blend(operation) }] } });
  const [weather, paint, halve, lineRaster, dropRaster, view] = await Promise.all([kernel("weather"), kernel("paint"), kernel("halve"),
    raster("Line", "rgba16float", "max", "triangle-strip"), raster("Drop", "rgba16float", "add", "triangle-strip"), raster("View", format, "add", "triangle-list")]);

  const buffer = (label, size, usage) => device.createBuffer({ label: "frost " + label, size, usage: usage | GPUBufferUsage.COPY_DST });
  const data = new Float32Array(12), lineData = new Float32Array(LINES * 8), spotData = new Float32Array(SPOTS * 4), dropData = new Float32Array(DROPS * 4);
  const params = buffer("params", data.byteLength, GPUBufferUsage.UNIFORM), lineBuf = buffer("lines", lineData.byteLength, GPUBufferUsage.STORAGE);
  const spotBuf = buffer("spots", spotData.byteLength, GPUBufferUsage.STORAGE), dropBuf = buffer("drops", dropData.byteLength, GPUBufferUsage.STORAGE);
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST;
  let panes = null, evening = null, water = null, columns = 0, now = 0, late = 0, enabled = false, wipe = false, solidSeen = null;
  let world = null, lines = 0, spots = 0, seen = [1, 1], size = 1, reach = 1, thaw = 1, speed = 1;

  const random = () => { world.seed = world.seed * 16807 % 2147483647; return world.seed / 2147483647; };
  const isWarm = (x, y) => world.warm[Math.min(WY - 1, y * WY | 0) * WX + Math.min(WX - 1, x / 1.6 * WX | 0)] > world.time;
  // Frost comes from the frame of the window; this is 0 where it may no longer go.
  function room(x, y) {
    const k = .46, dx = Math.min(k, .8 * seen[0] - Math.abs(x - .8)), dy = Math.min(k, .5 * seen[1] - Math.abs(y - .5));
    if (dx < -.02 || dy < -.02) return 0;
    const inside = k - Math.hypot(k - dx, k - dy);
    return reach * size * (.325 + .055 * Math.sin(x * 7.3 + 1) + .045 * Math.sin(y * 9.1 + x * 3) + .03 * Math.sin(x * 17 - y * 13)) - inside;
  }
  function sprout(x, y, a, curve, long, level, parent) {
    if (world.tips >= TIPS) return;
    world.uid = world.uid % 65534 + 1;
    world.tip.set([x, y, a, curve, long, long, 0, level, world.uid, parent], world.tips++ * TIP);
  }
  // One step of every tip. A tip that stops is replaced by the last one.
  function grow() {
    const { tip, grid } = world;
    for (let i = 0; i < world.tips; i++) {
      const o = i * TIP, x = tip[o], y = tip[o + 1], level = tip[o + 7], uid = tip[o + 8], parent = tip[o + 9], go = Math.min(tip[o + 4], SPEED[level] * speed / 60);
      const a = tip[o + 2] += tip[o + 3] * go + (level === 0 ? (random() - .5) * .05 : 0);
      const c = Math.cos(a), s = Math.sin(a), nx = x + c * go, ny = y + s * go, ax = nx + c * CELL * 1.2, ay = ny + s * CELL * 1.2;
      const met = ax > 0 && ay > 0 && ax < 1.6 && ay < 1 ? grid[(ay * GY | 0) * GX + (ax * GY | 0)] : 0;
      const out = nx <= 0 || ny <= 0 || nx >= 1.6 || ny >= 1;
      if (tip[o + 4] <= 1e-5 || out || met && met !== uid && met !== parent || isWarm(nx, ny) || level === 0 && room(nx, ny) <= 0) {
        const last = --world.tips * TIP;
        if (last !== o) tip.copyWithin(o, last, last + TIP);
        i--;
        continue;
      }
      const long = tip[o + 5], done = 1 - tip[o + 4] / long, taper = .35 + .65 * Math.sqrt(level === 0 ? Math.min(1, tip[o + 4] / .16) : 1 - done);
      if (lines < LINES) lineData.set([x, y, nx, ny, WIDTH[level] * taper, THICK[level] * (.6 + .4 * taper), 0, 0], lines++ * 8);
      const cell = (ny * GY | 0) * GX + (nx * GY | 0);
      if (!grid[cell] || level === 0) grid[cell] = uid;
      tip[o] = nx; tip[o + 1] = ny; tip[o + 4] -= go; tip[o + 6] += go;
      if (level < 2 && tip[o + 6] > EVERY[level]) {
        tip[o + 6] -= EVERY[level];
        const leaf = Math.sin(Math.PI * Math.min(1, .10 + .88 * done)) ** .8;
        for (const side of [-1, 1]) {
          const long_ = level === 0 ? Math.min(.10 * size, long * .40) * leaf * (.75 + .35 * random()) : (.006 + .011 * random()) * (1.1 - .7 * done);
          sprout(nx, ny, a + side * ((level === 0 ? .98 : .86) + .12 * (random() - .5)), level === 0 ? -side * (2.5 + 2 * random()) : -side * 6, long_, level + 1, uid);
        }
      }
    }
    // New stems: from the frame first, then from the edge of the ice towards bare glass.
    const early = world.time < 3 / speed;
    if (early && random() < .16 * speed) {
      const [w, h] = [.8 * seen[0], .5 * seen[1]], u = random() * (4 * w + 4 * h), low = u < 2 * w, top = !low && u < 4 * w, left = !low && !top && u < 4 * w + 2 * h;
      const x = .8 + (low ? u - w : top ? u - 3 * w : left ? -w : w) * .995, y = .5 + (low ? h : top ? -h : left ? u - 4 * w - h : u - 4 * w - 3 * h) * .99;
      const a = low ? -Math.PI / 2 : top ? Math.PI / 2 : left ? 0 : Math.PI;
      sprout(Math.max(.002, Math.min(1.598, x)), Math.max(.002, Math.min(.998, y)), a + (random() - .5) * 1.3, (random() - .5) * 5, (.18 + .30 * random()) * size, 0, 0);
    }
    for (let k = 0; k < 70 * speed; k++) {
      const x = random() * 1.6, y = random(), gx = x * GY | 0, gy = y * GY | 0;
      if (grid[gy * GX + gx] || isWarm(x, y) || room(x, y) < .01) continue;
      const a = random() * 6.2832, far = .008 + .022 * random(), sx = x + Math.cos(a) * far, sy = y + Math.sin(a) * far;
      if (sx <= 0 || sy <= 0 || sx >= 1.6 || sy >= 1) continue;
      const from = grid[(sy * GY | 0) * GX + (sx * GY | 0)];
      if (!from || random() < .55) continue;
      // Only where a fern has room ahead: elsewhere the rime closes the gap.
      const to = a + Math.PI + (random() - .5) * .5, c = Math.cos(to), s = Math.sin(to), open = (d, w) => { const u = sx + d * c - w * s, v = sy + d * s + w * c; return u > 0 && v > 0 && u < 1.6 && v < 1 && !grid[(v * GY | 0) * GX + (u * GY | 0)]; };
      if (open(.022, 0) && open(.034, 0) && open(.048, 0) && open(.064, 0) && open(.034, .017) && open(.034, -.017) && open(.052, .02) && open(.052, -.02)) sprout(sx, sy, to, (random() - .5) * 7, (.09 + .26 * random()) * size, 0, from);
    }
  }
  // Warms a round place: the ice there is gone, and nothing grows for a while. Answers how much ice it was.
  function melt(x, y, r, hold) {
    const { grid, warm } = world;
    let count = 0;
    for (let j = Math.max(0, (y - r) * GY | 0); j <= Math.min(GY - 1, (y + r) * GY | 0); j++) for (let i = Math.max(0, (x - r) * GY | 0); i <= Math.min(GX - 1, (x + r) * GY | 0); i++) {
      const k = j * GX + i;
      if (grid[k] && Math.hypot(i * CELL - x, j * CELL - y) < r) { grid[k] = 0; count++; }
    }
    const step = 1 / WY;
    for (let j = Math.max(0, (y - r) * WY | 0); j <= Math.min(WY - 1, (y + r) * WY | 0); j++) for (let i = Math.max(0, (x - r) * WY | 0); i <= Math.min(WX - 1, (x + r) * WY | 0); i++)
      if (Math.hypot((i + .5) * step - x, (j + .5) * step - y) < r + step) warm[j * WX + i] = Math.max(warm[j * WX + i], world.time + hold * (.8 + .5 * Math.sin(i * 1.7 + j * 2.3) ** 2));
    return count;
  }
  const hot = (x, y, r, heat) => { if (spots < SPOTS) spotData.set([x, y, r, heat], spots++ * 4); };
  function shed(x, y, r) { if (world.drops < DROPS) world.drop.set([x, y, r, 0, random() * 6.28, world.time], world.drops++ * DROP); }
  function touch(x, y, r, first) {
    hot(x, y, r, 1.1 * thaw);
    world.pool += melt(x, y, r * .92, 7 / speed);
    // Meltwater: fine droplets all over, and a heavy drop at the lower edge now and then.
    if (random() < world.pool / 700) { const a = random() * 6.28, d = r * Math.sqrt(random()) * .9; shed(x + d * Math.cos(a), y + d * Math.sin(a), .0016 + .0026 * random() ** 2); }
    if (world.pool > 620) { world.pool -= 620; shed(x + r * 1.1 * (random() - .5), y + r * .82, .0080 + .0042 * random()); }
  }
  function run() {
    const { drop } = world;
    for (let i = 0; i < world.drops; i++) {
      const o = i * DROP, r = drop[o + 2], heavy = r / .0082;
      const stick = .5 + .5 * Math.sin(drop[o + 1] * 61 + drop[o + 4]) * Math.sin(drop[o + 1] * 23 + drop[o + 4] * 2);
      const goal = heavy > 1 ? Math.min(.62, .30 * (heavy * heavy - 1) + .025) * (.25 + 1.1 * stick) : 0;
      drop[o + 3] += (goal - drop[o + 3]) * .09;
      const v = drop[o + 3], way = v / 60;
      if (v > .004) {
        drop[o] += way * .30 * Math.sin(drop[o + 1] * 34 + drop[o + 4] * 3);
        drop[o + 1] += way;
        // It opens a clear path, and leaves a string of small drops behind.
        world.pool += melt(drop[o], drop[o + 1], r * .95, 4.5 / speed) * .25;
        hot(drop[o], drop[o + 1], r * 1.15, .9);
        if (random() < way * 62) { const left = r * (.16 + .22 * random()); shed(drop[o] + (random() - .5) * r * .5, drop[o + 1] - r * 1.25, left); drop[o + 2] = Math.cbrt(Math.max(r ** 3 - 1.2 * left ** 3, 1e-9)); }
        for (let j = 0; j < world.drops; j++) {
          const q = j * DROP;
          if (j === i || drop[q + 2] > drop[o + 2] || drop[q + 1] < drop[o + 1] - r * .6 || Math.hypot(drop[q] - drop[o], drop[q + 1] - drop[o + 1]) > drop[o + 2] + drop[q + 2] * .6) continue;
          drop[o + 2] = Math.min(.0165, Math.cbrt(drop[o + 2] ** 3 + drop[q + 2] ** 3)); drop[q + 2] = 0;
        }
      } else if (world.time - drop[o + 5] > 5) drop[o + 2] -= .000006 + r * .0012;
    }
    for (let i = 0; i < world.drops; i++) {
      const o = i * DROP;
      if (drop[o + 2] > .0007 && drop[o + 1] < 1.03) continue;
      const last = --world.drops * DROP;
      if (last !== o) drop.copyWithin(o, last, last + DROP);
      i--;
    }
  }
  function fingers(config) {
    const held = [];
    if (config.drawing) held.push({ id: "mouse", from: config.brushStart ?? config.brush, to: config.brush, pressure: config.pressure ?? 1 });
    (config.contacts ?? []).forEach((c, i) => { if (!c.released) held.push({ id: c.id ?? i, from: c.start ?? c.end, to: c.end, pressure: c.pressure ?? 1 }); });
    const next = [];
    for (const { id, from, to, pressure } of held) {
      const old = world.last.find(f => f.id === id) ?? { x: from[0], y: from[1] }, r = .0115 * (config.radius ?? 4) * Math.max(.4, pressure) ** .5;
      const way = Math.hypot((to[0] - old.x) * 1.6, to[1] - old.y), count = Math.min(12, Math.max(1, Math.ceil(way / (r * .5))));
      for (let k = 1; k <= count; k++) for (const t of copies(config.symmetry)) {
        const at = [old.x + (to[0] - old.x) * k / count, old.y + (to[1] - old.y) * k / count], q = t ? mapPoint(at, t) : at;
        touch(q[0] * 1.6, q[1], r);
      }
      next.push({ id, x: to[0], y: to[1] });
    }
    world.last = next;
  }

  function update(pass, solidView, config, dt, reset, canvas, solidActive) {
    const was = enabled;
    enabled = config.mode === 14 && config.causticsSource === 5;
    if (!enabled) return;
    const dispatch = (pipeline, entries, w, h) => { pass.setPipeline(pipeline); pass.setBindGroup(0, bind(pipeline, entries)); pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8)); };
    const wanted = config.quality === "eco" ? 1152 : 1920, aspect = canvas.width / canvas.height;
    seen = [Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect)];
    size = Math.min(1, 1.6 * seen[0], seen[1]); // ferns are smaller on a narrow screen
    reach = config.frostReach ?? 1; thaw = config.frostThaw ?? 1; speed = config.frostSpeed ?? 1;
    const texture = (label, size, mipLevelCount = 1) => device.createTexture({ label: "frost " + label, size, mipLevelCount, format: "rgba16float", usage });
    let again = reset || !was || !world;
    if (wanted !== columns) {
      for (const t of [...panes ?? [], water, evening]) t?.destroy();
      columns = wanted;
      const area = [columns, columns / 1.6];
      panes = [texture("pane 0", area), texture("pane 1", area)]; water = texture("water", area); evening = texture("evening", area, 8);
      const levels = Array.from({ length: 8 }, (_, baseMipLevel) => evening.createView({ baseMipLevel, mipLevelCount: 1 }));
      dispatch(paint, [[4, levels[0]]], ...area);
      for (let k = 1; k < 8; k++) dispatch(halve, [[1, sampler], [4, levels[k]], [6, levels[k - 1]]], columns >> k, area[1] >> k);
      again = true;
    }
    if (again) { world = newWorld(); late = 0; wipe = true; lines = 0; }
    late += dt;
    const steps = again ? 0 : Math.min(3, Math.floor(late * 60 + 1e-3));
    if (!again) late = steps === 3 ? 0 : Math.max(0, late - steps / 60);
    spots = 0;
    if (steps) fingers(config); else if (!config.drawing && !config.contacts?.length) world.last = [];
    for (let i = 0; i < steps; i++) { world.time += 1 / 60; grow(); run(); }
    data.set([steps / 60, world.time, spots, solidActive ? 1 : 0, aspect, ...seen, config.tunnel ? (1 - seen[1]) / 2 : 0, config.exposure ?? 1, config.saturation ?? 1, columns / 1.6, 0]);
    device.queue.writeBuffer(params, 0, data);
    solidSeen = solidView;
    if (!steps) return;
    if (spots) device.queue.writeBuffer(spotBuf, 0, spotData, 0, spots * 4);
    dispatch(weather, [[0, params], [2, spotBuf], [3, panes[now].createView()], [4, panes[1 - now].createView()]], columns, columns / 1.6);
    now = 1 - now;
  }
  // The new ice goes on the glass and the drops are drawn before the picture.
  function prepareDraw(encoder) {
    if (!enabled) return;
    if (wipe) for (const t of panes) encoder.beginRenderPass({ colorAttachments: [{ view: t.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }] }).end();
    wipe = false;
    if (lines) {
      device.queue.writeBuffer(lineBuf, 0, lineData, 0, lines * 8);
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: panes[now].createView(), loadOp: "load", storeOp: "store" }] });
      pass.setPipeline(lineRaster);
      pass.setBindGroup(0, bind(lineRaster, [[0, params], [5, lineBuf]]));
      pass.draw(4, lines);
      pass.end();
      lines = 0;
    }
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: water.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }] });
    if (world.drops) {
      for (let i = 0; i < world.drops; i++) for (let k = 0; k < 4; k++) dropData[i * 4 + k] = world.drop[i * DROP + k];
      device.queue.writeBuffer(dropBuf, 0, dropData, 0, world.drops * 4);
      pass.setPipeline(dropRaster);
      pass.setBindGroup(0, bind(dropRaster, [[5, dropBuf]]));
      pass.draw(4, world.drops);
    }
    pass.end();
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(view);
    pass.setBindGroup(0, bind(view, [[0, params], [1, sampler], [3, panes[now].createView()], [6, evening.createView()], [7, water.createView()], [8, solidSeen]]));
    pass.draw(3);
  }
  const copyOf = w => ({ ...w, last: w.last.map(f => ({ ...f })), grid: w.grid.slice(), warm: w.warm.slice(), tip: w.tip.slice(), drop: w.drop.slice() });
  // The copy is only made for a snapshot: keep() is asked more often than that.
  const keep = () => enabled && world ? { gpu: [panes[now]], get memo() { return { now, late, world: copyOf(world), lines, pending: lineData.slice(0, lines * 8) }; } } : null;
  function recall(memo) { ({ now, late, lines } = memo); world = copyOf(memo.world); lineData.set(memo.pending); wipe = false; }
  return { update, prepareDraw, draw, isActive: () => enabled, keep, recall };
}
