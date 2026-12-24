// Northern lights over a frozen sea (view "Contours néon", drawing "Aurore sur la banquise"). The curtains are thin sheets
// that stand on a map of the sky; each pixel looks through them from their lower edge to their top. The water of the
// simulation is here the high air: it bends the map. On the ice a finger opens cracks, which grow on the processor.
import { copies, mapPoint } from "./strokes.js";

const H = .60, TIPS = 500, TIP = 7, LINES = 6000, LEVELS = 7;
const shaderCode = `
struct Params {
  step: vec4f, // time, dt of the steps, height of the picture of the cracks, solidActive
  view: vec4f, // canvas aspect, part of the domain seen, tunnel shift
  look: vec4f, // exposure, saturation, strength of the lights, own colours (1) or palette (0)
  play: vec4f, // speed of the dance, size of the folds, -, -
  colors: array<vec4f, 8>,
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var smooth_: sampler;
@group(0) @binding(2) var velocity: texture_2d<f32>;
@group(0) @binding(3) var bend: texture_2d<f32>; // how far the air has moved the curtains, and how excited it is
@group(0) @binding(4) var out_: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var sheets: texture_2d<f32>; // light at the foot of the curtains, their height
@group(0) @binding(6) var sky: texture_2d<f32>;
@group(0) @binding(7) var cracks: texture_2d<f32>; // light in a crack, white scar
@group(0) @binding(8) var<storage, read> marks: array<vec4f>;
@group(0) @binding(9) var solid: texture_2d<f32>;

const ASPECT = vec2f(1.6, 1.0);
const H = ${H}; // the horizon
const LENS = 1.45; // slope of a ray for one height of picture
const EYE = 0.42; // height of the eye above the ice
const NEAR = 0.92; // top of the map of the sky: slope over altitude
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

// ---- The air. A place of the map is a direction: x across the picture, y the slope over the altitude.
@compute @workgroup_size(8, 8) fn sway(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let h = cfg.step.y;
  // The foot of the curtains is what the hand seems to hold.
  let seen = vec2f(uv.x, H - uv.y * NEAR * 1.22 / LENS);
  let v = textureSampleLevel(velocity, smooth_, clamp(seen, vec2f(0.0), vec2f(1.0)), 0.0).xy / 200.0 * step(0.0, seen.y);
  let shift = vec2f(v.x / 1.6, -v.y * LENS / (NEAR * 1.22));
  var b = textureSampleLevel(bend, smooth_, uv - shift * h, 0.0);
  let push = b.xy + shift * h * 1.5;
  b = vec4f(push / (1.0 + max(length(push) - 0.30, 0.0)) * exp(-h * 0.16), (b.z + length(v) * h * 5.0) * exp(-h * 0.75), 0.0);
  textureStore(out_, id.xy, vec4f(b.xy, min(b.z, 1.5), 1.0));
}
// Distance to the nearest curtain on the plane of the sky, and its number.
fn folds(p: vec2f, t: f32, k: i32) -> f32 {
  let g = f32(k);
  let wide = cfg.play.y;
  var q = p;
  q += wide * 0.62 * (vec2f(noise(p * 0.85 + vec2f(0.10 * t, 3.0 + g * 9.0)), noise(p * 0.85 + vec2f(7.0 + g * 5.0, -0.08 * t))) - 0.5) * 2.0;
  q += wide * 0.17 * (vec2f(noise(q * 2.7 + vec2f(-0.21 * t, g * 3.0)), noise(q * 2.7 + vec2f(5.0, 0.24 * t + g))) - 0.5) * 2.0;
  q += wide * 0.045 * (vec2f(noise(q * 8.0 + vec2f(0.5 * t, 1.0)), noise(q * 8.0 + vec2f(9.0, -0.6 * t))) - 0.5) * 2.0;
  return q.y - (1.55 + 1.05 * g + 0.12 * g * g) - 0.34 * sin(q.x * (0.95 - 0.13 * g) + g * 2.1 + 0.05 * t) - 0.10 * q.x * cos(g * 2.4);
}
@compute @workgroup_size(8, 8) fn weave(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let b = textureSampleLevel(bend, smooth_, uv, 0.0);
  let at_ = uv - b.xy;
  let z = 1.0 / (max(at_.y, 0.012) * NEAR);
  let p = vec2f((at_.x - 0.5) * 1.6 * LENS * z, z);
  let t = cfg.step.x * cfg.play.x;
  var sum = 0.0;
  var tall = 0.0;
  for (var k = 0; k < 4; k++) {
    let g = f32(k);
    let d = folds(p, t, k);
    let e = 0.012 * z;
    let slope = vec2f(folds(p + vec2f(e, 0.0), t, k) - d, folds(p + vec2f(0.0, e), t, k) - d) / e;
    let away = d / max(length(slope), 0.45);
    // One side is sharp, the other one fades like a veil.
    let line = exp(-pow(away / (0.030 + 0.007 * z), 2.0)) + 0.17 * exp(-max(away, 0.0) * 5.0) * smoothstep(-0.05, 0.02, away);
    // Rays: fine columns that run along the curtain.
    let along = p.x + 0.8 * noise(p * 0.8 + g * 3.0);
    let ray = 0.30 + 0.95 * pow(noise(vec2f(along * 15.0 + 1.1 * t, 0.35 * t + g * 7.0)), 1.6) + 0.60 * pow(noise(vec2f(along * 47.0 - 1.9 * t, 0.7 * t + g)), 2.2);
    let wave = 0.22 + 1.25 * smoothstep(0.28, 0.78, noise(vec2f(along * 0.75 - 0.27 * t, 0.07 * t + g * 11.0)));
    let part = line * ray * wave * (1.0 - 0.13 * g);
    sum += part;
    tall += part * (0.55 + 0.9 * noise(vec2f(along * 1.6 + 0.15 * t, g * 5.0 + 0.09 * t)));
  }
  let light = sum * (1.0 + 0.7 * b.z) * smoothstep(0.0, 0.06, uv.y);
  textureStore(out_, id.xy, vec4f(light, tall / max(sum, 1e-4), b.z, 1.0));
}
// The climb goes in steps of 1.5 %: the sheets are softened by as much along it, or thin ones would turn to grain.
@compute @workgroup_size(8, 8) fn comb(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let reach = uv.y * 0.0072 + 0.5 / size.y;
  var sum = vec4f(0.0);
  var all = 0.0;
  for (var k = -5; k <= 5; k++) {
    let u = f32(k) / 5.0;
    let w = exp(-2.2 * u * u);
    let s = textureSampleLevel(sheets, smooth_, uv + vec2f(0.0, u * 2.0 * reach), 0.0);
    sum += vec4f(s.x, s.y * s.x, s.z, 0.0) * w;
    all += w;
  }
  textureStore(out_, id.xy, vec4f(sum.x / all, sum.y / max(sum.x, 1e-5), sum.z / all, 1.0));
}
fn hue(k: u32) -> vec3f { // foot, body, top
  if (cfg.look.w < 0.5) { let c = pow(max(cfg.colors[(k * 2u + 1u) % 8u].rgb, vec3f(0.003)), vec3f(1.3)); return c / max(max(c.r, max(c.g, c.b)), 0.08); }
  var own = array<vec3f, 3>(vec3f(0.10, 1.0, 0.36), vec3f(0.06, 0.78, 0.62), vec3f(0.62, 0.16, 0.95));
  return own[k];
}
// The light of the sky above the horizon: each pixel goes up through the sheets.
@compute @workgroup_size(8, 8) fn shine(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let slope = max(1.0 - uv.y, 0.0) * H * LENS;
  let foot = hue(0u); let body = hue(1u); let top = hue(2u);
  var c = vec3f(0.0);
  let start = hash2(vec2i(id.xy));
  const N = 72;
  for (var i = 0; i < N; i++) {
    let u = (f32(i) + start) / f32(N);
    let high = exp(u * 1.10); // 1 to 3
    let v = slope / high / NEAR;
    if (v > 1.0) { continue; }
    let s = textureSampleLevel(sheets, smooth_, vec2f(uv.x, v), 0.0);
    let up = (high - 1.0) / (0.35 + 0.85 * s.y);
    let edge = smoothstep(0.0, 0.035, high - 1.0);
    let fade = exp(-up * 2.3);
    var tint = mix(foot, body, smoothstep(0.05, 0.55, up));
    tint = mix(tint, top, smoothstep(0.45, 1.5, up) * 0.9);
    c += s.x * edge * (fade * tint * 1.25 + top * 0.24 * exp(-pow((up - 1.0) / 0.75, 2.0)) + vec3f(1.0, 0.16, 0.42) * s.z * 0.8 * exp(-pow((high - 1.025) / 0.022, 2.0))) * high;
  }
  // Far curtains drown in the haze of the horizon.
  c *= 1.10 / f32(N) * 9.0 * smoothstep(0.02, 0.16, slope);
  textureStore(out_, id.xy, vec4f(c * cfg.look.z * 0.62, 1.0));
}
@compute @workgroup_size(8, 8) fn halve(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let e = 0.75 / size;
  textureStore(out_, id.xy, 0.25 * (textureSampleLevel(sky, smooth_, uv + e, 0.0) + textureSampleLevel(sky, smooth_, uv - e, 0.0)
    + textureSampleLevel(sky, smooth_, uv + vec2f(e.x, -e.y), 0.0) + textureSampleLevel(sky, smooth_, uv + vec2f(-e.x, e.y), 0.0)));
}

// ---- The cracks: their light dies in seconds, their scar in a minute.
@compute @workgroup_size(8, 8) fn heal(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(out_))) { return; }
  let c = textureLoad(cracks, id.xy, 0);
  textureStore(out_, id.xy, vec4f(max(c.x * exp(-cfg.step.y * 0.42) - 0.0004 * cfg.step.y, 0.0), max(c.y * exp(-cfg.step.y * 0.028) - 0.0004 * cfg.step.y, 0.0), 0.0, 1.0));
}
struct Line { @builtin(position) clipPos: vec4f, @location(0) side: f32, @location(1) @interpolate(flat) force: vec2f }
@vertex fn vsLine(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Line {
  let seg = marks[2u * i];
  let how = marks[2u * i + 1u]; // half widths of both ends, light, scar
  let n = (seg.zw - seg.xy) / max(length(seg.zw - seg.xy), 1e-6);
  let end = f32(v & 1u);
  let side = f32(v >> 1u) * 2.0 - 1.0;
  let px = 1.0 / cfg.step.z;
  let half_ = mix(how.x, how.y, end);
  let wide = max(half_, 0.45 * px) + 0.8 * px;
  let p = mix(seg.xy - n * 0.5 * px, seg.zw + n * 0.5 * px, end) + vec2f(-n.y, n.x) * side * wide;
  return Line(vec4f(p.x / 1.6 * 2.0 - 1.0, 1.0 - 2.0 * p.y, 0.0, 1.0), side * 1.4, how.zw * min(half_ / (0.45 * px), 1.0));
}
@fragment fn fsLine(l: Line) -> @location(0) vec4f { return vec4f(l.force * exp(-2.0 * l.side * l.side), 0.0, 0.0); }

// ---- The picture.
struct Seen { @builtin(position) clipPos: vec4f, @location(0) uv: vec2f }
@vertex fn vsView(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) * cfg.view.yz + 0.5 + vec2f(0.0, cfg.view.w));
}
fn veil(p: vec2f, level: f32) -> vec3f { return textureSampleLevel(sky, smooth_, vec2f(p.x / 1.6, clamp(p.y / H, 0.0, 1.0)), level).rgb; }
fn ambient(x: f32) -> vec3f { return (veil(vec2f(x, 0.25), 6.0) + veil(vec2f(x, 0.45), 6.0)) * 0.5; }
fn stars(p: vec2f) -> vec3f {
  var c = vec3f(0.0);
  for (var k = 0; k < 2; k++) {
    let scale = 46.0 + 52.0 * f32(k);
    let cell = vec2i(floor(p * scale));
    let d = length(fract(p * scale) - 0.25 - 0.5 * vec2f(hash2(cell + 7 * k), hash2(cell + 99))) / scale;
    let luck = hash2(cell + 501 + k);
    let blink = 0.75 + 0.25 * sin(cfg.step.x * (2.0 + 5.0 * luck) + luck * 80.0);
    c += mix(vec3f(0.65, 0.78, 1.0), vec3f(1.0, 0.86, 0.68), hash2(cell + 40)) * step(luck, 0.22) * exp(-pow(d / (0.0007 + 0.0007 * hash2(cell + 3)), 2.0)) * pow(hash2(cell + 7), 3.0) * 1.8 * blink;
  }
  return c;
}
fn ridge(x: f32) -> f32 { // icebergs and far mountains, above the horizon
  let far = 0.050 * pow(noise(vec2f(x * 2.6 + 1.0, 2.0)), 1.5) + 0.014 * noise(vec2f(x * 11.0, 4.0));
  let i = floor(x * 3.1 + 0.3);
  let f = fract(x * 3.1 + 0.3) - 0.5;
  let half_ = 0.12 + 0.24 * hash(u32(i) + 12u);
  let berg = (0.016 + 0.046 * hash(u32(i) + 31u)) * step(0.45, hash(u32(i) + 50u)) * clamp((half_ - abs(f)) * 11.0, 0.0, 1.0) * (0.72 + 0.35 * noise(vec2f(x * 23.0, i)) + 0.5 * f * (hash(u32(i) + 5u) - 0.5) * 2.0);
  return max(far * 0.72, berg);
}
fn above(p: vec2f, level: f32) -> vec3f {
  let dark = mix(vec3f(0.004, 0.009, 0.026), vec3f(0.010, 0.030, 0.052), smoothstep(0.0, H, p.y));
  let light = veil(p, level);
  var c = dark + light;
  if (level < 0.5) {
    c += stars(p) * smoothstep(H, H - 0.18, p.y) / (1.0 + 3.0 * dot(light, vec3f(0.5)));
    // A shooting star now and then.
    let turn = floor(cfg.step.x / 11.0);
    let age = cfg.step.x - turn * 11.0 - 6.0 * hash(u32(turn) + 3u);
    if (age > 0.0 && age < 0.7) {
      let a = vec2f(0.35 + 0.9 * hash(u32(turn) + 8u), 0.05 + 0.16 * hash(u32(turn) + 9u));
      let way = normalize(vec2f(select(-1.0, 1.0, hash(u32(turn) + 10u) > 0.5), 0.35 + 0.3 * hash(u32(turn) + 11u)));
      let q = p - a - way * age * 0.62;
      let back = -dot(q, way);
      c += vec3f(0.85, 0.95, 1.0) * exp(-pow(dot(q, vec2f(-way.y, way.x)) / 0.0011, 2.0)) * smoothstep(0.0, 0.003, back) * exp(-back * 17.0) * sin(age / 0.7 * 3.14) * 1.6;
    }
  }
  let e = 0.004;
  let top = ridge(p.x);
  let inside = smoothstep(-0.0008, 0.0008 + 0.0006 * level, top - (H - p.y));
  if (inside > 0.0) {
    let slope = (ridge(p.x + e) - ridge(p.x - e)) / (2.0 * e);
    let grain = fbm(vec2f(p.x * 60.0 + (H - p.y) * 50.0, (H - p.y) * 90.0));
    let snow = ambient(p.x) * (0.42 + 0.35 * grain + 0.30 * clamp(slope, -1.0, 1.0)) + vec3f(0.006, 0.014, 0.028) * (0.6 + 0.8 * grain);
    c = mix(c, snow, inside);
  }
  return c;
}
// An igloo and somebody who looks at the sky: colour and cover. p is in radii, from the middle of the foot.
fn camp(p: vec2f, light: vec3f, e: f32) -> vec4f {
  var c = vec4f(0.0);
  let r = length(p * vec2f(1.0, 1.26));
  if (p.y < 0.02 && r < 1.0 + e) {
    let up = -p.y * 1.26;
    let n = normalize(vec3f(p.x, -up, sqrt(max(1.0 - r * r, 0.0)) + 0.05));
    let row = floor(up * 6.0);
    let round_ = asin(clamp(p.x / max(sqrt(1.0 - up * up), 0.05), -1.0, 1.0));
    let joint = min(abs(fract(up * 6.0) - 0.5), 9.0);
    let brick = abs(fract(round_ * 3.4 + 0.5 * fract(row * 0.5) * 2.0 * 0.5) - 0.5);
    let seam = max(smoothstep(0.43, 0.49, joint), smoothstep(0.45, 0.49, brick));
    let glow = exp(-length(p - vec2f(-0.30, 0.0)) * 1.7);
    var wall = light * (0.70 + 1.60 * max(-n.y, 0.0) + 0.45 * n.x) + vec3f(0.012, 0.024, 0.044) * (0.6 + 1.2 * up) + vec3f(1.0, 0.42, 0.12) * (0.025 + 0.42 * glow * glow);
    wall = mix(wall, wall * 0.62 + vec3f(1.0, 0.45, 0.13) * (0.015 + 0.16 * glow), seam);
    c = vec4f(wall, smoothstep(1.0 + e, 1.0 - e, r));
  }
  // The way in: a low vault, lit from inside.
  let q = (p - vec2f(-0.34, 0.0)) / 0.44;
  let v = length(q * vec2f(1.0, 0.92));
  if (q.y < 0.04 && v < 1.0 + e * 2.0) {
    let rim = smoothstep(0.62, 0.70, v);
    let warm = vec3f(1.9, 0.86, 0.26) * (1.15 - 0.75 * v) * (0.94 + 0.06 * sin(cfg.step.x * 7.0) * sin(cfg.step.x * 4.3));
    let snow = light * 0.8 + vec3f(0.010, 0.020, 0.038) + vec3f(1.0, 0.42, 0.12) * 0.22;
    c = mix(c, vec4f(mix(warm, snow, rim), 1.0), smoothstep(1.0 + e * 2.0, 1.0 - e * 2.0, v));
  }
  let m = p - vec2f(-1.75, 0.05);
  let coat = max(abs(m.x + 0.02) - (0.115 - 0.055 * smoothstep(-0.25, -0.62, m.y)), max(m.y + 0.18, -m.y - 0.60));
  let legs = max(abs(abs(m.x + 0.02) - 0.055) - 0.036, max(m.y, -m.y - 0.24));
  let head = length((m - vec2f(-0.015, -0.68)) * vec2f(1.0, 0.92)) - 0.092;
  let man = min(min(coat, legs), head);
  let edge = smoothstep(e, -e, man);
  let side = smoothstep(-0.02, 0.10, m.x) * smoothstep(e * 4.0, -0.10, -man - 0.05);
  c = mix(c, vec4f(vec3f(0.006, 0.008, 0.012) + light * 0.10 + vec3f(1.0, 0.42, 0.12) * 0.30 * side, 1.0), edge);
  return c;
}

fn web(p: vec2f, salt: i32) -> f32 { // distance to the nearest joint of an irregular net
  let i = vec2i(floor(p));
  var a = 9.0; var b = 9.0;
  for (var k = 0; k < 9; k++) {
    let c = i + vec2i(k % 3 - 1, k / 3 - 1);
    let d = distance(p, vec2f(c) + 0.1 + 0.8 * vec2f(hash2(c + salt), hash2(c + salt + 911)));
    if (d < a) { b = a; a = d; } else { b = min(b, d); }
  }
  return b - a;
}
fn joint(p: vec2f, salt: i32, thin: f32, blur: f32) -> f32 {
  let d = web(p + 0.09 * vec2f(noise(p * 3.0), noise(p * 3.0 + 9.0)), salt);
  let w = thin + blur;
  return thin / w * exp(-pow(d / w, 2.0));
}
@fragment fn fsView(f: Seen) -> @location(0) vec4f {
  let p = f.uv * ASPECT;
  let t = cfg.step.x;
  let light = ambient(p.x);
  let px = cfg.view.z / 1000.0;
  let place = vec3f(0.8 + 0.37 * min(1.0, 1.35 * cfg.view.y), 0.700, 0.066); // the camp stays inside a narrow picture
  var col: vec3f;
  if (p.y < H) { col = above(p, 0.0); }
  else {
    let d = max(p.y - H, 0.0004);
    let z = EYE / (LENS * d);
    let g = vec2f((p.x - 0.8) * LENS * z, z); // place on the ice
    let blur = z * z * LENS / EYE * px * 1.3; // what one pixel covers
    let seen = exp(-blur * 7.0);
    // Snow blown into long banks; bare ice between them.
    let bank = fbm(vec2f(g.x * 1.1 + 0.35 * g.y, g.y * 2.3) + 4.0) + 0.10 * (noise(g * vec2f(9.0, 17.0)) - 0.5) * seen;
    let snow = smoothstep(0.525, 0.525 + 0.030 + 0.10 * min(blur * 6.0, 1.0), bank + 0.05 * smoothstep(1.5, 6.0, z));
    let dune = (fbm(vec2f(g.x * 1.1 + 0.35 * g.y + 0.05, g.y * 2.3) + 4.0) - bank) * 9.0;
    // Mirror: blurred by the grain of the ice, and stretched so that the high sky fits in.
    let bump = (vec2f(noise(g * 5.0), noise(g * 5.0 + 31.0)) - 0.5) * seen + 0.6 * (vec2f(noise(g * 17.0), noise(g * 17.0 + 31.0)) - 0.5) * seen;
    var mirror = vec3f(0.0);
    let start = hash2(vec2i(f.clipPos.xy));
    for (var k = 0; k < 6; k++) {
      let u = (f32(k) + start) / 6.0 * 2.0 - 1.0;
      let y = d * 1.40 * (1.0 + 0.28 * bump.y + 0.20 * u) + 0.001;
      mirror += above(vec2f(p.x + bump.x * (0.006 + 0.10 * d), H - y), 1.6);
    }
    mirror /= 6.0;
    let grazing = mix(0.92, 0.40, smoothstep(0.0, 0.40, d));
    // Depth of the ice: dark water, nets of old cracks on two floors, frozen bubbles.
    let slant = vec2f((p.x - 0.8) * LENS, 1.0) * z * 0.10;
    let old = joint(g * 1.25, 11, 0.012, blur * 1.0) + 0.55 * joint(g * 3.1 + 5.0, 23, 0.018, blur * 2.4) * smoothstep(0.35, 0.65, noise(g * 0.9 + 3.0));
    let deep = joint(g * 1.25 + slant * 1.25, 11, 0.085, blur * 1.3) + 0.4 * joint((g + slant * 0.6) * 2.2 + 40.0, 57, 0.05, blur * 2.0);
    let mist = fbm(g * 1.6 + slant + 12.0);
    let q = (g + slant * 0.5) * 7.0;
    let cell = vec2i(floor(q));
    let ball = length(fract(q) - 0.5 + 0.3 * (vec2f(hash2(cell), hash2(cell + 5)) - 0.5)) - 0.10 - 0.22 * hash2(cell + 9);
    let bubble = smoothstep(0.03 + blur * 7.0, -0.03, ball) * step(0.60, hash2(cell + 77)) * smoothstep(0.52, 0.70, noise(g * 0.8 + 21.0)) * seen;
    let water = vec3f(0.0015, 0.0090, 0.0150) + (light * 0.55 + vec3f(0.002, 0.010, 0.015)) * vec3f(0.35, 0.95, 1.0) * (0.10 + 0.55 * mist * mist);
    var ice = water + (light + vec3f(0.004, 0.012, 0.018)) * vec3f(0.62, 1.0, 1.05) * (deep * 0.42 + old * 1.7 + bubble * 0.55);
    ice += mirror * grazing;
    // New cracks shine from within.
    let c = textureSampleLevel(cracks, smooth_, f.uv, 0.0);
    let glow = textureSampleLevel(cracks, smooth_, f.uv, 2.5).x * 0.5 + textureSampleLevel(cracks, smooth_, f.uv, 4.0).x * 0.9 + textureSampleLevel(cracks, smooth_, f.uv, 5.5).x * 1.1;
    let tint = mix(hue(1u), vec3f(0.25, 0.85, 1.0), 0.45 * cfg.look.w);
    ice += (light * 1.4 + vec3f(0.018, 0.034, 0.044)) * c.y * 0.85;
    let bright = tint * glow * 0.75 + mix(tint, vec3f(1.0), 0.45) * c.x * 2.3;
    let white = light * 1.9 * (0.62 + 0.55 * clamp(dune, -0.8, 1.0)) * (0.85 + 0.3 * noise(g * 40.0) * seen) + vec3f(0.007, 0.016, 0.032);
    let grit = vec2f(p.x, d * 1.6) * 260.0;
    let glint = step(0.975, hash2(vec2i(floor(grit)))) * smoothstep(0.42, 0.1, length(fract(grit) - 0.5)) * pow(0.5 + 0.5 * sin(t * 1.7 + 90.0 * hash2(vec2i(floor(grit)) + 3)), 8.0);
    col = mix(ice, white + light * glint * 3.0, snow * (1.0 - 0.75 * clamp(c.y * 2.0, 0.0, 1.0))) + bright * mix(1.0, 0.55, snow);
    // Haze on the horizon, and powder that runs over the ice.
    col = mix(col, light * 0.42 + vec3f(0.006, 0.016, 0.028), 0.75 * exp(-d * 75.0));
    let run = pow(fbm(vec2f(g.x * 0.8 - 0.50 * t, g.y * 3.5 + 0.8 * noise(vec2f(g.x * 0.7 - 0.3 * t, g.y)))), 3.0) * smoothstep(0.35, 0.6, noise(vec2f(g.x * 0.25 - 0.11 * t, g.y * 0.6 + 7.0)));
    col += (light * 0.9 + vec3f(0.004, 0.008, 0.013)) * run * 1.3 * smoothstep(0.0, 0.03, d);
    // The light of the igloo on the ice, and its mirror.
    let w = (p - place.xy) / place.z;
    let pool = (w - vec2f(-0.40, 0.18)) * vec2f(0.62, 2.3);
    col += vec3f(1.0, 0.42, 0.11) * (0.34 * exp(-dot(pool, pool) * 1.0) + 0.10 * exp(-length(pool) * 0.9)) * (0.55 + 0.75 * bank) * smoothstep(-0.9, 0.12, w.y);
    if (w.y > 0.0 && w.y < 1.2) {
      let ghost = camp(vec2f(w.x + bump.x * 0.15, -w.y * 1.05), light, 0.05 + 0.10 * w.y);
      col = mix(col, ghost.rgb * 0.62 + col * 0.25, ghost.a * (1.0 - snow) * 0.75 * exp(-w.y * 0.9));
    }
  }
  let tent = camp((p - place.xy) / place.z, light, px / place.z * 0.8);
  col = mix(col, tent.rgb, tent.a);
  let corner = length((f.uv - 0.5 - vec2f(0.0, cfg.view.w)) / cfg.view.yz);
  col *= 1.0 - 0.28 * smoothstep(0.45, 0.75, corner);
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3f(luma), col, cfg.look.y), vec3f(0.0)) * cfg.look.x;
  if (cfg.step.w > 0.5) { col *= smoothstep(-0.002, 0.002, textureSampleLevel(solid, smooth_, f.uv, 0.0).g); }
  return vec4f(col, 0.0);
}
`;

