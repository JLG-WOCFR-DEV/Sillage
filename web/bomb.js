// Bath bombs (view "Film nacré", drawing "Bombe de bain"). A ball of powder drops into the bath, fizzes, turns and
// wears away. It leaves a coloured froth that the current draws into ribbons; the froth that melts tints the water.
// The picture of the bath goes to foam.js, which floats its bubbles on it.
export const BOMBS = 6;
const shaderCode = `
struct Params {
  step: vec4f, // dt of the picture, time, start again (0/1), solidActive
  view: vec4f, // canvas size, part of the domain seen
  look: vec4f, // exposure, saturation, palette phase, tunnel shift
  play: vec4f, // bombs at a time, seconds a bomb lasts, fizz, dt of one step of the froth
  press: vec4f, // pointer, pressed (0/1), pressed just now (0/1)
  tap: vec4f, // where a bomb is thrown, thrown (0/1), time the froth is late by
  colors: array<vec4f, 8>,
}
struct Bomb {
  at: vec2f, // in heights of the domain
  vel: vec2f, // heights per second
  turn: vec4f, // orientation, a quaternion
  spin: vec3f,
  r: f32, // 0: no bomb here
  full: f32,
  age: f32, // below 0 while it falls
  life: f32,
  seed: f32,
  held: f32,
  heading: f32,
  spare: vec2f,
}
struct Pool { tally: vec4f, bombs: array<Bomb, ${BOMBS}> } // tally: bombs thrown so far, seconds before the next one
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var<storage, read_write> pool: Pool;
@group(0) @binding(2) var<storage, read_write> guests: array<vec4f, ${BOMBS}>; // for the bubbles: position, radius, fizz
@group(0) @binding(3) var<storage, read> seen: Pool;
@group(0) @binding(4) var velocity: texture_2d<f32>;
@group(0) @binding(5) var solid: texture_2d<f32>;
@group(0) @binding(6) var smooth_: sampler;
@group(0) @binding(7) var froth: texture_2d<f32>; // colour times amount, amount
@group(0) @binding(8) var tea: texture_2d<f32>; // what the water absorbs in red, green and blue
@group(0) @binding(9) var out_: texture_storage_2d<rgba16float, write>;
@group(0) @binding(10) var dye: texture_2d<f32>;

const ASPECT = vec2f(1.6, 1.0);
const FALL = 0.55; // seconds in the air
fn hash(x: u32) -> f32 {
  var h = x * 0x9e3779b9u;
  h = (h ^ (h >> 15u)) * 0x2c1b3c6du;
  h = (h ^ (h >> 12u)) * 0x297a2d39u;
  return f32((h ^ (h >> 15u)) >> 8u) / 16777216.0;
}
fn hash3(p: vec3i) -> f32 { return hash((bitcast<u32>(p.x) * 73856093u) ^ (bitcast<u32>(p.y) * 19349663u) ^ (bitcast<u32>(p.z) * 83492791u)); }
fn noise(p: vec3f) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  let a = mix(vec4f(hash3(i), hash3(i + vec3i(0, 1, 0)), hash3(i + vec3i(0, 0, 1)), hash3(i + vec3i(0, 1, 1))),
    vec4f(hash3(i + vec3i(1, 0, 0)), hash3(i + vec3i(1, 1, 0)), hash3(i + vec3i(1, 0, 1)), hash3(i + vec3i(1, 1, 1))), w.x);
  let b = mix(a.xz, a.yw, w.y);
  return mix(b.x, b.y, w.z);
}
fn turnBy(q: vec4f, v: vec3f) -> vec3f { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
fn fizz(b: Bomb) -> f32 { // strong at first, then steady until the last crumb
  if (b.r <= 0.0 || b.age < 0.0) { return 0.0; }
  return cfg.play.z * smoothstep(0.0, 0.8, b.age) * (0.75 + 0.6 * exp(-b.age * 0.4));
}

// ---- The bombs, one after the other.
fn throwAt(i: u32, at: vec2f) {
  let n = u32(pool.tally.x) + 1u;
  pool.tally.x = f32(n);
  var b: Bomb;
  b.at = at;
  b.full = mix(0.066, 0.092, hash(n * 5u + 1u));
  b.r = b.full;
  b.age = -FALL;
  b.life = cfg.play.y * mix(0.85, 1.15, hash(n * 5u + 2u));
  b.seed = f32(n);
  let a = 6.2831853 * hash(n * 5u + 3u);
  b.turn = normalize(vec4f(cos(a), sin(a), 0.4, 0.7));
  b.spin = vec3f(2.0 * cos(a), 2.0 * sin(a), select(-2.2, 2.2, (n & 1u) == 1u));
  pool.bombs[i] = b;
}
fn slot() -> u32 { // a free place, or the smallest bomb
  var best = 0u;
  for (var i = 1u; i < ${BOMBS}u; i++) { if (pool.bombs[i].r < pool.bombs[best].r) { best = i; } }
  return best;
}
@compute @workgroup_size(1) fn live() {
  let dt = cfg.step.x;
  if (cfg.step.z > 0.5) {
    pool.tally = vec4f(0.0, 0.25, 0.0, 0.0);
    for (var i = 0u; i < ${BOMBS}u; i++) { pool.bombs[i].r = 0.0; pool.bombs[i].age = 0.0; }
  }
  let room = 0.5 * ASPECT * cfg.view.zw;
  let middle = (0.5 + vec2f(0.0, cfg.look.w)) * ASPECT;
  let pointer = cfg.press.xy * ASPECT;
  var alive = 0.0;
  for (var i = 0u; i < ${BOMBS}u; i++) {
    var b = pool.bombs[i];
    if (b.r <= 0.0) { continue; }
    b.age += dt;
    let worn = clamp(b.age / b.life, 0.0, 1.0);
    b.r = b.full * pow(1.0 - worn, 0.6);
    if (worn >= 1.0 || b.r < 0.004) { b.r = 0.0; pool.bombs[i] = b; continue; }
    alive += 1.0;
    if (b.age > 0.0) {
      var current = vec2f(0.0);
      for (var k = 0; k < 8; k++) {
        let a = f32(k) * 0.7853982;
        current += textureSampleLevel(velocity, smooth_, (b.at + b.r * 1.3 * vec2f(cos(a), sin(a))) / ASPECT, 0.0).xy / 1600.0;
      }
      let strong = fizz(b);
      let wish = 6.2831853 * (noise(vec3f(b.age * 0.22, b.seed * 7.1, 0.0)) * 2.0 + hash(u32(b.seed) + 77u));
      var pull = (current * 0.6 - b.vel) * 1.6 + vec2f(cos(wish), sin(wish)) * 0.10 * strong * (1.6 - 0.6 * b.r / b.full);
      let off = b.at - middle;
      pull -= off * 0.32 + sign(off) * 9.0 * max(abs(off) - (room - 2.6 * b.r), vec2f(0.0));
      for (var j = 0u; j < ${BOMBS}u; j++) {
        let o = pool.bombs[j];
        if (j == i || o.r <= 0.0 || o.age < 0.0) { continue; }
        let away = b.at - o.at;
        let d = max(length(away), 1e-4);
        pull += away / d * 9.0 * max(1.25 * (b.r + o.r) - d, 0.0);
      }
      if (cfg.step.w > 0.5) {
        let uv = b.at / ASPECT;
        let e = 0.01;
        let slope = vec2f(textureSampleLevel(solid, smooth_, uv + vec2f(e / 1.6, 0.0), 0.0).g - textureSampleLevel(solid, smooth_, uv - vec2f(e / 1.6, 0.0), 0.0).g,
          textureSampleLevel(solid, smooth_, uv + vec2f(0.0, e), 0.0).g - textureSampleLevel(solid, smooth_, uv - vec2f(0.0, e), 0.0).g);
        let inside = 1.1 * b.r - textureSampleLevel(solid, smooth_, uv, 0.0).g;
        if (inside > 0.0) { pull += slope / max(length(slope), 1e-6) * inside * 40.0; }
      }
      if (cfg.press.w > 0.5 && distance(pointer, b.at) < 1.15 * b.r + 0.01) { b.held = 1.0; }
      if (cfg.press.z < 0.5) { b.held = 0.0; }
      b.vel += pull * dt;
      if (b.held > 0.5) { b.vel = clamp((pointer - b.at) * 12.0, vec2f(-2.5), vec2f(2.5)); }
      b.at = clamp(b.at + b.vel * dt, vec2f(0.0), ASPECT);
      // It turns on itself, faster when it is small, and tips over slowly.
      let side = select(-1.0, 1.0, (u32(b.seed) & 1u) == 1u);
      let drift = noise(vec3f(b.age * 0.35, 3.0, b.seed * 3.7)) - 0.5;
      let want = vec3f(1.4 * (noise(vec3f(b.age * 0.3, b.seed, 9.0)) - 0.5), 1.4 * (noise(vec3f(b.age * 0.3, b.seed, 19.0)) - 0.5),
        side * (1.5 + 1.6 * drift) * strong * (1.7 - 0.7 * b.r / b.full));
      b.spin += (want - b.spin) * (1.0 - exp(-dt * 1.4));
    }
    b.heading += b.spin.z * dt;
    let half = 0.5 * dt * b.spin;
    let q = b.turn;
    b.turn = normalize(q + vec4f(half * q.w + cross(half, q.xyz), -dot(half, q.xyz)));
    pool.bombs[i] = b;
  }
  if (cfg.tap.z > 0.5) {
    let at = cfg.tap.xy * ASPECT;
    var free = true;
    for (var i = 0u; i < ${BOMBS}u; i++) { free = free && !(pool.bombs[i].r > 0.0 && distance(pool.bombs[i].at, at) < pool.bombs[i].r * 1.3); }
    if (free) { throwAt(slot(), at); alive += 1.0; }
  }
  if (alive < cfg.play.x) {
    pool.tally.y -= dt;
    if (pool.tally.y < 0.0) {
      let n = u32(pool.tally.x) * 97u + 11u;
      var best = middle;
      var most = -1.0;
      for (var c = 0u; c < 5u; c++) { // the clearest of five places
        let at = middle + (vec2f(hash(n + c * 2u), hash(n + c * 2u + 1u)) * 2.0 - 1.0) * max(room - 0.2, 0.35 * room);
        var gap = 1.0;
        for (var i = 0u; i < ${BOMBS}u; i++) { if (pool.bombs[i].r > 0.0) { gap = min(gap, distance(pool.bombs[i].at, at)); } }
        if (cfg.step.w > 0.5) { gap = min(gap, 3.0 * textureSampleLevel(solid, smooth_, at / ASPECT, 0.0).g); }
        if (gap > most) { most = gap; best = at; }
      }
      throwAt(slot(), best);
      pool.tally.y = 2.2 + 3.0 * hash(n + 31u);
    }
  }
  for (var i = 0u; i < ${BOMBS}u; i++) {
    let b = pool.bombs[i];
    guests[i] = vec4f(b.at, select(0.0, b.r, b.r > 0.0 && b.age > 0.0), fizz(b));
  }
}

// ---- What they do to the water: they drag it round and three jets of gas push it away.
@compute @workgroup_size(8, 8) fn drive(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / vec2f(size) * ASPECT;
  let v = textureSampleLevel(velocity, smooth_, p / ASPECT, 0.0).xy;
  var force = vec2f(0.0);
  for (var i = 0u; i < ${BOMBS}u; i++) {
    let b = seen.bombs[i];
    if (b.r <= 0.0 || b.age < 0.0) { continue; }
    let rel = p - b.at;
    let d = length(rel) / b.r;
    if (d > 7.0) { continue; }
    let strong = fizz(b);
    let near = 1.0 - smoothstep(0.9, 1.7, d);
    let goal = 200.0 * (b.vel + b.spin.z * vec2f(-rel.y, rel.x) / max(d * d, 1.0));
    force += (goal - v) * near * 0.35;
    for (var k = 0; k < 3; k++) {
      let a = b.heading + f32(k) * 2.0943951 + 0.6 * sin(b.age * 0.9 + f32(k) * 2.0);
      let dir = vec2f(cos(a), sin(a));
      let along = dot(rel, dir) / b.r - 1.0;
      let across = dot(rel, vec2f(-dir.y, dir.x)) / b.r;
      let beat = 0.4 + 1.2 * noise(vec3f(b.age * 1.7, f32(k) * 5.0, b.seed));
      force += dir * 13.0 * strong * beat * exp(-across * across * 9.0) * smoothstep(-0.2, 0.15, along) * exp(-max(along, 0.0) * 1.1);
    }
  }
  textureStore(out_, id.xy, vec4f(clamp(force, vec2f(-60.0), vec2f(60.0)), 0.0, 0.0));
}

// ---- The powder. Each bomb has four colours in marbled layers, one of them a cream.
fn pastel(i: u32) -> vec3f {
  let at = fract(f32(i) / 7.0 + cfg.look.z) * 7.0;
  let k = u32(at);
  let c = mix(cfg.colors[1u + k % 7u].rgb, cfg.colors[1u + (k + 1u) % 7u].rgb, fract(at));
  let luma = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  let lift = clamp((0.46 - luma) / max(1.0 - luma, 0.01), 0.0, 0.7);
  return mix(c, vec3f(1.0), lift);
}
fn powder(dir: vec3f, worn: f32, seed: f32) -> vec3f {
  let s = u32(seed);
  let q = dir * 1.25 + vec3f(seed * 3.1, seed * 1.7, worn * 1.6);
  let band = fract(0.5 * (dir.x + 0.5 * dir.z) + 1.15 * noise(q) + 0.35 * noise(q * 2.3 + 7.0) + worn * 0.7) * 4.0;
  let k = u32(band);
  let first = u32(hash(s * 13u + 5u) * 7.0);
  let cream = vec3f(0.97, 0.93, 0.86);
  var layers = array<vec3f, 4>(pastel(first), pastel(first + 1u), cream, pastel(first + 3u));
  return mix(layers[k], layers[(k + 1u) % 4u], smoothstep(0.88, 1.0, fract(band)));
}
// Clear water wells up under a bomb and carries the froth away; the gas ruffles it.
fn drift(p: vec2f) -> vec2f {
  var v = textureSampleLevel(velocity, smooth_, p / ASPECT, 0.0).xy / 200.0;
  for (var i = 0u; i < ${BOMBS}u; i++) {
    let b = seen.bombs[i];
    if (b.r <= 0.0 || b.age < 0.0) { continue; }
    let rel = p - b.at;
    let d = length(rel);
    let strong = fizz(b);
    v += rel * 0.085 * strong * b.r / max(d * d, b.r * b.r) * exp(-d * 2.2);
    let near = strong * exp(-max(d - b.r, 0.0) / (1.6 * b.r));
    if (near > 0.02) {
      let e = 0.5;
      let q = vec3f(p * 26.0, cfg.step.y * 0.8);
      let n = noise(q);
      v += vec2f(noise(q + vec3f(0.0, e, 0.0)) - n, n - noise(q + vec3f(e, 0.0, 0.0))) * 0.14 * near;
    }
  }
  if (cfg.step.z > 0.5) { return vec2f(0.0); }
  return v;
}
fn cameFrom(p: vec2f, h: f32) -> vec2f { return p - h * drift(p - 0.5 * h * drift(p)); }
fn open(p: vec2f) -> f32 { return select(1.0, smoothstep(0.0, 0.004, textureSampleLevel(solid, smooth_, p / ASPECT, 0.0).g), cfg.step.w > 0.5); }
fn sharp(uv: vec2f) -> vec4f { // Catmull-Rom in five samples: the ribbons keep their edges
  let size = vec2f(textureDimensions(froth));
  let at = uv * size;
  let c = floor(at - 0.5) + 0.5;
  let f = at - c;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let a = (c - 1.0) / size;
  let b = (c + w2 / w12) / size;
  let d = (c + 2.0) / size;
  let sum = vec4f(textureSampleLevel(froth, smooth_, b, 0.0).rgba) * w12.x * w12.y
    + textureSampleLevel(froth, smooth_, vec2f(b.x, a.y), 0.0) * w12.x * w0.y + textureSampleLevel(froth, smooth_, vec2f(b.x, d.y), 0.0) * w12.x * w3.y
    + textureSampleLevel(froth, smooth_, vec2f(a.x, b.y), 0.0) * w0.x * w12.y + textureSampleLevel(froth, smooth_, vec2f(d.x, b.y), 0.0) * w3.x * w12.y;
  return sum / (w12.x * w12.y + w12.x * (w0.y + w3.y) + (w0.x + w3.x) * w12.y);
}
fn melt(a: f32) -> f32 { return 1.0 - exp(-cfg.play.w * mix(0.11, 0.030, smoothstep(0.05, 0.7, a))); }
@compute @workgroup_size(8, 8) fn spread(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let h = cfg.play.w;
  let p = (vec2f(id.xy) + 0.5) / vec2f(size) * ASPECT;
  let texel = 1.0 / vec2f(size);
  let uv = clamp(cameFrom(p, h) / ASPECT, vec2f(0.0), vec2f(1.0));
  var c = sharp(uv);
  // Nothing brighter or thicker than what was there: the sharp samples may not overshoot.
  var low = vec4f(1e3);
  var high = vec4f(0.0);
  for (var k = 0; k < 4; k++) {
    let o = vec2f(f32(k & 1) - 0.5, f32(k >> 1) - 0.5) * texel;
    let n = textureSampleLevel(froth, smooth_, uv + o, 0.0);
    low = min(low, n); high = max(high, n);
  }
  c = clamp(c, low, high);
  // Thin froth melts first: a fading veil opens into lace.
  c *= max(1.0 - melt(c.a) - h * 0.004 / max(c.a, 0.02), 0.0);
  for (var i = 0u; i < ${BOMBS}u; i++) {
    let b = seen.bombs[i];
    if (b.r <= 0.0 || b.age < 0.0) { continue; }
    let rel = p - b.at;
    let d = length(rel);
    if (d > b.r * 1.5 + 0.02) { continue; }
    let out = rel / max(d, 1e-5);
    let worn = b.age / b.life;
    let local = turnBy(vec4f(-b.turn.xyz, b.turn.w), vec3f(out, 0.0));
    let gush = smoothstep(0.30, 0.62, noise(local * 2.6 + vec3f(b.seed, b.age * 0.35, 0.0)));
    let rim = smoothstep(b.r * 0.80, b.r * 0.96, d) * (1.0 - smoothstep(b.r * 1.02, b.r * 1.16 + 0.004, d));
    let dose = h * 16.0 * min(fizz(b), 1.6) * rim * gush;
    let room = max(1.25 - c.a, 0.0) / 1.25;
    let colour = powder(local, worn, b.seed);
    c += vec4f(colour, 1.0) * dose * room;
    // Fresh colour replaces the old one next to the ball.
    c = vec4f(mix(c.rgb, colour * c.a, min(1.0, dose * 0.8)), c.a);
  }
  textureStore(out_, id.xy, select(c * open(p), vec4f(0.0), cfg.step.z > 0.5));
}
fn absorb(colour: vec3f) -> vec3f { return -log(clamp(mix(colour, vec3f(1.0), 0.12), vec3f(0.12), vec3f(1.0))); }
@compute @workgroup_size(8, 8) fn steep(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let h = cfg.play.w;
  let p = (vec2f(id.xy) + 0.5) / vec2f(size) * ASPECT;
  let uv = clamp(cameFrom(p, h) / ASPECT, vec2f(0.0), vec2f(1.0));
  // The tint spreads by itself, far more than the froth.
  var c = textureSampleLevel(tea, smooth_, uv, 0.0).rgb * 0.4;
  for (var k = 0; k < 4; k++) { c += 0.15 * textureSampleLevel(tea, smooth_, uv + vec2f(f32(k & 1) * 2.0 - 1.0, f32(k >> 1) * 2.0 - 1.0) * 1.5 / vec2f(size), 0.0).rgb; }
  let f = textureSampleLevel(froth, smooth_, uv, 0.0);
  let colour = f.rgb / max(f.a, 1e-4);
  c += absorb(colour) * f.a * melt(f.a) * 1.6; // what melts
  for (var i = 0u; i < ${BOMBS}u; i++) { // what sinks straight from the ball
    let b = seen.bombs[i];
    if (b.r <= 0.0 || b.age < 0.0) { continue; }
    let rel = p - b.at;
    let d = length(rel);
    if (d > b.r * 2.0) { continue; }
    let local = turnBy(vec4f(-b.turn.xyz, b.turn.w), vec3f(rel / max(d, 1e-5), 0.0));
    c += absorb(powder(local, b.age / b.life, b.seed)) * h * 0.9 * fizz(b) * (1.0 - smoothstep(b.r * 0.9, b.r * 1.8, d));
  }
  c *= exp(-h / 45.0); // the tap keeps the bath clear
  textureStore(out_, id.xy, vec4f(select(c * open(p), vec3f(0.0), cfg.step.z > 0.5), 0.0));
}

// ---- The picture.
// Paint that mixes goes brown. This gives the dull mixtures some of their colour back and leaves the others alone.
fn lively(c: vec3f) -> vec3f {
  let luma = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  let top = max(c.r, max(c.g, c.b));
  let dull = 1.0 - (top - min(c.r, min(c.g, c.b))) / max(top, 1e-4);
  return max(mix(vec3f(luma), c, 1.0 + 0.9 * dull * dull) * (1.0 + 0.12 * dull), vec3f(0.0));
}
struct Seen { @builtin(position) clipPos: vec4f, @location(0) uv: vec2f }
@vertex fn vsTub(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) * cfg.view.zw + 0.5 + vec2f(0.0, cfg.look.w));
}
fn wave(p: vec2f, t: f32) -> f32 { return sin(p.x + 1.3 * sin(p.y * 1.1 + t)) + sin(p.y * 1.4 + 1.7 * sin(p.x * 0.8 - t * 0.7)); }
fn amount(uv: vec2f) -> f32 { return textureSampleLevel(froth, smooth_, uv, 0.0).a; }
// Rings from each landing: slope of the surface at p.
fn rings(p: vec2f) -> vec2f {
  var slope = vec2f(0.0);
  for (var i = 0u; i < ${BOMBS}u; i++) {
    let b = seen.bombs[i];
    if (b.r <= 0.0 || b.age < 0.0 || b.age > 3.5) { continue; }
    let rel = p - b.at;
    let d = length(rel);
    let front = d - b.full - 0.42 * b.age;
    slope += rel / max(d, 1e-4) * sin(front * 95.0) * exp(-pow(front / 0.075, 2.0)) * exp(-b.age * 1.1);
  }
  return slope;
}
@fragment fn fsTub(v: Seen) -> @location(0) vec4f {
  let t = cfg.step.y;
  let p = v.uv * ASPECT;
  let light = normalize(vec3f(-0.55, -0.65, 0.62));
  let pixel = cfg.view.w / cfg.view.y;
  let ring = rings(p);
  let uv = v.uv - cfg.tap.w * drift(p) / ASPECT; // the froth takes its own steps: this is the part still owed
  let bent = uv + ring * 0.006 / ASPECT;

  // The white bottom of the tub, seen through the tinted water.
  let ripple = wave(p * 11.0 + ring * 1.6, t * 0.45) + 0.6 * wave(p.yx * 19.0 + ring, t * 0.6);
  let net = pow(max(1.0 - abs(ripple) * 0.50, 0.0), 6.0);
  let ink = 1.0 - exp(-0.8 * max(textureSampleLevel(dye, smooth_, uv, 0.0).x, 0.0));
  var soaked = textureSampleLevel(tea, smooth_, bent, 0.0).rgb;
  soaked -= 0.7 * min(soaked.r, min(soaked.g, soaked.b)); // tints that cancel out leave clear water, not mud
  var shade = 0.0;
  let spin = 6.2831853 * fract(52.9829189 * fract(dot(v.clipPos.xy, vec2f(0.06711056, 0.00583715))));
  for (var i = 0; i < 12; i++) {
    let a = spin + f32(i) * 2.39996;
    let o = vec2f(0.0075, 0.0100) + 0.0085 * sqrt((f32(i) + 0.5) / 12.0) * vec2f(cos(a), sin(a));
    shade += smoothstep(0.08, 0.5, amount(bent - o / ASPECT)) / 12.0;
  }
  let enamel = (vec3f(0.60, 0.83, 0.88) * 0.93 + vec3f(0.36, 0.25, 0.22) * net) * (1.0 + 0.10 * (0.5 - p.y));
  var under = 1.0 - 0.42 * shade;
  for (var i = 0u; i < ${BOMBS}u; i++) { // shadow of the balls, far below them while they fall
    let b = seen.bombs[i];
    if (b.r <= 0.0) { continue; }
    let high = clamp(-b.age / FALL, 0.0, 1.0);
    let d = distance(p, b.at + vec2f(0.022, 0.030) + high * vec2f(0.16, 0.20));
    let blur = 0.012 + 0.07 * high;
    under *= 1.0 - (0.45 - 0.2 * high) * smoothstep(1.0, 0.6, high) * (1.0 - smoothstep(b.r - blur, b.r + blur, d));
  }
  var col = enamel * under * exp(-soaked / (1.0 + 0.55 * max(soaked.r, max(soaked.g, soaked.b))) * (1.15 - 0.15 * net));
  col = mix(col, vec3f(0.90, 0.86, 0.97) * (0.75 + 0.25 * under), ink * ink * 0.42); // the brush pours a little milk
  let gloss = normalize(vec3f(-ring * 0.55 - 0.02 * vec2f(wave(p * 11.0, t * 0.7), wave(p.yx * 12.0, t * 0.6)), 1.0));
  col += vec3f(1.0, 0.98, 0.94) * 0.55 * smoothstep(0.80, 0.97, dot(gloss, normalize(light + vec3f(0.0, 0.0, 1.0)))) * length(ring);

  // The froth: a soft relief lit from the window.
  let f = textureSampleLevel(froth, smooth_, uv, 0.0);
  let cover = smoothstep(0.06, 0.34, f.a);
  if (cover > 0.0) {
    let e = max(1.0 / f32(textureDimensions(froth).y), pixel);
    let near = vec2f(amount(uv + vec2f(1.5 * e / 1.6, 0.0)) - amount(uv - vec2f(1.5 * e / 1.6, 0.0)), amount(uv + vec2f(0.0, 1.5 * e)) - amount(uv - vec2f(0.0, 1.5 * e)));
    let wide = vec2f(amount(uv + vec2f(5.0 * e / 1.6, 0.0)) - amount(uv - vec2f(5.0 * e / 1.6, 0.0)), amount(uv + vec2f(0.0, 5.0 * e)) - amount(uv - vec2f(0.0, 5.0 * e)));
    let n = normalize(vec3f(-near * 0.75 - wide * 0.85, 1.0));
    let colour = lively(f.rgb / max(f.a, 1e-4));
    let lit = max(dot(n, light), 0.0);
    let deep = pow(colour, vec3f(1.35)); // light that went through the froth comes out more coloured
    let body = mix(deep, colour, clamp(0.25 + lit, 0.0, 1.0)) * (0.48 + 0.72 * lit);
    let shine = pow(max(dot(n, normalize(light + vec3f(0.0, 0.0, 1.0))), 0.0), 40.0) * 0.16;
    col = mix(col, body + shine, cover * 0.96);
  }

  // The balls: matt powder, crumbling, with gas at the waterline.
  var ball = 0.0;
  for (var i = 0u; i < ${BOMBS}u; i++) {
    let b = seen.bombs[i];
    if (b.r <= 0.0) { continue; }
    let high = clamp(-b.age / FALL, 0.0, 1.0);
    let r = b.r * (1.0 + 1.3 * high * (2.0 - high));
    let rel = p - b.at;
    let d = length(rel) / r;
    if (b.age > 0.0 && d > 0.8 && d < 1.5) {
      let q = vec3f(rel * 190.0, t * 7.0 + b.seed);
      let cells = noise(q) * noise(q * 2.1 + 5.0);
      let boil = smoothstep(0.30, 0.46, cells) * (1.0 - smoothstep(1.02, 1.32, d)) * min(fizz(b), 1.3);
      col = mix(col, vec3f(1.02, 1.0, 0.98), 0.72 * boil);
    }
    if (d > 1.12) { continue; }
    let worn = clamp(b.age / b.life, 0.0, 1.0);
    let back = vec4f(-b.turn.xyz, b.turn.w);
    let around = turnBy(back, vec3f(rel / max(length(rel), 1e-5), 0.0));
    let rough = 0.03 + 0.07 * smoothstep(0.0, 0.15, worn);
    let edge = 1.0 - rough * noise(around * 5.0 + b.seed) - 0.5 * rough * noise(around * 13.0);
    let close = smoothstep(0.6, 1.0, high); // still near the eye: out of focus, and it comes into view little by little
    let cut = (1.0 - close) * (1.0 - smoothstep(edge - 1.2 * pixel / r - 0.5 * close, edge + 1.2 * pixel / r, d));
    if (cut <= 0.0) { continue; }
    let q = rel / (r * edge);
    let n = vec3f(q, sqrt(max(1.0 - dot(q, q), 0.0)));
    let local = turnBy(back, n);
    let g = 26.0;
    let grain = vec3f(noise(local * g + 1.0), noise(local * g + 41.0), noise(local * g + 91.0)) - 0.5;
    let pits = vec3f(noise(local * 7.0 + 3.0), noise(local * 7.0 + 53.0), noise(local * 7.0 + 73.0)) - 0.5;
    let m = normalize(n + turnBy(b.turn, grain * 0.45 + pits * (0.35 + 1.1 * smoothstep(0.0, 0.2, worn))));
    let lit = max(dot(m, light), 0.0);
    let colour = powder(local, worn, b.seed) * (0.90 + 0.22 * noise(local * 60.0));
    var body = colour * (0.42 + 0.80 * lit + 0.14 * max(-m.y, 0.0)) * (0.72 + 0.28 * smoothstep(0.0, 0.55, n.z));
    body = mix(body, col, 0.25 * smoothstep(0.93, 1.0, d) * (1.0 - high));
    col = mix(col, body, cut);
    ball = max(ball, cut);
  }
  // Drops thrown up by the landing.
  for (var i = 0u; i < ${BOMBS}u; i++) {
    let b = seen.bombs[i];
    if (b.r <= 0.0 || b.age < 0.0 || b.age > 0.75 || distance(p, b.at) > 0.42) { continue; }
    let s = b.age / 0.75;
    for (var k = 0u; k < 26u; k++) {
      let id = u32(b.seed) * 64u + k;
      let a = (f32(k) + hash(id)) / 26.0 * 6.2831853;
      let at = b.at + vec2f(cos(a), sin(a)) * (b.full + (0.07 + 0.22 * hash(id + 9000u)) * s);
      let size = (0.0022 + 0.0050 * hash(id + 5000u) * hash(id + 7000u) * 2.0) * (1.0 + 2.0 * s * (1.0 - s));
      let q = (p - at) / size;
      let inside = (1.0 - smoothstep(0.85, 1.0, length(q))) * (1.0 - smoothstep(0.8, 1.0, s));
      let drop = mix(vec3f(0.55, 0.68, 0.76), vec3f(1.25), smoothstep(0.1, 0.8, dot(q, light.xy))) + 0.5 * smoothstep(0.5, 0.2, length(q - vec2f(-0.35, -0.4)));
      col = mix(col, drop, inside * 0.85);
    }
  }
  if (cfg.step.w > 0.5) { col *= smoothstep(-0.002, 0.002, textureSampleLevel(solid, smooth_, v.uv, 0.0).g); }
  return vec4f(max(col, vec3f(0.0)), ball);
}
`;

