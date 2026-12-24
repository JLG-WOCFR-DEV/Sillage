// Jellyfish in dark water (view "Caustiques", drawing "Méduses"). Each bell is a surface of revolution that beats: the
// squeeze runs from the top to the rim and pushes the animal. Tentacles and arms are ropes without inertia: the water
// carries their nodes, then each node is pulled back within reach of the one before. A touch lights the animal up.
const SLOTS = 14, TENTACLES = 24, ARMS = 4, ROPES = TENTACLES + ARMS, NODES = 30, FINE = 3, HANDS = 6;
const RINGS = 36, SECTORS = 80, LEVELS = 7;
const FLOATS = 20; // of one jellyfish
const shaderCode = `
struct Params {
  step: vec4f, // time, dt of one step, how many are shown, solidActive
  view: vec4f, // canvas aspect, part of the domain seen, tunnel shift
  look: vec4f, // exposure, saturation, glow, own colours (1) or palette (0)
  size: vec4f, // pixels of the scene, beat, -
  hands: array<vec4f, ${HANDS}>, // place, reach (0: none)
  colors: array<vec4f, 8>,
}
struct Jelly {
  at: vec2f, vel: vec2f, // in heights of the domain
  angle: f32, lean: f32, beat: f32, radius: f32,
  depth: f32, kind: f32, glow: f32, since: f32, // 0 near to 1 far; light left, seconds since the last touch
  seed: f32, rate: f32, clock: f32, slot: f32,
  spare: vec4f,
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var smooth_: sampler;
@group(0) @binding(2) var<storage, read_write> animals: array<Jelly>;
@group(0) @binding(3) var<storage, read_write> nodes: array<vec4f>;
@group(0) @binding(4) var velocity: texture_2d<f32>;
@group(0) @binding(5) var<storage, read> jellies: array<Jelly>;
@group(0) @binding(6) var<storage, read> ropes: array<vec4f>;
@group(0) @binding(7) var scene: texture_2d<f32>;
@group(0) @binding(8) var out_: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var solid: texture_2d<f32>;

const ASPECT = vec2f(1.6, 1.0);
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

// ---- Four species: moon jelly, sea nettle, mauve stinger, crystal jelly.
struct Kind { tall: f32, tentacles: f32, long: f32, arms: f32, wide: f32, thick: f32 } // lengths in radii; wide: of an arm
const KINDS = array<Kind, 4>(Kind(0.56, 24.0, 1.1, 1.35, 0.20, 0.7), Kind(0.88, 16.0, 5.2, 3.9, 0.30, 1.2), Kind(0.96, 8.0, 5.0, 2.1, 0.26, 1.3), Kind(0.52, 24.0, 2.6, 0.0, 0.0, 0.7));
fn tint(j: Jelly, which: u32) -> vec3f { // body, marks, arms
  if (cfg.look.w < 0.5) {
    let c = pow(max(cfg.colors[(u32(j.slot) * 3u + which * 2u) % 8u].rgb, vec3f(0.004)), vec3f(1.3));
    return c / max(max(c.r, max(c.g, c.b)), 0.05);
  }
  var own = array<vec3f, 12>(vec3f(0.34, 0.56, 1.0), vec3f(1.0, 0.36, 0.78), vec3f(0.62, 0.70, 1.0),
    vec3f(1.0, 0.47, 0.13), vec3f(0.95, 0.15, 0.05), vec3f(1.0, 0.72, 0.50),
    vec3f(0.92, 0.26, 0.82), vec3f(0.48, 0.16, 1.0), vec3f(1.0, 0.48, 0.80),
    vec3f(0.18, 0.72, 1.0), vec3f(0.16, 1.0, 0.70), vec3f(0.5, 0.9, 1.0));
  return own[u32(j.kind) * 3u + which];
}

// ---- The bell. s runs from the top (0) to the rim (1), v around it.
fn squeeze(beat: f32) -> f32 { let f = fract(beat); return smoothstep(0.0, 0.27, f) * (1.0 - smoothstep(0.27, 0.96, f)); }
fn axisOf(j: Jelly) -> vec3f { return vec3f(sin(j.angle) * cos(j.lean), -cos(j.angle) * cos(j.lean), sin(j.lean)); }
fn bell(j: Jelly, s: f32, v: f32, inner: f32) -> vec3f {
  let k = KINDS[u32(j.kind)];
  let c = squeeze(j.beat - 0.13 * s);
  let top = squeeze(j.beat);
  let phi = s * 1.80;
  let lap = smoothstep(0.84, 1.0, s) * abs(sin(v * 8.0));
  var r = sin(phi) * (1.0 + 0.13 * (1.0 - c) * s * s * s) * (1.0 - 0.36 * c * pow(s, 1.4)) * (1.0 + 0.018 * sin(3.0 * v + j.clock * 0.9) * s);
  var y = k.tall * (cos(phi) * (1.0 + 0.20 * top) + 0.12) - 0.20 * c * s * s - 0.055 * lap;
  r *= 1.0 - 0.13 * inner * (1.0 - 0.6 * s);
  y -= inner * 0.24 * k.tall * (1.0 - s * s);
  let axis = axisOf(j);
  let e1 = vec3f(cos(j.angle), sin(j.angle), 0.0);
  let e2 = cross(axis, e1);
  return vec3f(j.at, 0.0) + j.radius * ((e1 * cos(v) + e2 * sin(v)) * r + axis * y);
}
fn root(j: Jelly, rope: u32) -> vec3f {
  let v = TAU * (f32(rope) + 0.5) / KINDS[u32(j.kind)].tentacles;
  if (rope < ${TENTACLES}u) { return bell(j, 0.985, v, 0.0); }
  let a = TAU * (f32(rope) - ${TENTACLES}.0 + 0.5) / ${ARMS}.0;
  return mix(vec3f(j.at, 0.0) + axisOf(j) * j.radius * 0.10, bell(j, 0.18, a, 1.0), 0.75);
}
fn reachOf(j: Jelly, rope: u32) -> f32 {
  let k = KINDS[u32(j.kind)];
  let luck = 0.72 + 0.42 * hash(u32(j.seed) + rope * 7u);
  if (rope >= ${TENTACLES}u) { return k.arms * j.radius * luck; }
  return select(0.0, k.long * j.radius * luck, f32(rope) < k.tentacles);
}

// ---- One step of the animals, one after another so that the result never depends on the order.
fn stream(p: vec2f) -> vec2f { return textureSampleLevel(velocity, smooth_, clamp(p / ASPECT, vec2f(0.0), vec2f(1.0)), 0.0).xy / 200.0; }
@compute @workgroup_size(1) fn swim() {
  let h = cfg.step.y;
  for (var i = 0u; i < ${SLOTS}u; i++) {
    var j = animals[i];
    let r = j.radius;
    j.clock += h;
    j.since += h;
    j.glow *= exp(-h * 0.38);
    let fright = j.glow * exp(-j.since * 1.1);
    let flow = 0.4 * stream(j.at) + 0.15 * (stream(j.at + vec2f(r, 0.0)) + stream(j.at - vec2f(r, 0.0)) + stream(j.at + vec2f(0.0, r)) + stream(j.at - vec2f(0.0, r)));
    let before = squeeze(j.beat);
    j.beat = fract(j.beat + j.rate * cfg.size.z * (1.0 + 1.3 * fright) * h);
    let push = max(squeeze(j.beat) - before, 0.0);
    j.vel += vec2f(sin(j.angle), -cos(j.angle)) * push * r * (0.95 + 0.9 * fright) + vec2f(0.0, 0.05 * r * h);
    j.vel += (flow - j.vel) * (1.0 - exp(-h * 1.05));
    for (var k = 0u; k < u32(cfg.step.z); k++) {
      if (k == i) { continue; }
      let d = j.at - animals[k].at;
      let far = length(d) + 1e-5;
      let room = (r + animals[k].radius) * 1.35;
      j.vel += d / far * max(1.0 - far / room, 0.0) * 0.22 * h * max(1.0 - 2.0 * abs(j.depth - animals[k].depth), 0.15);
    }
    // It wanders from one place to another inside the picture.
    let leg = u32(floor(j.clock / 13.0 + j.seed * 0.137)) * 31u + u32(j.seed);
    let half_ = vec2f(0.8, 0.5) * cfg.view.yz;
    let middle = vec2f(0.8, 0.5 + cfg.view.w);
    let goal = middle + half_ * vec2f(1.7 * hash(leg) - 0.85, 1.35 * hash(leg + 9u) - 0.80);
    let to = goal - j.at;
    // It leans towards the goal, but stays rather upright; to go down it lets itself sink.
    let want = clamp(to.x * 2.6, -0.85, 0.85) + 0.22 * sin(j.clock * 0.21 + j.seed);
    j.vel += vec2f(0.10 * clamp(to.x, -0.3, 0.3), 0.15 * clamp(to.y, -0.12, 0.22) + 0.016) * h;
    j.angle += (want - j.angle) * 0.55 * h + clamp(flow.x, -1.0, 1.0) * 1.6 * h;
    j.angle = clamp(j.angle, -2.0, 2.0);
    j.lean += (0.16 + 0.50 * sin(j.clock * 0.16 + j.seed) - j.lean) * 0.6 * h;
    let out_ = abs(j.at - middle) - half_ * vec2f(0.92, 0.80);
    j.vel -= sign(j.at - middle) * max(out_, vec2f(0.0)) * 1.2 * h;
    j.at += j.vel * h;
    j.at = clamp(j.at, vec2f(-0.15, -0.2), vec2f(1.75, 1.2));
    for (var k = 0; k < ${HANDS}; k++) {
      let hand = cfg.hands[k];
      let lower = j.at - axisOf(j).xy * r * 0.8;
      if (hand.z > 0.0 && min(distance(hand.xy, j.at), distance(hand.xy, lower)) < r * 1.0 + hand.z) {
        if (j.glow < 0.55 || j.since > 1.6) { j.since = 0.0; }
        j.glow = 1.0;
      }
    }
    animals[i] = j;
  }
}
// Ropes: hung straight at the start, then carried by the water.
fn hang(rope: u32, start: bool) {
  let i = rope / ${ROPES}u;
  let own = rope % ${ROPES}u;
  let j = jellies[i];
  let first = rope * ${NODES}u;
  let whole = reachOf(j, own);
  if (whole <= 0.0) { return; }
  let part = whole / ${NODES - 1}.0;
  let axis = axisOf(j);
  let h = cfg.step.y;
  let arm = own >= ${TENTACLES}u;
  let jet = max(squeeze(j.beat) - squeeze(j.beat - j.rate * h * 2.0), 0.0) / h;
  var last = root(j, own);
  var way = -axis;
  nodes[first] = vec4f(last, 0.0);
  for (var n = 1u; n < ${NODES}u; n++) {
    let along = f32(n) / ${NODES - 1}.0;
    if (start) {
      last += normalize(mix(-axis, vec3f(0.0, 1.0, 0.0), 0.6 * along) + 0.25 * vec3f(sin(along * 5.0 + f32(own)), 0.0, cos(along * 4.0 + f32(own) * 2.0))) * part;
      nodes[first + n] = vec4f(last, 0.0);
      continue;
    }
    var p = nodes[first + n].xyz;
    let q = p.xy * 9.0 + vec2f(0.0, 0.10 * j.clock) + j.slot * 5.0;
    let stir = vec2f(noise(q + vec2f(0.0, 0.4)) - noise(q - vec2f(0.0, 0.4)), noise(q - vec2f(0.4, 0.0)) - noise(q + vec2f(0.4, 0.0)));
    let gone = vec3f(stream(p.xy) + stir * 0.045 + vec2f(0.0, 0.026), 0.012 * sin(f32(n) * 0.35 + j.clock * 0.5 + f32(own)));
    p += (gone - axis * jet * j.radius * 0.05 * (1.0 - along)) * h;
    // A little stiff near the bell, free further down.
    p = mix(p, last + way * part, select(0.16, 0.10, arm) * (1.0 - along) * (1.0 - along) + 0.006);
    // The bell is a roof: nothing goes through it from below.
    let rel = (p - vec3f(j.at, 0.0)) / j.radius;
    let up = dot(rel, axis);
    let roof = select(-0.10, 0.22, arm);
    if (up > roof && length(rel - axis * up) < 1.5) { p -= axis * (up - roof) * j.radius * 0.35; }
    let d = p - last;
    let far = length(d) + 1e-6;
    p = last + d / far * clamp(far, part * 0.80, part);
    way = (p - last) / max(length(p - last), 1e-6);
    last = p;
    nodes[first + n] = vec4f(p, 0.0);
  }
}
@compute @workgroup_size(16) fn settle(@builtin(global_invocation_id) id: vec3u) { if (id.x < ${SLOTS * ROPES}u) { hang(id.x, true); } }
@compute @workgroup_size(16) fn trail(@builtin(global_invocation_id) id: vec3u) { if (id.x < ${SLOTS * ROPES}u) { hang(id.x, false); } }

// ---- The bodies as they are seen.
fn clip(p: vec2f) -> vec4f { return vec4f((p / ASPECT - 0.5 - vec2f(0.0, cfg.view.w)) / cfg.view.yz * vec2f(2.0, -2.0), 0.0, 1.0); }
// The light of a touch starts at the top, runs down the bell and along the tentacles. x: radii from the top.
fn lit(j: Jelly, x: f32) -> f32 {
  let front = (x - j.since * 2.6) * 1.5;
  let ripple = 0.55 + 0.45 * sin(x * 7.0 - j.clock * 6.0);
  return cfg.look.z * (0.50 + 0.10 * sin(j.clock * 0.7 + j.seed) + j.glow * (1.15 * exp(-front * front) * smoothstep(0.0, 0.1, j.since) + 0.62 * ripple * smoothstep(0.3, -0.5, front)));
}
fn fog(c: vec3f, depth: f32) -> vec3f {
  let luma = dot(c, vec3f(0.3, 0.5, 0.2));
  return mix(c, luma * vec3f(0.16, 0.55, 1.05), 0.62 * depth) * (1.0 - 0.66 * depth);
}
struct Skin { @builtin(position) clipPos: vec4f, @location(0) normal: vec3f, @location(1) sv: vec2f, @location(2) @interpolate(flat) which: vec2u }
@vertex fn vsBell(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Skin {
  let corner = array<vec2u, 6>(vec2u(0, 0), vec2u(1, 0), vec2u(0, 1), vec2u(0, 1), vec2u(1, 0), vec2u(1, 1))[n % 6u];
  let cell = n / 6u;
  let g = vec2f(f32(cell / ${SECTORS}u + corner.x) / ${RINGS}.0, f32(cell % ${SECTORS}u + corner.y) / ${SECTORS}.0);
  let j = jellies[i >> 1u];
  let inner = f32(1u - (i & 1u)); // the inside first, then the skin
  let v = g.y * TAU;
  let s = max(g.x, 0.002);
  let p = bell(j, s, v, inner);
  let a = bell(j, s + 0.01, v, inner) - bell(j, max(s - 0.01, 0.001), v, inner);
  let b = bell(j, s, v + 0.02, inner) - bell(j, s, v - 0.02, inner);
  return Skin(clip(p.xy), normalize(cross(b, a) + vec3f(0.0, 0.0, 1e-9)), vec2f(g.x, v), vec2u(i >> 1u, i & 1u));
}
@fragment fn fsBell(f: Skin) -> @location(0) vec4f {
  let j = jellies[f.which.x];
  let kind = u32(j.kind);
  let n = normalize(f.normal);
  let s = f.sv.x;
  let v = f.sv.y;
  // Smooth outlines, worked out here: hardware multisampling does not give the same picture twice.
  let outline = clamp(abs(n.z) / max(fwidth(n.z), 1e-5), 0.0, 1.0) * clamp((1.0 - s) / max(fwidth(s), 1e-5) + 0.2, 0.0, 1.0);
  let edge = 1.0 - abs(n.z);
  let rim = pow(edge, 2.4);
  let body = tint(j, 0u);
  let mark = tint(j, 1u);
  let flat_ = s * vec2f(cos(v), sin(v));
  let shine = lit(j, s);
  let above = 0.5 - 0.5 * n.y * sign(n.z);
  let grain = 0.8 + 0.4 * fbm(vec2f(v * 9.0, s * 14.0) + j.seed);
  var c = vec3f(0.0);
  var a = 0.0;
  if (f.which.y == 1u) { // the skin
    c = body * (0.055 + 0.85 * rim + 0.07 * above) * grain;
    a = 0.10 + 0.32 * rim;
    let spokes = abs(fract(v * 16.0 / TAU) - 0.5) * 2.0;
    if (kind == 1u) { // brown bands of the sea nettle
      let band = smoothstep(0.42, 0.62, spokes + 0.30 * (1.0 - s)) * smoothstep(0.16, 0.34, s) * (1.0 - 0.4 * smoothstep(0.92, 1.0, s));
      c = mix(c, mark * (0.16 + 0.55 * rim) * grain, 0.75 * band);
      a += 0.12 * band;
    } else if (kind == 2u) { // warts of the mauve stinger
      let q = vec2f(v * 30.0 / TAU, s * 15.0);
      let dot_ = length((fract(q) - 0.5 + 0.35 * (vec2f(hash2(vec2i(floor(q))), hash2(vec2i(floor(q)) + 77)) - 0.5)) * vec2f(max(sin(s * 1.8), 0.2) * 1.3, 1.0));
      c += mix(body, vec3f(1.0), 0.35) * 0.30 * smoothstep(0.24, 0.10, dot_) * step(0.35, hash2(vec2i(floor(q)) + 13));
    } else { // fine canals towards the rim
      let fork = abs(fract(v * select(32.0, 64.0, kind == 3u) / TAU + 0.10 * sin(s * 21.0 + floor(v * 5.0))) - 0.5) * 2.0;
      let line = smoothstep(0.80, 0.97, fork) * smoothstep(0.34, 0.62, s) + 0.7 * smoothstep(0.90, 0.985, spokes) * smoothstep(0.12, 0.25, s);
      c += mix(body, vec3f(0.9, 0.95, 1.0), 0.4) * 0.17 * line;
    }
    // The rim: a thread of light, with a bead between two lobes.
    let hem = exp(-pow((s - 0.985) / 0.016, 2.0));
    let bead = pow(abs(cos(v * 8.0)), 26.0) * smoothstep(0.90, 0.985, s);
    c += mix(body, mark, select(0.35, 0.9, kind == 3u)) * hem * select(0.45, 1.5, kind == 3u) + mix(mark, vec3f(1.0), 0.45) * bead * 0.9;
  } else { // what is inside
    c = mix(body, mark, 0.35) * (0.030 + 0.30 * rim) * grain;
    a = 0.05 + 0.10 * rim;
    // Four organs in horseshoes around the stomach.
    let turn = (floor(v / TAU * 4.0) + 0.5) * TAU / 4.0;
    let at_ = flat_ - 0.37 * vec2f(cos(turn), sin(turn));
    let out_ = dot(at_, vec2f(cos(turn), sin(turn)));
    let ring = exp(-pow((length(at_ * vec2f(1.0, 1.0)) - 0.155) / 0.036, 2.0)) * smoothstep(0.13, 0.02, out_);
    let folds = 0.65 + 0.5 * sin(atan2(at_.y, at_.x) * 22.0);
    c += mark * ring * folds * select(0.55, 1.25, kind == 0u);
    c += mix(mark, vec3f(1.0), 0.25) * 0.28 * exp(-s * s * 26.0);
    a += 0.30 * ring;
  }
  c *= shine * 1.75 * outline;
  c /= 1.0 + 0.30 * max(c.r, max(c.g, c.b)); // the brightest folds keep their colour
  a *= (1.0 - 0.6 * j.depth) * outline;
  return vec4f(fog(c, j.depth), clamp(a, 0.0, 0.8));
}

struct Strand { @builtin(position) clipPos: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) which: vec2u, @location(2) thin: f32 }
fn node(first: u32, n: i32) -> vec3f { return ropes[first + u32(clamp(n, 0, ${NODES - 1}))].xyz; }
fn curve(first: u32, t: f32) -> vec3f {
  let n = i32(floor(t));
  let f = t - floor(t);
  let a = node(first, n - 1); let b = node(first, n); let c = node(first, n + 1); let d = node(first, n + 2);
  return b + 0.5 * f * (c - a + f * (2.0 * a - 5.0 * b + 4.0 * c - d + f * (3.0 * (b - c) + d - a)));
}
@vertex fn vsRope(@builtin(vertex_index) v: u32, @builtin(instance_index) rope: u32) -> Strand {
  let i = rope / ${ROPES}u;
  let own = rope % ${ROPES}u;
  let j = jellies[i];
  let which = vec2u(i, own);
  let k = KINDS[u32(j.kind)];
  if (reachOf(j, own) <= 0.0) { return Strand(vec4f(-5.0, -5.0, 0.0, 1.0), vec2f(0.0), which, 0.0); }
  let first = rope * ${NODES}u;
  let t = f32(v / 2u) / ${FINE}.0;
  let along = t / ${NODES - 1}.0;
  let side = f32(v & 1u) * 2.0 - 1.0;
  let p = curve(first, t);
  let way = curve(first, min(t + 0.2, ${NODES - 1}.0)) - curve(first, max(t - 0.2, 0.0));
  let flat_ = normalize(way.xy + vec2f(1e-7, 0.0));
  let px = cfg.view.z / cfg.size.y;
  var half_ = j.radius * 0.0115 * k.thick * (1.0 - 0.72 * along);
  if (own >= ${TENTACLES}u) { half_ = j.radius * k.wide * (0.55 + 0.6 * sin(min(along * 4.0, 1.5708))) * pow(1.0 - along, 0.7) * (0.86 + 0.14 * sin(along * 17.0 + j.clock * 1.1 + f32(own) * 2.0)); }
  let wide = max(half_, 0.75 * px) + 0.6 * px;
  return Strand(clip(p.xy + vec2f(-flat_.y, flat_.x) * side * wide), vec2f(side, along), which, min(half_ / (0.75 * px), 1.0));
}
@fragment fn fsRope(f: Strand) -> @location(0) vec4f {
  let j = jellies[f.which.x];
  let own = f.which.y;
  let x = f.q.x;
  let y = f.q.y;
  let k = KINDS[u32(j.kind)];
  var c: vec3f;
  var a: f32;
  if (own < ${TENTACLES}u) {
    let length_ = k.long;
    let beads = 0.62 + 0.55 * pow(0.5 + 0.5 * sin(y * length_ * 42.0 + f32(own)), 3.0);
    let glow = exp(-2.6 * x * x);
    c = mix(tint(j, 0u), tint(j, 1u), 0.30 + 0.45 * y) * glow * beads * 0.95 * lit(j, 1.0 + y * length_) * f.thin;
    a = 0.30 * glow * f.thin;
    let end = 1.0 - smoothstep(0.55, 1.0, y);
    c *= end; a *= end;
  } else {
    // An arm: a thin veil with two frilled edges.
    let seed = f32(own) * 13.0 + j.seed;
    let sway = 0.18 * sin(y * 13.0 + seed + j.clock * 0.6);
    let u = x - sway;
    let hem = 0.42 + 0.34 * noise(vec2f(y * k.arms * 5.5 + 31.0 * step(0.0, u), seed)) + 0.13 * sin(y * k.arms * 31.0 + 3.0 * step(0.0, u) + seed);
    let d = abs(u) - hem;
    let inside = smoothstep(0.05, -0.05, d);
    let folds = 0.5 + 0.5 * sin(y * k.arms * 24.0 + 5.0 * u * u + 5.0 * noise(vec2f(y * k.arms * 4.0, u * 2.0 + seed)));
    let frill = exp(-pow(d / 0.085, 2.0));
    let stem = exp(-pow((u + 0.05 * sin(y * 40.0)) / 0.13, 2.0));
    c = tint(j, 2u) * (inside * (0.050 + 0.16 * folds * folds) + frill * (0.22 + 0.30 * folds) + stem * 0.16) * lit(j, 0.6 + y * k.arms) * 1.35;
    a = inside * 0.14 + 0.16 * frill;
    let end = (1.0 - smoothstep(0.72, 1.0, y)) * smoothstep(0.0, 0.05, y);
    c *= end; a *= end;
  }
  a *= 1.0 - 0.6 * j.depth;
  return vec4f(fog(c, j.depth), clamp(a, 0.0, 0.8));
}
@compute @workgroup_size(8, 8) fn halve(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let e = 0.75 / size;
  textureStore(out_, id.xy, 0.25 * (textureSampleLevel(scene, smooth_, uv + e, 0.0) + textureSampleLevel(scene, smooth_, uv - e, 0.0)
    + textureSampleLevel(scene, smooth_, uv + vec2f(e.x, -e.y), 0.0) + textureSampleLevel(scene, smooth_, uv + vec2f(-e.x, e.y), 0.0)));
}

// ---- The water, and the animals in it.
struct Seen { @builtin(position) clipPos: vec4f, @location(0) at: vec2f }
@vertex fn vsView(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) + 0.5);
}
fn specks(p: vec2f, scale: f32, salt: i32, size: f32) -> vec2f { // light, luck
  let q = p * scale;
  let cell = vec2i(floor(q));
  let luck = hash2(cell + salt);
  let at_ = 0.25 + 0.5 * vec2f(hash2(cell + salt + 17), hash2(cell + salt + 57));
  let d = length(fract(q) - at_) / (size * (0.5 + luck));
  return vec2f(exp(-d * d * 2.0), luck);
}
@fragment fn fsView(f: Seen) -> @location(0) vec4f {
  let uv = (f.at - 0.5) * cfg.view.yz + 0.5 + vec2f(0.0, cfg.view.w);
  let p = uv * ASPECT;
  let t = cfg.step.x;
  let own = cfg.look.w > 0.5;
  let deep = select(pow(max(cfg.colors[6].rgb, vec3f(0.0)), vec3f(1.5)) * 0.16 + vec3f(0.002, 0.008, 0.020), vec3f(0.006, 0.058, 0.135), own);
  // Daylight fades from the top; a few shafts sway in it.
  let down = f.at.y;
  var col = deep * (0.16 + 1.55 * exp(-down * 2.7)) + deep * 0.35 * (fbm(p * 1.7 + vec2f(0.02 * t, 0.0)) - 0.4);
  let fan = (p.x - 0.62) / (0.55 + p.y);
  let shafts = pow(noise(vec2f(fan * 9.0 + 0.06 * t, 0.11 * t)), 2.0) * 0.75 + 0.55 * pow(noise(vec2f(fan * 23.0 - 0.09 * t, 0.17 * t + 5.0)), 2.5);
  col += deep * vec3f(1.1, 1.25, 1.2) * shafts * 2.1 * exp(-down * 2.3);
  // Snow of the sea, in three depths.
  for (var k = 0; k < 3; k++) {
    let g = f32(k);
    let s = specks(p + vec2f(0.006 * sin(t * 0.23 + g * 2.0) + 0.004 * g * t, -0.0045 * (1.0 + g) * t), 15.0 + 11.0 * g, 31 * k, 0.075 - 0.014 * g);
    col += vec3f(0.35, 0.62, 0.85) * s.x * step(s.y, 0.42) * (0.050 + 0.10 * exp(-down * 2.0)) * (1.0 - 0.2 * g);
  }
  // Tiny living lights that flash where the water is stirred.
  let speed = length(textureSampleLevel(velocity, smooth_, uv, 0.0).xy) / 200.0;
  let spark = specks(p, 95.0, 401, 0.17);
  let spark2 = specks(p + 3.3, 52.0, 907, 0.12);
  let blink = 0.45 + 0.55 * sin(t * (3.0 + 5.0 * fract(spark.y * 17.0)) + spark.y * 90.0);
  let stirred = smoothstep(0.03, 0.42, speed);
  col += select(cfg.colors[3].rgb, vec3f(0.12, 0.75, 1.0), own) * stirred * (spark.x * step(spark.y, 0.5) * blink * 1.3 + spark2.x * step(spark2.y, 0.45) * 1.5 + 0.022) * cfg.look.z;
  // The animals, and the halo that their light makes in the water.
  let body = textureSampleLevel(scene, smooth_, f.at, 0.0);
  let halo = textureSampleLevel(scene, smooth_, f.at, 4.0).rgb * 0.20 + textureSampleLevel(scene, smooth_, f.at, 5.3).rgb * 0.30 + textureSampleLevel(scene, smooth_, f.at, 6.0).rgb * 0.30;
  col = col * (1.0 - body.a) + body.rgb + halo;
  let corner = length(f.at - 0.5);
  col *= 1.0 - 0.35 * smoothstep(0.40, 0.75, corner);
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3f(luma), col, cfg.look.y), vec3f(0.0)) * cfg.look.x;
  if (cfg.step.w > 0.5) { col *= smoothstep(-0.002, 0.002, textureSampleLevel(solid, smooth_, uv, 0.0).g); }
  return vec4f(col, 0.0);
}
`;

