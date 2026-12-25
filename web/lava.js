// Lava lake (view "Combustion", drawing "Lave à croûte"). Plates of black crust drift on molten rock. Each point
// belongs to the plate with the smallest power distance. Where two plates part, new rock wells up between them: its age
// starts from zero and tells its colour, from yellow to red to black. Where they meet, the crust is pushed up.
const SITES = 1024, COLUMNS = 40, ROWS = 28, SPARKS = 6;
const shaderCode = `
struct Params {
  step: vec4f, // dt of one step, time, -, a new lake settles (0/1)
  view: vec4f, // canvas size, part of the domain seen
  look: vec4f, // exposure, saturation, palette phase, tunnel shift
  play: vec4f, // speed of the flow, size of the plates, heat, solidActive
  strokes: array<vec4f, 5>, // what the fingers swept since the last picture; a start below -5 means none
  colors: array<vec4f, 8>,
}
struct Plate {
  at: vec2f, // in heights of the domain
  vel: vec2f,
  r: f32, // 0: none
  goal: f32,
  angle: f32,
  spin: f32,
  seed: f32,
  hurt: f32, // seconds before a shard grows again
  dying: f32, // 1 when it sinks; below 0 it throws sparks for that many seconds
  turns: f32, // steps so far: the seed of its draws
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var<storage, read> plates: array<Plate>;
@group(0) @binding(2) var<storage, read_write> after: array<Plate>;
@group(0) @binding(3) var<storage, read_write> heads: array<atomic<i32>, ${COLUMNS * ROWS}>;
@group(0) @binding(4) var<storage, read_write> nexts: array<i32>;
@group(0) @binding(5) var velocity: texture_2d<f32>;
@group(0) @binding(6) var solid: texture_2d<f32>;
@group(0) @binding(7) var smooth_: sampler;
@group(0) @binding(8) var map: texture_2d<f32>; // plate, distance to its edge, how fast the edge opens, neighbour
@group(0) @binding(9) var crust: texture_2d<f32>; // age of the crust in seconds, relief it froze with
@group(0) @binding(10) var glow: texture_2d<f32>;
@group(0) @binding(11) var out_: texture_storage_2d<rgba16float, write>;

const ASPECT = vec2f(1.6, 1.0);
const GRID = vec2i(${COLUMNS}, ${ROWS});
const COUNT = ${SITES}u;
const MARGIN = 0.16; // plates also live a little outside the picture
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
fn facets(p: vec2f) -> f32 { // broken stone: straight slopes, sharp creases
  let i = vec2i(floor(p));
  let f = fract(p);
  return mix(mix(hash2(i), hash2(i + vec2i(1, 0)), f.x), mix(hash2(i + vec2i(0, 1)), hash2(i + vec2i(1, 1)), f.x), f.y);
}
fn cellSize() -> f32 { return 0.085 * cfg.play.y; }
fn cellOf(p: vec2f) -> vec2i { return clamp(vec2i(floor((p + 0.2) / cellSize())), vec2i(0), GRID - 1); }
fn turned(q: vec2f, a: f32) -> vec2f { let c = cos(a); let s = sin(a); return vec2f(c * q.x + s * q.y, c * q.y - s * q.x); }

// ---- The plates.
// The rock rises along moving lines and sinks along others: the current parts there and meets here.
fn swell(p: vec2f) -> f32 {
  let t = cfg.step.y * 0.012;
  return sin(p.x * 3.1 + 1.7 * sin(p.y * 2.3 + t * 3.0) + t * 5.0) * 0.6 + sin(p.y * 4.3 - 1.4 * sin(p.x * 2.9 - t * 4.0) + t * 2.0) * 0.5
    + 0.45 * sin((p.x + p.y) * 5.3 + t * 6.0);
}
fn stream(p: vec2f) -> vec2f {
  let e = 0.02;
  let slope = vec2f(swell(p + vec2f(e, 0.0)) - swell(p - vec2f(e, 0.0)), swell(p + vec2f(0.0, e)) - swell(p - vec2f(0.0, e))) / (2.0 * e);
  let stirred = textureSampleLevel(velocity, smooth_, p / ASPECT, 0.0).xy / 200.0;
  return cfg.play.x * (vec2f(0.007, 0.016) - slope * 0.0042) + stirred * 0.35;
}
fn swept(p: vec2f, stroke: vec4f) -> f32 {
  let a = stroke.xy * ASPECT;
  let ab = stroke.zw * ASPECT - a;
  return length(p - a - ab * clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-9), 0.0, 1.0));
}
fn struck(p: vec2f) -> f32 { // distance to what the fingers sweep
  var d = 9.0;
  for (var k = 0; k < 5; k++) { if (cfg.strokes[k].x > -5.0) { d = min(d, swept(p, cfg.strokes[k])); } }
  return d;
}
const BLOW = 0.055;
const SPARK = 1.3;
@compute @workgroup_size(64) fn empty(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < COUNT) { after[id.x] = Plate(); }
}
@compute @workgroup_size(64) fn drift(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= COUNT) { return; }
  let h = cfg.step.x;
  let settling = cfg.step.w > 0.5;
  var b = plates[i];
  let step = u32(b.turns);
  b.turns = (b.turns + 1.0) % 1048576.0;
  if (b.r <= 0.0) {
    // A free plate looks for a clear place, a few at a time.
    let k = i * 7919u + step * 104729u;
    after[i] = b;
    let lucky = hash(k) < select(0.03, 0.10, settling);
    var at = vec2f(hash(k + 1u), hash(k + 2u)) * (ASPECT + 2.0 * MARGIN) - MARGIN;
    var goal = cfg.play.y * mix(0.030, 0.105, hash(k + 3u) * hash(k + 4u));
    var hurt = 0.0;
    let stroke = cfg.strokes[k % 5u];
    if (stroke.x > -5.0 && !settling) { // shards where the crust was struck
      let a = hash(k + 5u) * 6.2831853;
      at = mix(stroke.xy, stroke.zw, hash(k + 6u)) * ASPECT + BLOW * sqrt(hash(k + 7u)) * vec2f(cos(a), sin(a));
      goal *= 0.42;
      hurt = 5.0 + 9.0 * hash(k + 8u);
    }
    if (!lucky && hurt == 0.0) { return; }
    if (hash(k + 9u) > 0.02 && hurt > 0.0) { return; }
    for (var j = 0u; j < COUNT; j++) {
      let o = plates[j];
      if (o.r > 0.0 && distance(o.at, at) < 0.98 * (goal + max(o.r, o.goal * 0.8))) { return; }
    }
    b.at = at; b.goal = goal; b.hurt = hurt; b.dying = select(0.0, -SPARK, hurt > 0.0);
    b.r = select(goal * 0.05, goal, settling || hurt > 0.0);
    b.vel = stream(at);
    b.angle = hash(k + 10u) * 6.2831853;
    b.spin = 0.0;
    b.seed = floor(hash(k + 11u) * 4096.0);
    after[i] = b;
    return;
  }
  // Neighbours: they push each other away and rub, so they move in rafts.
  var push = vec2f(0.0);
  var others = vec2f(0.0);
  var weight = 0.0;
  var crowd = 0.0;
  for (var j = 0u; j < COUNT; j++) {
    let o = plates[j];
    if (j == i || o.r <= 0.0) { continue; }
    let away = b.at - o.at;
    let d = max(length(away), 1e-5);
    let reach = b.r + o.r;
    if (d > 1.7 * reach) { continue; }
    let w = o.r * o.r * (1.0 - smoothstep(1.1, 1.7, d / reach));
    others += w * o.vel; weight += w;
    let close = max(0.92 * reach - d, 0.0);
    push += away / d * close * (o.r / reach);
    crowd += close / reach;
  }
  let want = stream(b.at);
  let rub = weight / (weight + 0.8 * b.r * b.r);
  let raft = mix(want, others / max(weight, 1e-9), 0.88 * rub);
  b.vel += (raft - b.vel) * (1.0 - exp(-h * 3.0));
  let e = 0.03;
  let curl = (stream(b.at + vec2f(e, 0.0)).y - stream(b.at - vec2f(e, 0.0)).y - stream(b.at + vec2f(0.0, e)).x + stream(b.at - vec2f(0.0, e)).x) / (4.0 * e);
  b.spin += (curl + 0.05 * cfg.play.x * (hash(u32(b.seed) + 5u) - 0.5) - b.spin) * (1.0 - exp(-h * 1.5));
  let hit = struck(b.at);
  if (!settling && hit < BLOW + 0.4 * b.r && b.hurt <= 0.0) { // struck: it breaks
    b.goal *= 0.40; b.r = b.goal; b.hurt = 5.0 + 9.0 * hash(i + step); b.dying = -SPARK;
  }
  if (b.dying < 0.0) { b.dying = min(b.dying + h, 0.0); }
  if (b.hurt > 0.0) {
    b.hurt -= h;
    if (b.hurt <= 0.0) { b.goal = min(b.goal * 2.3, 0.105 * cfg.play.y); }
  }
  if (crowd > 1.15 && b.r < 0.05 * cfg.play.y && b.hurt <= 0.0 && hash(i * 31u + step) < h * 0.8) { b.dying = 1.0; } // squeezed out: it sinks
  if (b.dying > 0.5) { b.r -= h * 0.010 * cfg.play.y; } else { b.r += (b.goal - b.r) * (1.0 - exp(-h * 0.25)); }
  b.at += h * b.vel + push * min(h * select(1.2, 30.0, settling), 0.5);
  b.angle += h * b.spin;
  let out = max(abs(b.at - 0.5 * ASPECT) - 0.5 * ASPECT, vec2f(0.0));
  if (max(out.x, out.y) > MARGIN + 0.02 || b.r < 0.0005) { b.r = 0.0; }
  after[i] = b;
}
@compute @workgroup_size(64) fn sweep(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < ${COLUMNS * ROWS}u) { atomicStore(&heads[id.x], -1); }
}
@compute @workgroup_size(64) fn sort(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= COUNT || plates[id.x].r <= 0.0) { return; }
  let c = cellOf(plates[id.x].at);
  nexts[id.x] = atomicExchange(&heads[c.y * GRID.x + c.x], i32(id.x));
}

// ---- Who owns each point, and how far its edge is. The jags are cut in each plate and travel with it.
fn jag(b: Plate, p: vec2f) -> f32 {
  let q = turned(p - b.at, b.angle) + b.seed * vec2f(0.37, 0.73);
  return ((facets(q * 24.0) - 0.5) * 0.050 + (facets(q * 71.0 + 7.0) - 0.5) * 0.020) * b.r;
}
// Each block of 8 x 8 points first lists the few plates that can matter to it.
var<workgroup> close_: array<vec4f, 40>; // position, squared radius, plate
var<workgroup> found: u32;
@compute @workgroup_size(8, 8) fn share(@builtin(global_invocation_id) id: vec3u, @builtin(workgroup_id) block: vec3u, @builtin(local_invocation_index) turn: u32) {
  let size = textureDimensions(out_);
  if (turn == 0u) {
    let p = (vec2f(block.xy) * 8.0 + 4.0) / vec2f(size) * ASPECT;
    let c = cellOf(p);
    let first = max(c - 2, vec2i(0));
    let last = min(c + 2, GRID - 1);
    var least = 9.0;
    for (var pass_ = 0; pass_ < 2; pass_++) {
      for (var y = first.y; y <= last.y; y++) {
        for (var x = first.x; x <= last.x; x++) {
          var j = atomicLoad(&heads[y * GRID.x + x]);
          for (var guard = 0; j >= 0 && guard < 64; guard++) {
            let b = plates[j];
            let d = dot(p - b.at, p - b.at) - b.r * b.r;
            if (pass_ == 0) { least = min(least, d); }
            else if (d < least + 0.024 * cfg.play.y + 0.002 && found < 40u) { close_[found] = vec4f(b.at, b.r * b.r, f32(j)); found++; }
            j = nexts[j];
          }
        }
      }
    }
  }
  workgroupBarrier();
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / vec2f(size) * ASPECT;
  var least = 9.0;
  for (var k = 0u; k < found; k++) { least = min(least, dot(p - close_[k].xy, p - close_[k].xy) - close_[k].z); }
  var mine = 0u;
  var best = 9.0;
  var far_: array<f32, 40>;
  for (var k = 0u; k < found; k++) {
    var d = dot(p - close_[k].xy, p - close_[k].xy) - close_[k].z;
    if (d < least + 0.008 * cfg.play.y) { d += jag(plates[u32(close_[k].w)], p); }
    far_[k] = d;
    if (d < best) { best = d; mine = k; }
  }
  if (best > 8.0) { textureStore(out_, id.xy, vec4f(-1.0, 0.0, 0.0, -1.0)); return; }
  let a = plates[u32(close_[mine].w)];
  let va = a.vel + a.spin * vec2f(a.at.y - p.y, p.x - a.at.x);
  var edge = 9.0;
  var next = mine;
  for (var k = 0u; k < found; k++) {
    if (k == mine) { continue; }
    let e = (far_[k] - best) / (2.0 * max(distance(close_[k].xy, a.at), 1e-4));
    if (e < edge) { edge = e; next = k; }
  }
  let b = plates[u32(close_[next].w)];
  let between = b.at - a.at;
  let vb = b.vel + b.spin * vec2f(b.at.y - p.y, p.x - b.at.x);
  let opens = dot(vb - va, between) / max(length(between), 1e-4);
  textureStore(out_, id.xy, vec4f(close_[mine].w, min(edge, 1.0), opens, close_[next].w));
}

// ---- The crust rides on its plate and grows old. At an opening edge its age is distance over speed.
@compute @workgroup_size(8, 8) fn cool(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / vec2f(size) * ASPECT;
  let h = cfg.step.x;
  let m = textureLoad(map, id.xy, 0);
  var v = vec2f(0.0);
  if (m.x >= 0.0) { let b = plates[u32(m.x + 0.5)]; v = b.vel + b.spin * vec2f(b.at.y - p.y, p.x - b.at.x); }
  var c = textureSampleLevel(crust, smooth_, (p - h * v) / ASPECT, 0.0);
  if (cfg.step.w > 0.5) { c = vec4f(60.0 + 30.0 * noise(p * 9.0), 0.5, 0.0, 0.0); }
  c.x = min(c.x + h, 120.0);
  // Some seams hold, others tear.
  let pair = hash(u32(min(m.x, m.w) + 2.0) * 1024u + u32(max(m.x, m.w) + 2.0));
  let speed = 0.5 * (m.z - cfg.play.x * (0.0012 + 0.0055 * pair)) * mix(0.6, 1.4, noise(p * 40.0));
  if (speed > 1e-4) {
    let fresh = max(m.y - 0.0006, 0.0) / speed;
    if (fresh < c.x && fresh < 9.0) {
      c.y = mix(c.y, 0.5 + 0.5 * sin(cfg.step.y * 2.6 + 6.0 * pair + 4.0 * noise(p * 14.0)), smoothstep(2.5, 0.5, fresh));
      c.x = fresh;
    }
  }
  let d = struck(p);
  let reach = BLOW * (0.35 + 0.75 * facets(p * 42.0));
  if (d < reach) { c.x = min(c.x, 5.0 * smoothstep(0.35 * reach, reach, d) + 0.3); }
  textureStore(out_, id.xy, c);
}
fn heat(age: f32) -> f32 { return exp(-pow(max(age, 0.0) / (5.0 * cfg.play.z), 0.72)); }

// ---- Light of the open rock, spread wide: it falls on the crust around.
fn ramp(t: f32) -> vec3f { // the palette read as embers: black, red, orange, yellow
  let u = clamp(t, 0.0, 1.0) * 5.0;
  let i = min(u32(u), 4u);
  let shift = u32(fract(cfg.look.z) * 8.0);
  let c = mix(cfg.colors[(i + shift) % 8u].rgb, cfg.colors[(i + 1u + shift) % 8u].rgb, u - f32(i));
  return c * smoothstep(0.02, 0.32, t) * (0.34 + 2.7 * t * t * t);
}
@compute @workgroup_size(8, 8) fn gather(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  var sum = vec3f(0.0);
  for (var k = 0; k < 16; k++) {
    let o = (vec2f(f32(k & 3), f32(k >> 2)) - 1.5) * 0.25 / vec2f(size);
    sum += ramp(heat(textureSampleLevel(crust, smooth_, uv + o, 0.0).x));
  }
  textureStore(out_, id.xy, vec4f(sum / 16.0, 0.0));
}
fn blur(id: vec2u, way: vec2f) {
  let size = textureDimensions(out_);
  if (any(id >= size)) { return; }
  let uv = (vec2f(id) + 0.5) / vec2f(size);
  var sum = vec4f(0.0);
  for (var k = -12; k <= 12; k++) {
    let w = 0.6 * exp(-f32(k * k) / 10.0) + 0.4 * exp(-f32(k * k) / 70.0);
    sum += w * vec4f(textureSampleLevel(glow, smooth_, uv + way * f32(k) / vec2f(size), 0.0).rgb, 1.0);
  }
  textureStore(out_, id, vec4f(sum.rgb / sum.a, 0.0));
}
@compute @workgroup_size(8, 8) fn blurAcross(@builtin(global_invocation_id) id: vec3u) { blur(id.xy, vec2f(1.0, 0.0)); }
@compute @workgroup_size(8, 8) fn blurDown(@builtin(global_invocation_id) id: vec3u) { blur(id.xy, vec2f(0.0, 1.0)); }

// ---- The picture.
struct Seen { @builtin(position) clipPos: vec4f, @location(0) uv: vec2f }
@vertex fn vsLake(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) * cfg.view.zw + 0.5 + vec2f(0.0, cfg.look.w));
}
// Relief of one plate, in its own frame: ropes pushed into arcs, lumps, pores.
fn rock(q: vec2f, seed: f32) -> f32 {
  let s = u32(seed);
  let a = hash(s + 21u) * 6.2831853;
  let swirl = vec2f(noise(q * 13.0), noise(q * 13.0 + 31.0)) - 0.5;
  let bend = q + 0.050 * swirl + 0.008 * (vec2f(noise(q * 64.0), noise(q * 64.0 + 11.0)) - 0.5);
  // Ropes: arcs of uneven width that fade in and out, on some plates only.
  let arc = length(bend - (0.05 + 0.13 * hash(s + 22u)) * vec2f(cos(a), sin(a)));
  let rope = 0.5 + 0.5 * sin(arc * mix(230.0, 400.0, hash(s + 23u)) + 5.0 * noise(vec2f(arc * 55.0, seed)));
  let ropy = smoothstep(0.52, 0.85, hash(s + 24u) * 0.75 + 0.55 * noise(q * 17.0 + seed));
  let lumps = noise(q * 26.0 + seed) * 0.75 + noise(q * 61.0) * 0.42 + noise(q * 140.0) * 0.22 + noise(q * 300.0) * 0.10;
  let slabs = facets(q * 30.0 + 9.0) * (1.0 - ropy) * 0.9; // broken blocks where there are no ropes
  let pores = smoothstep(0.72, 0.88, noise(q * 260.0 + 3.0));
  return sqrt(rope) * 0.75 * ropy + (lumps + slabs) * 0.62 - 0.16 * pores;
}
fn cracks(q: vec2f) -> f32 { // thin network: distance to the nearest cell border
  let i = floor(q);
  let f = q - i;
  var a = 9.0;
  var b = 9.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let g = vec2f(f32(x), f32(y));
      let c = vec2i(i + g);
      let d = distance(f, g + vec2f(hash2(c), hash2(c + vec2i(57, 113))));
      if (d < a) { b = a; a = d; } else if (d < b) { b = d; }
    }
  }
  return b - a;
}
// The grain of the rock and the glowing threads are as thin as a pixel: they are read four times in each, or they sparkle.
// The slope of the rock comes from these four readings. The plate and the light around are read once.
const SPOTS = array<vec2f, 4>(vec2f(-0.125, -0.375), vec2f(0.375, -0.125), vec2f(0.125, 0.375), vec2f(-0.375, 0.125));
@fragment fn fsLake(v: Seen) -> @location(0) vec4f {
  let uv = v.uv;
  let p = uv * ASPECT;
  let size = vec2f(textureDimensions(map));
  let m = textureLoad(map, clamp(vec2i(uv * size), vec2i(0), vec2i(size) - 1), 0);
  let state = textureSampleLevel(crust, smooth_, uv, 0.0);
  let b = plates[u32(max(m.x, 0.0) + 0.5)];
  let rel = p - b.at;
  let q = turned(rel, b.angle);
  let offset = b.seed * vec2f(0.37, 0.73);
  let wide = cfg.view.w / cfg.view.y;

  // Edges: smooth distance, whichever plate the point is on.
  let t = 1.0 / size;
  var edge = 0.0;
  for (var k = 0; k < 4; k++) { edge += 0.25 * textureLoad(map, clamp(vec2i(uv * size + vec2f(f32(k & 1), f32(k >> 1)) - 0.5), vec2i(0), vec2i(size) - 1), 0).y; }
  let old = smoothstep(4.0, 30.0, state.x);

  let bands = textureSampleLevel(crust, smooth_, uv + vec2f(1.5 * t.x, 0.0), 0.0).y - textureSampleLevel(crust, smooth_, uv - vec2f(1.5 * t.x, 0.0), 0.0).y;
  let bandsDown = textureSampleLevel(crust, smooth_, uv + vec2f(0.0, 1.5 * t.y), 0.0).y - textureSampleLevel(crust, smooth_, uv - vec2f(0.0, 1.5 * t.y), 0.0).y;
  var at: array<vec2f, 4>;
  var rocks: vec4f;
  let reach = 2.2 * wide; // a little wider than the pixel: the relief stays calm
  for (var k = 0; k < 4; k++) {
    at[k] = q + turned(SPOTS[k] * wide, b.angle);
    rocks[k] = rock(q + turned(SPOTS[k] * reach, b.angle) + offset, b.seed);
  }
  let climb = (rocks.x * SPOTS[0] + rocks.y * SPOTS[1] + rocks.z * SPOTS[2] + rocks.w * SPOTS[3]) / 0.3125 / reach * 0.0066;
  // A grain finer than a pixel turns the slope from one pixel to the next: each reading takes its share of the turn.
  let turning = mat2x2f(dpdx(climb), dpdy(climb)) * (0.35 + 0.65 * old) * 2.0;
  var slope = climb * (0.35 + 0.65 * old);
  slope += vec2f(bands, bandsDown) * 1.1;
  // The rim of a plate stands up a little, more where it is pushed against the next one.
  let squeeze = clamp(-m.z / max(0.006 * cfg.play.x, 1e-4), 0.0, 1.0);
  let rise = (0.5 + 1.4 * squeeze) * exp(-edge / 0.0045);
  slope -= rel / max(length(rel), 1e-4) * rise * -0.9;

  // Heat: cool on top, hotter in the hollows and along the thin cracks of the young crust.
  let seam = exp(-edge / (0.0011 + 0.0012 * noise(p * 23.0))) * (0.16 + 0.30 * noise(q * 30.0 + offset)) * (1.0 - 0.8 * squeeze);
  // Skin wrinkles on the brightest rock.
  let wrinkles = 0.16 * noise(p * vec2f(60.0, 60.0) + 3.0 * vec2f(noise(p * 17.0 + cfg.step.y * 0.05), noise(p * 19.0)));

  let light = textureSampleLevel(glow, smooth_, uv, 0.0).rgb;
  let gs = 2.0 / vec2f(textureDimensions(glow));
  let lumaOf = vec3f(0.4, 0.45, 0.15);
  let toward = vec2f(dot(textureSampleLevel(glow, smooth_, uv + vec2f(gs.x, 0.0), 0.0).rgb - textureSampleLevel(glow, smooth_, uv - vec2f(gs.x, 0.0), 0.0).rgb, lumaOf),
    dot(textureSampleLevel(glow, smooth_, uv + vec2f(0.0, gs.y), 0.0).rgb - textureSampleLevel(glow, smooth_, uv - vec2f(0.0, gs.y), 0.0).rgb, lumaOf));
  let beside = normalize(vec3f(toward / max(dot(light, lumaOf), 0.02) * 2.5, 0.55));
  let sky = normalize(vec3f(-0.62, -0.60, 0.50));
  let dark = 1.0 - 0.75 * exp(-edge / 0.0016); // the joint is deep
  var col = vec3f(0.0);
  for (var k = 0; k < 4; k++) {
    let here = rocks[k];
    let n = normalize(vec3f(-slope - turning * SPOTS[k], 1.0));
    // Two plates side by side can be as different as day and night: the heat too is read four times.
    let base = heat(textureSampleLevel(crust, smooth_, uv + SPOTS[k] * wide / ASPECT, 0.0).x);
    let young = smoothstep(0.03, 0.22, base) * (1.0 - smoothstep(0.75, 0.95, base));
    let hollow = clamp(0.62 - here * 0.55, -0.2, 0.6);
    var fine = 0.0;
    if (young > 0.0) {
      let net = cracks((at[k] + offset) * 38.0 + 0.7 * vec2f(noise(at[k] * 120.0), noise(at[k] * 120.0 + 9.0)));
      fine = smoothstep(0.055, 0.0, net) * young;
    }
    let temp = base * (1.0 + 0.55 * hollow * smoothstep(0.95, 0.5, base)) + 0.20 * fine + seam - wrinkles * smoothstep(0.4, 0.8, base);
    let stone = vec3f(0.125, 0.115, 0.118) * (0.65 + 0.6 * here) * mix(0.8, 1.25, hash(u32(b.seed) + 40u));
    let glassy = pow(max(dot(n, normalize(sky + vec3f(0.0, 0.0, 1.0))), 0.0), 26.0) * (0.35 + 0.65 * hash(u32(b.seed) + 41u)) * old;
    let lit = stone * (0.25 + 1.9 * max(dot(n, sky), 0.0)) + vec3f(0.42, 0.46, 0.54) * glassy * 0.6
      + light * (0.030 + 0.16 * max(dot(n, beside), 0.0));
    col += 0.25 * (lit * dark + ramp(temp) * 1.15);
  }
  if (cfg.play.w > 0.5) { col *= smoothstep(-0.002, 0.002, textureSampleLevel(solid, smooth_, uv, 0.0).g); }
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(max(mix(vec3f(luma), col, cfg.look.y) * cfg.look.x, vec3f(0.0)), 0.0);
}
// Sparks: drops of rock thrown up by a blow.
struct Spark { @builtin(position) clipPos: vec4f, @location(0) rel: vec2f, @location(1) @interpolate(flat) light: vec3f }
@vertex fn vsSpark(@builtin(vertex_index) k: u32, @builtin(instance_index) i: u32) -> Spark {
  let b = plates[i / ${SPARKS}u];
  let id = i * 13u + u32(b.seed) * 101u;
  let span = mix(0.35, 1.0, hash(id + 1u));
  let t = (SPARK + b.dying) / (SPARK * span);
  if (b.r <= 0.0 || b.dying >= 0.0 || t >= 1.0) { return Spark(vec4f(-9.0, -9.0, 0.0, 1.0), vec2f(0.0), vec3f(0.0)); }
  let a = hash(id + 2u) * 6.2831853;
  let dir = vec2f(cos(a), sin(a));
  let far = mix(0.02, 0.17, hash(id + 3u) * hash(id + 4u));
  let at = b.at + b.r * dir * hash(id + 5u) + dir * far * (1.0 - (1.0 - t) * (1.0 - t)) + vec2f(0.0, -0.05 * sin(3.14159 * t));
  let pixel = cfg.view.w / cfg.view.y;
  let wide = max(0.0013 * mix(0.6, 1.8, hash(id + 6u)) * (1.0 - 0.6 * t), 1.1 * pixel);
  let long = wide + far * 0.10 * (1.0 - t);
  let q = vec2f(f32(k & 1u), f32((k >> 1u) & 1u)) * 2.0 - 1.0;
  let p = at + dir * q.x * long + vec2f(-dir.y, dir.x) * q.y * wide;
  let uv = p / ASPECT;
  return Spark(vec4f(((uv - 0.5 - vec2f(0.0, cfg.look.w)) / cfg.view.zw) * vec2f(2.0, -2.0), 0.0, 1.0), q, ramp(1.0 - 0.75 * t) * 1.6 * (1.0 - t * t) * cfg.look.x);
}
@fragment fn fsSpark(v: Spark) -> @location(0) vec4f { return vec4f(v.light * exp(-3.0 * dot(v.rel, v.rel)), 0.0); }
`;

