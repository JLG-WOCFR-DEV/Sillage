// Stained glass (view "Caustiques", drawing "Vitrail"). A dark nave: a wall with coloured windows, a stone floor.
// The sun stands behind the wall. Any point of the room sees it through one point of the glass, found with a single
// projection: that gives the patches on the floor, the beams in the dusty air and the colours in the smoke.
// The ink of the fluid is incense: it shows only where the light crosses it.
const shaderCode = `
struct Params {
  sun: vec4f, // direction of the light (sideways, down, for 1 towards the viewer), force, time
  view: vec4f, // canvas aspect, part of the domain seen, tunnel shift
  look: vec4f, // exposure, saturation, dust, solidActive
  draw: vec4f, // window, own colours (1) or palette (0), -, -
  colors: array<vec4f, 8>,
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var smooth_: sampler;
@group(0) @binding(2) var panes: texture_2d<f32>; // light let through, 1 in an opening and 0 in the stone
@group(0) @binding(3) var out_: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var ink: texture_2d<f32>;
@group(0) @binding(5) var air: texture_2d<f32>;
@group(0) @binding(6) var solid: texture_2d<f32>;

const WIDE = vec2f(12.0, 6.0); // the part of the wall that is drawn, in metres
const EYE = vec3f(0.0, 1.7, -7.5);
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

// ---- The windows, painted once.
fn dye(k: f32) -> vec3f {
  let i = u32(k) % 8u;
  if (cfg.draw.y < 0.5) { let c = pow(max(cfg.colors[i].rgb, vec3f(0.004)), vec3f(1.5)); return c * max(1.0, 0.45 / max(max(c.r, c.g), c.b)); }
  var own = array<vec3f, 8>(vec3f(0.02, 0.13, 0.88), vec3f(0.85, 0.015, 0.035), vec3f(1.0, 0.52, 0.05), vec3f(0.03, 0.52, 0.17),
    vec3f(0.36, 0.05, 0.70), vec3f(0.03, 0.52, 0.72), vec3f(0.98, 0.20, 0.34), vec3f(1.0, 0.82, 0.48));
  return own[i];
}
struct Piece { colour: f32, seed: f32, lead: f32, stone: f32 } // distances in metres: to the lead, into the opening
fn nearer(a: Piece, b: Piece) -> Piece { if (b.stone > a.stone) { return b; } return a; }
// Shards of glass: which one, and how far its edge is.
fn shards(p: vec2f, salt: f32) -> vec2f {
  let i = vec2i(floor(p));
  var best = 9.0;
  var near = vec2f(0.0);
  var id = 0.0;
  for (var k = 0; k < 9; k++) {
    let c = i + vec2i(k % 3 - 1, k / 3 - 1);
    let q = vec2f(c) + 0.15 + 0.7 * vec2f(hash2(c + i32(salt) * 37), hash2(c + i32(salt) * 37 + 911));
    let d = distance(p, q);
    if (d < best) { best = d; near = q; id = hash2(c + 71 + i32(salt)); }
  }
  var edge = 9.0;
  for (var k = 0; k < 25; k++) {
    let c = i + vec2i(k % 5 - 2, k / 5 - 2);
    let q = vec2f(c) + 0.15 + 0.7 * vec2f(hash2(c + i32(salt) * 37), hash2(c + i32(salt) * 37 + 911));
    let v = q - near;
    if (dot(v, v) > 1e-6) { edge = min(edge, dot(0.5 * (q + near) - p, normalize(v))); }
  }
  return vec2f(id, edge);
}
// An opening filled with shards, with a narrow band of another colour along its edge.
fn opening(p: vec2f, inside: f32, grain: f32, middle: f32, band: f32, width: f32, seed: f32) -> Piece {
  if (inside < width) {
    let along = atan2(p.y, p.x) * 6.0;
    let cut = abs(fract(along) - 0.5) / 6.0 * length(p);
    return Piece(band, hash(u32(floor(along) + 40.0 + seed * 91.0)), min(width - inside, cut), inside);
  }
  let s = shards(p / grain + seed * 13.0, seed);
  return Piece(middle, s.x, min(s.y * grain, inside - width), inside);
}
fn turn(p: vec2f, count: f32, shift: f32) -> vec3f { // folds the plane around the centre: place in the slice, number of the slice
  let slice = 6.2831853 / count;
  let a = atan2(p.x, p.y) / slice + shift;
  let k = floor(a + 0.5);
  let b = (a - k) * slice;
  return vec3f(length(p) * vec2f(sin(b), cos(b)), k + count);
}
fn rose(p: vec2f) -> Piece {
  let r = length(p);
  var best = opening(p, 0.42 - r, 0.13, 2.0, 1.0, 0.075, 1.0);
  // Twelve petals.
  let a = turn(p, 12.0, 0.0);
  let side = a.y * 0.2588 - abs(a.x) * 0.9659 - 0.018;
  let tip = 0.222 - length(a.xy - vec2f(0.0, 0.93));
  let petal = min(select(side, tip, a.y > 0.93), a.y - 0.46);
  best = nearer(best, opening(a.xy - vec2f(0.0, 0.80), petal, 0.125, select(0.0, 5.0, a.z % 2.0 > 0.5), 1.0, 0.036, a.z));
  // Twelve roundels between the tips, then small eyes all around.
  let b = turn(p, 12.0, 0.5);
  let round = 0.265 - length(b.xy - vec2f(0.0, 1.36));
  let star = turn(b.xy - vec2f(0.0, 1.36), 6.0, 0.0);
  best = nearer(best, Piece(select(select(4.0, 6.0, length(star.xy) > 0.205), 2.0, length(star.xy) < 0.115), hash(u32(b.z * 9.0 + star.z)),
    min(min(min(abs(length(star.xy) - 0.115), abs(length(star.xy) - 0.205)), (star.y * 0.5 - abs(star.x) * 0.866) + select(9.0, 0.0, length(star.xy) > 0.115)), round), round));
  let c = turn(p, 12.0, 0.0);
  best = nearer(best, opening(c.xy - vec2f(0.0, 1.235), 0.072 - length(c.xy - vec2f(0.0, 1.235)), 0.2, 3.0, 3.0, 0.0, c.z + 30.0));
  let e = turn(p, 24.0, 0.5);
  best = nearer(best, opening(e.xy - vec2f(0.0, 1.835), 0.222 - length(e.xy - vec2f(0.0, 1.835)), 0.125, select(1.0, 0.0, e.z % 2.0 > 0.5), 2.0, 0.040, e.z + 60.0));
  return best;
}
fn arch(p: vec2f, half_: f32, foot: f32, spring: f32, point_: f32) -> f32 { // how far inside a pointed arch
  let wide = half_ * point_;
  let top = wide - length(vec2f(abs(p.x) + wide - half_, p.y - spring));
  return min(select(half_ - abs(p.x), top, p.y > spring), p.y - foot);
}
fn lancet(p: vec2f, side: f32) -> Piece {
  let inside = arch(p, 0.60, 1.25, 4.05, 2.2);
  let band = 0.075;
  if (inside < band) { return Piece(1.0, hash(u32(p.y * 7.0 + 20.0)), min(band - inside, abs(fract(p.y * 3.5) - 0.5) / 3.5), inside); }
  // Medallions on a field of lozenges.
  let level = clamp(round((p.y - 1.95) / 0.98), 0.0, 2.0);
  let m = p - vec2f(0.0, 1.95 + 0.98 * level);
  let medal = 0.40 - length(m);
  if (medal > 0.0) { return opening(m, medal, 0.15, select(3.0, 4.0, level == 1.0), 2.0, 0.055, 90.0 + level + side); }
  let q = vec2f(p.x * 5.2 + p.y * 3.4, p.x * 5.2 - p.y * 3.4);
  let f = abs(fract(q) - 0.5);
  let cell = vec2i(floor(q));
  let pick = hash2(cell + 300);
  return Piece(select(select(0.0, 5.0, pick > 0.72), 4.0, pick > 0.9), hash2(cell), min(min((0.5 - max(f.x, f.y)) / 6.2, -medal), inside - band), inside);
}
fn ridge(x: f32, k: f32) -> f32 { return 1.35 + 0.33 * k + (0.13 + 0.02 * k) * sin(x * (1.5 + 0.22 * k) + k * 2.4) + 0.05 * sin(x * 4.1 + k * 1.7); }
fn shore(p: vec2f) -> Piece { // a wide arch: the sun going down on the waves
  let inside = arch(p, 2.05, 0.95, 2.85, 1.35);
  let band = 0.10;
  if (inside < band) { let along = select(p.y, p.x * 1.2, p.y < 1.05) * 2.6; return Piece(select(5.0, 4.0, fract(along * 0.5) > 0.5), hash(u32(along + 30.0)), min(band - inside, abs(fract(along) - 0.5) / 2.6), inside); }
  let edge = inside - band;
  var top = 9.0;
  for (var k = 5; k >= 0; k--) {
    let y = ridge(p.x, f32(k));
    let slope = (ridge(p.x + 0.01, f32(k)) - y) * 100.0;
    let d = (y - p.y) / sqrt(1.0 + slope * slope);
    if (d < 0.0) { top = min(top, -d); continue; }
    if (k > 0) { let under = ridge(p.x, f32(k) - 1.0); if (p.y < under) { continue; } top = min(top, p.y - under); }
    // Each wave is cut in long pieces, with a pale crest.
    let along = p.x * (1.5 + 0.2 * f32(k)) + 0.6 * f32(k) + 0.35 * (y - p.y);
    let cut = abs(fract(along) - 0.5) / (1.5 + 0.2 * f32(k));
    if (d < 0.065) { return Piece(select(7.0, 5.0, k % 2 == 1), hash(u32(along * 1.0 + 50.0 + f32(k) * 17.0)), min(min(d, 0.065 - d), min(edge, top)), inside); }
    return Piece(select(select(0.0, 5.0, k % 3 == 1), 3.0, k % 3 == 2), hash(u32(along + 90.0 + f32(k) * 31.0)), min(min(d - 0.065, cut), min(edge, top)), inside);
  }
  let s = p - vec2f(0.35, 3.45);
  let far = length(s);
  if (far < 0.46) { let q = shards(p / 0.26, 5.0); return Piece(2.0, q.x, min(min(0.46 - far, q.y * 0.26), min(edge, top)), inside); }
  let ray = atan2(s.x, s.y) * 14.0 / 6.2831853 + 20.0;
  let ring = floor((far - 0.46) / 0.52 + 0.35 * f32(i32(floor(ray)) % 2));
  let fr = fract((far - 0.46) / 0.52 + 0.35 * f32(i32(floor(ray)) % 2));
  let sky = select(select(select(4.0, 0.0, ring > 2.5), 6.0, ring < 1.5), 1.0, ring < 0.5);
  let line = min(0.5 - abs(fract(ray) - 0.5), 9.0) * 6.2831853 / 14.0 * far;
  return Piece(sky, hash(u32(floor(ray) * 13.0 + ring)), min(min(line, min(far - 0.46, min(fr, 1.0 - fr) * 0.52)), min(edge, top)), inside);
}
@compute @workgroup_size(8, 8) fn paint(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  var total = vec4f(0.0);
  for (var k = 0; k < 4; k++) {
    let at = (vec2f(id.xy) + vec2f(0.25) + 0.5 * vec2f(f32(k % 2), f32(k / 2))) / size * WIDE;
    let p = vec2f(at.x - 6.0, 6.0 - at.y);
    let side = sign(p.x);
    var g = lancet(vec2f(p.x - side * 4.25, p.y), side + 1.0);
    if (cfg.draw.x < 0.5) { g = nearer(g, rose(p - vec2f(0.0, 3.45))); } else { g = nearer(g, shore(p)); }
    if (g.stone <= 0.0) { continue; }
    // Hand made glass: one piece is never quite like the next, and streaks run through it.
    let around = 6.28 * g.seed;
    let q = vec2f(cos(around) * p.x + sin(around) * p.y, cos(around) * p.y - sin(around) * p.x);
    let streak = fbm(q * vec2f(4.0, 17.0) + g.seed * 50.0);
    var c = dye(g.colour);
    c = pow(max(c, vec3f(0.001)), vec3f(0.72 + 0.62 * g.seed)) * (0.78 + 0.55 * streak) * (0.80 + 0.35 * hash(u32(g.seed * 9999.0)));
    let seeds = noise(p * 95.0 + g.seed * 7.0);
    c *= 1.0 - 0.25 * smoothstep(0.80, 0.95, seeds);
    c *= smoothstep(0.0, 0.045, g.lead) * 0.45 + 0.55; // dirt gathers along the lead
    c *= smoothstep(0.0085, 0.0135, g.lead) * smoothstep(0.006, 0.014, g.stone);
    if (cfg.draw.x > 0.5 && abs(p.x) < 3.0) { c *= 0.58; } // large panes, little lead
    total += 0.25 * vec4f(c, 1.0);
  }
  textureStore(out_, id.xy, total);
}
@compute @workgroup_size(8, 8) fn halve(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let e = 0.5 / size;
  textureStore(out_, id.xy, 0.25 * (textureSampleLevel(panes, smooth_, uv + e, 0.0) + textureSampleLevel(panes, smooth_, uv - e, 0.0)
    + textureSampleLevel(panes, smooth_, uv + vec2f(e.x, -e.y), 0.0) + textureSampleLevel(panes, smooth_, uv + vec2f(-e.x, e.y), 0.0)));
}

// ---- The room.
fn wall(q: vec2f, blur: f32) -> vec4f { // the window at a place of the wall, blurred over that many metres
  let uv = vec2f(q.x + 6.0, 6.0 - q.y) / WIDE;
  let size = vec2f(textureDimensions(panes));
  let level = clamp(log2(max(blur * size.x / WIDE.x, 1.0)), 0.0, f32(textureNumLevels(panes)) - 1.0);
  let e = 0.5 * exp2(level) / size;
  if (level < 0.5) { return textureSampleLevel(panes, smooth_, uv, level); }
  return 0.25 * (textureSampleLevel(panes, smooth_, uv + e, level) + textureSampleLevel(panes, smooth_, uv - e, level)
    + textureSampleLevel(panes, smooth_, uv + vec2f(e.x, -e.y), level) + textureSampleLevel(panes, smooth_, uv + vec2f(-e.x, e.y), level));
}
fn leaves(q: vec2f) -> f32 { // a tree sways outside, in front of the sun
  let t = cfg.sun.w;
  let sway = vec2f(0.22 * sin(t * 0.55 + q.y) + 0.10 * sin(t * 1.3 + q.x * 2.0), 0.08 * sin(t * 0.8 + q.x));
  return 0.62 + 0.38 * smoothstep(0.30, 0.62, fbm((q + sway) * 1.35 + 3.0));
}
fn sunAt(p: vec3f) -> vec3f { // sunlight that reaches a point of the room
  let l = vec3f(cfg.sun.x, -cfg.sun.y, -1.0);
  let s = -p.z;
  let q = p.xy - l.xy * s;
  if (q.y < 0.5 || q.y > 6.0 || abs(q.x) > 6.0) { return vec3f(0.0); }
  return wall(q, 0.006 + 0.0115 * s * length(l)).rgb * leaves(q);
}
fn ray(uv: vec2f) -> vec3f { // uv: middle of the picture 0, bottom 1
  return vec3f(uv.x * 0.584 * cfg.view.x, -uv.y * 0.584 - 0.051, 1.0);
}
fn far(d: vec3f) -> f32 { return select(-EYE.z, min(-EYE.z, -EYE.y / d.y), d.y < 0.0); }
fn domain(ndc: vec2f) -> vec2f { return ndc * 0.5 * cfg.view.yz + 0.5 + vec2f(0.0, cfg.view.w); }
// Light caught by the dust and the smoke between the eye and the stone.
@compute @workgroup_size(8, 8) fn haze(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out_));
  if (any(vec2f(id.xy) >= size)) { return; }
  let ndc = (vec2f(id.xy) + 0.5) / size * 2.0 - 1.0;
  let d = ray(ndc);
  let end = far(d);
  let smoke = max(textureSampleLevel(ink, smooth_, domain(ndc), 0.0).x, 0.0);
  let t = cfg.sun.w;
  let start = 2.2;
  let step = (end - start) / 44.0;
  let shift = fract(52.9829189 * fract(dot(vec2f(id.xy), vec2f(0.06711056, 0.00583715))));
  var seen = vec3f(0.0);
  var clear = 1.0;
  for (var k = 0; k < 44; k++) {
    let p = EYE + d * (start + step * (f32(k) + shift));
    let thick = exp(-pow((p.z + 1.5) / 1.3, 2.0));
    let cloud = fbm(vec2f(p.x * 0.8 + p.z * 0.6 - t * 0.05, p.y * 0.9 - t * 0.035 + p.z * 0.3));
    let dust = 0.17 * cfg.look.z * (0.35 + 1.3 * cloud * cloud * 2.0);
    let puff = 1.9 * (1.0 - exp(-0.42 * smoke)) * thick;
    let much = (dust + puff) * step * length(d);
    let light = sunAt(p) * cfg.sun.z * 3.3 + vec3f(0.018, 0.020, 0.028) * (1.0 + 0.9 * puff);
    seen += clear * light * much;
    clear *= exp(-(0.12 * dust + 0.40 * puff) * step);
  }
  textureStore(out_, id.xy, vec4f(seen, clear));
}
struct Seen { @builtin(position) clipPos: vec4f, @location(0) ndc: vec2f }
@vertex fn vsRoom(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Seen(vec4f(ndc, 0.0, 1.0), vec2f(ndc.x, -ndc.y));
}
struct Block { edge: f32, seed: f32 }
fn blocks(p: vec2f, size: vec2f) -> Block { // courses of stone
  let row = floor(p.y / size.y);
  let x = p.x / size.x + 0.5 * (row % 2.0) + 0.25 * hash(u32(row + 60.0));
  let f = vec2f(fract(x), fract(p.y / size.y));
  return Block(min(min(f.x, 1.0 - f.x) * size.x, min(f.y, 1.0 - f.y) * size.y), hash2(vec2i(i32(floor(x)), i32(row)) + 40));
}
fn outside(d: vec3f, q: vec2f) -> vec3f { // the sky behind the glass, brighter towards the sun
  let to = normalize(vec3f(-cfg.sun.x, cfg.sun.y, 1.0));
  let near = max(dot(normalize(d), to), 0.0);
  return (vec3f(0.95, 1.0, 1.08) * 0.85 + vec3f(1.0, 0.86, 0.62) * (0.9 * pow(near, 5.0) + 2.4 * pow(near, 40.0))) * leaves(q) * (0.55 + 0.45 * cfg.sun.z);
}
@fragment fn fsRoom(v: Seen) -> @location(0) vec4f {
  let d = ray(v.ndc);
  let end = far(d);
  let p = EYE + d * end;
  let pixel = end * 0.584 * 2.0 * fwidth(v.ndc.y) * 0.5;
  var col = vec3f(0.0);
  if (p.y > 0.001) {
    let g = wall(p.xy, pixel);
    let b = blocks(p.xy, vec2f(1.15, 0.52));
    let rough = fbm(p.xy * 5.0) * 0.6 + fbm(p.xy * 23.0) * 0.4;
    let stone = vec3f(0.30, 0.27, 0.235) * (0.55 + 0.65 * rough) * (0.82 + 0.36 * b.seed) * (0.35 + 0.65 * smoothstep(0.004, 0.022, b.edge));
    // The stone around an opening is cut slanting and catches the colours; the floor sends some light back up.
    let hug = wall(p.xy - vec2f(0.0, 0.03), 0.16);
    let wide = wall(p.xy, 1.1).rgb * 0.30 + wall(p.xy, 2.6).rgb * 0.55;
    let bevel = (1.0 - g.a) * smoothstep(0.02, 0.5, hug.a);
    let glow = wide * (0.25 + 0.75 * exp(-0.45 * p.y));
    col = stone * (vec3f(0.31, 0.295, 0.31) + 2.3 * glow + bevel * (1.3 * hug.rgb + 0.30)) * (1.0 - g.a);
    col += g.rgb * outside(d, p.xy) * 1.8;
    col += (1.0 - g.a) * wide * 0.012;
  } else {
    let b = blocks(vec2f(p.x + 0.3, p.z), vec2f(1.30, 0.92));
    let rough = fbm(p.xz * 6.0) * 0.55 + fbm(p.xz * 31.0) * 0.45;
    let joint = smoothstep(0.004, 0.020 + pixel, b.edge);
    let stone = vec3f(0.42, 0.385, 0.34) * (0.55 + 0.6 * rough) * (0.75 + 0.45 * b.seed) * (0.30 + 0.70 * joint);
    let lit = sunAt(vec3f(p.x, 0.0, p.z)) * cfg.sun.z * 5.8;
    let around = wall(vec2f(p.x * 0.6, 3.3), 2.6).rgb * 0.35;
    col = stone * (lit + around + vec3f(0.17, 0.165, 0.18));
    // Worn stone shines: the window stands upside down in it.
    let tilt = (vec2f(noise(p.xz * 7.0), noise(p.xz * 7.0 + 31.0)) - 0.5) * 0.028 + (vec2f(b.seed, fract(b.seed * 7.3)) - 0.5) * 0.030;
    let r = vec3f(d.x + tilt.x, -d.y + tilt.y, d.z);
    let q = p + r * (-p.z / r.z);
    let shine = (0.20 + 1.3 * pow(1.0 - clamp(-normalize(d).y, 0.0, 1.0), 4.0)) * joint * (0.45 + 0.75 * smoothstep(0.35, 0.65, fbm(p.xz * 2.3 + 5.0)));
    let g = wall(q.xy, 0.02 + 0.045 * -p.z);
    col += shine * g.rgb * outside(r, q.xy) * 1.3;
  }
  // Air in front, softened: it was marched on fewer points.
  let uv = v.ndc * 0.5 + 0.5;
  let e = 0.75 / vec2f(textureDimensions(air));
  let haze_ = 0.25 * (textureSampleLevel(air, smooth_, uv + e, 0.0) + textureSampleLevel(air, smooth_, uv - e, 0.0)
    + textureSampleLevel(air, smooth_, uv + vec2f(e.x, -e.y), 0.0) + textureSampleLevel(air, smooth_, uv + vec2f(-e.x, e.y), 0.0));
  col = col * haze_.a + haze_.rgb;
  // Motes of dust that drift through the beams.
  for (var k = 0; k < 2; k++) {
    let scale = 13.0 + 9.0 * f32(k);
    let t = cfg.sun.w * (0.030 - 0.010 * f32(k));
    let m = v.ndc * vec2f(cfg.view.x, 1.0) * scale + vec2f(t * 4.0 + 0.5 * sin(t * 9.0), t * 5.0 + 11.0 * f32(k));
    let cell = vec2i(floor(m));
    let luck = hash2(cell + 77 * k);
    let at = vec2f(0.2) + 0.6 * vec2f(hash2(cell + 501), hash2(cell + 907)) + 0.12 * vec2f(sin(cfg.sun.w * 0.7 + luck * 40.0), cos(cfg.sun.w * 0.6 + luck * 70.0));
    let far_ = length(fract(m) - at) / scale;
    let size = 0.0013 + 0.0022 * fract(luck * 17.0);
    col += haze_.rgb * 7.0 * cfg.look.z * step(luck, 0.42) * (0.5 + 0.5 * sin(cfg.sun.w * 1.1 + luck * 90.0)) * exp(-pow(far_ / size, 2.0) * 2.0);
  }
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3f(luma), col, cfg.look.y), vec3f(0.0)) * cfg.look.x;
  if (cfg.look.w > 0.5) { col *= smoothstep(-0.002, 0.002, textureSampleLevel(solid, smooth_, domain(v.ndc), 0.0).g); }
  return vec4f(col, 0.0);
}
`;

