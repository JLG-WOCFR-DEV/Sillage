// Ink on paper (view "Papier", drawing "Encre de Chine"). Water creeps from fibre to fibre and stops where it is too
// thin to wet the next one. It carries the ink with it, so the ink gathers at the rim, and stays there when it dries.
// A round brush lays the water and the ink: slow it is wide and wet, fast it is thin and dry and shows its bristles.
// "Aquarelle" is the same sheet with glue in it: the water stays where the brush put it, the pigments run into each
// other while it is wet, settle in the hollows of the grain, and flee the salt.
import { copies, mapPoint, hexToRgb } from "./strokes.js";

const STROKES = 128;
const shaderCode = `
struct Params {
  step: vec4f, // dt of one step, time, touches of the brush in this step, solidActive
  view: vec4f, // canvas size, part of the domain seen
  look: vec4f, // exposure, saturation, tunnel shift, how fast the sheet clears
  play: vec4f, // spread in the paper, step count, 1 for watercolour, how fast it is blown dry
}
struct Touch {
  seg: vec4f, // from, to, in heights of the domain
  size: vec4f, // radius at both ends, water, dryness
  ink: vec4f, // what the ink absorbs, kind (0 brush, 1 seal, 2 eraser, 3 salt)
  more: vec4f, // length drawn so far, seed, direction
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var<storage, read> touches: array<Touch, ${STROKES}>;
@group(0) @binding(2) var paper: texture_2d<f32>; // height, water it holds back, how well it conducts across and down
@group(0) @binding(3) var wet: texture_2d<f32>; // water, ink that floats in it
@group(0) @binding(4) var dry: texture_2d<f32>; // ink held by the fibres, salt
@group(0) @binding(5) var out_: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var dryOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var solid: texture_2d<f32>;
@group(0) @binding(8) var smooth_: sampler;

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
// The sheet: long fibres laid in every direction, and a cloudy pulp.
@compute @workgroup_size(8, 8) fn pulp(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / vec2f(size) * ASPECT;
  var fibres = 0.0;
  var along = vec2f(0.0);
  for (var k = 0; k < 7; k++) {
    let a = f32(k) * 0.4488 + 0.3 * sin(f32(k) * 7.0);
    let d = vec2f(cos(a), sin(a));
    let q = vec2f(dot(p, d), dot(p, vec2f(-d.y, d.x))) + f32(k) * 3.7;
    let bent = q.y + 0.010 * noise(q * vec2f(9.0, 5.0));
    let line = 1.0 - abs(2.0 * noise(vec2f(q.x * 11.0, bent * 260.0)) - 1.0);
    let f = pow(line, 5.0) * smoothstep(0.45, 0.8, noise(vec2f(q.x * 6.0, bent * 90.0) + 17.0));
    fibres = max(fibres, f);
    along += f * abs(d);
  }
  let cloud = 0.55 * noise(p * 60.0) + 0.45 * noise(p * 150.0);
  let grain = 0.6 * noise(p * 420.0) + 0.4 * noise(p * 800.0);
  let height = 0.42 * cloud + 0.38 * grain + 0.34 * fibres;
  let hold = 0.10 + 0.32 * cloud + 0.06 * grain - 0.18 * fibres;
  let way = (0.42 + 0.12 * grain) + 0.45 * along;
  if (cfg.play.z > 0.5) {
    let bumps = 0.38 * noise(mat2x2f(116.0, 87.0, -87.0, 116.0) * p) + 0.36 * noise(mat2x2f(110.0, -235.0, 235.0, 110.0) * p + 5.0) + 0.26 * noise(mat2x2f(330.0, 240.0, -240.0, 330.0) * p);
    textureStore(out_, id.xy, vec4f(smoothstep(0.15, 0.85, bumps), 0.52 + 0.30 * noise(p * 45.0) + 0.10 * bumps, vec2f(0.62 + 0.3 * noise(p * 80.0 + 9.0))));
    return;
  }
  textureStore(out_, id.xy, vec4f(height, max(hold, 0.06), min(way, vec2f(1.0))));
}
fn at(p: vec2i) -> vec4f { return textureLoad(wet, clamp(p, vec2i(0), vec2i(textureDimensions(wet)) - 1), 0); }
fn saltAt(p: vec2i) -> f32 { return textureLoad(dry, clamp(p, vec2i(0), vec2i(textureDimensions(dry)) - 1), 0).a; }
fn fibre(p: vec2i) -> vec4f { return textureLoad(paper, clamp(p, vec2i(0), vec2i(textureDimensions(paper)) - 1), 0); }
// What goes from a to b in one pass, below 0 if it comes back. Both sides compute the same number: nothing is lost.
fn passes(a: vec4f, b: vec4f, pa: vec4f, pb: vec4f, way: vec2f, salt: f32) -> vec4f {
  let conducts = sqrt(dot(pa.zw, way) * dot(pb.zw, way));
  let down = a.x > b.x;
  let giver = select(b, a, down);
  let taker = select(a.x, b.x, down);
  let hold = select(pa.y, pb.y, down) / max(cfg.play.x, 0.05);
  let gate = mix(smoothstep(hold, hold * 1.6, giver.x), 1.0, smoothstep(0.02, 0.12, taker));
  let share = 0.14 * (way.x * way.x + way.y * way.y); // half as much to the corners
  let water = share * min(1.0, 0.55 + 0.45 * cfg.play.x) * conducts * gate * (a.x - b.x);
  let load = giver.yzw / max(giver.x, 0.02);
  // The fibres filter the ink: on dry paper the water runs ahead and leaves a pale halo.
  let filtered = mix(0.16, 1.0, smoothstep(0.0, 0.30, taker));
  if (cfg.play.z > 0.5) {
    let both = min(a.x, b.x);
    let runs = share * 0.40 * both * (a.yzw / max(a.x, 0.02) - b.yzw / max(b.x, 0.02));
    let push = clamp(salt, -0.15, 0.15) * 4.0 * share * smoothstep(0.02, 0.15, both);
    return vec4f(water, water * load + runs + push * select(b.yzw, a.yzw, push > 0.0));
  }
  let mixes = share * 0.30 * min(a.x, b.x) * (a.yzw / max(a.x, 0.02) - b.yzw / max(b.x, 0.02));
  return vec4f(water, water * load * filtered + mixes);
}
// Rounds up or down at random to a value 16 bits can hold: always rounding down would make the ink fade.
fn settled(v: vec4f, seed: u32) -> vec4f {
  let grain = exp2(floor(log2(max(v, vec4f(1e-4))))) / 1024.0;
  return max(floor(v / grain + vec4f(hash(seed), hash(seed + 1u), hash(seed + 2u), hash(seed + 3u))) * grain, vec4f(0.0));
}
fn seedOf(id: vec2u) -> u32 { return (id.x * 1973u) ^ (id.y * 92771u) ^ (u32(cfg.play.y) * 26699u); }
@compute @workgroup_size(8, 8) fn creep(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let c = at(p);
  let f = fibre(p);
  var v = c;
  var bare = 0.0;
  let salt = saltAt(p);
  for (var k = 0; k < 9; k++) {
    if (k == 4) { continue; }
    let o = vec2i(k % 3 - 1, k / 3 - 1);
    let n = at(p + o);
    if (c.x + n.x <= 0.0) { continue; }
    bare += f32(n.x < 0.03);
    v -= passes(c, n, f, fibre(p + o), select(vec2f(0.5), abs(vec2f(o)), o.x * o.y == 0), salt - saltAt(p + o));
  }
  // The rim dries first and draws the water, and the ink with it, from the middle: dark edges.
  v.x = max(v.x - min(bare, 4.0) * mix(0.0006, 0.0017, cfg.play.z), 0.0);
  textureStore(out_, id.xy, settled(v, seedOf(id.xy) ^ bitcast<u32>(v.x)));
}
// The seal pressed under a finished drawing: a red square with a wake cut in it.
fn seal(q: vec2f, seed: f32) -> f32 {
  let b = abs(q) - 1.0;
  let worn = noise(q * 9.0 + seed) * 0.6 + noise(q * 26.0) * 0.4;
  let body = 1.0 - smoothstep(-0.05, 0.03, max(b.x, b.y) + 0.10 * (worn - 0.5));
  var cut = 1.0 - smoothstep(0.03, 0.06, abs(max(abs(q.x), abs(q.y)) - 0.80));
  for (var k = 0; k < 3; k++) {
    let y = q.y - (f32(k) - 1.0) * 0.40 - 0.13 * sin(q.x * 5.2 + f32(k) * 0.9);
    cut = max(cut, (1.0 - smoothstep(0.06, 0.10, abs(y))) * (1.0 - smoothstep(0.56, 0.62, abs(q.x))));
  }
  return body * (1.0 - cut) * smoothstep(0.10, 0.28, worn);
}
@compute @workgroup_size(8, 8) fn touch(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let h = cfg.step.x;
  let p = (vec2f(id.xy) + 0.5) / vec2f(size) * ASPECT;
  var c = textureLoad(wet, id.xy, 0);
  var d = textureLoad(dry, id.xy, 0);
  let sheet = textureLoad(paper, id.xy, 0);
  for (var k = 0u; k < u32(cfg.step.z); k++) {
    let s = touches[k];
    let ab = s.seg.zw - s.seg.xy;
    let most = max(s.size.x, s.size.y) * 1.3 + 0.002;
    let low = min(s.seg.xy, s.seg.zw) - most;
    let high = max(s.seg.xy, s.seg.zw) + most;
    if (any(p < low) || any(p > high)) { continue; }
    if (s.ink.w == 1.0) { d = vec4f(d.rgb + s.ink.rgb * seal((p - s.seg.xy) / s.size.x, s.more.y) * (0.75 + 0.35 * sheet.x), d.a); continue; }
    let t = clamp(dot(p - s.seg.xy, ab) / max(dot(ab, ab), 1e-10), 0.0, 1.0);
    let rel = p - s.seg.xy - ab * t;
    let r = mix(s.size.x, s.size.y, t);
    if (s.ink.w == 2.0) { let left = exp(-h * 30.0 * (1.0 - smoothstep(0.7 * r, r, length(rel)))); c *= left; d *= left; continue; }
    if (s.ink.w == 3.0) { d.a = max(d.a, s.size.z * (1.0 - smoothstep(0.6 * r, r, length(rel))) * smoothstep(0.05, 0.15, c.x)); continue; }
    let side = dot(rel, vec2f(-s.more.w, s.more.z)) / max(r, 1e-5);
    let run = (s.more.x + t * length(ab));
    // Bristles keep their place across the brush: they leave long streaks.
    let hair = noise(vec2f(side * 13.0 + s.more.y * 9.0, run * 7.0)) * 0.62 + noise(vec2f(side * 34.0 + s.more.y * 5.0, run * 16.0)) * 0.38;
    let rough = 1.0 + (0.05 + 0.16 * s.size.w) * (noise(vec2f(side * 2.0 + s.more.y, run * 40.0)) - 0.5);
    let inside = 1.0 - smoothstep(r * rough - 0.0016, r * rough + 0.0006, length(rel));
    if (inside <= 0.0) { continue; }
    let lack = s.size.w * 1.12;
    let cover = inside * smoothstep(lack - 0.20, lack + 0.06, 0.62 * hair + 0.38 * sheet.x + 0.16);
    let hold = 1.0 - exp(-h * 55.0);
    c.x += max(s.size.z * cover * (0.8 + 0.3 * hair) - c.x, 0.0) * hold;
    let wanted = s.ink.rgb * cover * mix(0.42 + 0.98 * hair, (0.62 + 0.4 * hair) * (0.55 + 0.6 * noise(p * 8.0 + s.more.y) + 0.45 * noise(p * 21.0)), cfg.play.z);
    c = vec4f(c.x, c.yzw + max(wanted - c.yzw, vec3f(0.0)) * hold);
  }
  // The fibres take the ink, all of it when the water is gone.
  if (cfg.play.z > 0.5) {
    // Salt creeps in the wet part, by thin ways: it leaves stars. Pigment under water comes loose again, a little.
    var spreads = 0.0;
    for (var k = 0; k < 9; k++) { let o = vec2i(k % 3 - 1, k / 3 - 1); spreads += (saltAt(vec2i(id.xy) + o) - d.a) * select(0.5, 1.0, o.x * o.y == 0); }
    d.a += spreads * 5.4 * h * smoothstep(0.34, 0.58, noise(mat2x2f(80.0, 60.0, -60.0, 80.0) * p)) * smoothstep(0.02, 0.1, c.x);
    d.a *= exp(-h * mix(3.0, 0.06, smoothstep(0.02, 0.10, c.x)));
    let loose = d.rgb * (1.0 - exp(-h * 0.22 * smoothstep(0.25, 0.9, c.x)));
    d = vec4f(d.rgb - loose, d.a);
    c = vec4f(c.x, c.yzw + loose);
  }
  let thirst = mix(0.16, 0.045, cfg.play.z) + 5.0 * (1.0 - smoothstep(0.02, 0.20, c.x));
  let taken = c.yzw * (1.0 - exp(-h * thirst * mix(0.65 + 0.8 * sheet.x, 1.25 - 0.5 * sheet.x, cfg.play.z)));
  d = vec4f(d.rgb + taken, d.a);
  c = vec4f(max(c.x - h * (0.022 + 0.075 * c.x) * (1.0 + cfg.play.w), 0.0), c.yzw - taken);
  let clear = exp(-h * cfg.look.w);
  if (cfg.step.w > 0.5 && textureSampleLevel(solid, smooth_, p / ASPECT, 0.0).g < 0.0) { c = vec4f(0.0); }
  textureStore(out_, id.xy, settled(c * clear, seedOf(id.xy)));
  textureStore(dryOut, id.xy, settled(d * clear, seedOf(id.xy) + 71u));
}

struct Seen { @builtin(position) clipPos: vec4f, @location(0) uv: vec2f }
@vertex fn vsSheet(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) * cfg.view.zw + 0.5 + vec2f(0.0, cfg.look.z));
}
@fragment fn fsSheet(v: Seen) -> @location(0) vec4f {
  let e = 1.0 / vec2f(textureDimensions(wet));
  let p = v.uv * ASPECT;
  let sheet = textureSampleLevel(paper, smooth_, v.uv, 0.0);
  // Four samples around the point: the grid does not show at the edge of the ink.
  var c = vec4f(0.0);
  var d = vec4f(0.0);
  for (var k = 0; k < 4; k++) {
    let q = v.uv + e * 0.75 * vec2f(select(0.38, -0.38, k == 0 || k == 3) * select(1.0, 2.4, k > 1), select(0.38, -0.38, k < 2) * select(2.4, 1.0, k > 1));
    c += 0.25 * textureSampleLevel(wet, smooth_, q, 0.0);
    d += 0.25 * textureSampleLevel(dry, smooth_, q, 0.0);
  }
  let tilt = vec2f(textureSampleLevel(paper, smooth_, v.uv + vec2f(e.x, 0.0), 0.0).x - textureSampleLevel(paper, smooth_, v.uv - vec2f(e.x, 0.0), 0.0).x,
    textureSampleLevel(paper, smooth_, v.uv + vec2f(0.0, e.y), 0.0).x - textureSampleLevel(paper, smooth_, v.uv - vec2f(0.0, e.y), 0.0).x);
  let pool = vec2f(textureSampleLevel(wet, smooth_, v.uv + vec2f(2.0 * e.x, 0.0), 0.0).x - textureSampleLevel(wet, smooth_, v.uv - vec2f(2.0 * e.x, 0.0), 0.0).x,
    textureSampleLevel(wet, smooth_, v.uv + vec2f(0.0, 2.0 * e.y), 0.0).x - textureSampleLevel(wet, smooth_, v.uv - vec2f(0.0, 2.0 * e.y), 0.0).x);
  let damp = smoothstep(0.02, 0.5, c.x);
  let shade = 1.0 + dot(tilt, vec2f(0.55, 0.70)) * 0.19 * (1.0 - 0.7 * damp);
  let corner = length((v.uv - 0.5 - vec2f(0.0, cfg.look.z)) / cfg.view.zw);
  var col = mix(vec3f(0.930, 0.900, 0.835), vec3f(0.955, 0.945, 0.915), cfg.play.z) * (0.985 + 0.03 * noise(p * 5.0)) * shade * (1.0 - mix(0.16, 0.10, cfg.play.z) * smoothstep(0.35, 0.75, corner));
  col *= 1.0 - 0.07 * damp;
  // Ink seen through the fibres: the ones on top stay a little lighter.
  let ink = mix((d.rgb + c.yzw) * (1.12 - 0.26 * sheet.x), d.rgb * (1.15 - 0.30 * sheet.x) + c.yzw * (1.06 - 0.12 * sheet.x), cfg.play.z);
  col *= exp(-ink);
  let n = normalize(vec3f(-pool * 1.4 - tilt * 0.10, 1.0));
  col += vec3f(0.95, 0.97, 1.0) * 0.22 * smoothstep(0.45, 0.95, c.x) * pow(max(dot(n, normalize(vec3f(-0.35, -0.42, 1.0))), 0.0), 60.0);
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(max(mix(vec3f(luma), col, cfg.look.y) * cfg.look.x, vec3f(0.0)), 0.0);
}
`;