const bytes = 48;
const clock = 1 / 60; // everything here is slow: 60 steps a second are enough, and look the same on every screen

export async function makeLava(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Lave", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("lava.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const add = { srcFactor: "one", dstFactor: "one" };
  const [empty, drift, sweep, sort, share, cool, gather, blurAcross, blurDown, lake, spark] = await Promise.all([
    ...["empty", "drift", "sweep", "sort", "share", "cool", "gather", "blurAcross", "blurDown"].map(kernel),
    device.createRenderPipelineAsync({ label: "lake", layout: "auto", vertex: { module: shader, entryPoint: "vsLake" },
      fragment: { module: shader, entryPoint: "fsLake", targets: [{ format, blend: { color: add, alpha: add } }] } }),
    device.createRenderPipelineAsync({ label: "sparks", layout: "auto", vertex: { module: shader, entryPoint: "vsSpark" }, primitive: { topology: "triangle-strip" },
      fragment: { module: shader, entryPoint: "fsSpark", targets: [{ format, blend: { color: add, alpha: add } }] } })]);

  const size = 68 * 4;
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
  // One set of numbers for the steps of a picture, one for the settling of a new lake.
  const [params, calm] = ["lava params", "lava calm"].map(label => device.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  const stores = [0, 1].map(i => device.createBuffer({ label: "lava plates " + i, size: SITES * bytes, usage }));
  const heads = device.createBuffer({ label: "lava heads", size: COLUMNS * ROWS * 4, usage });
  const nexts = device.createBuffer({ label: "lava nexts", size: SITES * 4, usage });
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  const field = (label, size) => {
    const texture = device.createTexture({ label: "lava " + label, size, format: "rgba16float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
    return { texture, view: texture.createView() };
  };
  let fields = null, columns = 0, current = 0, face = 0, late = 0, plateSize = 0, enabled = false, inputs = null;
  let swept = []; // strokes since the last step

  function collect(config) {
    if (config.drawing) swept.push([...(config.brushStart ?? config.brush).slice(0, 2), config.brush[0], config.brush[1]]);
    for (const c of config.contacts ?? []) if (!c.released) swept.push([...(c.start ?? c.end).slice(0, 2), ...c.end.slice(0, 2)]);
    // Several pictures for one step: each finger keeps one line from its first point to its last.
    if (swept.length > 5) swept = swept.slice(-5);
  }

  function update(pass, velocityView, solidView, config, dt, time, reset, canvas, colors, solidActive) {
    const was = enabled;
    enabled = config.mode === 16 && config.combLava === 1;
    if (!enabled) { swept = []; return; }
    const wanted = config.quality === "eco" ? 1024 : 1600, plate = config.lavaPlates ?? 1;
    let again = reset || !was || plate !== plateSize;
    plateSize = plate;
    if (wanted !== columns) {
      if (fields) for (const { texture } of [fields.map, ...fields.crust, ...fields.glow]) texture.destroy();
      columns = wanted;
      fields = { map: field("map", [columns, columns / 1.6]), crust: [0, 1].map(i => field("crust " + i, [columns, columns / 1.6])), glow: [0, 1].map(i => field("glow " + i, [240, 150])) };
      again = true;
    }
    if (again) { late = 0; swept = []; }
    collect(config);
    late += dt;
    const steps = again ? 1 : Math.min(4, Math.floor(late / clock + 1e-3));
    if (!again) late = steps === 4 ? 0 : Math.max(0, late - steps * clock);
    const aspect = canvas.width / canvas.height, seen = [Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect)];
    const data = new Float32Array(68);
    data.set([clock, time, 0, 0, canvas.width, canvas.height, ...seen,
      config.exposure ?? 1, config.saturation ?? 1, (config.phase ?? 0) / 360, config.tunnel ? (1 - seen[1]) / 2 : 0,
      config.lavaFlow ?? 1, plate, config.lavaHeat ?? 1, solidActive ? 1 : 0]);
    data.set(Array.from({ length: 5 }, (_, i) => swept[i] ?? [-9, 0, 0, 0]).flat(), 16);
    data.set(colors, 36);
    device.queue.writeBuffer(params, 0, data);
    const run = (pipeline, entries, w, h = 1) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind(pipeline, entries));
      pass.dispatchWorkgroups(w, h);
    };
    const move = numbers => {
      run(drift, [[0, numbers], [1, stores[current]], [2, stores[1 - current]], [5, velocityView], [7, sampler]], SITES / 64);
      current = 1 - current;
    };
    const rows = columns / 1.6, wide = [Math.ceil(columns / 8), Math.ceil(rows / 8)];
    const picture = numbers => {
      run(sweep, [[3, heads]], Math.ceil(COLUMNS * ROWS / 64));
      run(sort, [[0, numbers], [1, stores[current]], [3, heads], [4, nexts]], SITES / 64);
      run(share, [[0, numbers], [1, stores[current]], [3, heads], [4, nexts], [11, fields.map.view]], ...wide);
      run(cool, [[0, numbers], [1, stores[current]], [7, sampler], [8, fields.map.view], [9, fields.crust[face].view], [11, fields.crust[1 - face].view]], ...wide);
      face = 1 - face;
    };
    if (again) {
      data[3] = 1;
      device.queue.writeBuffer(calm, 0, data);
      run(empty, [[2, stores[current]]], SITES / 64);
      for (let i = 0; i < 90; i++) move(calm);
      picture(calm);
    } else for (let i = 0; i < steps; i++) { move(params); picture(params); }
    if (steps || again) {
      swept = [];
      run(gather, [[0, params], [7, sampler], [9, fields.crust[face].view], [11, fields.glow[0].view]], 30, 19);
      run(blurAcross, [[7, sampler], [10, fields.glow[0].view], [11, fields.glow[1].view]], 30, 19);
      run(blurDown, [[7, sampler], [10, fields.glow[1].view], [11, fields.glow[0].view]], 30, 19);
    }
    inputs = { solidView };
  }

  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(lake);
    pass.setBindGroup(0, bind(lake, [[0, params], [1, stores[current]], [6, inputs.solidView], [7, sampler], [8, fields.map.view], [9, fields.crust[face].view], [10, fields.glow[0].view]]));
    pass.draw(3);
    pass.setPipeline(spark);
    pass.setBindGroup(0, bind(spark, [[0, params], [1, stores[current]]]));
    pass.draw(4, SITES * SPARKS);
  }
  const keep = () => enabled && fields ? { gpu: [[stores[current], SITES * bytes], fields.map.texture, fields.crust[face].texture, fields.glow[0].texture],
    memo: { current, face, late, plateSize, swept: swept.map(s => [...s]) } } : null;
  function recall(memo) { ({ current, face, late, plateSize } = memo); swept = memo.swept.map(s => [...s]); }
  return { update, draw, isActive: () => enabled, keep, recall };
}