export async function makeGlass(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Vitrail", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("glass.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const add = { srcFactor: "one", dstFactor: "one" };
  const [paint, halve, haze, room] = await Promise.all([kernel("paint"), kernel("halve"), kernel("haze"),
    device.createRenderPipelineAsync({ label: "room", layout: "auto", vertex: { module: shader, entryPoint: "vsRoom" },
      fragment: { module: shader, entryPoint: "fsRoom", targets: [{ format, blend: { color: add, alpha: add } }] } })]);

  const data = new Float32Array(48);
  const params = device.createBuffer({ label: "glass params", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" });
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING;
  let panes = null, levels = [], painted = "", air = null, enabled = false, solidSeen = null;
  // The sun: where it is, where the hand put it, how long ago.
  let state = null;
  const fresh = () => ({ time: 0, x: -.55, y: 1.35, hand: null, alone: 99, last: null });

  function moveSun(config, dt) {
    const s = state;
    s.time += dt; s.alone += dt;
    const contact = config.contacts?.find(c => !c.released), held = config.drawing ? config.brush : contact?.end;
    if (held) {
      const start = (config.drawing ? config.brushStart : contact.start) ?? held;
      if (!s.last) { s.hand = [s.x, s.y]; s.last = [start[0], start[1]]; }
      // The patches on the floor follow the hand.
      s.hand = [Math.max(-1.7, Math.min(1.7, s.hand[0] + (held[0] - s.last[0]) * 4.2)), Math.max(.75, Math.min(2.3, s.hand[1] * Math.exp(-(held[1] - s.last[1]) * 1.6)))];
      s.last = [held[0], held[1]]; s.alone = 0;
    } else s.last = null;
    const a = s.time * .105 * (config.glassDrift ?? 1);
    const free = s.alone > 6 || !s.hand, goal = free ? [-.95 * Math.cos(a), 1.45 - .30 * Math.sin(a * 1.7)] : s.hand;
    const pull = 1 - Math.exp(-dt * (free ? .45 : 5));
    s.x += (goal[0] - s.x) * pull; s.y += (goal[1] - s.y) * pull;
  }

  function update(pass, inkView, solidView, config, dt, reset, canvas, palette, solidActive) {
    const was = enabled;
    enabled = config.mode === 14 && config.causticsSource === 4;
    if (!enabled) return;
    if (reset || !was || !state) state = fresh();
    if (dt > 0) moveSun(config, dt);
    const run = (pipeline, entries, w, h) => { pass.setPipeline(pipeline); pass.setBindGroup(0, bind(pipeline, entries)); pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8)); };
    const eco = config.quality === "eco", own = (config.palette ?? "scene") === "scene", aspect = canvas.width / canvas.height;
    data.set([state.x, state.y, config.glassSun ?? 1, state.time % 10000, aspect, Math.min(1, aspect / 1.6), Math.min(1, 1.6 / aspect), config.tunnel ? (1 - Math.min(1, 1.6 / aspect)) / 2 : 0,
      config.exposure ?? 1, config.saturation ?? 1, config.glassDust ?? 1, solidActive ? 1 : 0, config.glassWindow ?? 0, own ? 1 : 0, 0, 0]);
    data.set(palette, 16);
    device.queue.writeBuffer(params, 0, data);
    const width = eco ? 1024 : 2048, key = [width, config.glassWindow ?? 0, own ? "own" : Array.from(palette, v => v.toFixed(3)).join()].join("|");
    if (key !== painted) {
      if (panes?.width !== width) {
        panes?.destroy();
        panes = device.createTexture({ label: "glass panes", size: [width, width / 2], mipLevelCount: 9, format: "rgba16float", usage });
        levels = Array.from({ length: 9 }, (_, baseMipLevel) => panes.createView({ baseMipLevel, mipLevelCount: 1 }));
      }
      run(paint, [[0, params], [3, levels[0]]], width, width / 2);
      for (let k = 1; k < 9; k++) run(halve, [[1, sampler], [2, levels[k - 1]], [3, levels[k]]], width >> k, width >> (k + 1));
      painted = key;
    }
    const scale = Math.min(1, (eco ? 420 : 720) / Math.max(canvas.width, canvas.height)), size = [Math.max(8, Math.round(canvas.width * scale)), Math.max(8, Math.round(canvas.height * scale))];
    if (!air || air.width !== size[0] || air.height !== size[1]) { air?.destroy(); air = device.createTexture({ label: "glass air", size, format: "rgba16float", usage }); }
    run(haze, [[0, params], [1, sampler], [2, panes.createView()], [3, air.createView()], [4, inkView]], ...size);
    solidSeen = solidView;
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(room);
    pass.setBindGroup(0, bind(room, [[0, params], [1, sampler], [2, panes.createView()], [5, air.createView()], [6, solidSeen]]));
    pass.draw(3);
  }
  const keep = () => enabled ? { gpu: [], memo: structuredClone(state) } : null;
  function recall(memo) { state = structuredClone(memo); }
  return { update, draw, isActive: () => enabled, keep, recall };
}