// What an ink absorbs for one full load.
const black = [2.75, 2.55, 2.30], red = [.32, 2.3, 2.5];
const absorbs = hex => hexToRgb(hex).map(v => -Math.log(Math.max(.06, Math.min(.99, v)) ** 1.15));

// ---- Drawings the brush makes by itself on a new sheet. Points are in heights, from the middle of the sheet.
const lottery = seed => () => { seed = seed * 16807 % 2147483647; return seed / 2147483647; };
const bell = u => Math.sin(Math.PI * Math.min(1, Math.max(0, u)));
function circle() {
  return [{ time: 2.7, size: .043, ink: 1, water: .95, dry: u => .12 + .78 * u ** 2.2, way: u => {
    const a = 1.95 + 5.95 * u, r = .30 + .020 * Math.sin(a * 1.0 + .6) - .012 * u;
    return [r * 1.04 * Math.cos(a), r * Math.sin(a), Math.min(1, .55 + u * 9) * (1.18 - .5 * u)];
  } }];
}
function bamboo() {
  const list = [], next = lottery(4211);
  const stalk = (x, lean, size, ink, count) => {
    for (let k = 0; k < count; k++) {
      const a = .56 - 1.12 * k / count, b = a - 1.12 / count + .022, at = y => x + lean * (.5 - y) + .004 * Math.sin(9 * y);
      list.push({ time: .42, size, ink, water: .30, dry: u => .40 + .30 * bell(u), pause: .10, way: u => { const y = a + (b - a) * u; return [at(y), y, 1 + .20 * (2 * u - 1) ** 6]; } });
      if (k) list.push({ time: .16, size: size * .20, ink: Math.min(1, ink * 1.5), water: .3, dry: () => .1, pause: .06, way: u => [at(a) + size * 2.1 * (u - .5), a + .011 - .008 * bell(u), .7 + .4 * bell(u)] });
    }
  };
  stalk(.20, .10, .016, .24, 4);
  stalk(-.22, -.07, .024, .80, 4);
  for (const [rx, ry, x, y, s, count, ink] of [[-.265, -.16, -.10, -.23, 1, 4, 1], [-.272, -.27, .06, -.31, 1, 4, .9], [.257, -.07, .31, -.13, 1, 3, .34], [-.248, .10, -.32, .03, -1, 4, .85], [-.24, .20, -.05, .10, 1, 4, .5]]) {
    list.push({ time: .3, size: .0034, ink, water: .3, dry: () => .25, way: u => [rx + (x - rx) * u, ry + (y - ry) * u - .022 * bell(u), 1 - .4 * u] });
    for (let k = 0; k < count; k++) {
      const a = .10 + 1.35 * (k + .4 * next()) / count, long = .15 + .08 * next(), out = .012 + .016 * k;
      list.push({ time: .26, size: .0105, ink: ink * (.7 + .4 * next()), water: .42, dry: u => .05 + .50 * u * u, pause: .06,
        way: u => { const d = out + long * u; return [x + s * d * Math.cos(a), y + d * Math.sin(a) + .035 * u * u, .10 + 1.05 * bell(u ** .75) ** 1.2]; } });
    }
  }
  return list;
}
function mountains() {
  const list = [], next = lottery(977);
  // A ridge, then washes under it, each paler than the last, on paper wetted first: the foot is lost in the mist.
  const range = (f, from, to, size, ink, dry, step, washes) => {
    const along = u => from + (to - from) * u, end = u => Math.min(1, (1 - u) * 5) ** .7;
    list.push({ time: .9, size: step * 1.1, ink: 0, water: .75, dry: () => 0, pause: .05, way: u => [along(u), f(along(u)) + step * (washes + .9) * end(u), .2 + .8 * end(u)] });
    for (let k = washes; k >= 1; k--) list.push({ time: 1.0, size: step * .80, ink: ink * .30 * (1 - (k - 1) / washes) ** 1.3, water: .8, dry: () => 0, pause: .05, way: u => [along(u), f(along(u)) + step * k * end(u), .1 + .9 * end(u)] });
    list.push({ time: 1.8, size, ink, water: .55, dry, pause: .15, way: u => [along(u), f(along(u)), end(u) * (.55 + .75 * (.5 + .5 * Math.sin(11 * u + 4 * from)) ** 2)] });
  };
  const hill = (x, at, wide) => Math.exp(-(((x - at) / wide) ** 2)), rock = x => .010 * Math.sin(23 * x + 1) + .006 * Math.sin(51 * x) + .004 * Math.sin(97 * x);
  const far = x => -.01 - .17 * hill(x, .13, .17) - .10 * hill(x, -.20, .12) - .09 * hill(x, .46, .13) + rock(x);
  const near = x => .25 - .37 * hill(x, -.30, .13) - .20 * hill(x, -.07, .11) - .10 * hill(x, .17, .12) + rock(x + .4);
  list.push({ time: 1.1, size: .026, ink: .95, water: .6, dry: () => .06, colour: red, pause: .3, way: u => { const r = .032 * Math.sqrt(u), a = 26 * u; return [.40 + r * Math.cos(a), -.30 + r * Math.sin(a), 1]; } });
  range(far, -.88, .90, .011, .20, () => .10, .040, 3);
  range(near, -.88, .46, .010, .95, u => .20 + .40 * Math.abs(Math.sin(9 * u)), .044, 3);
  // Dry strokes down the slopes, for the rock.
  for (let k = 0; k < 15; k++) {
    const x = -.47 + .040 * k + .012 * next(), way = near(x + .02) > near(x - .02) ? 1 : -1, long = .05 + .07 * next();
    list.push({ time: .2, size: .009, ink: .45 + .4 * next(), water: .22, dry: u => .52 + .30 * u, pause: .04,
      way: u => { const q = x + way * long * .55 * u; return [q, near(x) + .014 + long * u, .35 + .75 * bell(u ** .8)]; } });
  }
  for (const [x, y, long] of [[-.30, .375, .30], [.02, .345, .22], [.10, .40, .26]]) list.push({ time: .6, size: .0042, ink: .40, water: .2, dry: () => .55, way: u => [x + long * u, y + .003 * Math.sin(12 * u), .3 + .9 * bell(u)] });
  for (const [x, y, s] of [[.02, -.32, 1], [.10, -.36, .8], [.135, -.305, .65]]) list.push({ time: .3, size: .0036, ink: .9, water: .15, dry: () => .1,
    way: u => [x + s * .046 * (u - .5), y - s * (.016 * Math.abs(Math.sin(Math.PI * 2 * u)) ** .8 - .010 * Math.abs(2 * u - 1)), .3 + .9 * bell(u)] });
  return list;
}
// ---- The same with watercolours.
const pigments = ["#2b3f9e", "#6a2f92", "#c22a6b", "#d9482b", "#f0a81e", "#7d9a28", "#17877f", "#2f86c9"].map(absorbs);
const blend = (a, b, u) => a.map((v, i) => v + (b[i] - v) * u), thin = (a, k) => a.map(v => v * k);
const [ultramarine, violet, rose, vermilion, gamboge, olive, viridian, azure] = pigments;
const indigo = absorbs("#141f4a"), night = absorbs("#0e1626"), sepia = absorbs("#2a1720");
const wash = o => ({ size: .05, ink: 1, water: 1.15, dry: () => 0, pause: .04, time: .8, ...o });
const drop = (x, y, size, colour, more) => wash({ time: .22, size, colour, way: u => [x + .004 * u, y, .5 + .5 * u], ...more });
const dryer = seconds => ({ rest: seconds, heat: 9 });
function dusk() {
  const list = [], next = lottery(631);
  // Wide strokes from side to side: the sky, from the night down to the last light. The brush runs dry at the end.
  const sky = [indigo, indigo, ultramarine, violet, rose, vermilion, gamboge].map((c, k) => thin(c, [1.15, 1.05, 1, .85, .75, .62, .62][k]));
  for (let k = 0; k < 7; k++) {
    const y = -.33 + .098 * k, half = .50 + .11 * next(), way = k % 2 ? -1 : 1, off = .10 * (next() - .5), ends = .35 + .45 * next();
    list.push(wash({ time: .75, size: .070, water: 1.25, dry: u => ends * Math.max(0, (u - .72) / .28), colour: u => blend(sky[k], sky[Math.min(6, k + 1)], .35 * u),
      way: u => [off + way * half * (2 * u - 1), y + .014 * Math.sin(6 * u + 3 * k) + .012 * u, .72 + .30 * bell(u ** .6)] }));
  }
  for (let k = 0; k < 9; k++) list.push(drop(-.45 + .90 * next(), -.36 + .30 * next(), .035 + .035 * next(), [violet, viridian, indigo, rose, azure][k % 5], { ink: .8 }));
  for (let k = 0; k < 4; k++) list.push(drop(-.42 + .28 * k, -.24 + .16 * next(), .020, black, { ink: 0, water: 3 }));
  list.push({ salt: 60, time: 1.6, at: [0, -.19, .52, .19] }, { rest: 5.5 }, dryer(2.6));
  // The firs wait for a dry sky, or they would run into it.
  const ground = x => .325 - .030 * Math.sin(3.2 * (x + .6) / 1.2 + .5);
  const fir = (x, high) => {
    const wide = high * .25, foot = ground(x) + .012, turns = 5 + 2 * Math.round(high * 46);
    list.push(wash({ time: .10, size: .0030, water: .32, colour: night, pause: .02, way: u => [x, foot - high * (1.06 - u), .3 + .7 * u] }));
    list.push(wash({ time: .45, size: .0066, water: .32, dry: () => .22, colour: night, pause: .02, way: u => { const v = u * turns, side = Math.abs(v % 2 - 1) * 2 - 1; return [x + side * wide * (.04 + .96 * u) * (.8 + .4 * bell(v * .37 % 1)), foot - high * (1 - u) + .014 * Math.abs(side) * u, .45 + .55 * u]; } }));
  };
  for (let k = 0; k < 2; k++) list.push(wash({ time: .8, size: .028, water: .7, dry: u => .5 * u * u, colour: night, way: u => [(k ? -1 : 1) * (-.60 + 1.2 * u), ground((k ? -1 : 1) * (-.60 + 1.2 * u)) + .022 + .032 * k, .85 + .15 * Math.sin(17 * u)] }));
  for (let k = 0; k < 14; k++) fir(-.55 + .084 * k + .03 * (next() - .5), (.12 + .15 * next()) * (1 - .62 * bell((k + .5) / 14)));
  return list;
}
function poppies() {
  const list = [], next = lottery(1709);
  // Clean water first, then a few colours that open in it.
  for (let k = 0; k < 6; k++) list.push(wash({ time: .45, size: .10, ink: 0, water: 1.3, way: u => [(k % 2 ? -1 : 1) * (.50 - .05 * Math.abs(k - 2)) * (2 * u - 1), -.33 + .125 * k + .02 * Math.sin(5 * u + k), 1] }));
  for (const [x, y, a, c, two] of [[-.02, -.05, .4, gamboge, rose], [-.30, -.20, -.4, azure, violet], [.02, -.27, .3, gamboge, rose], [.33, -.14, 1.1, rose, azure], [-.34, .10, 1.3, viridian, azure], [.27, .16, -.5, gamboge, viridian], [-.06, .16, .2, azure, olive]])
    list.push(wash({ time: .5, size: .070, ink: .24, water: 1.5, colour: u => blend(c, two, u), way: u => [x + .13 * (2 * u - 1) * Math.cos(a), y + .13 * (2 * u - 1) * Math.sin(a) + .03 * Math.sin(6 * u), .55 + .6 * bell(u)] }));
  list.push({ rest: 4 }, dryer(2.6));
  const heads = [[-.22, -.12, .165, vermilion, rose], [.23, -.01, .140, vermilion, gamboge], [.05, -.29, .092, rose, vermilion]];
  for (const [x, y, s] of heads) list.push(wash({ time: .7, size: .0050, water: .5, ink: .9, dry: () => .12, colour: u => blend(olive, viridian, .6 * u), way: u => [x + (.02 - x) * u * u + .03 * bell(u), y + (.48 - y) * u, .8 + .5 * u] }));
  for (const [x, y, a, long] of [[-.02, .40, -2.5, .25], [.03, .36, -.55, .27], [.0, .28, -2.1, .17], [.05, .42, -.15, .22]])
    list.push(wash({ time: .5, size: .020, water: .8, ink: .95, dry: u => .3 * u * u, colour: u => blend(olive, viridian, u), way: u => [x + long * u * Math.cos(a), y + long * u * Math.sin(a) + .06 * u * u, .12 + bell(u ** .7)] }));
  list.push(dryer(1.2));
  for (const [x, y, s, one, two] of heads) {
    const lean = 6 * next();
    for (let k = 0; k < 5; k++) {
      // A petal: three strokes from the heart to the rim, strong at the heart; a thread of white paper between petals.
      const a = 1.2566 * ((k * 2) % 5) + lean, flat = .84, big = .9 + .2 * next();
      for (let j = 0; j < 3; j++) {
        const b = a + .30 * (j - 1), far = big * (j === 1 ? .78 : .70);
        list.push(wash({ time: .24, size: s * .165, water: 1.25, pause: .02, colour: u => thin(blend(one, two, u * (j === 1 ? .9 : .5)), 1.05 - .50 * u), way: u => [x + s * (.20 + far * u) * Math.cos(b), y + s * (.20 + far * u) * Math.sin(b) * flat, .42 + .60 * u + .06 * Math.sin(9 * u + k)] }));
      }
    }
    list.push(drop(x + s * .55, y - s * .3, s * .10, black, { ink: 0, water: 3 }), { salt: Math.round(40 * s), time: .3, at: [x, y, s * .8, s * .65] });
  }
  list.push({ rest: 3 }, dryer(2.4));
  for (const [x, y, s] of heads) {
    list.push(drop(x, y, s * .13, night, { water: .9 }));
    for (let k = 0; k < 15; k++) { const a = .4189 * k + .3 * next(), d = s * (.24 + .13 * next()); list.push(drop(x + d * Math.cos(a), y + d * .84 * Math.sin(a), s * .024, sepia, { time: .05, water: .6, pause: .01 })); }
  }
  return list;
}
function rounds() {
  const list = [], colours = [gamboge, vermilion, rose, violet, ultramarine, azure, viridian, olive];
  const places = [[0, 0, 0]].concat(colours.slice(1).map((_, k) => [.232 * Math.cos(k * .8976 - 1.5708), .232 * Math.sin(k * .8976 - 1.5708), k + 1]));
  for (const [x, y, k] of [...places.slice(1), places[0]]) {
    // Round and round from the middle: a disc that just touches the next one.
    list.push(wash({ time: .75, size: .034, water: 1.3, pause: .08, colour: u => thin(blend(colours[k], colours[(k + 1) % 8], .35 * u), .60 + .3 * u), way: u => { const a = 15 * u + k, d = (k ? .076 : .098) * Math.sqrt(u); return [x + d * Math.cos(a), y + d * Math.sin(a), 1]; } }));
    if (k % 2 && k) list.push({ salt: 8, time: .4, at: [x, y, .065, .065] });
    else list.push({ rest: .7 }, drop(x + .015, y - .02, .022, black, { ink: 0, water: 4, time: .3 }));
  }
  return list;
}
const drawings = [[[circle, [.36, .33]], [bamboo, [.42, .36]], [mountains, [.54, .36]]], [[dusk, null], [poppies, null], [rounds, null]]];
const rest = 26, turning = 2.6; // seconds a finished sheet stays, then the time it takes to clear