const LENS = 1.45, EYE = .42;
const newWorld = () => ({ seed: 20261224, time: 0, next: 4, tips: 0, tip: new Float32Array(TIPS * TIP), last: [] });

export async function makeIcefield(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Banquise", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("icefield.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const raster = (name, target, operation, topology) => device.createRenderPipelineAsync({ label: "icefield " + name, layout: "auto", primitive: { topology },
    vertex: { module: shader, entryPoint: "vs" + name }, fragment: { module: shader, entryPoint: "fs" + name, targets: [{ format: target, blend: { color: { srcFactor: "one", dstFactor: "one", operation }, alpha: { srcFactor: "one", dstFactor: "one", operation } } }] } });
  const [sway, weave, comb, shine, halve, heal, lineRaster, view] = await Promise.all([kernel("sway"), kernel("weave"), kernel("comb"), kernel("shine"), kernel("halve"), kernel("heal"),
    raster("Line", "rgba16float", "max", "triangle-strip"), raster("View", format, "add", "triangle-list")]);

  const buffer = (label, size, usage) => device.createBuffer({ label: "icefield " + label, size, usage: usage | GPUBufferUsage.COPY_DST });
  const data = new Float32Array(48), lineData = new Float32Array(LINES * 8);
  const params = buffer("params", data.byteLength, GPUBufferUsage.UNIFORM), lineBuf = buffer("lines", lineData.byteLength, GPUBufferUsage.STORAGE);
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST;
  const texture = (label, size, mipLevelCount = 1) => device.createTexture({ label: "icefield " + label, size, mipLevelCount, format: "rgba16float", usage });
  const mips = t => Array.from({ length: t.mipLevelCount }, (_, baseMipLevel) => t.createView({ baseMipLevel, mipLevelCount: 1 }));
  const bends = [texture("bend 0", [240, 120]), texture("bend 1", [240, 120])];
  let sheets = null, soft = null, sky = null, skyLevels = [], fields = null, cracks = null, crackLevels = [], columns = 0, now = 0, late = 0, enabled = false, wipe = false, solidSeen = null;
  let world = null, lines = 0, brittle = 1;

  const random = () => { world.seed = world.seed * 16807 % 2147483647; return world.seed / 2147483647; };
  // Places on the ice, and back to the picture.
  const ground = (x, y) => { const z = EYE / (LENS * Math.max(y - H, .006)); return [(x - .8) * LENS * z, z]; };
  const screen = (gx, z) => [.8 + gx / (LENS * z), H + EYE / (LENS * z)];
  function crack(x, z, x2, z2, wide, wide2, light) {
    if (lines >= LINES) return;
    const a = screen(x, z), b = screen(x2, z2);
    lineData.set([...a, ...b, wide / (LENS * z), wide2 / (LENS * z2), light, Math.min(1, .25 + light * .6)], lines++ * 8);
  }
  function sprout(x, z, a, long, wide, level) { if (world.tips < TIPS && long > .02) world.tip.set([x, z, a, long, long, wide, level], world.tips++ * TIP); }
  // A crack runs straight, turns sharply, and forks.
  function grow() {
    const { tip } = world;
    for (let i = 0; i < world.tips; i++) {
      const o = i * TIP, x = tip[o], z = tip[o + 1], left = tip[o + 3], whole = tip[o + 4], level = tip[o + 6];
      const go = Math.min(left, (.055 - .012 * level) * (.5 + random()) * Math.max(1, z * .55)), a = tip[o + 2], nx = x + Math.cos(a) * go, nz = z + Math.sin(a) * go;
      const size = l => tip[o + 5] * (.25 + .75 * l / whole);
      const [sx, sy] = nz > .35 ? screen(nx, nz) : [9, 9];
      if (left < .003 || nz > 9 || sx < -.05 || sx > 1.65 || sy > 1.02) {
        const last = --world.tips * TIP;
        if (last !== o) tip.copyWithin(o, last, last + TIP);
        i--;
        continue;
      }
      crack(x, z, nx, nz, size(left), size(left - go), .55 + .45 * left / whole);
      tip[o] = nx; tip[o + 1] = nz; tip[o + 3] = left - go;
      tip[o + 2] = a + (random() < .30 ? (random() - .5) * 1.1 : (random() - .5) * .16);
      if (level < 3 && random() < .17) sprout(nx, nz, a + (random() < .5 ? -1 : 1) * (.45 + .75 * random()), left * (.30 + .45 * random()), size(left) * .62, level + 1);
    }
  }
  function strike(x, y, force) { // a star of cracks
    const [gx, z] = ground(x, y), n = 3 + Math.floor(random() * 3), first = random() * 6.28;
    for (let k = 0; k < n; k++) sprout(gx, z, first + (k + .6 * (random() - .5)) * 6.283 / n, (.35 + .75 * random()) * force * brittle * Math.sqrt(z), .0085 * force, 0);
  }
  function fingers(config) {
    const held = [];
    if (config.drawing) held.push({ id: "mouse", from: config.brushStart ?? config.brush, to: config.brush });
    (config.contacts ?? []).forEach((c, i) => { if (!c.released) held.push({ id: c.id ?? i, from: c.start ?? c.end, to: c.end }); });
    const next = [];
    for (const { id, from, to } of held) {
      const old = world.last.find(f => f.id === id), on = to[1] > H + .012;
      if (!old) { if (from[1] > H + .012) for (const t of copies(config.symmetry)) { const q = t ? mapPoint(from, t) : from; if (q[1] > H + .012) strike(q[0] * 1.6, q[1], 1); } next.push({ id, x: from[0], y: from[1], way: 0 }); continue; }
      const far = Math.hypot((to[0] - old.x) * 1.6, to[1] - old.y);
      if (far < .012) { next.push(old); continue; }
      if (on && old.y > H + .012) for (const t of copies(config.symmetry)) {
        const p = t ? mapPoint([old.x, old.y], t) : [old.x, old.y], q = t ? mapPoint(to, t) : to;
        if (p[1] < H + .012 || q[1] < H + .012) continue;
        // The main crack follows the finger in broken pieces, others leave from it.
        const a = ground(p[0] * 1.6, p[1]), b = ground(q[0] * 1.6, q[1]), pieces = Math.min(24, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (.05 * Math.max(1, a[1] * .8))));
        let at = a;
        for (let k = 1; k <= pieces; k++) {
          const shake = k === pieces ? 0 : .020 * Math.max(1, a[1] * .6), to_ = [a[0] + (b[0] - a[0]) * k / pieces + (random() - .5) * shake, a[1] + (b[1] - a[1]) * k / pieces + (random() - .5) * shake];
          crack(...at, ...to_, .0095, .0095, 1);
          if (random() < .30) sprout(...to_, Math.atan2(b[1] - a[1], b[0] - a[0]) + (random() < .5 ? -1 : 1) * (.5 + .8 * random()), (.18 + .50 * random()) * brittle * Math.sqrt(to_[1]), .006, 1);
          at = to_;
        }
      }
      next.push({ id, x: to[0], y: to[1] });
    }
    world.last = next;
  }

  function update(pass, velocityView, solidView, config, dt, reset, canvas, palette, solidActive) {
    const was = enabled;
    enabled = config.mode === 1 && config.neonCurtain === 2;
    if (!enabled) return;
    const dispatch = (pipeline, entries, w, h) => { pass.setPipeline(pipeline); pass.setBindGroup(0, bind(pipeline, entries)); pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8)); };
    const eco = config.quality === "eco", wanted = eco ? 1152 : 1920, aspect = canvas.width / canvas.height, seen = [Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect)];
    brittle = config.iceCracks ?? 1;
    let again = reset || !was || !world;
    if (wanted !== columns) {
      for (const t of [sheets, soft, sky, cracks, ...fields ?? []]) t?.destroy();
      columns = wanted;
      [sheets, soft] = ["sheets", "soft sheets"].map(label => texture(label, eco ? [768, 384] : [1280, 640]));
      sky = texture("sky", eco ? [640, 240] : [1280, 480], LEVELS); skyLevels = mips(sky);
      fields = [0, 1].map(i => texture("cracks " + i, [columns, columns / 1.6]));
      cracks = texture("glow", [columns, columns / 1.6], LEVELS); crackLevels = mips(cracks);
      again = true;
    }
    if (again) { world = newWorld(); late = 0; wipe = true; lines = 0; }
    late += dt;
    const steps = again ? 0 : Math.min(3, Math.floor(late * 60 + 1e-3));
    if (!again) late = steps === 3 ? 0 : Math.max(0, late - steps / 60);
    if (steps) fingers(config); else if (!config.drawing && !config.contacts?.length) world.last = [];
    for (let i = 0; i < steps; i++) {
      world.time += 1 / 60;
      if (world.time > world.next) { // the ice works on its own
        world.next = world.time + 7 + 9 * random();
        strike(.8 + 1.5 * (random() - .5) * seen[0], H + .05 + .22 * random(), .55 + .4 * random());
      }
      grow();
    }
    data.set([(world.time + late) % 3600, steps / 60, columns / 1.6, solidActive ? 1 : 0, aspect, ...seen, config.tunnel ? (1 - seen[1]) / 2 : 0,
      config.exposure ?? 1, config.saturation ?? 1, config.boreForce ?? 1, (config.palette ?? "scene") === "scene" ? 1 : 0, config.boreDance ?? 1, config.boreFolds ?? 1, 0, 0]);
    data.set(palette.subarray(0, 32), 16);
    device.queue.writeBuffer(params, 0, data);
    solidSeen = solidView;
    if (steps && !wipe) {
      dispatch(sway, [[0, params], [1, sampler], [2, velocityView], [3, bends[now].createView()], [4, bends[1 - now].createView()]], 240, 120);
      dispatch(heal, [[0, params], [4, fields[1 - now].createView()], [7, fields[now].createView()]], columns, columns / 1.6);
      now = 1 - now;
    }
  }
  function prepareDraw(encoder) {
    if (!enabled) return;
    if (wipe) for (const t of [...bends, ...fields]) encoder.beginRenderPass({ colorAttachments: [{ view: t.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }] }).end();
    wipe = false;
    if (lines) {
      device.queue.writeBuffer(lineBuf, 0, lineData, 0, lines * 8);
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: fields[now].createView(), loadOp: "load", storeOp: "store" }] });
      pass.setPipeline(lineRaster);
      pass.setBindGroup(0, bind(lineRaster, [[0, params], [8, lineBuf]]));
      pass.draw(4, lines);
      pass.end();
      lines = 0;
    }
    encoder.copyTextureToTexture({ texture: fields[now] }, { texture: cracks }, [columns, columns / 1.6]);
    const pass = encoder.beginComputePass();
    const run = (pipeline, entries, w, h) => { pass.setPipeline(pipeline); pass.setBindGroup(0, bind(pipeline, entries)); pass.dispatchWorkgroups(Math.ceil(Math.max(1, w) / 8), Math.ceil(Math.max(1, h) / 8)); };
    run(weave, [[0, params], [1, sampler], [3, bends[now].createView()], [4, sheets.createView()]], sheets.width, sheets.height);
    run(comb, [[1, sampler], [4, soft.createView()], [5, sheets.createView()]], soft.width, soft.height);
    run(shine, [[0, params], [1, sampler], [4, skyLevels[0]], [5, soft.createView()]], sky.width, sky.height);
    for (const [t, levels] of [[sky, skyLevels], [cracks, crackLevels]]) for (let k = 1; k < LEVELS; k++) run(halve, [[1, sampler], [4, levels[k]], [6, levels[k - 1]]], t.width >> k, t.height >> k);
    pass.end();
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(view);
    pass.setBindGroup(0, bind(view, [[0, params], [1, sampler], [6, sky.createView()], [7, cracks.createView()], [9, solidSeen]]));
    pass.draw(3);
  }
  const copyOf = w => ({ ...w, tip: w.tip.slice(), last: w.last.map(f => ({ ...f })) });
  const keep = () => enabled && world ? { gpu: [bends[now], fields[now]], get memo() { return { now, late, world: copyOf(world), pending: lineData.slice(0, lines * 8) }; } } : null;
  function recall(memo) { ({ now, late } = memo); world = copyOf(memo.world); lines = memo.pending.length / 8; lineData.set(memo.pending); wipe = false; }
  return { update, prepareDraw, draw, isActive: () => enabled, keep, recall };
}
