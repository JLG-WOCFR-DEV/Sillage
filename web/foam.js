// Soap bubbles (view "Film nacré", drawing "Mousse de bulles"). Each bubble drifts with the fluid, is pushed back by
// the bubbles it overlaps and holds on to the ones it touches (Durian's bubble model). The picture gives each pixel
// to the bubble with the smallest power distance: two bubbles in contact then share a straight wall, as in real foam.
// With "Bombe de bain" the bubbles float on the bath of bomb.js, and the bath bombs give birth to them.
import { BOMBS } from "./bomb.js";

const shaderCode = `
struct Params {
  step: vec4f, // seconds of one substep, time, bubbles, start again (0/1)
  view: vec4f, // canvas size, part of the domain seen
  look: vec4f, // exposure, saturation, iridescence, thickness of the film in nm
  more: vec4f, // palette phase, tunnel shift, size of the bubbles, solidActive
  hover: vec4f, // where the pointer rests, its strength, bath of the bombs (0/1)
  strokes: array<vec4f, 5>, // what the fingers swept since the last picture; a start below -5 means none
  colors: array<vec4f, 8>,
}
struct Bubble {
  at: vec2f, // in heights of the domain
  r: f32,
  goal: f32,
  age: f32,
  life: f32,
  gone: f32, // seconds since it burst, below 0 while it lives
  seed: f32,
  births: f32,
  burst: f32, // its radius when it burst
  rest: f32, // how long it stays away
  spare: f32,
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var<storage, read> bubbles: array<Bubble>;
@group(0) @binding(2) var<storage, read_write> after: array<Bubble>;
@group(0) @binding(3) var<storage, read_write> heads: array<atomic<i32>, ${32 * 20}>;
@group(0) @binding(4) var<storage, read_write> nexts: array<i32>;
@group(0) @binding(5) var velocity: texture_2d<f32>;
@group(0) @binding(6) var solid: texture_2d<f32>;
@group(0) @binding(7) var smooth_: sampler;
@group(0) @binding(8) var owner: texture_2d<f32>;
@group(0) @binding(9) var skin: texture_2d<f32>;
@group(0) @binding(10) var borders: texture_2d<f32>;
@group(0) @binding(11) var dye: texture_2d<f32>;
@group(0) @binding(12) var<storage, read> bombs: array<vec4f, ${BOMBS}>; // position, radius (0: none), fizz
@group(0) @binding(13) var bath: texture_2d<f32>; // the bath of the bombs, and in alpha what stands above the bubbles

const CELLS = vec2i(32, 20);
const CELL = 0.05;
const LARGEST = 0.075;
const TOUCH = 0.86; // bubbles in contact overlap a little: that makes their wall
fn hash(x: u32) -> f32 {
  var h = x * 0x9e3779b9u;
  h = (h ^ (h >> 15u)) * 0x2c1b3c6du;
  h = (h ^ (h >> 12u)) * 0x297a2d39u;
  return f32((h ^ (h >> 15u)) >> 8u) / 16777216.0;
}
fn cellOf(p: vec2f) -> vec2i { return clamp(vec2i(floor(p / CELL)), vec2i(0), CELLS - 1); }

// Much froth, some bubbles, a few large ones.
fn sizeOf(i: u32) -> f32 {
  let kind = hash(i * 7u + 1u);
  let u = hash(i * 7u + 2u);
  if (kind < 0.62) { return mix(0.0058, 0.0100, u); }
  if (kind < 0.905) { return mix(0.0110, 0.0210, u * u); }
  if (kind < 0.985) { return mix(0.0230, 0.0400, u); }
  return mix(0.0460, LARGEST, u);
}
fn born(i: u32, births: f32, grown: bool) -> Bubble {
  let k = i * 31u + u32(births) * 7919u;
  let goal = sizeOf(i) * cfg.more.z;
  let life = mix(35.0, 110.0, hash(k + 3u)) * mix(1.0, 0.45, smoothstep(0.01, 0.05, sizeOf(i)));
  var b: Bubble;
  b.at = vec2f(hash(k + 4u) * 1.6, hash(k + 5u));
  b.goal = goal;
  b.r = select(0.001, goal, grown);
  b.life = life;
  b.age = select(0.0, life * 0.9 * hash(k + 6u), grown);
  b.gone = -1.0;
  b.seed = hash(k + 8u);
  b.births = births;
  b.rest = mix(1.5, 7.0, hash(k + 9u));
  return b;
}
@compute @workgroup_size(64) fn sow(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(cfg.step.z)) { return; }
  var b = born(id.x, 0.0, true);
  if (cfg.hover.w > 0.5) { b.gone = 1.0; b.burst = 0.0; b.rest = 3.0 + 22.0 * hash(id.x * 3u + 9u); } // the water starts clear
  after[id.x] = b;
}
@compute @workgroup_size(64) fn sweep(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < 640u) { atomicStore(&heads[id.x], -1); }
}
@compute @workgroup_size(64) fn sort(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(cfg.step.z)) { return; }
  let b = bubbles[id.x];
  if (b.gone >= 0.0) { return; }
  let c = cellOf(b.at);
  nexts[id.x] = atomicExchange(&heads[c.y * CELLS.x + c.x], i32(id.x));
}
fn swept(p: vec2f, stroke: vec4f) -> f32 {
  let a = stroke.xy * vec2f(1.6, 1.0);
  let ab = stroke.zw * vec2f(1.6, 1.0) - a;
  return length(p - a - ab * clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-9), 0.0, 1.0));
}
@compute @workgroup_size(64) fn wander(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(cfg.step.z)) { return; }
  let h = cfg.step.x;
  let settling = cfg.step.w > 0.5;
  var b = bubbles[id.x];
  if (b.gone >= 0.0) {
    b.gone += h;
    if (b.gone > b.rest) {
      let still = b;
      b = born(id.x, b.births + 1.0, false);
      if (cfg.hover.w > 0.5) { // from the gas of a bomb, or not at all
        let bomb = bombs[u32(b.at.x * 9973.0) % ${BOMBS}u];
        if (bomb.z > 0.0) {
          let a = b.at.y * 6.2831853;
          b.at = bomb.xy + (bomb.z * (1.05 + 0.5 * b.seed) + 0.6 * b.goal) * vec2f(cos(a), sin(a));
          b.life *= 0.45;
        } else {
          b = still;
          b.births += 1.0; // draws another bomb next time
          b.rest = b.gone + 0.6;
        }
      }
    }
    after[id.x] = b;
    return;
  }
  b.goal = sizeOf(id.x) * cfg.more.z;
  b.r += (b.goal - b.r) * (1.0 - exp(-h * 1.3));

  // Bubbles that overlap push each other away, small ones give way. The sum is in whole numbers: its order does not count.
  var push = vec2i(0);
  let reach = 1.4 * (b.r + LARGEST * cfg.more.z);
  let first = cellOf(b.at - reach);
  let last = cellOf(b.at + reach);
  for (var y = first.y; y <= last.y; y++) {
    for (var x = first.x; x <= last.x; x++) {
      var j = atomicLoad(&heads[y * CELLS.x + x]);
      for (var guard = 0; j >= 0 && guard < 4096; guard++) {
        if (u32(j) != id.x) {
          let o = bubbles[j];
          let away = b.at - o.at;
          let d = max(length(away), 1e-5);
          let gap = d - TOUCH * (b.r + o.r);
          let near = 0.6 * min(b.r, o.r) + 0.002;
          if (gap < near) {
            let give = o.r * o.r / (b.r * b.r + o.r * o.r);
            // Beyond contact, the water between them draws them together.
            let hold = -0.10 * max(gap, 0.0) * (1.0 - gap / near);
            push += vec2i(round(away / d * give * (max(-gap, 0.0) + hold) * 1e7));
          }
        }
        j = nexts[j];
      }
    }
  }
  var shift = vec2f(push) / 1e7 * min(h * 70.0, 0.34);
  let most = 0.4 * b.r + 0.002;
  shift *= min(1.0, most / max(length(shift), 1e-9));
  if (!settling) {
    let uv = b.at / vec2f(1.6, 1.0);
    shift += h * textureSampleLevel(velocity, smooth_, uv, 0.0).xy / 200.0;
    if (cfg.hover.z > 0.0) {
      let away = b.at - cfg.hover.xy * vec2f(1.6, 1.0);
      let d = max(length(away), 1e-4);
      shift += away / d * h * 0.5 * cfg.hover.z * (1.0 - smoothstep(0.0, 0.055 + b.r, d));
    }
    if (cfg.hover.w > 0.5) { // the upwelling pushes the bubbles off the balls
      for (var k = 0; k < ${BOMBS}; k++) {
        let bomb = bombs[k];
        if (bomb.z <= 0.0) { continue; }
        let away = b.at - bomb.xy;
        let d = max(length(away), 1e-4);
        shift += away / d * (h * 0.05 * bomb.w * exp(-max(d - bomb.z, 0.0) * 9.0) + max(bomb.z * 1.04 + b.r * 0.8 - d, 0.0) * min(h * 30.0, 0.5));
      }
    }
    if (cfg.more.w > 0.5) {
      let e = 0.006;
      let inside = b.r - textureSampleLevel(solid, smooth_, uv, 0.0).g;
      let slope = vec2f(textureSampleLevel(solid, smooth_, uv + vec2f(e / 1.6, 0.0), 0.0).g - textureSampleLevel(solid, smooth_, uv - vec2f(e / 1.6, 0.0), 0.0).g,
        textureSampleLevel(solid, smooth_, uv + vec2f(0.0, e), 0.0).g - textureSampleLevel(solid, smooth_, uv - vec2f(0.0, e), 0.0).g);
      if (inside > 0.0) { shift += slope / max(length(slope), 1e-6) * inside * min(h * 60.0, 0.5); }
    }
    b.age += h;
    var hit = b.age > b.life;
    for (var k = 0; k < 5; k++) {
      let stroke = cfg.strokes[k];
      if (stroke.x > -5.0) { hit = hit || swept(b.at, stroke) < b.r * 0.92 + 0.008; }
    }
    if (hit) { b.gone = 0.0; b.burst = b.r; }
  }
  b.at = clamp(b.at + shift, vec2f(0.0), vec2f(1.6, 1.0));
  after[id.x] = b;
}

// Where a point of the domain (in heights) lands on the canvas.
fn onScreen(p: vec2f) -> vec4f {
  let uv = p / vec2f(1.6, 1.0);
  return vec4f(((uv - 0.5 - vec2f(0.0, cfg.more.y)) / cfg.view.zw) * vec2f(2.0, -2.0), 0.0, 1.0);
}
fn pixel() -> f32 { return cfg.view.w / cfg.view.y; }
fn corner(k: u32) -> vec2f { return vec2f(f32(k & 1u), f32((k >> 1u) & 1u)) * 2.0 - 1.0; }
struct Disc {
  @builtin(position) clipPos: vec4f,
  @location(0) rel: vec2f,
  @location(1) @interpolate(flat) i: u32,
}
@vertex fn vsOwner(@builtin(vertex_index) k: u32, @builtin(instance_index) i: u32) -> Disc {
  let b = bubbles[i];
  let q = corner(k) * (b.r + 2.0 * pixel());
  return Disc(select(onScreen(b.at + q), vec4f(-9.0, -9.0, 0.0, 1.0), b.gone >= 0.0), q, i);
}
struct Owned { @location(0) owner: vec4f, @location(1) skin: vec4f, @builtin(frag_depth) depth: f32 }
@fragment fn fsOwner(v: Disc) -> Owned {
  let b = bubbles[v.i];
  let d = length(v.rel);
  if (d > b.r + 1.5 * pixel()) { discard; }
  let old = clamp(b.age / b.life, 0.0, 1.0);
  return Owned(vec4f(v.rel, b.r, 1.0), vec4f(old, b.seed, b.births, 0.0), clamp(0.5 + 40.0 * (d * d - b.r * b.r), 0.0, 1.0));
}
@vertex fn vsBorder(@builtin(vertex_index) k: u32, @builtin(instance_index) i: u32) -> Disc {
  let b = bubbles[i];
  let q = corner(k) * (b.r * 1.12 + 7.0 * wall());
  return Disc(select(onScreen(b.at + q), vec4f(-9.0, -9.0, 0.0, 1.0), b.gone >= 0.0), q, i);
}
fn wall() -> f32 { return max(0.0011, 0.9 * pixel()); }
// Adds exp(-distance to the wall with this bubble): the sum rounds the corners where three walls meet.
@fragment fn fsBorder(v: Disc) -> @location(0) vec4f {
  let mine = textureLoad(owner, vec2i(v.clipPos.xy), 0);
  let b = bubbles[v.i];
  let between = v.rel - mine.xy; // from the centre of this bubble to the centre of the owner
  let d = length(between);
  if (mine.a < 0.5 || d < 1e-4) { discard; }
  let far = ((dot(v.rel, v.rel) - b.r * b.r) - (dot(mine.xy, mine.xy) - mine.z * mine.z)) / (2.0 * d);
  return vec4f(exp(-max(far, 0.0) / wall()), 0.0, 0.0, 0.0);
}

struct Seen { @builtin(position) clipPos: vec4f, @location(0) uv: vec2f }
@vertex fn vsBath(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) * cfg.view.zw + 0.5 + vec2f(0.0, cfg.more.y));
}
fn tint(at: f32) -> vec3f {
  let u = fract(at + cfg.more.x) * 8.0;
  let i = u32(u);
  return mix(cfg.colors[i].rgb, cfg.colors[(i + 1u) % 8u].rgb, fract(u));
}
fn wave(p: vec2f, t: f32) -> f32 { return sin(p.x + 1.3 * sin(p.y * 1.1 + t)) + sin(p.y * 1.4 + 1.7 * sin(p.x * 0.8 - t * 0.7)); }
// The room around the bath: a tall window, a warm lamp, soft walls.
fn room(d: vec3f) -> vec3f {
  let q = d.xy / (0.35 + max(d.z, 0.0));
  // Three tall panes with an arched top, curtains on the sides.
  let w = (q - vec2f(-0.72, -0.86)) / vec2f(0.46, 0.62);
  let arch = 1.0 - smoothstep(0.86, 1.0, length(vec2f(w.x, min(w.y + 0.35, 0.0) * 1.55)));
  let bars = smoothstep(0.02, 0.07, abs(abs(w.x) - 0.36));
  let pane = arch * smoothstep(1.0, 0.86, w.y) * bars * (0.55 + 0.45 * smoothstep(0.9, -0.9, w.y));
  let lamp = exp(-dot(q - vec2f(1.05, 0.55), q - vec2f(1.05, 0.55)) * 9.0);
  let walls = mix(vec3f(0.80, 0.92, 1.10), vec3f(1.15, 0.95, 0.85), 0.5 + 0.5 * d.x) * (0.40 + 0.60 * smoothstep(0.9, -0.9, d.y));
  return walls + pane * vec3f(3.6, 4.0, 4.5) + lamp * vec3f(2.6, 1.8, 1.1);
}
// Light sent back by a film of soap: the two faces interfere. Thick films lose their colours, very thin ones turn black.
fn soap(nm: f32, slant: f32) -> vec3f {
  let path = 2.0 * 1.33 * nm * sqrt(1.0 - (1.0 - slant * slant) / 1.77);
  let turn = 6.2831853 * path / vec3f(640.0, 535.0, 445.0);
  let clear = exp(-path * path / vec3f(3.4e6, 2.7e6, 2.1e6));
  return 0.5 - 0.5 * cos(turn) * clear;
}
@fragment fn fsBath(v: Seen) -> @location(0) vec4f {
  let px = vec2i(v.clipPos.xy);
  let mine = textureLoad(owner, px, 0);
  let film = textureLoad(skin, px, 0);
  let sum = textureLoad(borders, px, 0).x;
  let r = max(mine.z, 1e-4);
  let d = length(mine.xy);
  let k = wall();
  let edge = exp(-max(r - d, 0.0) / k);
  let rim = -k * log(clamp(sum + edge, 1e-6, 1.0)); // distance to the nearest wall, corners rounded
  let t = cfg.step.y;
  let p = v.uv * vec2f(1.6, 1.0);

  // Water of the bath, with the ink painted in it.
  let ink = 1.0 - exp(-0.9 * max(textureSampleLevel(dye, smooth_, v.uv, 0.0).x, 0.0));
  let ripple = wave(p * 9.0, t * 0.35) + 0.5 * wave(p.yx * 17.0, t * 0.5);
  let net = pow(max(1.0 - abs(ripple) * 0.55, 0.0), 5.0);
  let deep = mix(tint(0.27), tint(0.47), clamp(0.45 + 0.12 * wave(p * 2.6, t * 0.12) + 0.25 * (0.5 - p.y), 0.0, 1.0));
  var water = deep * (0.42 + 0.40 * net) + mix(tint(0.40), tint(0.52), ink) * ink * (0.38 + 0.25 * net);
  let given = cfg.hover.w > 0.5;
  if (given) { water = textureLoad(bath, px, 0).rgb; }
  // The foam floats above the bottom of the bath: its shadow falls beside it.
  var shade = 0.0;
  let spin = 6.2831853 * fract(52.9829189 * fract(dot(v.clipPos.xy, vec2f(0.06711056, 0.00583715))));
  for (var i = 0; i < 12; i++) {
    let a = spin + f32(i) * 2.39996;
    let o = vec2f(0.0085, 0.0115) + 0.0100 * sqrt((f32(i) + 0.5) / 12.0) * vec2f(cos(a), sin(a));
    shade += textureLoad(owner, clamp(px - vec2i(o / pixel()), vec2i(0), vec2i(cfg.view.xy) - 1), 0).a / 12.0;
  }
  let shadow = select(0.55, 0.30, given) * shade;
  var col = water * (1.0 - shadow);

  if (mine.a > 0.5) {
    let q = mine.xy / r;
    let up = sqrt(max(1.0 - min(dot(q, q), 0.985), 0.0));
    let n = vec3f(q, up);
    let small = smoothstep(0.020, 0.006, r);
    // The film drains with age: colours pass, then it turns silver, then black, and it bursts.
    let own = p - mine.xy;
    let curl = wave(q * 2.2 + film.y * 40.0 + 0.6 * vec2f(sin(t * 0.21 + film.y * 9.0), cos(t * 0.17)), t * 0.25 + film.y * 30.0);
    let drained = 1.0 - smoothstep(0.15, 1.0, film.x);
    let nm = cfg.look.w * (0.12 + 1.25 * drained) * (0.62 + 0.55 * film.y) * (1.0 + 0.16 * curl + 0.35 * dot(q, q));
    let colour = mix(vec3f(0.5), 0.12 + 0.88 * soap(max(nm, 0.0), up), cfg.look.z);
    let grazing = 0.04 + 0.96 * pow(1.0 - up, 2.2);
    let front = reflect(vec3f(0.0, 0.0, -1.0), n);
    let back = reflect(vec3f(0.0, 0.0, -1.0), vec3f(-q * 0.82, sqrt(max(1.0 - 0.67 * dot(q, q), 0.0))));
    let shine = (room(front) + 0.55 * room(back)) * colour * (0.15 + 1.5 * grazing);
    // Froth under the film: many tiny bubbles send the light back white.
    let froth = small * (0.62 + 0.25 * film.y) * (0.7 + 0.3 * dot(n, normalize(vec3f(-0.5, -0.6, 0.6))));
    // The bubble gathers the light of the window at its foot, on the far side.
    let foot = smoothstep(0.35, 0.95, dot(q, vec2f(0.62, 0.78))) * (1.0 - smoothstep(0.90, 1.0, d / r));
    col = mix(water * (0.80 - 0.35 * smoothstep(0.5, 1.0, d / r) + 0.9 * foot) + deep * 0.25 * foot, vec3f(1.05, 1.08, 1.14), froth) + shine;
    // The walls: water held between the bubbles, dark on one side and bright on the other.
    let line = 1.0 - smoothstep(0.4 * k, 3.2 * k, rim);
    let lit = 0.5 + 0.5 * dot(q, normalize(vec2f(0.5, 0.65)));
    col = mix(col, vec3f(0.55, 0.66, 0.82) * (0.18 + 1.25 * lit * lit), line * 0.78);
    let cover = 1.0 - smoothstep(-0.75, 0.75, (d - r) / pixel());
    col = mix(water * (1.0 - shadow), col, cover);
  }
  if (given) { let bomb = textureLoad(bath, px, 0); col = mix(col, bomb.rgb, bomb.a); }
  if (cfg.more.w > 0.5) { col *= smoothstep(-0.002, 0.002, textureSampleLevel(solid, smooth_, v.uv, 0.0).g); }
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(max(mix(vec3f(luma), col, cfg.look.y) * cfg.look.x, vec3f(0.0)), 0.0);
}
// What a burst leaves: a crown of droplets that flies off and fades.
@vertex fn vsSpray(@builtin(vertex_index) k: u32, @builtin(instance_index) i: u32) -> Disc {
  let b = bubbles[i];
  let q = corner(k) * 1.8;
  return Disc(select(onScreen(b.at + q * b.burst), vec4f(-9.0, -9.0, 0.0, 1.0), b.gone < 0.0 || b.gone > 0.4 || b.burst < 0.004), q, i);
}
@fragment fn fsSpray(v: Disc) -> @location(0) vec4f {
  let b = bubbles[v.i];
  let t = b.gone / 0.4;
  let count = floor(clamp(b.burst * 420.0, 7.0, 26.0));
  let a = atan2(v.rel.y, v.rel.x) / 6.2831853 * count + b.seed * count;
  let id = u32(floor(a + count) % count) + v.i * 64u;
  let out_ = 0.78 + 0.18 * hash(id + 7u) + (0.25 + 0.5 * hash(id + 5u)) * (1.0 - (1.0 - t) * (1.0 - t));
  let angle = (floor(a) + 0.5 + 0.8 * (hash(id + 9u) - 0.5) - b.seed * count) / count * 6.2831853;
  let size = max((0.012 + 0.045 * hash(id + 2u)) * (1.0 - 0.6 * t), 1.1 * pixel() / b.burst);
  let off = (v.rel - out_ * vec2f(cos(angle), sin(angle))) / size;
  let ring = exp(-pow((length(v.rel) - 0.95 - 0.12 * t) / 0.03, 2.0)) * exp(-t * 14.0);
  return vec4f(vec3f(0.85, 0.93, 1.0) * (1.5 * exp(-dot(off, off)) + 0.5 * ring) * (1.0 - t) * cfg.look.x, 0.0);
}
`;

