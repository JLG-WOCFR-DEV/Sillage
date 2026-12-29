// Paper lanterns on a river at night (view "Combustion", drawing "Lanternes sur l'eau"). The river is a plane seen in
// perspective. The fluid carries the lanterns, ripples run on a grid laid on the water, and each pixel of the water
// looks for the lanterns that its own small wave mirrors. A touched lantern takes off and becomes a star.
import { copies, mapPoint } from "./strokes.js";
const SLOTS = 128, FLOATS = 24, HANDS = 6, TAPS = 8;
const H = .30, LENS = 1.3, GATE = 15; // the horizon, slope of a ray for one height of picture, distance of the gate
const shaderCode = `
struct Params {
  step: vec4f, // time, dt of one step, how many are shown, solidActive
  view: vec4f, // canvas aspect, part of the domain seen, tunnel shift
  look: vec4f, // exposure, saturation, height of the picture in pixels, own colours (1) or palette (0)
  play: vec4f, // current, waves, size, time since the last step
  hands: array<vec4f, ${HANDS}>, // place on the water, force, width
  taps: array<vec4f, ${TAPS}>, // place in the picture, 1: a touch, 2: one takes off by itself; seed
  colors: array<vec4f, 8>,
}
struct Lamp {
  at: vec4f, // place, size. The eye is at (0, 1, 0), the water at y = 0
  vel: vec4f, // speed, spin
  tilt: vec4f, // lean along x and z, and its speed
  look: vec4f, // kind, luck of the colour, seed, yaw
  life: vec4f, // 0 afloat or 1 in the air, seconds in this state, distance it likes, light
  more: vec4f, // clock
}
struct DrawLamp {
  posSize: vec4f,    // live(l).xyz, size
  glowAfloat: vec4f, // tintOf(l.look.y) * flame(l), l.life.x
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var smooth_: sampler;
@group(0) @binding(2) var<storage, read> lamps: array<Lamp>;
@group(0) @binding(3) var<storage, read_write> next: array<Lamp>;
@group(0) @binding(4) var velocity: texture_2d<f32>;
@group(0) @binding(5) var ripples: texture_2d<f32>; // height, speed, slopes
@group(0) @binding(6) var out_: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var<storage, read_write> order: array<u32>;
@group(0) @binding(8) var<storage, read> sorted: array<u32>;
@group(0) @binding(9) var solid: texture_2d<f32>;
@group(0) @binding(10) var<storage, read_write> drawLampsRW: array<DrawLamp>;
@group(0) @binding(11) var<storage, read> drawLampsRO: array<DrawLamp>;

const TAU = 6.2831853;
const H = ${H};
const LENS = ${LENS};
const GATE = ${GATE}.0;
const SPAN = vec4f(-4.0, 0.8, 8.0, 5.0); // the part of the water with ripples: corner, size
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
fn screen(q: vec3f) -> vec2f { return vec2f(0.8 + q.x / (LENS * q.z), H + (1.0 - q.y) / (LENS * q.z)); }
fn ground(p: vec2f) -> vec2f { let z = 1.0 / (LENS * max(p.y - H, 0.02)); return vec2f((p.x - 0.8) * LENS * z, z); }
fn stream(p: vec2f) -> vec2f { return textureSampleLevel(velocity, smooth_, clamp(p / vec2f(1.6, 1.0), vec2f(0.0), vec2f(1.0)), 0.0).xy / 200.0; }

// ---- Small waves of the wind: slopes, and what a pixel of this size cannot show.
fn chopOctave(g: vec2f, foot: vec2f, t: f32, bend: f32, tall: f32, way: vec2f, k: f32, omega: f32, phase: f32, bScale: f32) -> vec3f {
  let blur = k * dot(abs(way), foot);
  let seen = exp(-0.4 * blur * blur);
  let s = way * tall * seen * cos(k * dot(way, g) - omega * t + bend * bScale + phase);
  let lost = tall * tall * 0.5 * (1.0 - seen * seen);
  return vec3f(s, lost);
}
fn chop(g: vec2f, foot: vec2f, t: f32) -> vec3f {
  let bend = 2.6 * noise(g * 0.55 + vec2f(0.05 * t, 0.0));
  let tall = 0.030 * (0.55 + 0.9 * noise(g * vec2f(0.16, 0.30) + vec2f(-0.09 * t, 3.0)));
  var acc = chopOctave(g, foot, t, bend, tall, vec2f(0.8386705, 0.5446392), 5.026548, 3.923494, 0.000000, 1.0);
  acc += chopOctave(g, foot, t, bend, tall, vec2f(0.3924451, 0.9197754), 7.391983, 4.757935, 9.635785, 1.5);
  acc += chopOctave(g, foot, t, bend, tall, vec2f(0.9865417, 0.1635097), 10.870563, 5.769844, 24.834099, 2.0);
  acc += chopOctave(g, foot, t, bend, tall, vec2f(-0.8804225, 0.4741901), 15.986122, 6.996963, 31.901932, 2.5);
  acc += chopOctave(g, foot, t, bend, tall, vec2f(0.8367636, 0.5475643), 23.509003, 8.485065, 24.156272, 3.0);
  acc += chopOctave(g, foot, t, bend, tall, vec2f(-0.7719866, 0.6356388), 34.572063, 10.289652, 23.358407, 3.5);
  acc += chopOctave(g, foot, t, bend, tall, vec2f(0.9584379, 0.2853013), 50.841269, 12.478036, 0.776384, 4.0);
  acc += chopOctave(g, foot, t, bend, tall, vec2f(0.6323809, 0.7746576), 74.766571, 15.131841, 1.246965, 4.5);
  acc += chopOctave(g, foot, t, bend, tall, vec2f(0.8378742, 0.5458633), 109.950840, 18.350053, 39.728899, 5.0);
  return acc;
}
fn rippleAt(g: vec2f) -> vec4f {
  let uv = (g - SPAN.xy) / SPAN.zw;
  let e = min(uv, 1.0 - uv);
  return textureSampleLevel(ripples, smooth_, uv, 0.0) * smoothstep(0.0, 0.05, min(e.x, e.y));
}

// ---- The lanterns on the water and in the air.
fn lane(luck: f32) -> f32 { return 1.62 * exp(2.75 * luck); }
fn shore(z: f32) -> f32 { return 0.8 * cfg.view.y * LENS * z + 0.35 * cfg.play.z; }
fn fresh(old: Lamp, i: u32, luck: u32) -> Lamp { // a new one comes with the current, at the distance that belongs to its slot
  var l = old;
  l.life = vec4f(0.0, 9.0, lane(fract(f32(i) * 0.618034 + 0.13)), 1.0);
  l.at = vec4f(-shore(l.life.z) * (1.0 + 0.15 * hash(luck + 5u)), 0.0, l.life.z, old.at.w);
  l.vel = vec4f(0.06 * cfg.play.x, 0.0, 0.0, 0.0);
  l.tilt = vec4f(0.0);
  l.look.y = hash(luck + 9u);
  return l;
}
@compute @workgroup_size(16) fn carry(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= ${SLOTS}u) { return; }
  let h = cfg.step.y;
  var l = lamps[i];
  l.more.x += h;
  l.life.y += h;
  l.life.w += (1.0 - l.life.w) * (1.0 - exp(-2.2 * h));
  let t = l.more.x;
  let p = screen(l.at.xyz);
  let z = l.at.z;
  let seed = u32(l.look.z);
  let push = stream(p);
  if (l.life.x < 0.5) {
    let g = l.at.xz;
    let here = rippleAt(g);
    let wind = chop(g, vec2f(0.25), t).xy;
    let river = cfg.play.x * vec2f(0.060 + 0.045 * noise(vec2f(z * 1.3, 0.03 * t)), 0.030 * (noise(vec2f(g.x * 0.5 - 0.02 * t, z * 0.6)) - 0.5));
    let flow = river + clamp(push * vec2f(LENS * z, LENS * z * z), vec2f(-2.0), vec2f(2.0)) * 0.60 / (1.0 + 0.10 * z);
    let slip = flow - l.vel.xz;
    var v = l.vel.xz + slip * (1.0 - exp(-1.3 * h));
    v.y += (l.life.z - z) * 0.05 * h;
    v -= here.zw * 0.8 * h;
    for (var k = 0u; k < u32(cfg.step.z); k++) {
      let o = lamps[k];
      if (k == i || o.life.x > 0.5) { continue; }
      let d = g - o.at.xz;
      let room = 0.62 * (l.at.w + o.at.w);
      let far = length(d) + 1e-5;
      // The river spreads them again: each one keeps some water around it, more in the distance.
      let ease = 0.75 + 0.30 * z;
      if (far < ease) { v += d / far * (1.0 - far / ease) * 0.030 * (1.0 + 0.5 * z) * h; }
      if (far > room) { continue; }
      let hit = 1.0 - far / room;
      v += d / far * hit * 3.2 * h;
      l.vel.w += (d.x * (v.y - o.vel.z) - d.y * (v.x - o.vel.x)) * hit * 60.0 * h;
      l.tilt.z += d.x / far * hit * 3.0 * h;
      l.tilt.w += d.y / far * hit * 3.0 * h;
    }
    if (z < 1.45) { v.y += (1.45 - z) * 3.0 * h; }
    if (z > 40.0) { v.y -= 0.3 * h; }
    l.vel = vec4f(v.x, l.vel.y, v.y, (l.vel.w + 0.10 * (noise(vec2f(0.15 * t, f32(seed))) - 0.5) * h) * exp(-0.7 * h));
    // It falls on the water, then bobs.
    if (l.at.y > 0.02 + here.x) { l.vel.y -= 2.2 * h; l.at.y += l.vel.y * h; }
    else { l.vel.y = 0.0; l.at.y += (here.x * 0.8 - l.at.y) * (1.0 - exp(-14.0 * h)); }
    let want = -1.5 * here.zw - 1.1 * wind * cfg.play.y - 0.10 * slip;
    l.tilt = vec4f(l.tilt.xy, l.tilt.zw + ((want - l.tilt.xy) * 34.0 - l.tilt.zw * 2.4) * h);
    l.tilt = vec4f(clamp(l.tilt.xy + l.tilt.zw * h, vec2f(-0.5), vec2f(0.5)), l.tilt.zw);
    l.at.x += l.vel.x * h;
    l.at.z = max(l.at.z + l.vel.z * h, 1.3);
    if (abs(l.at.x) > shore(z) * 1.16 + 0.05) { l = fresh(l, i, seed * 31u + u32(t * 60.0)); }
  } else {
    // Up and away: it climbs towards its own place in the sky and shrinks to a star.
    let lift = smoothstep(0.0, 2.5, l.life.y);
    let goal = 1.0 + z * LENS * (0.05 + 0.17 * hash(seed + 3u));
    let air = push * LENS * z;
    let want = vec3f(0.030 * z * (noise(vec2f(0.10 * t, f32(seed) * 0.37)) - 0.42), clamp((goal - l.at.y) * 0.35, -0.2, 0.16 + 0.055 * z), 0.095 * z * lift) * vec3f(lift, lift, 1.0);
    let v = l.vel.xyz + (want + vec3f(air.x, -air.y, 0.0) * 0.8 - l.vel.xyz) * (1.0 - exp(-1.5 * h));
    l.vel = vec4f(v, l.vel.w * exp(-0.3 * h));
    l.at = vec4f(l.at.xyz + v * h, l.at.w);
    l.at.y = max(l.at.y, 0.0);
    l.tilt = vec4f(l.tilt.xy, l.tilt.zw + ((vec2f(0.05 * sin(1.1 * t + f32(seed)), 0.05 * sin(0.9 * t)) - 0.12 * air - l.tilt.xy) * 9.0 - l.tilt.zw * 2.0) * h);
    l.tilt = vec4f(clamp(l.tilt.xy + l.tilt.zw * h, vec2f(-0.4), vec2f(0.4)), l.tilt.zw);
    let up = screen(l.at.xyz);
    if (l.at.z > 110.0 || up.y < -0.35 || abs(up.x - 0.8) > 1.2) { l = fresh(l, i, seed * 31u + u32(t * 60.0)); }
  }
  l.look.w += l.vel.w * h;
  next[i] = l;
}
// A touch: the nearest lantern under the finger takes off, otherwise a new one is laid on the water.
fn under(l: Lamp, p: vec2f) -> bool {
  let q = screen(l.at.xyz + vec3f(0.0, 0.65 * l.at.w, 0.0));
  let half_ = max(vec2f(0.62, 0.80) * l.at.w / (LENS * l.at.z), vec2f(0.016));
  return all(abs(p - q) < half_);
}
@compute @workgroup_size(16) fn touch_(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= ${SLOTS}u) { return; }
  var l = lamps[i];
  let count = u32(cfg.step.z);
  for (var n = 0; n < ${TAPS}; n++) {
    let tap = cfg.taps[n];
    if (tap.z < 0.5 || i >= count) { continue; }
    var hit = -1; var near = 1e9;
    var spare = 0; var most = -1.0;
    for (var k = 0u; k < count; k++) {
      let o = lamps[k];
      let afloat = o.life.x < 0.5;
      let q = screen(o.at.xyz);
      if (tap.z > 1.5) { // by itself: the one nearest to a place drawn by lot
        let far = distance(q, tap.xy) + select(9.0, 0.0, afloat);
        if (far < near) { near = far; hit = i32(k); }
        continue;
      }
      if (under(o, tap.xy) && o.at.z < near) { near = o.at.z; hit = i32(k); }
      let rank = o.at.z + select(0.0, 200.0, abs(q.x - 0.8) > 0.8 * cfg.view.y + 0.05) - select(100.0, 0.0, afloat);
      if (rank > most) { most = rank; spare = i32(k); }
    }
    if (hit == i32(i) && l.life.x < 0.5) {
      l.life.x = 1.0; l.life.y = 0.0;
      l.vel = vec4f(l.vel.x, 0.10, l.vel.z, l.vel.w + 0.5 * (hash(u32(tap.w)) - 0.5));
      l.look.z = floor(tap.w) % 4096.0;
    } else if (hit < 0 && spare == i32(i) && tap.y > H + 0.030) {
      let g = ground(tap.xy);
      l.at = vec4f(g.x, 0.14, max(g.y, 1.35), l.at.w);
      l.vel = vec4f(0.0, 0.0, 0.0, 0.6 * (hash(u32(tap.w)) - 0.5));
      l.life = vec4f(0.0, 0.0, l.at.z, 0.0);
      l.look = vec4f(l.look.x, hash(u32(tap.w) + 4u), floor(tap.w) % 4096.0, TAU * hash(u32(tap.w) + 8u));
    }
  }
  next[i] = l;
}
@compute @workgroup_size(16) fn sort_(@builtin(global_invocation_id) id: vec3u) { // the far ones first, plus per-frame lamp glow cache
  let count = u32(cfg.step.z);
  if (id.x >= count) { return; }
  let l = lamps[id.x];
  let z = l.at.z;
  var rank = 0u;
  for (var k = 0u; k < count; k++) { let o = lamps[k].at.z; if (o > z || (o == z && k < id.x)) { rank++; } }
  order[rank] = id.x;
  drawLampsRW[id.x] = DrawLamp(vec4f(live(l), l.at.w), vec4f(tintOf(l.look.y) * flame(l), l.life.x));
}
// Ripples: the wave equation on the water, stirred by the fingers and by the lanterns.
@compute @workgroup_size(8, 8) fn ripple(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(ripples));
  let c = vec2i(id.xy);
  if (any(c >= size)) { return; }
  let dt = cfg.step.y;
  let dx = SPAN.z / f32(size.x);
  let o = textureLoad(ripples, c, 0);
  let l = textureLoad(ripples, max(c - vec2i(1, 0), vec2i(0)), 0).x; let r = textureLoad(ripples, min(c + vec2i(1, 0), size - 1), 0).x;
  let b = textureLoad(ripples, max(c - vec2i(0, 1), vec2i(0)), 0).x; let t = textureLoad(ripples, min(c + vec2i(0, 1), size - 1), 0).x;
  let g = SPAN.xy + (vec2f(c) + 0.5) * dx;
  var v = o.y + 0.165 * (l + r + b + t - 4.0 * o.x) / (dx * dx) * dt;
  for (var k = 0; k < ${HANDS}; k++) {
    let hand = cfg.hands[k];
    if (hand.z == 0.0) { continue; }
    let d = (g - hand.xy) / hand.w;
    let q = dot(d, d);
    if (q < 9.0) { v -= hand.z * (1.0 - q) * exp(-q) * dt; }
  }
  for (var k = 0u; k < u32(cfg.step.z); k++) {
    let lamp = lamps[k];
    let d = (g - lamp.at.xz) / (0.55 * lamp.at.w);
    let q = dot(d, d);
    if (q > 7.0) { continue; }
    let fall = exp(-q);
    if (lamp.life.x < 0.5) {
      v += dot(d, lamp.tilt.zw) * fall * 0.10 * dt; // it rocks
      v -= (1.0 - q) * fall * 9.0 * dt * smoothstep(0.36, 0.40, lamp.life.y) * (1.0 - smoothstep(0.44, 0.50, lamp.life.y)); // it lands
    } else { v += (1.0 - q) * fall * 5.0 * dt * (1.0 - smoothstep(0.0, 0.12, lamp.life.y)); }
  }
  let e = min(vec2f(c), vec2f(size - 1 - c)) / vec2f(size);
  let calm = 0.55 + 14.0 * (1.0 - smoothstep(0.0, 0.07, min(e.x, e.y)));
  v *= exp(-calm * dt);
  let tall = clamp((o.x + v * dt) * exp(-0.25 * calm * dt), -0.2, 0.2);
  textureStore(out_, c, vec4f(tall, v, vec2f(r - l, t - b) / (2.0 * dx)));
}

// ---- The night. q: slopes of the ray, across and up; blur: how much a wave spreads it.
fn cdf(x: f32) -> f32 { return smoothstep(-1.0, 1.0, x); }
fn slab(d: f32, half_: f32, blur: f32) -> f32 { return cdf((d + half_) / blur) - cdf((d - half_) / blur); }
fn gateX() -> f32 { return -5.6 + 4.6 * (1.0 - min(1.0, 1.3 * cfg.view.y)); }
fn moonAt() -> vec2f { return vec2f(0.60 * min(1.0, 1.15 * cfg.view.y) - 0.04, 0.262); }
fn tintOf(luck: f32) -> vec3f { // colour of the paper lit from inside
  if (cfg.look.w < 0.5) {
    let c = pow(max(cfg.colors[u32(luck * 7.99)].rgb, vec3f(0.01)), vec3f(1.25));
    return c / max(max(c.r, max(c.g, c.b)), 0.08);
  }
  if (luck < 0.60) { return mix(vec3f(1.0, 0.40, 0.085), vec3f(1.0, 0.56, 0.20), luck / 0.60); }
  if (luck < 0.76) { return vec3f(1.0, 0.24, 0.13); }
  if (luck < 0.88) { return vec3f(1.0, 0.72, 0.42); }
  return mix(vec3f(1.0, 0.32, 0.46), vec3f(0.30, 0.86, 0.74), step(0.945, luck));
}
fn nightTint() -> vec3f {
  if (cfg.look.w > 0.5) { return vec3f(0.42, 0.62, 1.25); }
  let c = cfg.colors[6].rgb + 0.25 * cfg.colors[1].rgb + 0.05;
  return c / max(dot(c, vec3f(0.3, 0.5, 0.2)), 0.05) * 0.62;
}
fn night(q: vec2f, blur: vec2f, t: f32) -> vec3f {
  let blue = nightTint();
  let e = max(q.y, 0.0);
  var c = blue * (0.026 + 0.105 * exp(-e * 6.0)) + vec3f(0.085, 0.040, 0.030) * exp(-e * 15.0);
  let m = moonAt();
  let d = q - m;
  let far = length(d);
  // Thin clouds, brighter near the moon.
  let cloud = smoothstep(0.42, 0.85, fbm(vec2f(q.x * 2.6 + 0.012 * t, q.y * 9.0 + 0.7 * noise(vec2f(q.x * 5.0, 2.0)))));
  if (blur.y < 0.02) {
    let s = q * 92.0;
    let cell = vec2i(floor(s));
    let luck = hash2(cell + 211);
    let w = length(fract(s) - 0.25 - 0.5 * vec2f(hash2(cell + 17), hash2(cell + 57)));
    c += vec3f(0.80, 0.88, 1.0) * exp(-w * w * 160.0) * step(0.80, luck) * (0.10 + 1.6 * pow(fract(luck * 57.0), 5.0)) * (0.75 + 0.25 * sin(t * (1.0 + 3.0 * fract(luck * 91.0)) + luck * 700.0)) * smoothstep(0.03, 0.16, e) * (1.0 - 0.8 * cloud);
  }
  let warm = vec3f(1.0, 0.90, 0.74);
  c += blue * cloud * (0.050 + 0.24 * exp(-far * 5.0)) + warm * (0.13 * exp(-far * 15.0) + 0.030 * exp(-far * 4.0)) * (0.7 + 0.9 * cloud);
  // The disc keeps its light when a wave spreads it.
  let r = 0.034;
  let seas = 1.0 - 0.50 * smoothstep(0.40, 0.60, fbm(d / r * 1.25 + 11.0)) * smoothstep(0.02, 0.0, blur.y);
  let bx = blur.x + 0.0016; let by = blur.y + 0.0016;
  c += warm * select(5.5, 1.02, blur.y < 0.004) * seas * (1.0 - 0.45 * cloud) * select(slab(d.x, 0.78 * r, bx) * slab(d.y, 0.78 * r, by), smoothstep(r + 0.0016, r - 0.0016, far), blur.y < 0.004);
  // Three rows of hills, with the mist between them, and the lights of a village.
  for (var k = 0; k < 3; k++) {
    let f = f32(k);
    let x = q.x * (2.2 + 1.6 * f) + 13.0 * f;
    var top = (0.150 - 0.052 * f) * (0.35 + 0.95 * fbm(vec2f(x, 3.0 + f))) * (0.55 + 0.45 * smoothstep(0.0, 0.8, abs(q.x + 0.12 + 0.1 * f)));
    top += (0.0015 + 0.0035 * f) * (noise(vec2f(q.x * 120.0, f)) + 0.8 * noise(vec2f(q.x * 330.0, f)) - 0.6) * smoothstep(0.02, 0.0, blur.y);
    let cover = smoothstep(top + blur.y + 0.0009, top - blur.y - 0.0009, q.y);
    let body = blue * (0.062 - 0.021 * f) * (0.55 + 1.5 * exp(-e * 24.0)) + vec3f(0.060, 0.028, 0.018) * exp(-e * 34.0);
    c = mix(c, body, cover);
  }
  let x = q.x * 21.0;
  for (var k = -1; k < 2; k++) {
    let cell = i32(floor(x)) + k;
    let luck = hash2(vec2i(cell, 77));
    if (luck > 0.42) { continue; }
    let at_ = vec2f((f32(cell) + 0.2 + 0.6 * hash2(vec2i(cell, 5))) / 21.0, 0.004 + 0.022 * hash2(vec2i(cell, 9)));
    let sx = 0.0011 + blur.x * 0.6; let sy = 0.0011 + blur.y * 0.6;
    let u = (q - at_) / vec2f(sx, sy);
    c += vec3f(1.0, 0.55, 0.22) * (0.9 + 1.4 * fract(luck * 77.0)) * exp(-0.5 * dot(u, u)) * min(0.0011 * 0.0011 / (sx * sy) * 3.0, 1.0);
  }
  return c;
}
// A gate that stands in the water: colour and cover, in the plane of the gate.
fn gate(p: vec2f, blur: f32) -> vec4f {
  let x = abs(p.x);
  let lean = 1.72 - 0.035 * p.y;
  let b = blur + 0.012;
  let post = slab(x - lean, 0.20 + 0.02 * smoothstep(0.5, 0.0, p.y), b) * smoothstep(3.95 + b, 3.95 - b, p.y);
  let small = max(slab(x - lean - 0.62, 0.10, b), slab(x - lean + 0.62, 0.10, b)) * smoothstep(1.55 + b, 1.55 - b, p.y);
  let brace = slab(p.y - 1.15, 0.075, b) * slab(x - lean, 0.80, b);
  let beam = slab(p.y - 3.02, 0.15, b) * slab(x, 2.22, b);
  let rise = 0.055 * x * x;
  let under_ = slab(p.y - 3.92 - rise, 0.13, b) * slab(x, 2.60 + 0.3 * (p.y - 3.9), b);
  let roof = slab(p.y - 4.17 - rise, 0.13, b) * slab(x, 2.92 + 0.5 * (p.y - 4.1), b);
  let plate = slab(p.y - 3.45, 0.34, b) * slab(x, 0.20, b);
  let wood = max(max(max(post, small), max(brace, beam)), max(under_, plate));
  let round = select(0.8, 0.45 + 0.75 * sqrt(max(1.0 - pow((x - lean) / 0.21, 2.0), 0.0)), post > 0.5 && beam < 0.5);
  let below = 0.105 + 0.46 * exp(-max(p.y, 0.0) * 0.55) + 0.10 * smoothstep(0.1, 0.0, abs(p.y - 2.85));
  var c = vec3f(0.95, 0.125, 0.040) * below * round;
  c = mix(c, vec3f(0.85, 0.50, 0.18) * below * 0.9, plate * step(3.18, p.y) * 0.7);
  c = mix(c, vec3f(0.030, 0.026, 0.034) + vec3f(0.035, 0.040, 0.055) * smoothstep(4.20, 4.32, p.y - rise), roof);
  return vec4f(c, max(wood, roof));
}
fn live(l: Lamp) -> vec3f { return l.at.xyz + l.vel.xyz * cfg.play.w; }
fn flame(l: Lamp) -> f32 { let t = l.more.x; return l.life.w * (0.90 + 0.16 * noise(vec2f(t * 5.0, l.look.z)) + 0.08 * noise(vec2f(t * 13.0, l.look.z + 9.0))) * (1.0 + 0.55 * l.life.x * smoothstep(0.0, 1.0, l.life.y)); }

struct Seen { @builtin(position) clipPos: vec4f, @location(0) at: vec2f }
@vertex fn vsView(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) + 0.5);
}
fn finish(c: vec3f, at_: vec2f) -> vec3f {
  let f = c * (1.0 - 0.38 * smoothstep(0.42, 0.78, length(at_ - 0.5)));
  return max(mix(vec3f(dot(f, vec3f(0.2126, 0.7152, 0.0722))), f, cfg.look.y), vec3f(0.0)) * cfg.look.x;
}
@fragment fn fsView(f: Seen) -> @location(0) vec4f {
  let uv = (f.at - 0.5) * cfg.view.yz + 0.5 + vec2f(0.0, cfg.view.w);
  let p = uv * vec2f(1.6, 1.0);
  let t = cfg.step.x;
  let px = cfg.view.z / cfg.look.z;
  let down = (p.y - H) * LENS;
  let across = (p.x - 0.8) * LENS;
  var col: vec3f;
  if (down < 0.0) {
    col = night(vec2f(across, -down), vec2f(0.0), t);
    let w = gate(vec2f(across * GATE - gateX(), 1.0 - down * GATE), px * LENS * GATE * 0.7);
    col = mix(col, w.rgb, w.a);
  } else {
    let s = max(down, 0.002);
    let z = 1.0 / s;
    let g = vec2f(across * z, z);
    let foot = px * LENS * z * vec2f(1.0, z) * 0.6;
    let stir = length(stream(p));
    let wind = chop(g, foot, t);
    let force = cfg.play.y * (1.0 + 1.6 * min(stir, 1.0));
    let ring = rippleAt(g);
    let slope = wind.xy * force + ring.zw * 1.25;
    let sigma = sqrt(wind.z) * force + 0.006;
    let d = normalize(vec3f(across, -s, 1.0));
    let n = normalize(vec3f(-slope.x, 1.0, -slope.y));
    var r = reflect(d, n);
    r.y = abs(r.y) + 0.001;
    r /= max(length(r.xz), 0.2);
    let rough = vec2f(sigma * (0.25 + 1.6 * -d.y), sigma * 2.0) + vec2f(0.0008, 0.002);
    let mirror = 0.045 + 0.955 * pow(1.0 - max(-dot(d, n), 0.0), 4.0);
    var sky = night(r.xy / max(r.z, 0.2), rough, t);
    if (z < GATE) {
      let far = (GATE - z) / max(r.z, 0.2);
      let w = gate(vec2f(g.x + r.x * far - gateX(), r.y * far), 0.7 * rough.y * far);
      sky = mix(sky, w.rgb, w.a);
    }
    var lights = vec3f(0.0);
    var pool = vec3f(0.0);
    var dark = 0.0;
    let invLevel = 1.0 / length(r.xz);
    let rDir = r.xz * invLevel;
    let rSlopeY = r.y * invLevel;
    let count = u32(cfg.step.z);
    for (var k = 0u; k < count; k++) {
      let dl = drawLampsRO[k];
      let c = dl.posSize.xyz;
      let size = dl.posSize.w;
      let to = c.xz - g;
      let d2 = dot(to, to);
      let size2 = size * size;
      if (d2 < 60.0 * size2) {
        let near = d2 / size2;
        let lift = 1.0 / (1.0 + pow(max(c.y, 0.0) / size, 2.0) * 0.6);
        pool += dl.glowAfloat.rgb * lift * (0.16 / (0.35 + near) - 0.0026);
        if (dl.glowAfloat.w < 0.5) { dark = max(dark, exp(-near * 2.6)); }
      }
      let far = dot(to, rDir);
      if (far <= 0.0) { continue; }
      let side = to.x * rDir.y - to.y * rDir.x;
      let bx = rough.x * far + 0.10 * size;
      if (abs(side) > 0.5 * size + bx) { continue; }
      let by = rough.y * far + 0.10 * size;
      let y = rSlopeY * far - c.y;
      lights += dl.glowAfloat.rgb * slab(side, 0.46 * size, bx) * slab(y - 0.72 * size, 0.60 * size, by) * (1.30 - 0.55 * smoothstep(0.0, 1.3 * size, y));
    }
    let deep = nightTint() * vec3f(0.012, 0.022, 0.026);
    col = deep + sky * (0.16 + 0.84 * mirror) + lights * (0.38 + 0.9 * mirror) + max(pool, vec3f(0.0)) * (0.55 + 5.0 * slope.y * slope.y + 1.2 * clamp(slope.x + slope.y, -0.3, 0.5));
    col *= 1.0 - 0.75 * dark;
    // Glints of the moon on the crests, and the mist of the far bank.
    col = mix(col, nightTint() * 0.115 + vec3f(0.085, 0.042, 0.032), 0.60 * exp(-s * 26.0));
  }
  col = finish(col, f.at);
  if (cfg.step.w > 0.5) { col *= smoothstep(-0.002, 0.002, textureSampleLevel(solid, smooth_, uv, 0.0).g); }
  return vec4f(col, 0.0);
}

// ---- One lantern, seen up close. Local space: the size is 1, y = 0 at the water.
struct Card {
  @builtin(position) clipPos: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) which: u32,
  @location(2) @interpolate(flat) origin: vec3f,
  @location(3) @interpolate(flat) right: vec3f,
  @location(4) @interpolate(flat) up: vec3f,
  @location(5) @interpolate(flat) front: vec3f,
  @location(6) @interpolate(flat) tintFire: vec4f,
  @location(7) @interpolate(flat) posSize: vec4f,
}
const HALO = 3.4;
@vertex fn vsLamp(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Card {
  let which = sorted[i];
  let l = lamps[which];
  let c = live(l);
  let size = l.at.w;
  let corner = vec2f(f32(n & 1u), f32(n >> 1u)) * 2.0 - 1.0;
  let q = screen(c + vec3f(0.0, 0.68 * size, 0.0)) + corner * max(HALO * size / (LENS * c.z), 0.006);
  let at_ = (q / vec2f(1.6, 1.0) - 0.5 - vec2f(0.0, cfg.view.w)) / cfg.view.yz + 0.5;
  let up = normalize(vec3f(l.tilt.x, 1.0, l.tilt.y));
  let a = vec3f(cos(l.look.w), 0.0, sin(l.look.w));
  let right = normalize(a - up * dot(a, up));
  let front = cross(right, up);
  let eye = vec3f(0.0, 1.0, 0.0) - c;
  let o = vec3f(dot(eye, right), dot(eye, up), dot(eye, front)) / size;
  let tintFire = vec4f(tintOf(l.look.y), flame(l));
  return Card(vec4f((at_ - 0.5) * vec2f(2.0, -2.0), 0.0, 1.0), at_, which, o, right, up, front, tintFire, vec4f(c, size));
}
fn petal(q: vec3f, turn: f32, lean: f32, long: f32, wide: f32, from_: f32) -> f32 { // distance to the nearest leaf of a ring of eight
  let part = TAU / 8.0;
  let a = atan2(q.z, q.x) + turn;
  let b = a - part * round(a / part);
  let rad = length(q.xz);
  let u = vec3f(rad * cos(b) - from_, q.y - 0.10, rad * sin(b));
  let along = u.x * sin(lean) + u.y * cos(lean);
  let out_ = u.x * cos(lean) - u.y * sin(lean);
  let k = clamp(along / long, 0.0, 1.0);
  let hollow = out_ + 0.55 * u.z * u.z - 0.16 * k * k; // cupped, the tip opens
  let w = wide * pow(max(sin(3.1416 * pow(k, 0.72)), 0.0), 0.75) + 0.004;
  let e = vec3f(max(abs(u.z) - w, 0.0), max(abs(hollow) - 0.012, 0.0), max(abs(along - 0.5 * long) - 0.5 * long, 0.0));
  return length(e) * 0.72;
}
fn motif(uv: vec2f, luck: f32) -> f32 { // paint on the paper, uv from the middle of a face
  if (luck < 0.34) { // waves at the foot
    let q = vec2f(uv.x * 5.0, (uv.y + 0.50) * 9.0);
    if (q.y > 3.2) { return 0.0; }
    var ink = 0.0;
    for (var k = 3; k >= 0; k--) {
      let c = vec2f(round(q.x - 0.5 * f32(k & 1)) + 0.5 * f32(k & 1), f32(k) * 0.8 - 0.4);
      let d = length((q - c) * vec2f(2.0, 1.25));
      if (d < 1.0) { ink = smoothstep(0.25, 0.6, abs(fract(d * 3.0) - 0.5) * 2.0); }
    }
    return ink * 0.8;
  }
  if (luck < 0.67) { // a branch in blossom
    var ink = smoothstep(0.018, 0.008, abs(uv.x + 0.12 - 0.35 * uv.y - 0.06 * sin(uv.y * 8.0))) * step(uv.y, 0.42);
    for (var k = 0; k < 5; k++) {
      let c = vec2f(-0.12 + 0.35 * (f32(k) * 0.19 - 0.38) + 0.11 * f32((k & 1) * 2 - 1), f32(k) * 0.19 - 0.38);
      let d = uv - c;
      let a = atan2(d.y, d.x) + f32(k);
      ink = max(ink, smoothstep(0.012, -0.004, length(d) - 0.075 * (0.70 + 0.30 * abs(cos(2.5 * a)))));
      ink *= smoothstep(0.008, 0.018, length(d));
    }
    return ink;
  }
  var ink = smoothstep(0.022, 0.010, abs(uv.x - 0.14 + 0.05 * uv.y)) * smoothstep(0.004, 0.012, abs(fract(uv.y * 3.0) - 0.5) / 3.0); // bamboo
  for (var k = 0; k < 6; k++) {
    let s = f32((k & 1) * 2 - 1);
    let d = uv - vec2f(0.13, 0.42 - 0.15 * f32(k));
    let a = vec2f(cos(0.65 + 0.2 * sin(f32(k) * 4.0)), -sin(0.65 + 0.2 * sin(f32(k) * 4.0))) * vec2f(s, 1.0);
    let along = dot(d, a) / 0.30;
    if (along > 0.0 && along < 1.0) { ink = max(ink, smoothstep(0.008, -0.004, abs(d.x * a.y - d.y * a.x) - 0.036 * sin(3.1416 * pow(along, 0.7)))); }
  }
  return ink;
}
fn shine_(p: vec3f, inward: vec3f) -> f32 { // light of the flame on the inside of the paper
  let to = vec3f(0.0, 0.40, 0.0) - p;
  let d2 = dot(to, to);
  return max(dot(inward, to) / sqrt(d2), 0.12) / (d2 + 0.06);
}
fn wick(o: vec3f, d: vec3f, wide: f32) -> f32 { // the flame itself, blurred by the paper
  let to = vec3f(0.0, 0.40, 0.0) - o;
  let s = dot(to.xz, d.xz) / max(dot(d.xz, d.xz), 1e-5);
  let q = o + d * s - vec3f(0.0, 0.42, 0.0);
  return exp(-(dot(q.xz, q.xz) + q.y * q.y * 0.30) / (wide * wide));
}
fn raft(o: vec3f, d: vec3f, half_: f32) -> vec4f { // the wooden float: colour, distance
  let inv = 1.0 / d;
  let a = (vec3f(-half_, -0.05, -half_) - o) * inv;
  let b = (vec3f(half_, 0.075, half_) - o) * inv;
  let lo = min(a, b); let hi = max(a, b);
  let near = max(max(lo.x, lo.y), lo.z);
  if (near > min(min(hi.x, hi.y), hi.z) || near < 0.0) { return vec4f(0.0, 0.0, 0.0, 1e9); }
  let p = o + d * near;
  let top = step(0.0745, p.y);
  return vec4f(vec3f(0.115, 0.055, 0.024) * (0.35 + 0.9 * top) * (0.75 + 0.4 * noise(vec2f(p.x * 5.0, p.z * 40.0 + p.y * 30.0))), near);
}
fn lantern(o: vec3f, d: vec3f, l: Lamp, tint: vec3f, fire: f32) -> vec4f { // colour, cover
  let kind = u32(l.look.x);
  let hot = mix(tint, vec3f(1.0, 0.80, 0.48), 0.55);
  let afloat = l.life.x < 0.5;
  var c = vec4f(0.0);
  var wood = vec4f(0.0, 0.0, 0.0, 1e9);
  if (afloat && kind < 2u) { wood = raft(o, d, 0.60); c = vec4f(wood.rgb * mix(vec3f(0.4), tint * 2.6, 0.7) * (0.35 + fire), step(wood.w, 1e8)); }
  if (kind == 0u) { // a square box of paper on four posts, open above
    let half_ = vec3f(0.5, 0.65, 0.5);
    let q = o - vec3f(0.0, 0.70, 0.0);
    let inv = 1.0 / d;
    let a = (-half_ - q) * inv; let b = (half_ - q) * inv;
    let lo = min(a, b); let hi = max(a, b);
    let near = max(max(lo.x, lo.y), lo.z); let far = min(min(hi.x, hi.y), hi.z);
    if (near > far || near < 0.0 || near > wood.w) { return c; }
    let above = near == lo.y && d.y < 0.0;
    let p = q + d * select(near, far, above);
    var n = select(vec3f(0.0, 0.0, sign(p.z)), vec3f(sign(p.x), 0.0, 0.0), abs(p.x) > abs(p.z));
    if (above && far == hi.y) { return vec4f(hot * 1.7 * fire * (0.35 + exp(-8.0 * dot(p.xz, p.xz))), 1.0); }
    let u = select(p.x * sign(p.z), -p.z * sign(p.x), abs(p.x) > abs(p.z));
    let light = shine_(p + vec3f(0.0, 0.70, 0.0), -n);
    let fibre = 0.88 + 0.16 * noise(vec2f(u * 60.0 + l.look.z, p.y * 11.0)) + 0.10 * noise(vec2f(u * 13.0, p.y * 70.0 + l.look.z));
    var paper = tint * (0.17 + 0.255 * light) * fibre * fire + hot * wick(o, d, 0.20) * 0.95 * fire * f32(!above);
    paper = mix(paper, paper * vec3f(0.42, 0.10, 0.07), 0.85 * motif(vec2f(u, p.y * 0.77), fract(l.look.y * 37.0)) * f32(!above));
    let frame = max(max(smoothstep(0.445, 0.455, abs(u)), smoothstep(0.592, 0.600, abs(p.y))), smoothstep(0.011, 0.005, abs(p.y - 0.36)));
    paper = mix(paper, vec3f(0.085, 0.034, 0.014) * (0.5 + 1.6 * fire * tint), frame * 0.93);
    return vec4f(paper, 1.0);
  }
  if (kind == 1u) { // a round one with ribs
    let r = vec3f(0.53, 0.66, 0.53);
    let q = (o - vec3f(0.0, 0.74, 0.0)) / r;
    let e = d / r;
    let a = dot(e, e); let b = dot(q, e); let k = b * b - a * (dot(q, q) - 1.0);
    if (k < 0.0) { return c; }
    let near = (-b - sqrt(k)) / a;
    if (near < 0.0 || near > wood.w) { return c; }
    let s = q + e * near;
    let p = s * r;
    let n = normalize(s / r);
    if (abs(p.y) > 0.545) { return vec4f(vec3f(0.030, 0.018, 0.014) + tint * 0.06 * fire * max(n.y, 0.0) + tint * 0.10 * fire * smoothstep(0.57, 0.545, abs(p.y)), 1.0); }
    let rib = abs(fract(p.y * 8.5) - 0.5) * 2.0;
    let light = shine_(p + vec3f(0.0, 0.74, 0.0), -n);
    let around = atan2(p.z, p.x);
    var paper = tint * (0.19 + 0.23 * light) * (0.72 + 0.34 * smoothstep(0.0, 0.55, rib)) * (0.93 + 0.12 * noise(vec2f(around * 22.0, p.y * 40.0)));
    paper *= 0.62 + 0.38 * smoothstep(0.0, 0.65, -dot(n, normalize(d)));
    paper = paper * fire + hot * wick(o, d, 0.22) * 0.90 * fire;
    let band = smoothstep(0.395, 0.405, abs(p.y));
    paper = mix(paper, paper * vec3f(0.85, 0.16, 0.10), 0.8 * band);
    return vec4f(paper, 1.0);
  }
  // A lotus: two rings of leaves around the flame, on a round leaf.
  let toCenter = vec3f(0.0, 0.40, 0.0) - o;
  let d2 = dot(d, d);
  let mid = dot(toCenter, d) / d2;
  let perp = o + d * mid - vec3f(0.0, 0.40, 0.0);
  let perp2 = dot(perp, perp);
  var got = 1e9;
  let boundR2 = 0.94 * 0.94;
  if (perp2 < boundR2) {
    let unit = sqrt(d2);
    let halfChord = sqrt(boundR2 - perp2) / unit;
    var s = mid - halfChord;
    let end = mid + halfChord;
    for (var k = 0; k < 44; k++) {
      let p = o + d * s;
      let near = min(petal(p, 0.0, 0.92, 0.66, 0.205, 0.10), petal(p, 0.3927, 0.42, 0.66, 0.175, 0.05));
      if (near < 0.004) { got = s; break; }
      s += near / unit;
      if (s > end) { break; }
    }
  }
  if (afloat) {
    let leaf = (0.055 - o.y) / d.y;
    let p = o + d * leaf;
    let rad = length(p.xz);
    if (leaf > 0.0 && leaf < got && rad < 0.60) { c = vec4f((vec3f(0.018, 0.050, 0.030) + tint * 0.20 * fire * exp(-3.0 * rad)) * (0.75 + 0.35 * cos(atan2(p.z, p.x) * 9.0)), 1.0); }
  }
  let lit = hot * wick(o, d, 0.10) * 1.3 * fire;
  if (got > 1e8) { return vec4f(c.rgb + lit * c.a, c.a); }
  let p = o + d * got;
  let outer = petal(p, 0.0, 0.92, 0.66, 0.205, 0.10);
  let inner = petal(p, 0.3927, 0.42, 0.66, 0.175, 0.05);
  let first = outer < inner;
  let part = TAU / 8.0;
  let a = atan2(p.z, p.x) + select(0.3927, 0.0, first);
  let b = a - part * round(a / part);
  let far = length(p - vec3f(0.0, 0.34, 0.0));
  let tip = smoothstep(0.35, 0.80, length(p - vec3f(0.0, 0.08, 0.0)));
  let veins = 0.86 + 0.18 * cos(b * 70.0 / (0.4 + length(p.xz) * 2.0)) * (1.0 - 0.5 * tip);
  let leaf = mix(tint, mix(tint, vec3f(1.0, 0.24, 0.40), 0.45), tip) * (0.14 + 1.05 * exp(-2.7 * far)) * veins * (0.62 + 0.38 * cos(b * 5.0));
  return vec4f(leaf * fire * select(1.25, 0.95, first) + lit * 0.6, 1.0);
}
@fragment fn fsLamp(f: Card) -> @location(0) vec4f {
  let l = lamps[f.which];
  let c = f.posSize.xyz;
  let size = f.posSize.w;
  let uv = (f.at - 0.5) * cfg.view.yz + 0.5 + vec2f(0.0, cfg.view.w);
  let p = uv * vec2f(1.6, 1.0);
  let px = cfg.view.z / cfg.look.z;
  let q = (p - screen(c + vec3f(0.0, 0.62 * size, 0.0))) * LENS * c.z / size; // from the middle, in sizes
  let tint = f.tintFire.rgb;
  let fire = f.tintFire.a;
  let pixel = px * LENS * c.z / size; // a pixel, in sizes
  var body = vec4f(0.0);
  if (pixel > 0.30) { // too small to have a shape
    let w = vec2f(0.50, 0.66) + 0.5 * pixel;
    let a = exp(-dot(q / w, q / w) * 1.2) * min(0.66 / (w.x * w.y), 1.0);
    body = vec4f(tint * 1.25 * fire, 1.0) * a;
  } else if (abs(q.x) < 1.05 && abs(q.y) < 1.15) {
    let o = f.origin;
    let right = f.right;
    let up = f.up;
    let front = f.front;
    var shakes = array<vec2f, 4>(vec2f(0.125, 0.375), vec2f(-0.375, 0.125), vec2f(0.375, -0.125), vec2f(-0.125, -0.375));
    for (var k = 0; k < 4; k++) {
      let shake = shakes[k] * px;
      let ray = vec3f((p.x + shake.x - 0.8) * LENS, (H - p.y - shake.y) * LENS, 1.0);
      let hit = lantern(o, vec3f(dot(ray, right), dot(ray, up), dot(ray, front)), l, tint, fire);
      body += vec4f(hit.rgb * hit.a, hit.a) * 0.25;
    }
    // What is under the water line does not show.
    if (l.life.x < 0.5) { body *= smoothstep(px, -px, p.y - screen(vec3f(c.x, 0.0, c.z - 0.55 * size)).y); }
  }
  let r = length(q * vec2f(1.0, 0.92)) / HALO;
  let halo = tint * fire * (0.075 * exp(-r * 6.5) + 0.018 * exp(-r * 2.2)) * pow(max(1.0 - r, 0.0), 1.5);
  body = vec4f(body.rgb + halo * (1.0 - 0.7 * body.a), body.a);
  let haze = 1.0 - 0.30 * smoothstep(8.0, 60.0, c.z);
  var show = 1.0;
  if (c.z > GATE) { show = 1.0 - gate(vec2f((p.x - 0.8) * LENS * GATE - gateX(), 1.0 - (p.y - H) * LENS * GATE), px * LENS * GATE * 0.7).a; }
  if (cfg.step.w > 0.5) { show *= smoothstep(-0.002, 0.002, textureSampleLevel(solid, smooth_, uv, 0.0).g); }
  return vec4f(finish(body.rgb * haze, f.at), body.a) * show;
}
`;

