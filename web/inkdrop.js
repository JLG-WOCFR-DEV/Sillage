// A drop of ink in a glass of water (view "Film nacré", drawing "Goutte d’encre dans l’eau"). The water is a real
// volume: a grid of cells in three dimensions, kept free of any squeezing by a pressure. The ink is made of grains
// a little heavier than water. A drop that goes in rolls up into a ring; the ring sags, splits and sends down smaller
// ones, joined by veils. Nothing of that is drawn: it comes out of the weight of the ink.
// Lengths are in heights of the picture, x to the right, y down, z away from the eye.
import { copies, mapPoint, hexToRgb } from "./strokes.js";

const EVENTS = 24, DROPS = 2048, RIPPLES = 4, TALL = 0.64; // depth of the water
const tiers = {
  eco: { rows: 60, grains: 262144, relax: 18, wide: 900 },
  standard: { rows: 100, grains: 1048576, relax: 26, wide: 1600 },
  ultra: { rows: 125, grains: 2097152, relax: 32, wide: 2560 }
};

const shared = `
const ASPECT = 1.6;
const DEPTH = ${TALL};
struct Event {
  a: vec4f, // from, radius
  b: vec4f, // to, number of the drop in the list
  v: vec4f, // speed it gives to the water, first grain
  n: vec4f, // grains, lobes of the drop (0: a stroke), seed, 1 while the drop goes through the surface
}
struct Params {
  grid: vec4f, // cells, size of a cell
  step: vec4f, // dt of one step, time, start again (0/1), solidActive
  view: vec4f, // part of the domain seen, size of the veil in pixels
  look: vec4f, // exposure, saturation, tunnel shift, height of the surface
  play: vec4f, // weight of the ink, number of events, grains, life of the ink in s
  fall: vec4f, // the drop still in the air: x, y, radius, its number in the list
  ripples: array<vec4f, ${RIPPLES}>, // x, age, strength
  events: array<Event, ${EVENTS}>,
}
struct Drop { ink: vec4f, born: vec4f } // absorbed red, green, blue, volume of one grain; time, space between grains
fn hash(n: u32) -> f32 {
  var x = n * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  return f32((x >> 22u) ^ x) / 4294967295.0;
}
`;
const waterCode = shared + `
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var<storage, read_write> grains: array<vec4f>; // position, number of the drop (below 0: none)
@group(0) @binding(2) var<storage, read_write> tally: array<atomic<u32>>;
@group(0) @binding(3) var speed: texture_3d<f32>;
@group(0) @binding(4) var guess: texture_3d<f32>;
@group(0) @binding(5) var out_: texture_storage_3d<rgba16float, write>;
@group(0) @binding(6) var press: texture_3d<f32>;
@group(0) @binding(7) var outOne: texture_storage_3d<r32float, write>;
@group(0) @binding(8) var smooth_: sampler;
@group(0) @binding(9) var current: texture_2d<f32>;
@group(0) @binding(10) var solid: texture_2d<f32>;
@group(0) @binding(11) var<storage, read> drops: array<Drop>;
const UNIT = 1048576.0;
const THICK = 0.00030;

fn size() -> vec3i { return vec3i(cfg.grid.xyz); }
fn cellAt(p: vec3f) -> vec3f { return p / cfg.grid.w / cfg.grid.xyz; }
fn flow(p: vec3f) -> vec3f { return textureSampleLevel(speed, smooth_, cellAt(p), 0.0).xyz; }
fn inModel(p: vec2f) -> f32 { // distance to the model
  if (cfg.step.w < 0.5) { return 1.0; }
  return textureSampleLevel(solid, smooth_, p / vec2f(ASPECT, 1.0), 0.0).g;
}
// Walls: the four sides, the bottom, the surface and the model.
fn blocked(c: vec3i) -> bool {
  if (any(c < vec3i(0)) || any(c >= size())) { return true; }
  let p = (vec3f(c) + 0.5) * cfg.grid.w;
  return p.y < cfg.look.w || inModel(p.xy) < 0.0;
}

// ---- The grains: new ones, the ride, then their weight laid on the cells.
fn ball(k: u32, seed: f32, lobes: f32) -> vec3f {
  let z = 1.0 - 2.0 * hash(k * 3u + 7u);
  let a = 6.2831853 * hash(k * 3u + 8u);
  let s = sqrt(max(1.0 - z * z, 0.0));
  // A real drop is never quite round: that decides where the ring will break.
  let bump = 1.0 + 0.07 * s * cos(lobes * a + seed) + 0.04 * s * cos((lobes + 2.0) * a + 2.7 * seed) + 0.03 * z;
  return vec3f(s * cos(a), z, s * sin(a)) * pow(hash(k * 3u + 9u), 0.3333) * bump;
}
@compute @workgroup_size(256) fn ride(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.play.z)) { return; }
  var g = grains[i];
  if (cfg.step.z > 0.5) { g = vec4f(-9.0, -9.0, 0.0, -1.0); }
  let dt = cfg.step.x;
  if (g.w >= 0.0) {
    let half = g.xyz + 0.5 * dt * flow(g.xyz);
    g = vec4f(g.xyz + dt * flow(half), g.w);
    let edge = 0.3 * cfg.grid.w;
    g.x = clamp(g.x, edge, ASPECT - edge);
    g.y = clamp(g.y, cfg.look.w + 0.0005, 1.0 - edge);
    g.z = clamp(g.z, edge, DEPTH - edge);
    if (cfg.step.w > 0.5) {
      let d = inModel(g.xy);
      if (d < 0.002) {
        let e = 0.004;
        let away = vec2f(inModel(g.xy + vec2f(e, 0.0)) - inModel(g.xy - vec2f(e, 0.0)), inModel(g.xy + vec2f(0.0, e)) - inModel(g.xy - vec2f(0.0, e)));
        let n = away / max(length(away), 1e-5) * min(0.002 - d, 0.02);
        g.x += n.x; g.y += n.y;
      }
    }
  }
  for (var e = 0u; e < u32(cfg.play.y); e++) {
    let it = cfg.events[e];
    let k = (i + u32(cfg.play.z) - u32(it.v.w)) % u32(cfg.play.z);
    if (k >= u32(it.n.x)) { continue; }
    let key = i * 7u + u32(it.n.z * 977.0);
    let at = mix(it.a.xyz, it.b.xyz, hash(key + 5u));
    let place = at + it.a.w * ball(key, it.n.z, it.n.y);
    if (it.n.w > 0.5 && place.y <= cfg.look.w) { continue; } // this part is still in the air
    g = vec4f(place, it.b.w);
    g.y = max(g.y, cfg.look.w + 0.001);
  }
  grains[i] = g;
  if (g.w < 0.0) { return; }
  let drop = drops[u32(g.w)];
  let left = 1.0 - smoothstep(0.6 * cfg.play.w, cfg.play.w, cfg.step.y - drop.born.x);
  let load = drop.ink.w * left * UNIT / (cfg.grid.w * cfg.grid.w * cfg.grid.w);
  let q = g.xyz / cfg.grid.w - 0.5;
  let base = vec3i(floor(q));
  let f = q - vec3f(base);
  for (var c = 0; c < 8; c++) {
    let o = vec3i(c & 1, (c >> 1) & 1, c >> 2);
    let at = clamp(base + o, vec3i(0), size() - 1);
    let w = select(1.0 - f, f, o == vec3i(1));
    atomicAdd(&tally[u32(at.x + size().x * (at.y + size().y * at.z))], u32(load * w.x * w.y * w.z + 0.5));
  }
}

// ---- The water carries its own speed, forwards then back to correct what the first pass blurred.
@compute @workgroup_size(4, 4, 4) fn push(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (any(c >= size())) { return; }
  let p = (vec3f(c) + 0.5) * cfg.grid.w;
  let v = textureLoad(speed, c, 0).xyz;
  textureStore(out_, c, vec4f(flow(p - cfg.step.x * flow(p - 0.5 * cfg.step.x * v)), 0.0));
}
fn still(c: vec3i, own: vec3f) -> vec3f {
  if (any(c < vec3i(0)) || any(c >= size())) { return own; }
  return textureLoad(speed, c, 0).xyz;
}
@compute @workgroup_size(4, 4, 4) fn weigh(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (any(c >= size())) { return; }
  let ink = f32(atomicExchange(&tally[u32(c.x + size().x * (c.y + size().y * c.z))], 0u)) / UNIT;
  if (cfg.step.z > 0.5 || blocked(c)) { textureStore(out_, c, vec4f(0.0, 0.0, 0.0, ink)); return; }
  let p = (vec3f(c) + 0.5) * cfg.grid.w;
  let dt = cfg.step.x;
  let v = textureLoad(speed, c, 0).xyz;
  var u = textureLoad(guess, c, 0).xyz;
  let back = textureSampleLevel(guess, smooth_, cellAt(p + dt * v), 0.0).xyz;
  let from_ = (p - dt * v) / cfg.grid.w - 0.5;
  let b = vec3i(floor(from_));
  var low = vec3f(1e9);
  var high = vec3f(-1e9);
  for (var k = 0; k < 8; k++) {
    let s = textureLoad(speed, clamp(b + vec3i(k & 1, (k >> 1) & 1, k >> 2), vec3i(0), size() - 1), 0).xyz;
    low = min(low, s);
    high = max(high, s);
  }
  u = clamp(u + 0.5 * (v - back), low, high);
  // A little thickness, the same whatever the size of the cells: folds stay clean instead of crumbling.
  let around = still(c + vec3i(1, 0, 0), v) + still(c - vec3i(1, 0, 0), v) + still(c + vec3i(0, 1, 0), v) + still(c - vec3i(0, 1, 0), v)
    + still(c + vec3i(0, 0, 1), v) + still(c - vec3i(0, 0, 1), v);
  u += (around - 6.0 * v) * min(THICK * dt / (cfg.grid.w * cfg.grid.w), 0.15);
  u.y += cfg.play.x * min(ink, 2.0) * dt;
  u *= exp(-0.10 * dt);
  // What stirs the flat fluid (hand, jets, vortices, camera) stirs the whole depth, more in the middle.
  let flat_ = textureSampleLevel(current, smooth_, p.xy / vec2f(ASPECT, 1.0), 0.0).xy / 1600.0;
  let strong = smoothstep(0.01, 0.12, length(flat_)) * exp(-9.0 * pow(p.z / DEPTH - 0.5, 2.0));
  u += vec3f(flat_ - u.xy, 0.0) * strong * (1.0 - exp(-6.0 * dt));
  for (var e = 0u; e < u32(cfg.play.y); e++) {
    let it = cfg.events[e];
    if (it.n.w > 0.5) { continue; } // the drop stays round until it is all in the water
    let way = it.b.xyz - it.a.xyz;
    let t = clamp(dot(p - it.a.xyz, way) / max(dot(way, way), 1e-9), 0.0, 1.0);
    let d = distance(p, it.a.xyz + way * t) / max(it.a.w, 0.8 * cfg.grid.w);
    u = mix(u, it.v.xyz, 1.0 - smoothstep(0.75, 1.25, d));
  }
  let limit = 0.9 * cfg.grid.w / dt;
  textureStore(out_, c, vec4f(clamp(u, vec3f(-3.0 * limit), vec3f(3.0 * limit)), ink));
}

// ---- Water does not squeeze.
fn through(c: vec3i, side: vec3i, own: vec3f) -> vec3f { // speed on the other side; a wall sends it back
  if (blocked(c + side)) { return own * (1.0 - 2.0 * abs(vec3f(side))); }
  return textureLoad(speed, c + side, 0).xyz;
}
@compute @workgroup_size(4, 4, 4) fn split(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (any(c >= size())) { return; }
  let u = textureLoad(speed, c, 0).xyz;
  var d = 0.0;
  if (!blocked(c)) {
    d = 0.5 * (through(c, vec3i(1, 0, 0), u).x - through(c, vec3i(-1, 0, 0), u).x + through(c, vec3i(0, 1, 0), u).y - through(c, vec3i(0, -1, 0), u).y
      + through(c, vec3i(0, 0, 1), u).z - through(c, vec3i(0, 0, -1), u).z);
  }
  textureStore(outOne, c, vec4f(d, 0.0, 0.0, 0.0));
}
fn near(c: vec3i, own: f32) -> f32 {
  if (any(c < vec3i(0)) || any(c >= size())) { return own; }
  if ((f32(c.y) + 0.5) * cfg.grid.w < cfg.look.w) { return own; }
  if (cfg.step.w > 0.5 && blocked(c)) { return own; }
  return textureLoad(press, c, 0).x;
}
@compute @workgroup_size(4, 4, 4) fn relax(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (any(c >= size())) { return; }
  if (cfg.step.z > 0.5) { textureStore(outOne, c, vec4f(0.0)); return; } // a new start forgets the last pressure
  let own = textureLoad(press, c, 0).x;
  let sum = near(c + vec3i(1, 0, 0), own) + near(c - vec3i(1, 0, 0), own) + near(c + vec3i(0, 1, 0), own) + near(c - vec3i(0, 1, 0), own)
    + near(c + vec3i(0, 0, 1), own) + near(c - vec3i(0, 0, 1), own);
  textureStore(outOne, c, vec4f((sum - textureLoad(guess, c, 0).x) / 6.0, 0.0, 0.0, 0.0));
}
@compute @workgroup_size(4, 4, 4) fn settle(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (any(c >= size())) { return; }
  var u = textureLoad(speed, c, 0);
  if (blocked(c)) { textureStore(out_, c, vec4f(0.0, 0.0, 0.0, u.w)); return; }
  let own = textureLoad(press, c, 0).x;
  u -= 0.5 * vec4f(near(c + vec3i(1, 0, 0), own) - near(c - vec3i(1, 0, 0), own), near(c + vec3i(0, 1, 0), own) - near(c - vec3i(0, 1, 0), own),
    near(c + vec3i(0, 0, 1), own) - near(c - vec3i(0, 0, 1), own), 0.0);
  textureStore(out_, c, u);
}
`;
const pictureCode = shared + `
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var<storage, read> grains: array<vec4f>;
@group(0) @binding(2) var<storage, read> drops: array<Drop>;
@group(0) @binding(3) var water: texture_3d<f32>;
@group(0) @binding(4) var smooth_: sampler;
@group(0) @binding(5) var veil: texture_2d<f32>;
@group(0) @binding(6) var solid: texture_2d<f32>;

// ---- The grains, as soft spots of shade. Where the ink thins out they grow, so that a veil stays a veil.
struct Spot { @builtin(position) pos: vec4f, @location(0) at: vec2f, @location(1) @interpolate(flat) ink: vec4f }
@vertex fn vsSpot(@builtin(vertex_index) corner: u32, @builtin(instance_index) i: u32) -> Spot {
  var o: Spot;
  let g = grains[i];
  o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
  if (g.w < 0.0) { return o; }
  let drop = drops[u32(g.w)];
  let left = 1.0 - smoothstep(0.6 * cfg.play.w, cfg.play.w, cfg.step.y - drop.born.x);
  if (left <= 0.0) { return o; }
  let dense = textureSampleLevel(water, smooth_, g.xyz / cfg.grid.w / cfg.grid.xyz, 0.0).w;
  let deep = g.z - 0.5 * DEPTH;
  let near = 2.2 / (2.2 + deep);
  let pixel = cfg.view.y / cfg.view.w;
  let r = max(clamp(1.5 * drop.born.y * pow(max(dense, 1e-3), -0.3333), 0.0, 0.009) * near, 1.1 * pixel) + 0.006 * abs(deep);
  let middle = vec2f(0.5 * ASPECT, 0.5 + cfg.look.z);
  // The surface is seen edge-on: the depth moves nothing up or down there.
  let lens = vec2f(near, mix(1.0, near, smoothstep(0.0, 0.3, g.y - cfg.look.w)));
  let p = middle + (g.xy - middle) * lens;
  let c = vec2f(f32(corner) - 1.0, select(-0.5, 1.0, corner == 1u)) * vec2f(1.7320508, 2.0) * vec2f(1.0, 1.0);
  let q = (p + r * vec2f(c.x, c.y) - middle) / vec2f(ASPECT, 1.0) / cfg.view.xy;
  o.pos = vec4f(q.x * 2.0, -q.y * 2.0, 0.0, 1.0);
  o.at = c;
  let shade = 85.0 * drop.ink.w * left * near * near / (1.358 * r * r);
  o.ink = vec4f(drop.ink.rgb, 1.0) * shade;
  return o;
}
@fragment fn fsSpot(s: Spot) -> @location(0) vec4f {
  let d = dot(s.at, s.at);
  if (d > 1.0) { discard; }
  return s.ink * exp(-2.0 * d);
}

// ---- The glass of water against the light.
struct Seen { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vsWater(@builtin(vertex_index) i: u32) -> Seen {
  let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: Seen;
  o.pos = vec4f(q * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(q.x, 1.0 - q.y);
  return o;
}
fn wave(x: f32) -> f32 { // height of the surface: rings running away from each drop
  var y = 0.0;
  for (var i = 0; i < ${RIPPLES}; i++) {
    let r = cfg.ripples[i];
    if (r.z <= 0.0) { continue; }
    let d = abs(x - r.x);
    let front = r.y * 0.55;
    y += r.z * 0.011 * exp(-1.5 * r.y) * cos(70.0 * (d - front)) * smoothstep(front + 0.05, front - 0.02, d) * exp(-2.5 * d);
    y += r.z * 0.016 * exp(-7.0 * r.y) * sin(22.0 * r.y) * exp(-900.0 * d * d);
  }
  return y;
}
fn inkAt(uv: vec2f) -> vec4f { return textureSampleLevel(veil, smooth_, uv, 0.0); }
fn bulk(uv: vec2f) -> f32 { return sqrt(inkAt(uv).w); }
// Light left after the ink. A thick cloud keeps its colour instead of turning black.
fn stained(ink: vec4f) -> vec3f {
  let thick = max(ink.w, 1e-4);
  return exp(-ink.rgb / thick * 2.6 * (1.0 - exp(-thick / 2.6)));
}
@fragment fn fsWater(v: Seen) -> @location(0) vec4f {
  let middle = vec2f(0.5 * ASPECT, 0.5 + cfg.look.z);
  let p = middle + (v.uv - 0.5) * cfg.view.xy * vec2f(ASPECT, 1.0);
  let top = middle.y - 0.5 * cfg.view.y;
  let line = cfg.look.w + wave(p.x);
  let below = p.y - line;
  let e = 1.0 / cfg.view.zw;
  let corner = (v.uv - vec2f(0.5, 0.42)) * vec2f(cfg.view.z / cfg.view.w, 1.0);
  // A lamp behind a white sheet: bright in the middle, cooler towards the edges and the bottom.
  var light = mix(vec3f(0.985, 0.985, 0.970), vec3f(0.725, 0.81, 0.86), smoothstep(0.10, 1.15, length(corner)));
  light *= mix(1.0, 0.94, smoothstep(0.55, 1.0, v.uv.y));
  var uv = v.uv;
  var veiled = 1.0;
  if (below < 0.0) {
    // Seen from a little below, the surface is a mirror.
    uv.y = v.uv.y + (-2.0 * below) / cfg.view.y;
    uv.x += 0.25 * wave(p.x + 0.013);
    veiled = 0.62 * smoothstep(cfg.look.w - top, 0.0, -below);
    for (var i = 0; i < ${RIPPLES}; i++) { // no mirror for a moment where a drop has just gone through
      let r = cfg.ripples[i];
      veiled *= 1.0 - step(1e-6, r.z) * smoothstep(1.4, 0.3, r.y) * exp(-pow(abs(p.x - r.x) / 0.16, 4.0));
    }
    light = mix(light, vec3f(1.0, 1.0, 0.995), 0.35) * (1.0 - 0.05 * smoothstep(0.0, 0.02, -below));
  }
  let ink = inkAt(uv) * veiled;
  var col = light * stained(ink);
  // Relief of the clouds: a second lamp, high on the left, catches their folds.
  let w = 2.0 * max(e, vec2f(0.0007 / cfg.view.x / ASPECT, 0.0007 / cfg.view.y));
  let far = vec2f(0.011 / ASPECT, 0.011) / cfg.view.xy;
  let shape = vec2f(bulk(uv + vec2f(far.x, 0.0)) - bulk(uv - vec2f(far.x, 0.0)), bulk(uv + vec2f(0.0, far.y)) - bulk(uv - vec2f(0.0, far.y))) * veiled;
  let slope = vec2f(inkAt(uv + vec2f(w.x, 0.0)).w - inkAt(uv - vec2f(w.x, 0.0)).w, inkAt(uv + vec2f(0.0, w.y)).w - inkAt(uv - vec2f(0.0, w.y)).w) * veiled / (1.0 + 1.6 * ink.w) + 0.55 * shape; // folds, then the round of the whole
  let n = normalize(vec3f(-slope * 1.1, 1.0));
  let body = 1.0 - exp(-0.9 * ink.w);
  let tint = exp(-ink.rgb / max(ink.w, 1e-4) * 1.1);
  col += (tint * 0.30 + 0.05) * body * max(dot(n, normalize(vec3f(-0.55, -0.70, 0.45))) - 0.05, 0.0);
  col *= 1.0 - 0.20 * body * max(dot(n, normalize(vec3f(0.55, 0.75, 0.30))), 0.0);
  // The edge of the water: a dark thread under a bright one.
  let fine = max(cfg.view.y / cfg.view.w, 0.0009);
  col *= 1.0 - 0.42 * exp(-pow((below - 0.0012) / (1.3 * fine + 0.0012), 2.0));
  col += 0.35 * exp(-pow((below + 0.0030) / (1.2 * fine + 0.0010), 2.0));
  col *= 1.0 - 0.10 * smoothstep(0.03, 0.0, below) * step(0.0, below);
  // The drop on its way down.
  if (cfg.fall.z > 0.0) {
    let o = (p - cfg.fall.xy) / cfg.fall.z;
    let d = length(o * vec2f(1.0, 0.92));
    let inside = smoothstep(1.0 + 1.5 * fine / cfg.fall.z, 1.0 - 1.5 * fine / cfg.fall.z, d);
    let drop = drops[u32(cfg.fall.w)].ink.rgb;
    var bead = exp(-drop * (1.2 + 2.2 * sqrt(max(1.0 - d * d, 0.0))));
    bead += 0.55 * smoothstep(0.30, 0.10, length(o - vec2f(-0.32, -0.38))) + 0.16 * tint * smoothstep(0.5, 0.95, d) * smoothstep(0.0, 1.0, o.y);
    col = mix(col, bead, inside * step(p.y, line + 0.002));
  }
  if (cfg.step.w > 0.5) {
    let d = textureSampleLevel(solid, smooth_, p / vec2f(ASPECT, 1.0), 0.0).g;
    let rim = exp(-abs(d) / 0.006);
    let model = mix(vec3f(0.30, 0.36, 0.41), vec3f(0.62, 0.70, 0.75), rim) * mix(1.1, 0.8, v.uv.y);
    col = mix(col, model, smoothstep(0.0012, -0.0012, d) * 0.94);
  }
  col += (hash(u32(v.pos.x) + 8192u * u32(v.pos.y)) - 0.5) / 255.0; // no steps in the wide gradient
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(max(mix(vec3f(luma), col, cfg.look.y) * cfg.look.x, vec3f(0.0)), 0.0);
}
`;