const most = 9000;
const bytes = 48;

export async function makeFoam(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Mousse", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("foam.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const add = { srcFactor: "one", dstFactor: "one" };
  const scene = [{ format, blend: { color: add, alpha: add } }];
  const picture = (label, vs, fs, targets, more = {}) => device.createRenderPipelineAsync({ label, layout: "auto",
    vertex: { module: shader, entryPoint: vs }, fragment: { module: shader, entryPoint: fs, targets }, ...more });
  const strip = { primitive: { topology: "triangle-strip" } };
  const [sow, sweep, sort, wander, ownerPipe, borderPipe, bathPipe, sprayPipe] = await Promise.all([
    kernel("sow"), kernel("sweep"), kernel("sort"), kernel("wander"),
    picture("bubbles", "vsOwner", "fsOwner", [{ format: "rgba16float" }, { format: "rgba16float" }],
      { ...strip, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" } }),
    picture("walls", "vsBorder", "fsBorder", [{ format: "r16float", blend: { color: add, alpha: add } }], strip),
    picture("bath", "vsBath", "fsBath", scene), picture("spray", "vsSpray", "fsSpray", scene, strip)]);

  const data = new Float32Array(72);
  const params = device.createBuffer({ label: "foam params", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  let stores = null, heads = null, nexts = null, current = 0, count = 0, enabled = false, inputs = null, maps = null, bathing = false;
  // Stand-ins when no bath bomb is there.
  const noBombs = device.createBuffer({ label: "no bombs", size: BOMBS * 16, usage: GPUBufferUsage.STORAGE });
  const noBath = device.createTexture({ label: "no bath", size: [1, 1], format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING }).createView();

  function strokesOf(config) {
    const none = [-9, 0, 0, 0], swept = [];
    if (config.drawing) swept.push([...(config.brushStart ?? config.brush), config.brush[0], config.brush[1]]);
    for (const c of config.contacts ?? []) if (!c.released) swept.push([...(c.start ?? c.end), ...c.end]);
    return Array.from({ length: 5 }, (_, i) => swept[i] ? [swept[i][0], swept[i][1], swept[i].at(-2), swept[i].at(-1)] : none).flat();
  }

  function update(pass, velocityView, dyeView, solidView, bombs, config, dt, time, reset, canvas, colors, solidActive) {
    enabled = config.mode === 5 && (config.filmFoam === 1 || config.filmFoam === 2);
    if (!enabled) { count = 0; return; }
    const size = config.foamSize ?? 1;
    // Smaller bubbles: more of them, for the same share of the bath.
    const wanted = Math.min(most, Math.round((config.quality === "eco" ? 1500 : 2300) * (bombs ? .2 : 1) * (config.foamCover ?? 1) / (size * size)));
    const again = reset || wanted !== count || !!bombs !== bathing;
    count = wanted; bathing = !!bombs;
    if (!stores) {
      const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
      stores = [0, 1].map(i => device.createBuffer({ label: "foam bubbles " + i, size: most * bytes, usage }));
      heads = device.createBuffer({ label: "foam heads", size: 32 * 20 * 4, usage });
      nexts = device.createBuffer({ label: "foam nexts", size: most * 4, usage });
    }
    const steps = again ? 60 : dt > 0 ? Math.max(1, Math.ceil(dt * 230)) : 0;
    const aspect = canvas.width / canvas.height, seen = [Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect)];
    data.set([again ? 1 / 240 : steps ? dt / steps : 0, time, count, again ? 1 : 0, canvas.width, canvas.height, ...seen,
      config.exposure ?? 1, config.saturation ?? 1, config.film ?? 1, config.filmThickness ?? 480,
      (config.phase ?? 0) / 360, config.tunnel ? (1 - seen[1]) / 2 : 0, size, solidActive ? 1 : 0,
      ...(config._finger ?? [0, 0]), config._finger && !config.drawing ? 1 : 0, bathing ? 1 : 0, ...strokesOf(config)]);
    data.set(colors, 40);
    device.queue.writeBuffer(params, 0, data);
    const run = (pipeline, entries, n) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind(pipeline, entries));
      pass.dispatchWorkgroups(Math.ceil(n / 64));
    };
    if (again) run(sow, [[0, params], [2, stores[current]]], count);
    for (let i = 0; i < steps; i++) {
      run(sweep, [[3, heads]], 640);
      run(sort, [[0, params], [1, stores[current]], [3, heads], [4, nexts]], count);
      run(wander, [[0, params], [1, stores[current]], [2, stores[1 - current]], [3, heads], [4, nexts], [5, velocityView], [6, solidView], [7, sampler], [12, bombs ?? noBombs]], count);
      current = 1 - current;
    }
    inputs = { dyeView, solidView };
  }

  // Which bubble owns each pixel, then how far its walls are.
  function prepareDraw(encoder, size, timestampWrites) {
    if (!enabled) {
      if (maps) { for (const { texture } of Object.values(maps)) texture.destroy(); maps = null; }
      return false;
    }
    if (maps?.owner.texture.width !== size[0] || maps.owner.texture.height !== size[1]) {
      if (maps) for (const { texture } of Object.values(maps)) texture.destroy();
      maps = Object.fromEntries(Object.entries({ owner: "rgba16float", skin: "rgba16float", borders: "r16float", depth: "depth32float" }).map(([name, format]) => {
        const texture = device.createTexture({ label: "foam " + name, size, format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
        return [name, { texture, view: texture.createView() }];
      }));
    }
    const onto = ({ view }) => ({ view, clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" });
    let pass = encoder.beginRenderPass({ colorAttachments: [onto(maps.owner), onto(maps.skin)],
      depthStencilAttachment: { view: maps.depth.view, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" },
      ...(timestampWrites ? { timestampWrites } : {}) });
    pass.setPipeline(ownerPipe);
    pass.setBindGroup(0, bind(ownerPipe, [[0, params], [1, stores[current]]]));
    pass.draw(4, count);
    pass.end();
    pass = encoder.beginRenderPass({ colorAttachments: [onto(maps.borders)] });
    pass.setPipeline(borderPipe);
    pass.setBindGroup(0, bind(borderPipe, [[0, params], [1, stores[current]], [8, maps.owner.view]]));
    pass.draw(4, count);
    pass.end();
    return true;
  }
  function draw(pass, bath) {
    if (!enabled) return;
    pass.setPipeline(bathPipe);
    pass.setBindGroup(0, bind(bathPipe, [[0, params], [6, inputs.solidView], [7, sampler], [8, maps.owner.view], [9, maps.skin.view], [10, maps.borders.view], [11, inputs.dyeView], [13, bath ?? noBath]]));
    pass.draw(3);
    pass.setPipeline(sprayPipe);
    pass.setBindGroup(0, bind(sprayPipe, [[0, params], [1, stores[current]]]));
    pass.draw(4, count);
  }
  const keep = () => enabled && count ? { gpu: [[stores[current], count * bytes]], memo: { current, count, bathing } } : null;
  function recall(memo) { ({ current, count, bathing } = memo); }
  return { update, prepareDraw, draw, isActive: () => enabled, keep, recall };
}