export async function makeLanterns(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Lanternes", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("lanterns.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const raster = (name, topology, dstFactor) => device.createRenderPipelineAsync({ label: "lanterns " + name, layout: "auto", primitive: { topology }, vertex: { module: shader, entryPoint: "vs" + name },
    fragment: { module: shader, entryPoint: "fs" + name, targets: [{ format, blend: { color: { srcFactor: "one", dstFactor }, alpha: { srcFactor: "zero", dstFactor: "one" } } }] } });
  const [carry, touch, sort, ripple, view, cards] = await Promise.all([kernel("carry"), kernel("touch_"), kernel("sort_"), kernel("ripple"), raster("View", "triangle-list", "one"), raster("Lamp", "triangle-strip", "one-minus-src-alpha")]);

  const buffer = (label, size, usage) => device.createBuffer({ label: "lanterns " + label, size, usage: usage | GPUBufferUsage.COPY_DST });
  const data = new Float32Array(16 + (HANDS + TAPS + 8) * 4);
  const params = buffer("params", data.byteLength, GPUBufferUsage.UNIFORM), order = buffer("order", SLOTS * 4, GPUBufferUsage.STORAGE);
  const drawLamps = buffer("drawLamps", SLOTS * 32, GPUBufferUsage.STORAGE);
  const lamps = [0, 1].map(i => buffer("lamps " + i, SLOTS * FLOATS * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC));
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  const newWorld = () => ({ seed: 20261224, time: 0, rise: 3, fish: 2, last: [] });
  let world = null, waters = null, columns = 0, nowLamps = 0, nowWater = 0, late = 0, wipe = false, enabled = false, kindSeen = -1, sizeSeen = 0, count = 0, inputs = null;
  const random = () => { world.seed = world.seed * 16807 % 2147483647; return world.seed / 2147483647; };
  const ground = (x, y) => { const z = 1 / (LENS * Math.max(y - H, .02)); return [(x - .8) * LENS * z, z]; };

  function crowd(kind, size, seen) {
    const all = new Float32Array(SLOTS * FLOATS), stride = 47; // places spread evenly whatever the number shown
    for (let i = 0; i < SLOTS; i++) {
      const luck = (i * .618034 + .13) % 1, z = 1.62 * Math.exp(2.75 * luck), x = (((i * stride % SLOTS) + random()) / SLOTS * 2 - 1) * .8 * seen * LENS * z;
      const own = kind ? kind - 1 : [0, 1, 0, 2, 0, 1, 2, 0][Math.floor(random() * 8)];
      all.set([x, 0, z, size * (.92 + .16 * random()), .06, 0, 0, 0, 0, 0, 0, 0, own, random(), Math.floor(random() * 4096), random() * 6.28, 0, 9, z, 1, random() * 50, 0, 0, 0], i * FLOATS);
    }
    device.queue.writeBuffer(lamps[nowLamps], 0, all);
  }
  // Touches of this image, and what the fingers do to the water.
  function fingers(config, taps, hands, steps) {
    const held = [];
    if (config.drawing) held.push({ id: "mouse", from: config.brushStart ?? config.brush, to: config.brush });
    (config.contacts ?? []).forEach((c, i) => { if (!c.released) held.push({ id: c.id ?? i, from: c.start ?? c.end, to: c.end }); });
    const next = [];
    for (const { id, from, to } of held) {
      const old = world.last.find(f => f.id === id), at = old ? [old.x, old.y] : from, way = Math.hypot((to[0] - at[0]) * 1.6, to[1] - at[1]);
      for (const t of copies(config.symmetry)) {
        const q = t ? mapPoint(to, t) : to;
        if (!old) taps.push([...(p => [p[0] * 1.6, p[1]])(t ? mapPoint(from, t) : from), 1, Math.floor(random() * 1e6)]);
        if (q[1] > H + .02 && way > 0) { const [x, z] = ground(q[0] * 1.6, q[1]); hands.push([x, z, Math.min(way * 60 / steps, 1.4) * 1.5, .05 + .018 * z]); }
      }
      next.push({ id, x: to[0], y: to[1] });
    }
    world.last = next;
  }
  function update(pass, velocityView, solidView, config, dt, reset, canvas, palette, solidActive) {
    const was = enabled;
    enabled = config.mode === 16 && config.combLava === 3;
    if (!enabled) return;
    const aspect = canvas.width / canvas.height, seen = [Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect)], shift = config.tunnel ? (1 - seen[1]) / 2 : 0;
    const kind = config.lampKind ?? 0, size = .27 * (config.lampSize ?? 1) * Math.min(1, .45 + .75 * seen[0]), wanted = config.quality === "eco" ? 512 : 768;
    inputs = { solidView, velocityView };
    count = Math.max(1, Math.min(SLOTS, Math.round(config.lampCount ?? 64)));
    let again = reset || !was || !world || kind !== kindSeen || Math.abs(size - sizeSeen) > .0005;
    kindSeen = kind; sizeSeen = size;
    if (wanted !== columns) {
      for (const t of waters ?? []) t.destroy();
      columns = wanted; again = true;
      waters = [0, 1].map(i => device.createTexture({ label: "lanterns ripples " + i, size: [columns, columns * 5 / 8], format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST }));
    }
    if (again) { world = newWorld(); late = 0; wipe = true; crowd(kind, size, seen[0]); }
    late += dt;
    const steps = again ? 0 : Math.min(3, Math.floor(late * 60 + 1e-3));
    if (!again) late = steps === 3 ? 0 : Math.max(0, late - steps / 60);
    const taps = [], hands = [];
    if (steps) fingers(config, taps, hands, steps); else if (!config.drawing && !config.contacts?.length) world.last = [];
    const rate = config.lampRise ?? 1;
    for (let i = 0; i < steps; i++) {
      world.time += 1 / 60;
      if (world.time > world.rise) { // one leaves by itself
        world.rise = world.time + (5 + 8 * random()) / Math.max(rate, .05);
        if (rate > 0) taps.push([.8 + 1.4 * (random() - .5) * seen[0], H + .06 + .34 * random(), 2, Math.floor(random() * 1e6)]);
      }
      if (world.time > world.fish) { // a fish touches the surface
        world.fish = world.time + 2.5 + 5 * random();
        const [x, z] = ground(.8 + 1.4 * (random() - .5) * seen[0], H + .20 + .45 * random());
        hands.push([x, z, 7 / steps, .05]);
      }
    }
    data.fill(0);
    data.set([(world.time + late) % 3600, 1 / 60, count, solidActive ? 1 : 0, aspect, ...seen, shift, config.exposure ?? 1, config.saturation ?? 1, canvas.height, (config.palette ?? "scene") === "scene" ? 1 : 0,
      config.lampDrift ?? 1, config.lampWaves ?? 1, size / .27, late]);
    hands.slice(-HANDS).forEach((h, i) => data.set(h, 16 + i * 4));
    taps.slice(0, TAPS).forEach((t, i) => data.set(t, 16 + (HANDS + i) * 4));
    data.set(palette.subarray(0, 32), 16 + (HANDS + TAPS) * 4);
    device.queue.writeBuffer(params, 0, data);
    const run = (pipeline, entries, x, y = 1) => { pass.setPipeline(pipeline); pass.setBindGroup(0, bind(pipeline, entries)); pass.dispatchWorkgroups(x, y); };
    const swap = () => { const pair = [[2, lamps[nowLamps]], [3, lamps[1 - nowLamps]]]; nowLamps = 1 - nowLamps; return pair; };
    if (taps.length) run(touch, [[0, params], ...swap()], SLOTS / 16);
    for (let i = 0; i < (again ? 150 : steps); i++) { // a new crowd finds its places first
      run(carry, [[0, params], [1, sampler], ...swap(), [4, velocityView], [5, waters[nowWater].createView()]], SLOTS / 16);
      if (again) continue;
      run(ripple, [[0, params], [2, lamps[nowLamps]], [5, waters[nowWater].createView()], [6, waters[1 - nowWater].createView()]], Math.ceil(columns / 8), Math.ceil(columns * 5 / 64));
      nowWater = 1 - nowWater;
    }
    run(sort, [[0, params], [2, lamps[nowLamps]], [7, order], [10, drawLamps]], SLOTS / 16);
  }
  function prepareDraw(encoder) {
    if (!enabled || !wipe) return;
    for (const t of waters) encoder.beginRenderPass({ colorAttachments: [{ view: t.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }] }).end();
    wipe = false;
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(view);
    pass.setBindGroup(0, bind(view, [[0, params], [1, sampler], [4, inputs.velocityView], [5, waters[nowWater].createView()], [9, inputs.solidView], [11, drawLamps]]));
    pass.draw(3);
    pass.setPipeline(cards);
    pass.setBindGroup(0, bind(cards, [[0, params], [1, sampler], [2, lamps[nowLamps]], [8, order], [9, inputs.solidView]]));
    pass.draw(4, count);
  }
  const keep = () => enabled && world ? { gpu: [[lamps[nowLamps], SLOTS * FLOATS * 4], waters[nowWater]], get memo() { return { nowLamps, nowWater, late, world: structuredClone(world) }; } } : null;
  function recall(memo) { ({ nowLamps, nowWater, late } = memo); world = structuredClone(memo.world); wipe = false; }
  return { update, prepareDraw, draw, isActive: () => enabled, keep, recall };
}