const clock = 1 / 60;
export async function makeSumi(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Encre de Chine", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("sumi.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const add = { srcFactor: "one", dstFactor: "one" };
  const [pulp, creep, touch, sheet] = await Promise.all([kernel("pulp"), kernel("creep"), kernel("touch"),
    device.createRenderPipelineAsync({ label: "sheet", layout: "auto", vertex: { module: shader, entryPoint: "vsSheet" },
      fragment: { module: shader, entryPoint: "fsSheet", targets: [{ format, blend: { color: add, alpha: add } }] } })]);

  const data = new Float32Array(16), list = new Float32Array(STROKES * 16);
  const params = device.createBuffer({ label: "sumi params", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const touches = device.createBuffer({ label: "sumi touches", size: list.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  const field = (label, size) => {
    const texture = device.createTexture({ label: "sumi " + label, size, format: "rgba16float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
    return { texture, view: texture.createView() };
  };
  let fields = null, columns = 0, pulpKind = 0, wetNow = 0, dryNow = 0, late = 0, count = 0, enabled = false, inputs = null, used = 0;
  // The hand: pens on the paper, then the drawing the brush makes by itself.
  let hand = null;
  const clearing = []; // fields to empty before the next picture
  const freshHand = () => ({ pens: [], pen: null, drawing: 0, stroke: 0, u: 0, wait: .35, shown: 0, clearing: 0, touched: false, kind: 0, strokes: 0, salt: [], heat: 0 });

  function lay(from, to, ra, rb, water, dry, ink, pen, transforms, kind = 0) {
    for (const t of transforms) {
      if (used >= STROKES) return;
      const a = t ? mapPoint([from[0] / 1.6, from[1]], t) : [from[0] / 1.6, from[1]], b = t ? mapPoint([to[0] / 1.6, to[1]], t) : [to[0] / 1.6, to[1]];
      let dx = (b[0] - a[0]) * 1.6, dy = b[1] - a[1], n = Math.hypot(dx, dy);
      if (n < 1e-6) { [dx, dy] = pen.dir; n = 1; }
      list.set([a[0] * 1.6, a[1], b[0] * 1.6, b[1], ra, rb, water, dry, ...ink, kind, pen.run, pen.seed, dx / n, dy / n], used++ * 16);
    }
  }
  const grain = (at, luck, transforms) => { const r = .0018 + .0046 * luck ** 3; lay(at, at, r, r, .8 + 4 * luck, 0, black, { dir: [1, 0], run: 0, seed: 0 }, transforms, 3); };
  // One step of a brush held by a finger, a pen or the mouse.
  function follow(pen, config, transforms) {
    const size = .0052 * (config.radius ?? 4) * pen.pressure ** .7, before = [pen.x, pen.y], r = pen.r;
    const pull = 1 - Math.exp(-clock * (pen.up ? 45 : 30));
    pen.x += (pen.to[0] - pen.x) * pull; pen.y += (pen.to[1] - pen.y) * pull;
    const way = Math.hypot(pen.x - before[0], pen.y - before[1]);
    pen.speed += (way / clock - pen.speed) * .22;
    if (way > 1e-5) {
      const k = Math.min(1, way / (.5 * size + 1e-5)), x = pen.dir[0] + ((pen.x - before[0]) / way - pen.dir[0]) * k, y = pen.dir[1] + ((pen.y - before[1]) / way - pen.dir[1]) * k, n = Math.hypot(x, y) || 1;
      pen.dir = [x / n, y / n];
    }
    if (pen.eraser) { if (!pen.up) lay(before, [pen.x, pen.y], size * 2, size * 2, 0, 0, black, pen, transforms, 2); if (pen.up) pen.left = 0; return; }
    const wash = hand.kind === 1;
    const fast = Math.min(1, pen.speed / (wash ? 4 : 2.3)), goal = pen.up ? 0 : size * (1.35 - (wash ? .45 : .85) * fast ** .7) * (wash ? 1.35 : 1);
    pen.r += (goal - pen.r) * (1 - Math.exp(-clock * (pen.up ? 26 : 11)));
    pen.load = Math.max(0, pen.load - way * (wash ? .26 : .46) / (config.sumiLoad ?? 1));
    const dry = Math.min(.95, .02 + .74 * Math.max(0, fast - .16) / .84 + .62 * (1 - pen.load) ** 1.6);
    const water = (1.12 - .72 * fast) * (.35 + .65 * pen.load) * Math.min(1.5, .6 + .4 * (config.sumiLoad ?? 1));
    // Without a chosen colour, each stroke of watercolour takes the next pigment and slides to the one after.
    const turn = pen.colour * 3 + pen.run / 1.1, own = Math.floor(turn), slide = Math.max(0, (turn - own) * 2 - 1);
    const base = config.inkCycle === false && config.inkColor ? absorbs(config.inkColor) : wash ? blend(pigments[own % 8], pigments[(own + 1) % 8], slide) : black;
    lay(before, [pen.x, pen.y], Math.max(r, .0008), Math.max(pen.r, .0008), wash ? water * 1.15 : water, wash ? Math.max(0, dry - .12) : dry, base.map(v => v * (.72 + .28 * pen.load) * (wash ? .75 : 1)), pen, transforms);
    // The salt falls behind the brush, a moment later.
    const count = wash ? Math.floor((pen.run + way) * 26 * (config.paperSalt ?? 1)) - Math.floor(pen.run * 26 * (config.paperSalt ?? 1)) : 0;
    for (let k = 0; k < count; k++) {
      const next = lottery(1 + Math.floor(pen.run * 9973) + pen.seed * 131 + k * 6151); next(); next();
      hand.salt.push({ at: [pen.x + pen.r * 1.5 * (next() - .5), pen.y + pen.r * 1.5 * (next() - .5)], luck: next(), wait: .5 + next() });
    }
    pen.run += way;
    if (pen.up) pen.left -= clock;
  }
  function holdPens(config) {
    const now = [];
    if (config.drawing) now.push({ eraser: config.eraser, at: config.brush, start: config.brushStart ?? config.brush, pressure: config.pressure ?? 1 });
    for (const c of config.contacts ?? []) if (!c.released) now.push({ eraser: c.eraser, at: c.end, start: c.start ?? c.end, pressure: c.pressure ?? 1 });
    const free = hand.pens.filter(p => !p.up);
    for (const { at, start, pressure, eraser } of now) {
      const x = start[0] * 1.6, y = start[1];
      let pen = free.filter(p => !p.met).sort((a, b) => Math.hypot(a.to[0] - x, a.to[1] - y) - Math.hypot(b.to[0] - x, b.to[1] - y))[0];
      if (pen && Math.hypot(pen.to[0] - x, pen.to[1] - y) > .2) pen = null;
      if (!pen) {
        pen = { x, y, to: [x, y], dir: [.8, .6], r: 0, load: 1, run: 0, seed: (hand.pens.length * 7 + count * 3) % 61, speed: 0, left: .12, up: false, colour: hand.strokes++ };
        hand.pens.push(pen);
      }
      pen.met = true; pen.eraser = !!eraser; pen.to = [at[0] * 1.6, at[1]]; pen.pressure = Math.max(.15, Math.min(1.5, pressure));
      hand.touched = true;
    }
    for (const pen of hand.pens) { if (!pen.met) pen.up = true; delete pen.met; }
  }
  // One step of the drawing the brush makes by itself. It never clears a sheet somebody touched.
  function paint(config, seen) {
    if (config.paperInk % 2 !== 1 || hand.touched) { hand.clearing = hand.heat = 0; return; }
    const set = drawings[hand.kind];
    if (hand.clearing > 0) {
      hand.clearing -= clock;
      if (hand.clearing <= 0) Object.assign(hand, { drawing: (hand.drawing + 1) % set.length, stroke: 0, u: 0, wait: .8, shown: 0, clearing: 0 });
      return;
    }
    const [make, mark] = set[hand.drawing], strokes = make(), s = strokes[hand.stroke];
    const [wide, high] = hand.kind ? [1.5, .94] : [1.25, .82], scale = Math.min(1, seen[0] * 1.6 / wide, seen[1] / high), place = ([x, y]) => [.8 + x * scale, .5 + y * scale];
    if (!s) {
      if (hand.shown === 0 && mark) {
        const at = place(mark), pen = { dir: [1, 0], run: 0, seed: hand.drawing * 5 + 2 };
        lay(at, at, .024 * scale, .024 * scale, 0, 0, red, pen, [null], 1);
      }
      hand.shown += clock;
      if (hand.shown > rest) hand.clearing = turning;
      return;
    }
    if (hand.wait > 0) { hand.wait -= clock; return; }
    hand.heat = 0;
    if (s.rest) { hand.stroke++; hand.wait = s.rest; hand.heat = s.heat ?? 0; return; }
    if (s.salt) {
      const [x, y, w, h] = s.at, first = Math.floor(s.salt * hand.u), last = Math.floor(s.salt * Math.min(1, hand.u + clock / s.time));
      for (let k = first; k < last; k++) {
        const next = lottery(1 + hand.stroke * 977 + k * 6151); next(); next();
        grain(place([x + w * (2 * next() - 1), y + h * (2 * next() - 1)]), next(), [null]);
      }
      hand.u += clock / s.time;
      if (hand.u >= 1) { hand.stroke++; hand.u = 0; }
      return;
    }
    const from = s.way(hand.u), u = Math.min(1, hand.u + clock / s.time);
    if (hand.u === 0) hand.pen = { dir: [1, 0], run: 0, seed: (hand.stroke * 11 + hand.drawing * 3) % 59 };
    // Curves need short pieces.
    const pieces = 3;
    for (let k = 0, a = from; k < pieces; k++) {
      const b = s.way(hand.u + (u - hand.u) * (k + 1) / pieces), size = s.size * scale;
      const d = [b[0] - a[0], b[1] - a[1]], n = Math.hypot(...d);
      if (n > 1e-7) hand.pen.dir = [d[0] / n, d[1] / n];
      lay(place(a), place(b), size * a[2], size * b[2], s.water * (hand.kind ? scale ** .3 : scale), s.dry(u), (typeof s.colour === "function" ? s.colour(u) : s.colour ?? black).map(v => v * s.ink), hand.pen, [null]);
      hand.pen.run += n * scale;
      a = b;
    }
    hand.u = u;
    if (u >= 1) { hand.stroke++; hand.u = 0; hand.wait = s.pause ?? .12; if (hand.stroke === strokes.length) hand.wait = 0; }
  }

  function update(pass, solidView, config, dt, time, reset, canvas, solidActive) {
    const was = enabled;
    enabled = config.mode === 3 && config.paperInk >= 1;
    if (!enabled) return;
    const kind = config.paperInk >= 3 ? 1 : 0;
    const wanted = config.quality === "eco" ? 1024 : 1600, rows = wanted / 1.6;
    let again = reset || !was || !hand || hand.kind !== kind;
    const run = (pipeline, entries, w, h) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind(pipeline, entries));
      pass.dispatchWorkgroups(w, h);
    };
    if (wanted !== columns || kind !== pulpKind) {
      if (fields) for (const { texture } of [fields.paper, ...fields.wet, ...fields.dry]) texture.destroy();
      columns = wanted; pulpKind = kind;
      const size = [columns, rows];
      fields = { paper: field("paper", size), wet: [0, 1].map(i => field("wet " + i, size)), dry: [0, 1].map(i => field("dry " + i, size)) };
      run(pulp, [[0, params], [5, fields.paper.view]], columns / 8, Math.ceil(rows / 8));
      again = true;
    }
    const aspect = canvas.width / canvas.height, seen = [Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect)];
    if (again) {
      late = 0; count = 0; hand = { ...freshHand(), kind };
      for (const { view } of [...fields.wet, ...fields.dry]) clearing.push(view);
    }
    late += dt;
    const steps = again ? 0 : Math.min(3, Math.floor(late / clock + 1e-3));
    if (!again) late = steps === 3 ? 0 : Math.max(0, late - steps * clock);
    if (dt > 0) holdPens(config);
    used = 0;
    const transforms = copies(config.symmetry);
    for (let i = 0; i < steps; i++) {
      paint(config, seen);
      for (const pen of hand.pens) follow(pen, config, transforms);
      hand.pens = hand.pens.filter(pen => pen.left > 0);
      for (const g of hand.salt) if ((g.wait -= clock) <= 0) grain(g.at, g.luck, transforms);
      hand.salt = hand.salt.filter(g => g.wait > 0);
      count = (count + 1) % 1048576;
    }
    data.set([clock * Math.max(1, steps), time, used, solidActive ? 1 : 0, canvas.width, canvas.height, ...seen,
      config.exposure ?? 1, config.saturation ?? 1, config.tunnel ? (1 - seen[1]) / 2 : 0, hand.clearing > 0 ? 2.4 : 0, config.sumiSpread ?? 1, count, kind, hand.heat]);
    device.queue.writeBuffer(params, 0, data);
    inputs = { solidView };
    if (!steps) return;
    if (used) device.queue.writeBuffer(touches, 0, list, 0, used * 16);
    const wide = [columns / 8, Math.ceil(rows / 8)], { paper, wet, dry } = fields;
    run(touch, [[0, params], [1, touches], [2, paper.view], [3, wet[wetNow].view], [4, dry[dryNow].view], [5, wet[1 - wetNow].view], [6, dry[1 - dryNow].view], [7, solidView], [8, sampler]], ...wide);
    wetNow = 1 - wetNow; dryNow = 1 - dryNow;
    for (let i = 0; i < 6 * steps; i++) {
      run(creep, [[0, params], [2, paper.view], [3, wet[wetNow].view], [4, dry[dryNow].view], [5, wet[1 - wetNow].view]], ...wide);
      wetNow = 1 - wetNow;
    }
  }
  // A new sheet: emptied before the first picture shows it.
  function prepareDraw(encoder) {
    for (const view of clearing.splice(0)) encoder.beginRenderPass({ colorAttachments: [{ view, clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }] }).end();
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(sheet);
    pass.setBindGroup(0, bind(sheet, [[0, params], [2, fields.paper.view], [3, fields.wet[wetNow].view], [4, fields.dry[dryNow].view], [8, sampler]]));
    pass.draw(3);
  }
  const keep = () => enabled && fields ? { gpu: [fields.wet[wetNow].texture, fields.dry[dryNow].texture], memo: structuredClone({ wetNow, dryNow, late, count, hand }) } : null;
  function recall(memo) { ({ wetNow, dryNow, late, count, hand } = structuredClone(memo)); }
  return { update, prepareDraw, draw, isActive: () => enabled, keep, recall };
}