const poolBytes = 16 + BOMBS * 80;
const clock = 1 / 60; // the froth takes its own steps, or a fast screen would blur it more

export async function makeBomb(device) {
  const shader = device.createShaderModule({ label: "Bombe de bain", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("bomb.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const [live, drive, spread, steep, tub] = await Promise.all([kernel("live"), kernel("drive"), kernel("spread"), kernel("steep"),
    device.createRenderPipelineAsync({ label: "tub", layout: "auto", vertex: { module: shader, entryPoint: "vsTub" },
      fragment: { module: shader, entryPoint: "fsTub", targets: [{ format: "rgba16float" }] } })]);

  const data = new Float32Array(56);
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
  const params = device.createBuffer({ label: "bomb params", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const pool = device.createBuffer({ label: "bombs", size: poolBytes, usage });
  const guests = device.createBuffer({ label: "bomb guests", size: BOMBS * 16, usage });
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  const field = (label, size, more = 0) => {
    const texture = device.createTexture({ label: "bomb " + label, size, format: "rgba16float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | more });
    return { texture, view: texture.createView() };
  };
  let fields = null, columns = 0, current = 0, late = 0, enabled = false, inputs = null, bath = null;
  let press = null; // where and when the button went down

  // A short press on the water throws a bomb there.
  function tapOf(config, time) {
    const down = !!config.drawing, at = config.brush ?? [0, 0];
    let started = false, tap = null;
    if (down && !press) { press = { at: [...(config.brushStart ?? at)].slice(0, 2), since: time, still: true }; started = true; }
    if (press) {
      if (down && Math.hypot((at[0] - press.at[0]) * 1.6, at[1] - press.at[1]) > .02) press.still = false;
      if (!down) { if (press.still && time - press.since < .4) tap = press.at; press = null; }
    }
    return { at, down, started, tap };
  }

  function update(pass, velocityView, dyeView, solidView, config, dt, time, reset, canvas, colors, solidActive) {
    const was = enabled;
    enabled = config.mode === 5 && config.filmFoam === 2;
    if (!enabled) { press = null; return; }
    const wanted = config.quality === "eco" ? 1024 : 1600;
    let again = reset || !was;
    if (wanted !== columns) {
      if (fields) for (const { texture } of [...fields.froth, ...fields.tea, fields.force]) texture.destroy();
      columns = wanted;
      fields = { froth: [0, 1].map(i => field("froth " + i, [columns, columns / 1.6])), tea: [0, 1].map(i => field("tea " + i, [640, 400])), force: field("force", [320, 200]) };
      again = true;
    }
    if (again) { late = 0; press = null; }
    const { at, down, started, tap } = tapOf(config, time);
    late += dt;
    const steps = again ? 1 : Math.min(4, Math.floor(late / clock + 1e-3));
    if (!again) late = Math.max(0, steps === 4 ? 0 : late - steps * clock);
    const aspect = canvas.width / canvas.height, seen = [Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect)];
    data.set([dt, time, again ? 1 : 0, solidActive ? 1 : 0, canvas.width, canvas.height, ...seen,
      config.exposure ?? 1, config.saturation ?? 1, (config.phase ?? 0) / 360, config.tunnel ? (1 - seen[1]) / 2 : 0,
      config.bombCount ?? 2, config.bombLife ?? 28, config.bombFizz ?? 1, clock,
      at[0], at[1], down ? 1 : 0, started ? 1 : 0, ...(tap ?? [0, 0]), tap ? 1 : 0, late]);
    data.set(colors, 24);
    device.queue.writeBuffer(params, 0, data);
    const run = (pipeline, entries, w, h) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind(pipeline, entries));
      pass.dispatchWorkgroups(w, h);
    };
    run(live, [[0, params], [1, pool], [2, guests], [4, velocityView], [5, solidView], [6, sampler]], 1, 1);
    run(drive, [[0, params], [3, pool], [4, velocityView], [6, sampler], [9, fields.force.view]], 40, 25);
    for (let i = 0; i < steps; i++) {
      const { froth, tea } = fields, next = 1 - current;
      const base = [[0, params], [3, pool], [4, velocityView], [5, solidView], [6, sampler], [7, froth[current].view]];
      run(steep, [...base, [8, tea[current].view], [9, tea[next].view]], 80, 50);
      run(spread, [...base, [9, froth[next].view]], Math.ceil(columns / 8), Math.ceil(columns / 12.8));
      current = next;
    }
    inputs = { velocityView, dyeView, solidView };
  }

  function prepareDraw(encoder, size, timestampWrites) {
    if (!enabled) { bath?.texture.destroy(); bath = null; return false; }
    if (bath?.texture.width !== size[0] || bath.texture.height !== size[1]) {
      bath?.texture.destroy();
      bath = field("bath", size, GPUTextureUsage.RENDER_ATTACHMENT);
    }
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: bath.view, clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }],
      ...(timestampWrites ? { timestampWrites } : {}) });
    pass.setPipeline(tub);
    pass.setBindGroup(0, bind(tub, [[0, params], [3, pool], [4, inputs.velocityView], [5, inputs.solidView], [6, sampler],
      [7, fields.froth[current].view], [8, fields.tea[current].view], [10, inputs.dyeView]]));
    pass.draw(3);
    pass.end();
    return true;
  }
  const keep = () => enabled && fields ? { gpu: [[pool, poolBytes], fields.froth[current].texture, fields.tea[current].texture, fields.force.texture],
    memo: { current, late, press: press && { ...press } } } : null;
  function recall(memo) { ({ current, late } = memo); press = memo.press && { ...memo.press }; }
  return { update, prepareDraw, draw() {}, isActive: () => enabled, keep, recall,
    getForceView: () => fields?.force.view ?? null, getGuests: () => enabled ? guests : null, getBath: () => bath?.view ?? null };
}