const absorbs = colour => colour.map(v => -Math.log(Math.max(.035, Math.min(.985, v))));
// The colours of the palette that read as ink on a white ground: neither nearly white nor nearly black.
function inks(colours) {
  const list = [];
  for (let i = 0; i < 8; i++) {
    const c = [...colours.subarray(i * 4, i * 4 + 3)], light = .3 * c[0] + .59 * c[1] + .11 * c[2], vivid = Math.max(...c) - Math.min(...c);
    if (light > .07 && (light < .55 || vivid > .5)) list.push(c);
  }
  return list.length ? list : [[.05, .07, .12]];
}
const lottery = seed => () => { seed = seed * 16807 % 2147483647; return seed / 2147483647; };

export async function makeInkdrop(device, format) {
  const water = device.createShaderModule({ label: "ink drop water", code: waterCode }), picture = device.createShaderModule({ label: "ink drop picture", code: pictureCode });
  const kernel = entryPoint => device.createComputePipelineAsync({ label: "ink drop " + entryPoint, layout: "auto", compute: { module: water, entryPoint } });
  const add = { srcFactor: "one", dstFactor: "one", operation: "add" };
  const [ride, push, weigh, split, relax, settle, spots, glass] = await Promise.all([
    ...["ride", "push", "weigh", "split", "relax", "settle"].map(kernel),
    device.createRenderPipelineAsync({ label: "ink drop spots", layout: "auto", vertex: { module: picture, entryPoint: "vsSpot" },
      fragment: { module: picture, entryPoint: "fsSpot", targets: [{ format: "rgba16float", blend: { color: add, alpha: add } }] } }),
    device.createRenderPipelineAsync({ label: "ink drop glass", layout: "auto", vertex: { module: picture, entryPoint: "vsWater" },
      fragment: { module: picture, entryPoint: "fsWater", targets: [{ format }] } })]);

  const clock = 1 / 60, head = 24 + RIPPLES * 4, data = new Float32Array(head + EVENTS * 16), list = new Float32Array(DROPS * 8);
  const params = device.createBuffer({ label: "ink drop params", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const drops = device.createBuffer({ label: "ink drop list", size: list.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "nearest" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  let tier = null, body = null, veil = null, enabled = false, moved = true, state = null, inputs = null;

  function build(next) {
    if (body) { for (const { texture } of [...body.speed, ...body.press, body.split]) texture.destroy(); body.grains.destroy(); body.tally.destroy(); }
    tier = next;
    const size = [Math.round(tier.rows * 1.6), tier.rows, Math.round(tier.rows * TALL)];
    const field = (label, kind) => {
      const texture = device.createTexture({ label: "ink drop " + label, size, dimension: "3d", format: kind,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
      return { texture, view: texture.createView() };
    };
    body = { size, speed: [0, 1, 2].map(i => field("speed " + i, "rgba16float")), press: [0, 1].map(i => field("pressure " + i, "r32float")), split: field("split", "r32float"),
      grains: device.createBuffer({ label: "ink drop grains", size: tier.grains * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }),
      tally: device.createBuffer({ label: "ink drop tally", size: size[0] * size[1] * size[2] * 4, usage: GPUBufferUsage.STORAGE }) };
  }
  const fresh = () => ({ late: 0, now: 0, wait: .5, count: 0, next: 0, fall: null, thread: null, ripples: [], pens: [], speed: 0, press: 0, entry: 0 });

  // A line of the list of drops: colour, volume of one grain, age and the space between grains when undiluted.
  function enter(colour, volume, count, id = state.entry++ % DROPS) {
    const one = volume / count;
    list.set([...absorbs(colour), one, state.now, Math.cbrt(one), 0, 0], id * 8);
    device.queue.writeBuffer(drops, id * 32, list, id * 8, 8);
    return id;
  }
  function take(count) { const first = state.next; state.next = (state.next + count) % tier.grains; return first; }

  // Drops that fall by themselves, one after the other.
  function rain(config, colours, seen, surface, top, events) {
    if (state.fall) {
      const f = state.fall;
      f.v += f.count ? (.42 - f.v) * .2 : 9 * clock; // the water slows it down
      f.y += f.v * clock;
      if (f.y + 1.15 * f.r <= surface) return; // with its bumps
      if (!f.count) {
        const count = Math.round(Math.min(tier.grains / 5, Math.max(tier.grains / 24, tier.grains * (config.dropPause ?? 5) / 34)));
        enter(f.colour, 4.19 * f.r ** 3, count, f.id);
        f.count = count; f.first = take(count);
        state.ripples = [{ x: f.x, since: state.now, strong: Math.min(1.6, f.r / .05) }, ...state.ripples].slice(0, RIPPLES);
      }
      const at = [f.x, f.y, f.z], under = f.y > surface + 1.05 * f.r;
      events.push([...at, f.r, ...at, f.id, f.lean, .42, 0, f.first, f.count, 4 + Math.floor(f.luck * 4), 1 + f.luck * 50, under ? 0 : 1]);
      if (under) {
        // The last of the drop hangs from the surface and is drawn down in a thread.
        state.thread = { x: f.x, z: f.z, r: f.r, since: state.now, id: f.id, luck: f.luck };
        state.fall = null;
      }
      return;
    }
    if (state.thread) {
      const h = state.thread, age = state.now - h.since;
      if (age > 2.2) state.thread = null;
      else if (age > .1) {
        const r = h.r * .20 * (1 - age / 2.4), at = [h.x + .10 * h.r * Math.sin(5 * age + h.luck * 9), surface + .2 * r, h.z + .10 * h.r * Math.cos(4 * age)], count = Math.round(tier.grains / 5200);
        events.push([...at, r, at[0], at[1] + .004, at[2], h.id, 0, .20 * (1 - age / 2.6), 0, take(count), count, 0, 3 + age * 20, 0]);
      }
    }
    if ((config.dropPause ?? 5) <= 0) return;
    state.wait -= clock;
    if (state.wait > 0) return;
    const next = lottery(17 + state.count * 7919); next(); next();
    // Left, right, middle: three drops in a row never fall at the same place.
    const lane = [-.12, .42, -.55, .16, .60, -.34][state.count % 6] + .14 * (next() - .5);
    const r = (config.dropSize ?? 1) * (.046 + .016 * next()) * Math.min(1, .35 + .8 * seen[0]); // smaller on an upright phone
    state.fall = { x: .8 + lane * .5 * seen[0] * 1.6, z: TALL * (.5 + .22 * (next() - .5)), y: top - r, v: .25, r, lean: .05 * (next() - .5), luck: next(),
      colour: config.inkCycle === false && config.inkColor ? hexToRgb(config.inkColor) : colours[state.count % colours.length] };
    state.fall.id = enter(state.fall.colour, 1, 1);
    state.count++;
    state.wait = (config.dropPause ?? 5) * (.8 + .4 * next());
  }
  // A finger pours a thread of ink into the water, wherever it is.
  function pour(config, colours, surface, dt, events) {
    const now = [];
    if (config.drawing && !config.eraser) now.push([config.brush, config.brushStart ?? config.brush, config.pressure ?? 1]);
    for (const c of config.contacts ?? []) if (!c.released && !c.eraser) now.push([c.end, c.start ?? c.end, c.pressure ?? 1]);
    const left = state.pens;
    state.pens = now.map(([at, start, pressure]) => {
      const x = at[0] * 1.6, y = at[1], known = left.findIndex(p => Math.hypot(p.x - start[0] * 1.6, p.y - start[1]) < .12);
      const pen = known >= 0 ? left.splice(known, 1)[0] : { x: start[0] * 1.6, y: start[1], since: -9, id: 0, colour: state.count++ };
      const r = .0030 * (config.radius ?? 4) * Math.min(1.5, .4 + .6 * pressure) * Math.sqrt(config.dropSize ?? 1);
      const long = Math.hypot(x - pen.x, y - pen.y), volume = .55 * 3.14 * r * r * (long + .16 * dt) * (config.deposit ?? 1);
      // As many grains for the same volume as in a drop, so that long strokes do not use up those of the drops.
      const count = Math.round(tier.grains * Math.min(1 / 200, Math.max(1 / 6000, volume * 330)));
      if (volume > 0) {
        const colour = config.inkCycle === false && config.inkColor ? hexToRgb(config.inkColor) : colours[pen.colour % colours.length];
        // Each piece of the thread has its own spacing: a line of the list for every five pictures.
        if (state.now - pen.since > .08) { pen.id = enter(colour, volume, count); pen.since = state.now; }
        const push = [(x - pen.x) / dt, (y - pen.y) / dt].map(v => Math.max(-.9, Math.min(.9, v * .35 * (config.force ?? 1))));
        const first = take(count);
        for (const t of copies(config.symmetry)) {
          if (events.length >= EVENTS) break;
          const a = t ? mapPoint([pen.x / 1.6, pen.y], t) : [pen.x / 1.6, pen.y], b = t ? mapPoint([x / 1.6, y], t) : [x / 1.6, y], tip = t ? mapPoint([(x + push[0]) / 1.6, y + push[1]], t) : [(x + push[0]) / 1.6, y + push[1]];
          if (Math.min(a[1], b[1]) < surface) continue;
          events.push([a[0] * 1.6, a[1], TALL / 2, r, b[0] * 1.6, b[1], TALL / 2, pen.id, (tip[0] - b[0]) * 1.6, tip[1] - b[1] + .12, 0, t ? take(count) : first, count, 0, state.entry + state.now * 7 % 50, 0]);
        }
      }
      pen.x = x; pen.y = y;
      return pen;
    });
  }

  function update(pass, velocityView, solidView, config, dt, reset, canvas, colors, solidActive) {
    const was = enabled;
    enabled = config.mode === 5 && config.filmFoam === 3;
    if (!enabled) { veil?.texture.destroy(); veil = null; return; }
    const wanted = tiers[config.quality] ?? tiers.standard;
    let again = reset || !was || !state;
    if (wanted !== tier) { build(wanted); again = true; }
    if (again) state = fresh();
    const aspect = canvas.width / canvas.height, seen = [Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect)], shift = config.tunnel ? (1 - seen[1]) / 2 : 0;
    const top = .5 + shift - .5 * seen[1], surface = top + .085 * seen[1], colours = inks(colors);
    const scale = Math.min(1, tier.wide / Math.max(canvas.width, canvas.height));
    const picture = [canvas.width, canvas.height].map(v => Math.max(1, Math.round(v * scale)));
    state.late += dt;
    const steps = again ? 1 : Math.min(2, Math.floor(state.late / clock + 1e-3));
    if (!again) state.late = steps === 2 ? 0 : Math.max(0, state.late - steps * clock);
    const events = [];
    if (!again) {
      for (let i = 0; i < steps; i++) { state.now += clock; rain(config, colours, seen, surface, top, events); }
      if (steps) pour(config, colours, surface, steps * clock, events);
    }
    const [nx, ny, nz] = body.size;
    const f = state.fall;
    data.fill(0);
    data.set([nx, ny, nz, 1 / ny, Math.max(steps, 1) * clock, state.now, again ? 1 : 0, solidActive ? 1 : 0, ...seen, ...picture, config.exposure ?? 1, config.saturation ?? 1, shift, surface,
      1.15 * (config.dropWeight ?? 1), events.length, tier.grains, 34, ...(f ? [f.x, f.y, f.r, f.id] : [0, 0, 0, 0])]);
    state.ripples.forEach((r, i) => data.set([r.x, state.now - r.since, r.strong, 0], 24 + i * 4));
    events.slice(0, EVENTS).forEach((e, i) => data.set(e, head + i * 16));
    device.queue.writeBuffer(params, 0, data);
    inputs = { solidView, picture };
    moved ||= steps > 0;
    const run = (pipeline, entries, groups) => { pass.setPipeline(pipeline); pass.setBindGroup(0, bind(pipeline, entries)); pass.dispatchWorkgroups(...groups); };
    const cells = body.size.map(n => Math.ceil(n / 4));
    if (steps) { // a late picture makes one longer step rather than two
      const { speed, press, split: gap, grains, tally } = body, a = state.speed, b = (a + 1) % 3, c = (a + 2) % 3;
      run(ride, [[0, params], [1, grains], [2, tally], [3, speed[a].view], [8, sampler], [10, solidView], [11, drops]], [tier.grains / 256]);
      run(push, [[0, params], [3, speed[a].view], [5, speed[b].view], [8, sampler]], cells);
      run(weigh, [[0, params], [2, tally], [3, speed[a].view], [4, speed[b].view], [5, speed[c].view], [8, sampler], [9, velocityView], [10, solidView]], cells);
      run(split, [[0, params], [3, speed[c].view], [7, gap.view], [8, sampler], [10, solidView]], cells);
      for (let k = 0; k < tier.relax; k++) {
        run(relax, [[0, params], [4, gap.view], [6, press[state.press].view], [7, press[1 - state.press].view], [8, sampler], [10, solidView]], cells);
        state.press = 1 - state.press;
      }
      run(settle, [[0, params], [3, speed[c].view], [5, speed[a].view], [6, press[state.press].view], [8, sampler], [10, solidView]], cells);
    }
  }
  // Lays the grains on the veil, only after a step of the water: a fast screen shows some pictures twice.
  function prepareDraw(encoder, starts) {
    if (!enabled) return false;
    const [w, h] = inputs.picture;
    if (veil?.texture.width !== w || veil.texture.height !== h) {
      veil?.texture.destroy();
      const texture = device.createTexture({ label: "ink drop veil", size: [w, h], format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
      veil = { texture, view: texture.createView() };
      moved = true;
    }
    if (!moved) return false;
    moved = false;
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: veil.view, clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }],
      ...(starts && { timestampWrites: starts }) });
    pass.setPipeline(spots);
    pass.setBindGroup(0, bind(spots, [[0, params], [1, body.grains], [2, drops], [3, body.speed[state.speed].view], [4, sampler]]));
    pass.draw(3, tier.grains);
    pass.end();
    return true;
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(glass);
    pass.setBindGroup(0, bind(glass, [[0, params], [2, drops], [4, sampler], [5, veil.view], [6, inputs.solidView]]));
    pass.draw(3);
  }
  const keep = () => enabled && body ? { gpu: [[body.grains, tier.grains * 16], body.speed[state.speed].texture, body.press[state.press].texture],
    memo: { ...structuredClone(state), list: list.slice() } } : null;
  function recall({ list: lines, ...memo }) { state = structuredClone(memo); moved = true; list.set(lines); device.queue.writeBuffer(drops, 0, list); }
  return { update, prepareDraw, draw, isActive: () => enabled, keep, recall };
}