export async function makeJellies(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Méduses", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("jellies.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const raster = (name, target, topology, blend) => device.createRenderPipelineAsync({ label: "jellies " + name, layout: "auto", primitive: { topology },
    vertex: { module: shader, entryPoint: "vs" + name }, fragment: { module: shader, entryPoint: "fs" + name, targets: [{ format: target, blend: { color: blend, alpha: blend } }] } });
  const over = { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, add = { srcFactor: "one", dstFactor: "one" };
  const [swim, settle, trail, halve, bells, strands, view] = await Promise.all([kernel("swim"), kernel("settle"), kernel("trail"), kernel("halve"),
    raster("Bell", "rgba16float", "triangle-list", over), raster("Rope", "rgba16float", "triangle-strip", over), raster("View", format, "triangle-list", add)]);

  const buffer = (label, size, usage) => device.createBuffer({ label: "jellies " + label, size, usage: usage | GPUBufferUsage.COPY_DST });
  const data = new Float32Array(16 + HANDS * 4 + 32);
  const params = buffer("params", data.byteLength, GPUBufferUsage.UNIFORM);
  const animals = buffer("animals", SLOTS * FLOATS * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC), nodes = buffer("nodes", SLOTS * ROPES * NODES * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  let scene = null, levels = [], late = 0, clock = 0, enabled = false, kindSeen = -1, sizeSeen = 0, count = 0, inputs = null;

  // The first one is close and large, the last ones are far away.
  function crowd(kind, scale) {
    let seed = 20261224;
    const random = () => { seed = seed * 16807 % 2147483647; return seed / 2147483647; }, all = new Float32Array(SLOTS * FLOATS);
    const places = [[.62, .40], [1.13, .30], [.27, .30], [1.38, .52], [.86, .20], [.42, .66], [1.02, .62], [.14, .55], [1.27, .17], [.70, .72], [.52, .14], [1.48, .30], [.93, .44], [.22, .14]];
    const kinds = [1, 0, 2, 3, 0, 3, 2, 0, 1, 0, 3, 2, 0, 1];
    for (let i = 0; i < SLOTS; i++) {
      const depth = i / SLOTS, radius = (.030 + .100 * (1 - depth) ** 1.7) * (.92 + .16 * random()) * scale, own = kind ? kind - 1 : kinds[i];
      all.set([.8 + (places[i][0] - .8) * inputs.seen[0], .5 + inputs.shift + (places[i][1] - .5) * inputs.seen[1], 0, 0, (random() - .5) * .9, .2, random(), radius * [1.08, .95, .85, 1.02][own],
        depth, own, 0, 99, 1 + Math.floor(random() * 5000), (.42 + .16 * random()) * (.10 / (radius + .04)) ** .5, random() * 40, i, 0, 0, 0, 0], i * FLOATS);
    }
    device.queue.writeBuffer(animals, 0, all);
  }
  function update(pass, velocityView, solidView, config, dt, reset, canvas, palette, solidActive) {
    const was = enabled;
    enabled = config.mode === 14 && config.causticsSource === 6;
    if (!enabled) return;
    const aspect = canvas.width / canvas.height, seen = [Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect)], shift = config.tunnel ? (1 - seen[1]) / 2 : 0;
    const kind = config.jellyKind ?? 0, scale = (config.jellySize ?? 1) * Math.min(1, .35 + .95 * seen[0], .35 + .65 * seen[1]);
    inputs = { velocityView, solidView, seen, shift };
    count = Math.max(1, Math.min(SLOTS, Math.round(config.jellyCount ?? 8)));
    const again = reset || !was || kind !== kindSeen || Math.abs(scale - sizeSeen) > .002;
    kindSeen = kind; sizeSeen = scale;
    // The scene has the size of the picture, within reason.
    const most = config.quality === "eco" ? 1152 : 2560, k = Math.min(1, most / Math.max(canvas.width, canvas.height)), w = Math.max(64, Math.round(canvas.width * k)), h = Math.max(64, Math.round(canvas.height * k));
    if (!scene || scene.width !== w || scene.height !== h) {
      scene?.destroy();
      scene = device.createTexture({ label: "jellies scene", size: [w, h], mipLevelCount: LEVELS, format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
      levels = Array.from({ length: LEVELS }, (_, baseMipLevel) => scene.createView({ baseMipLevel, mipLevelCount: 1 }));
    }
    if (again) { late = 0; clock = 0; crowd(kind, scale); }
    late += dt;
    const steps = again ? 0 : Math.min(3, Math.floor(late * 60 + 1e-3));
    if (!again) late = steps === 3 ? 0 : Math.max(0, late - steps / 60);
    clock += steps / 60;
    data.fill(0);
    data.set([(clock + late) % 3600, 1 / 60, count, solidActive ? 1 : 0, aspect, ...seen, shift, config.exposure ?? 1, config.saturation ?? 1, config.jellyGlow ?? 1, (config.palette ?? "scene") === "scene" ? 1 : 0, w, h, config.jellyPulse ?? 1, 0]);
    const hands = [...config.drawing ? [config.brush] : [], ...(config.contacts ?? []).filter(c => !c.released).map(c => c.end)].slice(0, HANDS);
    hands.forEach((at, i) => data.set([at[0] * 1.6, at[1], .006 * (config.radius ?? 4), 0], 16 + i * 4));
    data.set(palette.subarray(0, 32), 16 + HANDS * 4);
    device.queue.writeBuffer(params, 0, data);
    const run = (pipeline, entries, groups) => { pass.setPipeline(pipeline); pass.setBindGroup(0, bind(pipeline, entries)); pass.dispatchWorkgroups(groups); };
    const groups = Math.ceil(SLOTS * ROPES / 16);
    const water = [[0, params], [1, sampler], [3, nodes], [4, velocityView], [5, animals]];
    if (again) run(settle, water, groups);
    // A new crowd swims for a moment first, so that the ropes already trail.
    for (let i = 0; i < (again ? 100 : steps); i++) {
      run(swim, [[0, params], [1, sampler], [2, animals], [4, velocityView]], 1);
      run(trail, water, groups);
    }
  }
  function prepareDraw(encoder) {
    if (!enabled) return;
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: levels[0], clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }] });
    const skin = bind(bells, [[0, params], [5, animals]]), rope = bind(strands, [[0, params], [5, animals], [6, nodes]]), strip = ((NODES - 1) * FINE + 1) * 2;
    for (let i = count - 1; i >= 0; i--) { // from the far ones to the near ones
      pass.setPipeline(strands); pass.setBindGroup(0, rope); pass.draw(strip, ROPES, 0, i * ROPES);
      pass.setPipeline(bells); pass.setBindGroup(0, skin); pass.draw(RINGS * SECTORS * 6, 2, 0, i * 2);
    }
    pass.end();
    const blur = encoder.beginComputePass();
    blur.setPipeline(halve);
    for (let k = 1; k < LEVELS; k++) {
      blur.setBindGroup(0, bind(halve, [[1, sampler], [7, levels[k - 1]], [8, levels[k]]]));
      blur.dispatchWorkgroups(Math.ceil(Math.max(1, scene.width >> k) / 8), Math.ceil(Math.max(1, scene.height >> k) / 8));
    }
    blur.end();
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(view);
    pass.setBindGroup(0, bind(view, [[0, params], [1, sampler], [4, inputs.velocityView], [7, scene.createView()], [9, inputs.solidView]]));
    pass.draw(3);
  }
  const keep = () => enabled ? { gpu: [[animals, animals.size], [nodes, nodes.size]], memo: { late, clock } } : null;
  function recall(memo) { ({ late, clock } = memo); }
  return { update, prepareDraw, draw, isActive: () => enabled, keep, recall };
}
